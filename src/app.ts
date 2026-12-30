import data from "../data/vrmm.json";
import layoutData from "../data/vrmm-layout.json";
import { currentAlerts, eventsBetween, type Alert } from "./alerts";
import { airportInfo, cityName, nextStation, spokenCallsign } from "./clearance";
import { $, button, clock, el } from "./dom";
import { fetchMetar, fetchSnapshot, type Snapshot } from "./feed";
import { distanceNm, exitTrack, parseWind, trueBearing, vorPosition, windComponents } from "./geo";
import { isOnRunway, taxiRoute } from "./ground";
import { defaultView, drawAirfield, drawProcedures, enablePanZoom, type MapView } from "./map";
import { practiceFlights } from "./practice";
import { applyAmendment, freeStands, isDomestic, isTurboprop, nearestStand, parseLevel, planVersion, reviewPlan, suggestSquawk } from "./rules";
import { checkAirways, parseSector, type Sector } from "./sector";
import { arrivalSpacingNm, departureSpacing, distanceToRun, minutesToRun, profileDeviation, wakeOf } from "./sequence";
import { forgetSector, loadSector, memo, peek, POSITIONS, save, saved, storeSector, touch, type Position } from "./state";
import { STAGES, type Airport, type Check, type Flight, type FlightPlan, type LatLon, type Layout, type PlanReview, type Procedure, type Severity, type Stage } from "./types";

const airport = data as Airport;
const layout = layoutData as Layout;
const home = vorPosition(airport);

let snapshot: Snapshot | undefined;
let feedError = false;
let metar = "";
let practice: Flight[] | undefined;
let manual: Flight[] = [];
let sector: Sector | undefined = loadSector();
let selected: string | undefined;
let events: (Alert & { at: number })[] = [];
const dismissed = new Set<string>();
const announced = new Set<string>();

type ViewName = "Airfield" | "Procedures";
let viewName: ViewName = saved.position === "APP" ? "Procedures" : "Airfield";
const views: Record<ViewName, MapView> = { Airfield: defaultView(), Procedures: defaultView() };

// ---- Traffic model ----

const publishedFlights = (): Flight[] => [...manual, ...(practice ?? snapshot?.flights ?? [])];
const flights = (): Flight[] => publishedFlights().map((f) => ({ ...f, plan: applyAmendment(f.plan, peek(f.plan.callsign).amendment) }));
const isManual = (f: Flight) => manual.some((m) => m.plan.callsign === f.plan.callsign);
const at = (f: Flight): LatLon => [f.position!.lat, f.position!.lon];
const distance = (f: Flight) => (f.position ? distanceNm(home, at(f)) : Infinity);
const onGround = (f: Flight) => !!f.position && distance(f) < 3 && f.position.groundspeed < 50 && f.position.altitude < 300;
const isDeparture = (f: Flight) => f.plan.departure === airport.icao;
const standOf = (f: Flight) => {
  const own = peek(f.plan.callsign).stand;
  return (own && airport.stands.find((s) => s.id === own)) || (onGround(f) ? nearestStand(airport, f) : undefined);
};
/** The stand a flight is taking up now. A departure frees its stand once it taxies. */
const occupiedStand = (f: Flight) => (isDeparture(f) && !["Waiting", "Cleared", "Pushback"].includes(stageOf(f)) ? undefined : standName(f));
const standName = (f: Flight) => peek(f.plan.callsign).stand || standOf(f)?.id;
const stageOf = (f: Flight): Stage => (isDeparture(f) && f.position && !onGround(f) ? "Departed" : peek(f.plan.callsign).stage ?? "Waiting");
const stageSince = (f: Flight) => peek(f.plan.callsign).since?.[stageOf(f)];

function review(f: Flight): PlanReview {
  const result = reviewPlan(airport, f.plan, saved.runway);
  if (!sector || f.plan.rules.startsWith("V")) return result;
  const checks = [...result.checks, ...checkAirways(f.plan.route, sector)];
  const rank: Record<Severity, number> = { error: 0, warning: 1, ok: 2 };
  checks.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return { ...result, checks, worst: checks[0]?.severity ?? "ok" };
}

function starFor(f: Flight): Procedure | undefined {
  const tokens = f.plan.route.toUpperCase().split(/\s+/).map((t) => t.split("/")[0]!);
  const options = airport.stars.filter((s) => s.runway === saved.runway);
  const filed = options.find((s) => tokens.includes(s.name.replace(" ", "")));
  if (filed) return filed;
  for (const token of tokens.map((t) => t.replace(/\d[A-Z]$/, "")).reverse()) {
    const star = options.find((s) => s.fix === token);
    if (star) return star;
  }
  return undefined;
}

interface Arrival { flight: Flight; miles: number; minutes: number }
function arrivals(): Arrival[] {
  return flights()
    .filter((f) => !isDeparture(f) && f.position && !onGround(f) && f.position.groundspeed >= 50)
    .map((flight) => {
      const miles = distanceToRun(airport, at(flight), saved.runway, starFor(flight));
      return { flight, miles, minutes: minutesToRun(miles, flight.position!.groundspeed) };
    })
    .sort((a, b) => a.minutes - b.minutes);
}

function squawkFor(f: Flight): { code?: string; source: string } {
  if (f.assignedSquawk) return { code: f.assignedSquawk, source: "Assigned on VATSIM" };
  const own = peek(f.plan.callsign).squawk;
  if (own) return { code: own, source: "Set here" };
  const used = new Set(snapshot?.usedSquawks);
  for (const m of Object.values(saved.memos)) if (m.squawk) used.add(m.squawk);
  return { code: suggestSquawk(airport.squawks[isDomestic(f.plan) ? "domestic" : "intlDeparture"], used), source: "Suggested" };
}

const kind = (f: Flight) => (isTurboprop(f.plan.aircraft) ? "turboprop" as const : "jet" as const);
const holdFor = (f: Flight) => {
  const own = peek(f.plan.callsign).hold;
  return own && airport.tora[saved.runway]![own] ? own : airport.defaultHold[saved.runway]![kind(f)];
};

function trackOf(f: Flight): number | undefined {
  const fix = review(f).sid?.fix;
  return fix ? exitTrack(airport, fix) : undefined;
}

function recordDeparture(f: Flight, time: number) {
  const { callsign } = f.plan;
  if (saved.departures.some((d) => d.callsign === callsign && time - d.at < 30 * 60_000)) return;
  saved.departures.push({ callsign, at: time, wake: wakeOf(f), track: trackOf(f) });
}

function setStage(f: Flight, stage: Stage) {
  const { callsign } = f.plan;
  const m = memo(callsign);
  const now = Date.now();
  if (stage === "Cleared") { m.clearedRunway = saved.runway; m.readback = []; }
  if (stage === "Waiting") { delete m.clearedRunway; delete m.readback; }
  if (stage !== "Waiting" && !m.squawk) m.squawk = squawkFor(f).code;
  // Remember the stand, so passing other stands while taxiing does not change it.
  if (stage !== "Waiting") m.stand ??= standOf(f)?.id;
  if (stage === "Departed") recordDeparture(f, now);
  else saved.departures = saved.departures.filter((d) => d.callsign !== callsign);
  m.stage = stage;
  m.since = { ...m.since, [stage]: now };
  save();
  render();
}

/** Wait before the next departure may go, based on the one before it. */
function departureWait(f: Flight): { ms: number; text: string } | undefined {
  const last = saved.departures.filter((d) => d.callsign !== f.plan.callsign).sort((a, b) => b.at - a.at)[0];
  if (!last) return undefined;
  const spacing = departureSpacing(last, wakeOf(f), trackOf(f), saved.routeMinutes);
  return { ms: last.at + spacing.minutes * 60_000 - Date.now(), text: `${spacing.minutes} min behind ${last.callsign}: ${spacing.reason}` };
}

const situation = () => ({ airport, layout, runway: saved.runway, flights: flights(), memos: saved.memos, stage: stageOf, onGround, standOf });

function onTraffic(before: Flight[]) {
  const now = Date.now();
  const current = flights();
  touch(current.map((f) => f.plan.callsign), now);
  for (const f of current) {
    const m = memo(f.plan.callsign);
    if (isDeparture(f) && onGround(f)) (m.since ??= {}).Waiting ??= now;
    const was = before.find((b) => b.plan.callsign === f.plan.callsign);
    if (was && isDeparture(f) && onGround(was) && f.position && !onGround(f)) { recordDeparture(f, now); m.stage = "Departed"; }
  }
  if (before.length) events.push(...eventsBetween(before, publishedFlights(), airport, stageOf).map((e) => ({ ...e, at: now })));
  const waiting = new Set(current.filter((f) => stageOf(f) === "Waiting").map((f) => f.plan.callsign));
  events = events.filter((e) => now - e.at < 15 * 60_000 && (!e.key.startsWith("new:") || waiting.has(e.callsign!)));
  save();
}

// ---- Alerts ----

function visibleAlerts(): Alert[] {
  const live = currentAlerts(situation());
  const keys = new Set(live.map((a) => a.key));
  // Forget a dismissal once the situation has cleared, so it can warn again later.
  for (const key of dismissed) if (!keys.has(key) && !events.some((e) => e.key === key)) dismissed.delete(key);
  const all = [...live, ...events].filter((a) => !dismissed.has(a.key));
  return all.sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error"));
}

function chime(alerts: Alert[]) {
  const fresh = alerts.filter((a) => !announced.has(a.key));
  announced.clear();
  for (const a of alerts) announced.add(a.key);
  if (!fresh.length || !saved.sound) return;
  try {
    const audio = new AudioContext();
    const tone = audio.createOscillator(), volume = audio.createGain();
    tone.frequency.value = fresh.some((a) => a.severity === "error") ? 880 : 587;
    volume.gain.setValueAtTime(0.12, audio.currentTime);
    volume.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
    tone.connect(volume).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.35);
    tone.onended = () => void audio.close();
  } catch { /* no audio device */ }
}

function renderAlerts() {
  const alerts = visibleAlerts();
  chime(alerts);
  $("alerts").replaceChildren(...alerts.map((a) => el("div", { class: `alert ${a.severity}` },
    el("button", { type: "button", class: "go", onclick: () => { if (a.callsign) select(a.callsign); } }, a.callsign && el("b", {}, `${a.callsign} `), a.text),
    button("Dismiss", () => { dismissed.add(a.key); render(); }, { "aria-label": `Dismiss alert: ${a.callsign ?? ""} ${a.text}` }))));
}

// ---- Flight list ----

interface Group { name: string; rows: HTMLElement[] }
const MARK: Record<Severity, string> = { ok: "OK", warning: "Check", error: "Fix plan" };
const ICON: Record<Severity, string> = { ok: "✓", warning: "!", error: "✕" };

function select(callsign: string) { selected = callsign; render(); }

function strip(f: Flight, options: { order?: number; right?: string; mark?: HTMLElement } = {}): HTMLElement {
  const { plan } = f;
  const departure = isDeparture(f);
  const m = peek(plan.callsign);
  const stage = stageOf(f);
  const worst = departure && stage !== "Departed" ? review(f).worst : undefined;
  const level = parseLevel(plan.level);
  const since = stageSince(f);
  const place = departure ? `to ${plan.arrival || "?"}` : `from ${plan.departure || "?"}`;
  const sub = [`${plan.aircraft || "Type?"}/${wakeOf(f)} ${place}`, departure && level ? (level * 100 <= airport.transitionAltitude ? `${level * 100} ft` : `FL${level}`) : "", departure && !plan.rules.startsWith("V") ? review(f).sid?.name : plan.rules.startsWith("V") ? "VFR" : ""].filter(Boolean).join(", ");
  const mark = options.mark ?? (worst ? el("span", { class: `end mark ${worst}` }, `${ICON[worst]} ${MARK[worst]}`) : el("span", {}));
  const right = options.right ?? [standName(f) ? `Stand ${standName(f)}` : "", since && stage !== "Departed" ? clock(Date.now() - since) : ""].filter(Boolean).join("  ");
  return el("button", { type: "button", class: "strip", "aria-current": plan.callsign === selected, "data-callsign": plan.callsign, onclick: () => select(plan.callsign) },
    el("b", {}, options.order ? el("i", {}, `${options.order} `) : undefined, plan.callsign), mark,
    el("span", { class: "sub" }, sub), el("span", { class: "sub end", "data-since": options.right === undefined && since && stage !== "Departed" ? since : undefined, "data-prefix": standName(f) ? `Stand ${standName(f)}  ` : "" }, right),
    m.note ? el("span", { class: "sub note2" }, m.note) : undefined);
}

function arrivalRows(list: Arrival[]): HTMLElement[] {
  const rows: HTMLElement[] = [];
  list.forEach((a, i) => {
    const lead = list[i - 1];
    if (lead) {
      const needed = arrivalSpacingNm(wakeOf(lead.flight), wakeOf(a.flight), saved.arrivalNm);
      const gap = a.miles - lead.miles;
      const tight = gap < needed && a.miles < 80;
      rows.push(el("div", { class: `gap ${tight ? "warning" : ""}` }, `${gap.toFixed(0)} NM behind${tight ? `, needs ${needed}` : ""}`));
    }
    const right = `${Math.round(a.miles)} NM, ${Math.round(a.minutes)} min`;
    const p = a.flight.position!;
    rows.push(strip(a.flight, { order: i + 1, right, mark: el("span", { class: "end sub mono" }, `${Math.round(p.altitude / 100).toString().padStart(3, "0")} ${p.groundspeed}`) }));
  });
  return rows;
}

function groups(): Group[] {
  const all = flights();
  const departures = all.filter((f) => isDeparture(f) && stageOf(f) !== "Departed");
  const connected = departures.filter((f) => f.position || isManual(f));
  const stage = (...stages: Stage[]) => connected.filter((f) => stages.includes(stageOf(f))).sort((a, b) => (stageSince(a) ?? Infinity) - (stageSince(b) ?? Infinity));
  const queue = (name: string, ...stages: Stage[]): Group => ({ name, rows: stage(...stages).map((f, i) => strip(f, { order: i + 1 })) });
  const plain = (name: string, list: Flight[]): Group => ({ name, rows: list.map((f) => strip(f)) });
  const landed = all.filter((f) => !isDeparture(f) && onGround(f));
  const inbound = arrivals();
  const within = (nm: number) => arrivalRows(inbound.filter((a) => a.miles <= nm));
  const departed = all.filter((f) => isDeparture(f) && stageOf(f) === "Departed" && distance(f) <= 150).sort((a, b) => distance(a) - distance(b));
  switch (saved.position) {
    case "DEL": return [
      queue("Waiting for clearance", "Waiting"),
      queue("Cleared", "Cleared"),
      plain("Moving", stage("Pushback", "Taxi", "Holding", "Lined up")),
      plain("Filed, not connected", departures.filter((f) => !connected.includes(f))),
    ];
    case "GND": return [
      queue("Waiting for clearance", "Waiting"), queue("Cleared, waiting to push", "Cleared"), queue("Pushback", "Pushback"), queue("Taxi", "Taxi"),
      plain("At the runway", stage("Holding", "Lined up")), plain("Landed", landed),
      { name: "Inbound within 100 NM", rows: within(100) },
    ];
    case "TWR": return [
      queue("Lined up", "Lined up"), queue("Holding", "Holding"), queue("Taxi", "Taxi"), plain("Pushback", stage("Pushback")),
      { name: "Inbound within 40 NM", rows: within(40) }, plain("Landed", landed), plain("Departed", departed.filter((f) => distance(f) < 40)),
    ];
    case "APP": return [
      { name: "Arrival sequence", rows: within(400) }, plain("Departed", departed), plain("At the runway", stage("Holding", "Lined up")),
      { name: "Inbound, further away", rows: inbound.filter((a) => a.miles > 400).map((a) => strip(a.flight, { right: `${Math.round(a.miles)} NM` })) },
      plain("Not departed yet", all.filter((f) => !isDeparture(f) && f.position && !onGround(f) && f.position.groundspeed < 50)),
    ];
  }
}

function runwayPanel(): HTMLElement {
  const occupying = flights().filter((f) => isOnRunway(layout, f));
  const next = arrivals()[0];
  const ready = flights().filter((f) => isDeparture(f) && ["Lined up", "Holding"].includes(stageOf(f)) && onGround(f))
    .sort((a, b) => Number(stageOf(b) === "Lined up") - Number(stageOf(a) === "Lined up") || (stageSince(a) ?? 0) - (stageSince(b) ?? 0))[0];
  const wait = ready && departureWait(ready);
  return el("div", { class: "runway" },
    el("div", {}, el("strong", {}, `Runway ${saved.runway}`), el("span", { class: `mark ${occupying.length ? "warning" : "ok"}` }, occupying.length ? ` In use: ${occupying.map((f) => f.plan.callsign).join(", ")}` : " Clear")),
    el("div", { class: "sub" }, next && next.miles < 100 ? `Next arrival ${next.flight.plan.callsign} in ${Math.round(next.minutes)} min` : "No arrival within 100 NM"),
    ready && el("div", {}, `${ready.plan.callsign}: `, wait && wait.ms > 0
      ? el("strong", { class: "mark warning", "data-until": Date.now() + wait.ms }, clock(wait.ms))
      : el("strong", { class: "mark ok" }, "Spacing met"),
      wait && el("span", { class: "sub" }, ` ${wait.text}`)));
}

function renderList() {
  const shown = groups().filter((g) => g.rows.length);
  const nodes: (HTMLElement)[] = [];
  if (saved.position === "TWR") nodes.push(runwayPanel());
  for (const g of shown) nodes.push(el("h3", { class: "group" }, g.name), ...g.rows);
  if (!shown.length) {
    nodes.push(el("p", { class: "empty" }, snapshot || practice ? `No ${airport.icao} traffic for ${saved.position} right now.` : feedError ? "Could not load VATSIM traffic. Retrying." : "Loading VATSIM traffic…"));
  }
  $("strips").replaceChildren(...nodes);
  $("listTitle").textContent = practice ? "Practice flights" : "Live flights";
}

// ---- Selected flight ----

function fact(name: string, value: Node | string, note?: string): HTMLElement {
  return el("div", {}, el("dt", {}, name), el("dd", {}, value, note && el("small", {}, note)));
}

function input(label: string, value: string, placeholder: string, change: (v: string) => void, maxlength = 8): HTMLElement {
  const node = el("input", { "aria-label": label, value, placeholder, maxlength }) as HTMLInputElement;
  node.addEventListener("change", () => { change(node.value.trim()); save(); node.blur(); render(); });
  node.addEventListener("keydown", (e) => { if (e.key === "Enter") node.blur(); });
  return node;
}

function choice(label: string, options: [string, string][], value: string, change: (v: string) => void): HTMLElement {
  const node = el("select", { "aria-label": label }, ...options.map(([v, text]) => el("option", { value: v, selected: v === value }, text))) as HTMLSelectElement;
  node.addEventListener("change", () => { change(node.value); save(); node.blur(); render(); });
  return node;
}

const checkRow = (c: Check) => el("div", { class: `check ${c.severity}` },
  el("span", { class: "icon", "aria-label": MARK[c.severity] }, ICON[c.severity]), el("div", {}, el("strong", {}, c.title), el("p", {}, c.detail)));

function clearanceText(f: Flight, plan: PlanReview, squawk?: string): string {
  const who = spokenCallsign(f.plan.callsign), where = cityName(f.plan.arrival) || "[destination]", code = `squawk ${squawk ?? "[none free]"}`;
  if (f.plan.rules.startsWith("V")) return `${who}, cleared VFR to ${where}, runway ${saved.runway}, ${code}.`;
  return `${who}, cleared to ${where} via ${plan.sid ? `${plan.sid.name} departure` : "[SID]"}, flight planned route, runway ${saved.runway}, ` +
    `climb initially ${saved.initialClimb || "[set initial climb]"}, ${code}.`;
}

function vfrNote(f: Flight): string | undefined {
  const to = airportInfo(f.plan.arrival);
  if (!f.plan.rules.startsWith("V") || !to || f.plan.arrival === airport.icao) return undefined;
  const track = Math.round(trueBearing(home, to.at) - airport.magVar + 360) % 360;
  const row = airport.vfrSectors.find(([a, b]) => (a! < b! ? track >= Number(a) && track < Number(b) : track >= Number(a) || track < Number(b)));
  return `Track ${String(track).padStart(3, "0")}°. Public transport below 3000 ft: ${track < 180 ? "whole thousands" : "thousands plus 500 ft"}. Sector frequency ${row?.[2] ?? "not listed"}.`;
}

function handoff(f: Flight): string {
  const station = nextStation(practice ? [] : snapshot?.stations ?? [], airport.icao, "VRMF_", saved.position, isDeparture(f));
  return station ? `${station.callsign} ${station.frequency}` : isDeparture(f) ? "UNICOM 122.800" : saved.position === "GND" ? "Ends with you" : "No one below you online";
}

function departureDetail(f: Flight): (Node | undefined)[] {
  const { callsign, aircraft } = f.plan;
  const m = peek(callsign);
  const result = review(f);
  const squawk = squawkFor(f);
  const stand = standOf(f);
  const stage = stageOf(f);
  const hold = holdFor(f);
  const route = stand && taxiRoute(layout, stand, hold);
  const text = clearanceText(f, result, squawk.code);
  const copy = button("Copy clearance", () => {
    navigator.clipboard.writeText(text).then(() => { copy.textContent = "Copied"; }, () => { copy.textContent = "Copy failed"; });
  });
  const next = STAGES[STAGES.indexOf(stage) + 1];
  const airborne = !!f.position && !onGround(f);
  const wait = ["Holding", "Lined up"].includes(stage) ? departureWait(f) : undefined;
  const readback = ["SID", "Runway", "Squawk", "Initial climb", "QNH and ATIS"];
  const vfr = vfrNote(f);
  return [
    airborne ? undefined : el("div", { class: "steps" },
      next && button(next === "Departed" ? "Mark airborne" : `Mark ${next.toLowerCase()}`, () => setStage(f, next), { class: "primary", id: "nextStep" }),
      choice("Stage", STAGES.map((s) => [s, s]), stage, (s) => setStage(f, s as Stage)),
      m.clearedRunway && m.clearedRunway !== saved.runway && button(`Recleared for ${saved.runway}`, () => { memo(callsign).clearedRunway = saved.runway; save(); render(); })),
    wait && el("p", {}, wait.ms > 0 ? el("strong", { class: "mark warning", "data-until": Date.now() + wait.ms }, clock(wait.ms)) : el("strong", { class: "mark ok" }, "Spacing met"), ` ${wait.text}`),
    ...result.checks.map(checkRow),
    vfr ? el("p", { class: "note" }, vfr) : undefined,
    el("dl", { class: "facts" },
      fact("SID", result.sid?.name ?? (f.plan.rules.startsWith("V") ? "VFR" : "None"), result.sid?.type === "VOR" ? "Conventional" : undefined),
      fact("Squawk", squawk.code ?? "None free", f.squawk && f.squawk !== squawk.code ? `${squawk.source}. Now ${f.squawk}` : squawk.source),
      fact("Initial climb", input("Initial climb", saved.initialClimb, "Not set", (v) => { saved.initialClimb = v; }), "Used for every clearance"),
      fact("Stand", input("Stand", standName(f) ?? "", "?", (v) => { memo(callsign).stand = v.toUpperCase() || undefined; }), m.stand ? "Set" : stand ? "Estimated" : "Not detected"),
      fact("Holding point", choice("Holding point", Object.entries(airport.tora[saved.runway]!).map(([id, run]) => [id, `${id}  ${run} m`]), hold, (v) => { memo(callsign).hold = v; }), `AIP for ${kind(f)}: ${airport.holdingPoints[saved.runway]![kind(f)]}`),
      fact("Hand off to", handoff(f))),
    stand && ["Waiting", "Cleared", "Pushback", "Taxi"].includes(stage) && !airborne ? el("p", {}, "Taxi: ", el("strong", { class: "mono" }, route ? route.names.join(", ") : stand.apron === "East" ? `E, across or onto runway ${saved.runway}` : "No route found"), el("span", { class: "note" }, ` to ${hold}, shortest route`)) : undefined,
    airborne ? undefined : el("h3", {}, "Clearance"),
    ...(airborne ? [] : result.worst === "error"
      ? [el("p", { class: "note" }, "Fix the plan first. The clearance text appears once the red items are resolved.")]
      : [el("div", { class: "clearance" }, text), el("div", { class: "actions" }, copy)]),
    stage === "Cleared" ? el("fieldset", { class: "readback" }, el("legend", {}, "Read back correctly"), ...readback.map((item) => {
      const box = el("input", { type: "checkbox", checked: (m.readback ?? []).includes(item) }) as HTMLInputElement;
      box.addEventListener("change", () => {
        const list = new Set(memo(callsign).readback);
        if (box.checked) list.add(item); else list.delete(item);
        memo(callsign).readback = [...list];
        save();
      });
      return el("label", {}, box, ` ${item}`);
    })) : undefined,
    ...(airborne ? [] : (airport.notes[saved.runway] ?? []).map((n) => el("p", { class: "note" }, n))),
    aircraft ? undefined : el("p", { class: "note" }, "Aircraft type is missing, so stand and wake are assumed."),
  ];
}

function arrivalDetail(f: Flight): (Node | undefined)[] {
  const type = f.plan.aircraft;
  const { callsign } = f.plan;
  const star = starFor(f);
  const landed = onGround(f);
  const moving = !!f.position && f.position.groundspeed >= 50;
  const miles = f.position ? distanceToRun(airport, at(f), saved.runway, star) : undefined;
  const occupied = flights().filter((o) => o.plan.callsign !== callsign && (onGround(o) || (!isDeparture(o) && peek(o.plan.callsign).stand))).map(occupiedStand).filter((s): s is string => !!s);
  const free = freeStands(airport, type, occupied);
  const stand = standOf(f);
  const exit = airport.defaultExit[saved.runway]![kind(f)];
  const route = stand && taxiRoute(layout, stand, exit);
  const deviation = moving && miles !== undefined && miles < 60 ? profileDeviation(f.position!.altitude, miles) : undefined;
  return [
    el("dl", { class: "facts" },
      fact("STAR", star?.name ?? "Not matched", star ? undefined : "No STAR for this runway in the route"),
      fact("Track miles", landed ? "Landed" : miles === undefined ? "Unknown" : `${Math.round(miles)} NM`, moving && miles !== undefined ? `Lands in about ${Math.round(minutesToRun(miles, f.position!.groundspeed))} min` : undefined),
      fact("Altitude", `${(f.position?.altitude ?? 0).toLocaleString("en")} ft`, deviation === undefined ? undefined : Math.abs(deviation) < 1500 ? "On a 3° path" : `${Math.abs(deviation).toLocaleString("en")} ft ${deviation > 0 ? "above" : "below"} a 3° path`),
      fact("Speed", `${f.position?.groundspeed ?? 0} kt`, "Ground speed"),
      fact("Vacate via", airport.exits[saved.runway]![kind(f)], `AIP for ${kind(f)}`),
      fact("Stand", input("Stand", standName(f) ?? "", "Assign", (v) => { memo(callsign).stand = v.toUpperCase() || undefined; })),
      fact("Hand off to", handoff(f))),
    stand ? el("p", {}, "Taxi in: ", el("strong", { class: "mono" }, route ? [...route.names].reverse().join(", ") : `E, across or from runway ${saved.runway}`), route && el("span", { class: "note" }, ` from ${exit}, shortest route`)) : undefined,
    el("h3", {}, `Free stands that fit ${type || "this aircraft"}`),
    el("div", { class: "stands" }, ...free.map((s) => button(s.id, () => { memo(callsign).stand = s.id; save(); render(); }, { "aria-pressed": standName(f) === s.id }))),
    el("p", { class: "note" }, "From AIP stand sizes and aircraft seen on VATSIM. Terminal and airline use is not included."),
  ];
}

function renderDetail() {
  const f = flights().find((x) => x.plan.callsign === selected);
  const host = $("detail");
  if (!f) { host.replaceChildren(el("p", { class: "empty" }, selected ? `${selected} is no longer connected.` : "Select a flight to see its checks.")); return; }
  const { plan } = f;
  const published = publishedFlights().find((x) => x.plan.callsign === selected)!.plan;
  const amended = planVersion(published) !== planVersion(plan);
  const spoken = spokenCallsign(plan.callsign);
  const body = isDeparture(f) ? departureDetail(f) : arrivalDetail(f);
  host.replaceChildren(
    el("div", { class: "title" }, el("b", {}, plan.callsign), el("span", {}, `${spoken !== plan.callsign ? `“${spoken}”  ` : ""}${plan.aircraft}/${wakeOf(f)}, ${cityName(plan.departure)} to ${cityName(plan.arrival)}`)),
    ...body.filter((n): n is Node => !!n),
    el("h3", {}, "Note"), input("Note", peek(plan.callsign).note ?? "", "Shown on the strip", (v) => { memo(plan.callsign).note = v || undefined; }, 80),
    el("h3", {}, amended ? "Amended route" : "Filed route"), el("p", { class: "route" }, `${plan.level} ${plan.route || "(none)"}`),
    el("div", { class: "actions" }, button("Amend plan", () => openAmend(plan)), amended && button("Use filed plan", () => { delete memo(plan.callsign).amendment; save(); render(); }), isManual(f) && button("Remove", () => { manual = manual.filter((x) => x.plan.callsign !== plan.callsign); selected = undefined; render(); })),
    ...(amended ? [el("h3", {}, "Published on VATSIM"), el("p", { class: "route note" }, `${published.level} ${published.route || "(none)"}`)] : []));
}

// ---- Header and map ----

function pressGroup(id: string, options: readonly string[], current: string, pick: (value: string) => void) {
  $(id).replaceChildren(...options.map((o) => button(o, () => { pick(o); save(); render(); }, { "aria-pressed": o === current })));
}

function renderHeader() {
  pressGroup("positions", POSITIONS, saved.position, (p) => { saved.position = p as Position; viewName = p === "APP" ? "Procedures" : "Airfield"; });
  pressGroup("runways", airport.runways.map((r) => r.id), saved.runway, (r) => { saved.runway = r; });
  pressGroup("views", ["Airfield", "Procedures"], viewName, (v) => { viewName = v as ViewName; });
  const wind = parseWind(metar);
  const qnh = qnhOf(metar);
  const active = airport.runways.find((r) => r.id === saved.runway)!;
  const weather = $("weather");
  weather.replaceChildren(el("strong", {}, qnh ? `QNH ${qnh}` : "No QNH"), ` ${metar.replace(/^VRMM\s+/, "") || "No METAR"}`);
  if (wind) {
    const { head, cross } = windComponents(wind, active.trueHeading);
    if (head < 0) weather.append(el("span", { class: "hint" }, `Tailwind ${-head} kt on ${active.id}`));
    else if (cross >= 15) weather.append(el("span", { class: "hint" }, `Crosswind ${cross} kt`));
  }
  const stations = snapshot?.stations ?? [];
  const atis = snapshot && atisLetter(snapshot);
  const online = stations.filter((s) => !s.callsign.endsWith("_ATIS")).map((s) => s.callsign.replace(`${airport.icao}_`, ""));
  const age = snapshot ? Math.round((Date.now() - snapshot.updated.getTime()) / 1000) : undefined;
  const stale = feedError || (age !== undefined && age > 120);
  const feed = $("feed");
  feed.className = stale ? "bad" : "";
  feed.textContent = [online.length ? `Online: ${online.join(", ")}` : "", atis ? `ATIS ${atis}` : "", stale ? (age !== undefined ? `Traffic is ${Math.max(1, Math.round(age / 60))} min old` : "Traffic offline") : ""].filter(Boolean).join("   ");
}

function renderMap() {
  const f = flights().find((x) => x.plan.callsign === selected);
  const svg = $<SVGSVGElement>("svg");
  const located = flights().filter((x) => x.position);
  if (viewName === "Airfield") {
    const ground = located.filter(onGround);
    const busy = ground.map(occupiedStand).filter((s): s is string => !!s);
    const arriving = f && !isDeparture(f);
    const stand = f && standOf(f);
    drawAirfield(svg, {
      airport, layout, sector, traffic: ground, runway: saved.runway, busy, selected, view: views.Airfield,
      free: arriving ? freeStands(airport, f.plan.aircraft, busy.filter((s) => s !== standName(f))).map((s) => s.id) : [],
      route: f && stand && (onGround(f) || arriving) ? taxiRoute(layout, stand, arriving ? airport.defaultExit[saved.runway]![kind(f)] : holdFor(f)) : undefined,
    });
  } else {
    const inbound = f ? !isDeparture(f) : saved.position === "APP";
    drawProcedures(svg, {
      airport, selected, view: views.Procedures, traffic: located.filter((x) => !onGround(x)),
      procedures: (inbound ? airport.stars : airport.sids).filter((p) => p.runway === saved.runway),
      chosen: f && (inbound ? starFor(f) : review(f).sid),
    });
  }
}

// Rebuilding the page between mouse-down and mouse-up would swallow the click, so wait for it to finish.
let pressing = false, renderWaiting = false;
addEventListener("pointerdown", () => { pressing = true; }, true);
addEventListener("click", () => { pressing = false; }, true); // runs before the button's own handler
for (const type of ["pointerup", "pointercancel"]) {
  addEventListener(type, () => setTimeout(() => { pressing = false; if (renderWaiting) render(); }), true);
}

function render() {
  if (pressing) { renderWaiting = true; return; }
  renderWaiting = false;
  const active = document.activeElement as HTMLElement | null;
  const editing = !!active && $("detail").contains(active) && /^(INPUT|SELECT)$/.test(active.tagName) && (active as HTMLInputElement).type !== "checkbox";
  const focused = active?.dataset?.callsign;
  renderHeader();
  renderAlerts();
  renderList();
  if (!editing) renderDetail(); // never wipe a half-typed value when the feed refreshes
  renderMap();
  if (focused) document.querySelector<HTMLElement>(`[data-callsign="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

// ---- Dialogs ----

let amending = "";
function openAmend(plan: FlightPlan) {
  amending = plan.callsign;
  const dialog = $<HTMLDialogElement>("amend");
  dialog.querySelector("input")!.value = plan.level;
  dialog.querySelector("textarea")!.value = plan.route;
  dialog.showModal();
}
const formText = (form: EventTarget | null, name: string) => String(new FormData(form as HTMLFormElement).get(name) ?? "").trim().replace(/\s+/g, " ").toUpperCase();

$("amend").addEventListener("submit", (e) => {
  const published = publishedFlights().find((f) => f.plan.callsign === amending)?.plan;
  if (published) memo(amending).amendment = { from: planVersion(published), route: formText(e.target, "route"), level: formText(e.target, "level") };
  save();
  render();
});
$("manual").addEventListener("submit", (e) => {
  const text = (name: string) => formText(e.target, name);
  const flight: Flight = {
    plan: {
      callsign: text("callsign"), rules: text("rules"), aircraft: text("aircraft"), equipment: "", departure: airport.icao,
      arrival: text("arrival"), level: text("level"), route: text("route"), remarks: text("rnav") ? "PBN/D1" : "",
    },
  };
  manual = [flight, ...manual.filter((m) => m.plan.callsign !== flight.plan.callsign)];
  (memo(flight.plan.callsign).since ??= {}).Waiting ??= Date.now();
  selected = flight.plan.callsign;
  if (saved.position === "TWR" || saved.position === "APP") saved.position = "DEL";
  (e.target as HTMLFormElement).reset();
  render();
});

function renderSettings(message = "") {
  const body = $("settingsBody");
  const number = (label: string, value: number, max: number, change: (n: number) => void) => {
    const node = el("input", { type: "number", min: 1, max, step: 1, value }) as HTMLInputElement;
    node.addEventListener("change", () => { const n = Number(node.value); if (n >= 1 && n <= max) { change(n); save(); render(); } });
    return el("label", {}, label, node);
  };
  const sound = el("input", { type: "checkbox", checked: saved.sound }) as HTMLInputElement;
  sound.addEventListener("change", () => { saved.sound = sound.checked; save(); });
  const files = el("input", { type: "file", multiple: true, accept: ".sct,.ese", "aria-label": "Sector files" }) as HTMLInputElement;
  files.addEventListener("change", async () => {
    try {
      const read = async (ending: string) => {
        const file = [...(files.files ?? [])].find((x) => x.name.toLowerCase().endsWith(ending));
        return file ? new TextDecoder("windows-1252").decode(await file.arrayBuffer()) : "";
      };
      const sct = await read(".sct");
      if (!sct) return renderSettings("Choose the .sct file, and the .ese file with it for labels.");
      const parsed = parseSector(sct, await read(".ese"), airport.icao, home);
      if (!parsed.polygons.length && !parsed.fixes.length) return renderSettings(`That file has no ${airport.icao} data.`);
      sector = parsed;
      renderSettings(storeSector(parsed) ? "Loaded and remembered on this computer." : "Loaded for this session. The browser would not store it.");
      render();
    } catch { renderSettings("Could not read that file."); }
  });
  body.replaceChildren(
    el("div", { class: "grid" },
      number("Similar-route departures, minutes", saved.routeMinutes, 10, (n) => { saved.routeMinutes = n; }),
      number("Arrival spacing, NM", saved.arrivalNm, 20, (n) => { saved.arrivalNm = n; })),
    el("p", { class: "note" }, "Set these to SRM's values. ICAO wake spacing is used instead when it is larger."),
    el("label", { class: "tick" }, sound, " Play a sound for new alerts"),
    el("h3", {}, "EuroScope sector files"),
    el("p", { class: "note" }, sector ? `Loaded: ${sector.name}` : "Load your own .sct and .ese for the detailed airfield map and airway checks. They stay on this computer."),
    files, message ? el("p", { role: "status" }, message) : "",
    sector ? el("div", { class: "actions" }, button("Remove sector files", () => { sector = undefined; forgetSector(); renderSettings("Removed."); render(); })) : "",
    el("h3", {}, "Session"),
    el("div", { class: "actions" }, button("Clear all stages and notes", () => { saved.memos = {}; saved.departures = []; events = []; dismissed.clear(); onTraffic([]); renderSettings("Cleared."); render(); })));
}
$("openSettings").addEventListener("click", () => { renderSettings(); $<HTMLDialogElement>("settings").showModal(); });
$("openManual").addEventListener("click", () => $<HTMLDialogElement>("manual").showModal());
for (const node of document.querySelectorAll("[data-close]")) node.addEventListener("click", () => node.closest("dialog")!.close());
$("practice").addEventListener("click", () => {
  practice = practice ? undefined : practiceFlights();
  for (const f of practiceFlights()) delete saved.memos[f.plan.callsign];
  saved.departures = [];
  selected = undefined;
  events = [];
  onTraffic([]);
  $("practice").textContent = practice ? "Back to live" : "Practice";
  render();
});

// ---- Map controls, shortcuts and timers ----

const zoomAt = enablePanZoom($<SVGSVGElement>("svg"), () => views[viewName], renderMap);
$("zoomIn").addEventListener("click", () => zoomAt(1.4, 0, 0));
$("zoomOut").addEventListener("click", () => zoomAt(1 / 1.4, 0, 0));
$("zoomReset").addEventListener("click", () => { views[viewName] = defaultView(); renderMap(); });

addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || document.querySelector("dialog[open]")) return;
  if (e.key === "n") $("nextStep")?.click();
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const list = [...document.querySelectorAll<HTMLElement>("[data-callsign]")].map((x) => x.dataset.callsign!);
    if (!list.length) return;
    e.preventDefault();
    const i = selected ? list.indexOf(selected) : -1;
    select(list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]!);
    document.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  }
});

const atisLetter = (s: Snapshot) => s.stations.find((x) => x.atisCode)?.atisCode;
const qnhOf = (text: string) => /\bQ(\d{4})\b/.exec(text)?.[1];
const notice = (text: string) => events.push({ key: `notice:${text}`, severity: "warning", text, at: Date.now() });

async function refreshTraffic() {
  try {
    const next = await fetchSnapshot(airport.icao, [`${airport.icao}_`, "VRMF_"]);
    const before = practice ? [] : publishedFlights();
    const letter = atisLetter(next), old = snapshot && atisLetter(snapshot);
    if (letter && old && letter !== old) notice(`ATIS is now ${letter}, was ${old}`);
    snapshot = next;
    feedError = false;
    if (!practice) onTraffic(before);
  } catch { feedError = true; }
  render();
}
async function refreshMetar() {
  try {
    const next = await fetchMetar(airport.icao);
    const was = qnhOf(metar), now = qnhOf(next);
    if (was && now && was !== now) notice(`QNH is now ${now}, was ${was}`);
    metar = next;
    render();
  } catch { /* keep the last METAR; its time is in the text */ }
}

function tick() {
  const now = Date.now();
  $("clock").textContent = `${new Date(now).toISOString().slice(11, 19)}Z`;
  for (const n of document.querySelectorAll<HTMLElement>("[data-since]")) n.textContent = `${n.dataset.prefix ?? ""}${clock(now - Number(n.dataset.since))}`;
  let due = false;
  for (const n of document.querySelectorAll<HTMLElement>("[data-until]")) {
    const left = Number(n.dataset.until) - now;
    n.textContent = clock(left);
    if (left <= 0) due = true;
  }
  if (due) render();
}

tick();
render();
void refreshTraffic();
void refreshMetar();
setInterval(tick, 1000);
setInterval(refreshTraffic, 15_000);
setInterval(refreshMetar, 300_000);
new ResizeObserver(() => renderMap()).observe($("map"));

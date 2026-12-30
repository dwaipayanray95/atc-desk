import data from "../data/vrmm.json";
import { fetchMetar, fetchSnapshot, type Snapshot } from "./feed";
import { distanceNm, parseWind, vorPosition, windComponents } from "./geo";
import { drawAirfield, drawProcedures } from "./map";
import { practiceFlights } from "./practice";
import { applyAmendment, freeStands, isDomestic, isTurboprop, nearestStand, parseLevel, planVersion, reviewPlan, suggestSquawk } from "./rules";
import type { Airport, Amendment, Flight, FlightPlan, PlanReview, Severity } from "./types";

const airport = data as Airport;
const POSITIONS = ["DEL", "GND", "TWR", "APP"] as const;
type Position = (typeof POSITIONS)[number];
const STAGES = ["Waiting", "Cleared", "Pushback", "Taxi", "Departed"] as const;
type Stage = (typeof STAGES)[number];

interface Memo { stage?: Stage; squawk?: string; stand?: string; amendment?: Amendment }
interface Saved { position: Position; runway: string; initialClimb: string; memos: Record<string, Memo> }

const STORE = "atc-desk";
function load(): Saved {
  const defaults: Saved = { position: "GND", runway: "36", initialClimb: "", memos: {} };
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(STORE) ?? "{}") }; } catch { return defaults; }
}
const saved = load();
const save = () => { try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* storage blocked: keep going in memory */ } };

let snapshot: Snapshot | undefined;
let feedError = false;
let metar = "";
let practice = false;
let manual: Flight[] = [];
let selected: string | undefined;
let view: "Procedures" | "Airfield" = "Airfield";

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;

/** Builds an element. Text always goes in as text, because feed data is written by strangers. */
function el(tag: string, props: Record<string, unknown> = {}, ...children: (Node | string | undefined | false)[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    if (key === "onclick") node.addEventListener("click", value as EventListener);
    else if (key === "class") node.className = String(value);
    else node.setAttribute(key, String(value));
  }
  node.append(...children.filter((c): c is Node | string => c !== undefined && c !== false));
  return node;
}

const publishedFlights = (): Flight[] => [...manual, ...(practice ? practiceFlights() : snapshot?.flights ?? [])];
const flights = (): Flight[] => publishedFlights().map((f) => ({ ...f, plan: applyAmendment(f.plan, saved.memos[f.plan.callsign]?.amendment) }));
const memo = (callsign: string): Memo => (saved.memos[callsign] ??= {});
const distance = (f: Flight) => f.position ? distanceNm(vorPosition(airport), [f.position.lat, f.position.lon]) : Infinity;
const onGround = (f: Flight) => !!f.position && distance(f) < 3 && f.position.groundspeed < 50;
const isDeparture = (f: Flight) => f.plan.departure === airport.icao;
const standOf = (f: Flight) => saved.memos[f.plan.callsign]?.stand || nearestStand(airport, f)?.id;
const stageOf = (f: Flight): Stage => isDeparture(f) && f.position && !onGround(f) ? "Departed" : saved.memos[f.plan.callsign]?.stage ?? "Waiting";

function etaMinutes(f: Flight): number | undefined {
  return f.position && f.position.groundspeed > 50 ? Math.round((distance(f) / f.position.groundspeed) * 60) : undefined;
}

function squawkFor(f: Flight): { code?: string; source: string } {
  const own = saved.memos[f.plan.callsign]?.squawk;
  if (f.assignedSquawk) return { code: f.assignedSquawk, source: "assigned on VATSIM" };
  if (own) return { code: own, source: "set here" };
  const used = new Set(snapshot?.usedSquawks);
  for (const m of Object.values(saved.memos)) if (m.squawk) used.add(m.squawk);
  return { code: suggestSquawk(airport.squawks[isDomestic(f.plan) ? "domestic" : "intlDeparture"], used), source: "suggested" };
}

interface Group { name: string; flights: Flight[] }
function groups(): Group[] {
  const all = flights();
  const byDistance = (a: Flight, b: Flight) => distance(a) - distance(b);
  const departures = all.filter((f) => isDeparture(f) && stageOf(f) !== "Departed");
  const connected = departures.filter((f) => f.position || manual.some((m) => m.plan.callsign === f.plan.callsign));
  const away = all.filter((f) => !isDeparture(f) && f.position && !onGround(f)).sort(byDistance);
  const arrivals = away.filter((f) => f.position!.groundspeed >= 50);
  const landed = all.filter((f) => !isDeparture(f) && onGround(f));
  const stage = (...stages: Stage[]) => connected.filter((f) => stages.includes(stageOf(f)));
  const near = (nm: number) => arrivals.filter((f) => distance(f) <= nm);
  switch (saved.position) {
    case "DEL": return [
      { name: "Waiting for clearance", flights: stage("Waiting") },
      { name: "Cleared", flights: stage("Cleared", "Pushback", "Taxi") },
      { name: "Filed, not connected", flights: departures.filter((f) => !connected.includes(f)) },
    ];
    case "GND": return [
      ...STAGES.slice(0, 4).map((s) => ({ name: s === "Waiting" ? "Waiting for clearance" : s, flights: stage(s) })),
      { name: "Landed", flights: landed },
      { name: "Inbound within 100 NM", flights: near(100) },
    ];
    case "TWR": return [
      { name: "Taxi", flights: stage("Taxi") },
      { name: "Next to taxi", flights: stage("Pushback") },
      { name: "Inbound within 40 NM", flights: near(40) },
      { name: "Landed", flights: landed },
    ];
    case "APP": return [
      { name: "Inbound", flights: arrivals },
      { name: "Not departed yet", flights: away.filter((f) => !arrivals.includes(f)) },
      { name: "Departed, within 100 NM", flights: all.filter((f) => isDeparture(f) && stageOf(f) === "Departed" && distance(f) <= 100).sort(byDistance) },
      { name: "Taxi", flights: stage("Taxi") },
    ];
  }
}

const MARK: Record<Severity, string> = { ok: "OK", warning: "Check", error: "Fix plan" };
const ICON: Record<Severity, string> = { ok: "✓", warning: "!", error: "✕" };

function pressGroup(host: HTMLElement, options: readonly string[], current: string, pick: (value: string) => void) {
  host.replaceChildren(...options.map((o) => el("button", { type: "button", "aria-pressed": o === current, onclick: () => { pick(o); save(); render(); } }, o)));
}

function strip(f: Flight): HTMLElement {
  const { plan } = f;
  const departure = isDeparture(f);
  const worst = departure ? reviewPlan(airport, plan, saved.runway).worst : undefined;
  const eta = etaMinutes(f);
  const level = parseLevel(plan.level);
  const sub = departure
    ? `${plan.aircraft || "Type?"} to ${plan.arrival || "?"}${level ? `, FL${level}` : ""}`
    : `${plan.aircraft || "Type?"} from ${plan.departure || "?"}`;
  const right = departure ? (standOf(f) ? `Stand ${standOf(f)}` : "") : onGround(f) ? "" : `${Math.round(distance(f))} NM${eta !== undefined ? `, ${eta} min` : ""}`;
  return el("button", {
    type: "button", class: "strip", "aria-current": plan.callsign === selected,
    "data-callsign": plan.callsign, onclick: () => { selected = plan.callsign; render(); },
  },
    el("b", {}, plan.callsign), el("span", { class: `end mark ${worst ?? ""}` }, worst && worst !== "ok" ? `${ICON[worst]} ${MARK[worst]}` : worst ? "✓ OK" : ""),
    el("span", { class: "sub" }, sub), el("span", { class: "sub end" }, right));
}

function renderList() {
  const shown = groups().filter((g) => g.flights.length);
  const nodes: HTMLElement[] = [el("div", { class: "listhead" },
    el("h2", {}, practice ? "Practice flights" : "Live flights"),
    el("button", { type: "button", onclick: () => $<HTMLDialogElement>("manual").showModal() }, "Check a plan"))];
  for (const g of shown) nodes.push(el("div", { class: "group" }, `${g.name} (${g.flights.length})`), ...g.flights.map(strip));
  if (!shown.length) nodes.push(el("div", { class: "empty" }, snapshot || practice ? `No ${airport.icao} traffic for ${saved.position} right now.` : feedError ? "Could not load VATSIM traffic. Retrying." : "Loading VATSIM traffic…"));
  nodes.push(el("div", { class: "empty" }, el("button", { type: "button", onclick: () => { practice = !practice; selected = undefined; render(); } }, practice ? "Back to live traffic" : "Load practice flights")));
  $("list").replaceChildren(...nodes);
}

function fact(name: string, value: Node | string, note?: string): HTMLElement {
  return el("div", {}, el("dt", {}, name), el("dd", {}, value, note ? el("small", {}, note) : undefined));
}

function input(label: string, value: string, placeholder: string, change: (v: string) => void): HTMLElement {
  const node = el("input", { "aria-label": label, value, placeholder, maxlength: 8 }) as HTMLInputElement;
  node.addEventListener("change", () => { change(node.value.trim().toUpperCase()); save(); node.blur(); render(); });
  return node;
}

function clearanceText(f: Flight, review: PlanReview, squawk?: string): string {
  const via = review.sid ? `${review.sid.name} departure` : "[SID]";
  return `${f.plan.callsign}, cleared to ${f.plan.arrival || "[destination]"} via ${via}, runway ${saved.runway}, ` +
    `climb initially ${saved.initialClimb || "[set initial climb]"}, squawk ${squawk ?? "[none free]"}.`;
}

function departureDetail(f: Flight): (Node | undefined)[] {
  const { plan } = f;
  const review = reviewPlan(airport, plan, saved.runway);
  const squawk = squawkFor(f);
  const stand = standOf(f);
  const hold = airport.holdingPoints[saved.runway]!;
  const turboprop = isTurboprop(plan.aircraft);
  const text = clearanceText(f, review, squawk.code);
  const copy = el("button", { type: "button" }, "Copy clearance");
  copy.addEventListener("click", () => {
    navigator.clipboard.writeText(text).then(() => { copy.textContent = "Copied"; }, () => { copy.textContent = "Copy failed"; });
  });
  const wrongCode = f.assignedSquawk && f.squawk && f.squawk !== f.assignedSquawk && stageOf(f) !== "Waiting";
  const setStage = (s: Stage) => {
    const m = memo(plan.callsign);
    if (s !== "Waiting" && !m.squawk && squawk.code) m.squawk = squawk.code;
    m.stage = s; save(); render();
  };
  return [
    ...review.checks.map((c) => el("div", { class: `check ${c.severity}` },
      el("span", { class: "icon", "aria-label": MARK[c.severity] }, ICON[c.severity]), el("div", {}, el("strong", {}, c.title), el("p", {}, c.detail)))),
    wrongCode ? el("div", { class: "check warning" }, el("span", { class: "icon" }, "!"), el("div", {}, el("strong", {}, `Squawking ${f.squawk}`), el("p", {}, `Assigned ${f.assignedSquawk}.`))) : undefined,
    el("dl", { class: "facts" },
      fact("SID", review.sid?.name ?? "None", review.sid?.type === "VOR" ? "Conventional" : undefined),
      fact("Squawk", squawk.code ?? "None free", squawk.source),
      fact("Initial climb", input("Initial climb", saved.initialClimb, "Not set", (v) => { saved.initialClimb = v; }), "Used for every clearance"),
      fact("Stand", input("Stand", stand ?? "", "?", (v) => { memo(plan.callsign).stand = v || undefined; }), saved.memos[plan.callsign]?.stand ? "Set by you" : stand ? "Estimated from position" : "Not detected"),
      fact("Holding point", turboprop ? hold.turboprop : hold.jet, turboprop ? `Turboprop. North Apron: ${hold.northApron}` : "Jet, AIP preference")),
    el("h3", {}, "Clearance"),
    ...(review.worst === "error"
      ? [el("p", { class: "note" }, "Fix the plan first. The clearance text appears once the red items are resolved.")]
      : [el("div", { class: "clearance" }, text), el("div", { class: "actions" }, copy)]),
    el("h3", {}, "Progress"),
    el("div", { class: "steps" }, ...STAGES.slice(0, 4).map((s) => el("button", { type: "button", "aria-pressed": stageOf(f) === s, onclick: () => setStage(s) }, s))),
    ...(airport.notes[saved.runway] ?? []).map((n) => el("p", { class: "note" }, n)),
  ];
}

function arrivalDetail(f: Flight): (Node | undefined)[] {
  const type = f.plan.aircraft;
  const eta = etaMinutes(f);
  const star = starFor(f);
  const exit = airport.exits[saved.runway]!;
  const occupied = flights().filter((o) => o !== f && onGround(o)).map(standOf).filter((s): s is string => !!s);
  const free = freeStands(airport, type, occupied);
  return [
    el("dl", { class: "facts" },
      fact("STAR", star?.name ?? "Not matched"),
      fact("Distance", onGround(f) ? "Landed" : `${Math.round(distance(f))} NM`, eta !== undefined ? `About ${eta} min, direct` : undefined),
      fact("Altitude", `${(f.position?.altitude ?? 0).toLocaleString("en")} ft`),
      fact("Speed", `${f.position?.groundspeed ?? 0} kt`, "Ground speed"),
      fact("Vacate via", isTurboprop(type) ? exit.turboprop : exit.jet, "AIP preference"),
      fact("Stand", input("Stand", standOf(f) ?? "", "Assign", (v) => { memo(f.plan.callsign).stand = v || undefined; }))),
    el("h3", {}, `Free stands that fit ${type || "this aircraft"}`),
    el("p", { class: "route" }, free.map((s) => s.id).join("  ") || "None"),
    el("p", { class: "note" }, "Based on aircraft seen on VATSIM and AIP stand sizes. Terminal and airline use is not included."),
  ];
}

function starFor(f: Flight) {
  const tokens = f.plan.route.toUpperCase().split(/\s+/).map((t) => t.split("/")[0]!.replace(/\d[A-Z]$/, ""));
  for (const token of tokens.reverse()) {
    const star = airport.stars.find((s) => s.fix === token && s.runway === saved.runway);
    if (star) return star;
  }
  return undefined;
}

function renderDetail() {
  const f = flights().find((x) => x.plan.callsign === selected);
  const host = $("detail");
  if (!f) { host.replaceChildren(el("p", { class: "empty" }, "Select a flight to see its checks.")); return; }
  const { plan } = f;
  const published = publishedFlights().find((x) => x.plan.callsign === selected)!.plan;
  const amended = published.route !== plan.route || published.level !== plan.level;
  const body = isDeparture(f) ? departureDetail(f) : arrivalDetail(f);
  host.replaceChildren(
    el("div", { class: "title" }, el("b", {}, plan.callsign), el("span", {}, `${plan.aircraft} ${plan.departure} to ${plan.arrival}`)),
    ...body.filter((n): n is Node => !!n),
    el("h3", {}, amended ? "Amended route" : "Filed route"), el("p", { class: "route" }, `${plan.level} ${plan.route || "(none)"}`),
    el("div", { class: "actions" },
      el("button", { type: "button", onclick: () => openAmend(plan) }, "Amend plan"),
      amended && el("button", { type: "button", onclick: () => { delete memo(plan.callsign).amendment; save(); render(); } }, "Use filed plan")),
    ...(amended ? [el("h3", {}, "Published on VATSIM"), el("p", { class: "route note" }, `${published.level} ${published.route || "(none)"}`)] : []));
}

let amending = "";
function openAmend(plan: FlightPlan) {
  amending = plan.callsign;
  const dialog = $<HTMLDialogElement>("amend");
  dialog.querySelector("input")!.value = plan.level;
  dialog.querySelector("textarea")!.value = plan.route;
  dialog.showModal();
}

function renderHeader() {
  pressGroup($("positions"), POSITIONS, saved.position, (p) => {
    saved.position = p as Position; view = p === "DEL" || p === "APP" ? "Procedures" : "Airfield";
  });
  pressGroup($("runways"), airport.runways.map((r) => r.id), saved.runway, (r) => { saved.runway = r; });
  pressGroup($("views"), ["Airfield", "Procedures"], view, (v) => { view = v as typeof view; });

  const wind = parseWind(metar);
  const active = airport.runways.find((r) => r.id === saved.runway)!;
  const weather = $("weather");
  weather.replaceChildren(metar.replace(/^VRMM\s+/, "") || "No METAR");
  if (wind) {
    const { head } = windComponents(wind, active.trueHeading);
    if (head < 0) weather.append(el("span", { class: "hint" }, `Tailwind ${-head} kt on runway ${active.id}`));
  }
  const atis = snapshot?.stations.find((s) => s.atisCode)?.atisCode;
  const online = snapshot?.stations.filter((s) => !s.callsign.endsWith("_ATIS")).map((s) => s.callsign.replace(`${airport.icao}_`, "")) ?? [];
  const age = snapshot ? Math.round((Date.now() - snapshot.updated.getTime()) / 1000) : undefined;
  const stale = feedError || (age !== undefined && age > 120);
  const feed = $("feed");
  feed.className = stale ? "bad" : "";
  feed.textContent = [
    online.length ? `Online: ${online.join(", ")}` : "", atis ? `ATIS ${atis}` : "",
    stale ? (age !== undefined ? `Traffic is ${Math.round(age / 60)} min old` : "Traffic offline") : "",
  ].filter(Boolean).join("   ");
}

function renderMap() {
  const f = flights().find((x) => x.plan.callsign === selected);
  const svg = $<SVGSVGElement>("svg");
  const located = flights().filter((x) => x.position);
  if (view === "Airfield") {
    const busy = located.filter(onGround).map(standOf).filter((s): s is string => !!s);
    const free = f && !isDeparture(f) ? freeStands(airport, f.plan.aircraft, busy.filter((s) => s !== standOf(f))).map((s) => s.id) : [];
    drawAirfield(svg, airport, located.filter(onGround), saved.runway, busy, free, selected);
  } else {
    const arrivals = f ? !isDeparture(f) : saved.position === "APP";
    const chosen = f ? (arrivals ? starFor(f) : reviewPlan(airport, f.plan, saved.runway).sid) : undefined;
    drawProcedures(svg, airport, (arrivals ? airport.stars : airport.sids).filter((p) => p.runway === saved.runway), located.filter((x) => !onGround(x)), chosen, selected);
  }
}

function render() {
  const typing = document.activeElement instanceof HTMLInputElement && $("detail").contains(document.activeElement);
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.callsign;
  renderHeader();
  renderList();
  if (!typing) renderDetail(); // never wipe a half-typed value when the feed refreshes
  renderMap();
  if (focused) document.querySelector<HTMLElement>(`[data-callsign="${CSS.escape(focused)}"]`)?.focus();
}

async function refreshTraffic() {
  try { snapshot = await fetchSnapshot(airport.icao, [`${airport.icao}_`, "VRMF_"]); feedError = false; } catch { feedError = true; }
  render();
}
async function refreshMetar() {
  try { metar = await fetchMetar(airport.icao); render(); } catch { /* keep the last METAR; its time is shown in the text */ }
}

$<HTMLFormElement>("manual").addEventListener("submit", (event) => {
  const form = event.target as HTMLFormElement;
  const fields = new FormData(form);
  const text = (name: string) => String(fields.get(name) ?? "").trim().toUpperCase();
  const flight: Flight = {
    plan: {
      callsign: text("callsign"), rules: "I", aircraft: text("aircraft"), equipment: "", departure: airport.icao,
      arrival: text("arrival"), level: text("level"), route: text("route"), remarks: fields.get("rnav") ? "PBN/D1" : "",
    },
  };
  manual = [flight, ...manual.filter((m) => m.plan.callsign !== flight.plan.callsign)];
  selected = flight.plan.callsign;
  if (saved.position === "TWR" || saved.position === "APP") saved.position = "DEL";
  form.reset();
  render();
});
$("manualCancel").addEventListener("click", () => $<HTMLDialogElement>("manual").close());

$("amend").addEventListener("submit", (event) => {
  const fields = new FormData(event.target as HTMLFormElement);
  const text = (name: string) => String(fields.get(name) ?? "").trim().replace(/\s+/g, " ").toUpperCase();
  const published = publishedFlights().find((f) => f.plan.callsign === amending)?.plan;
  if (published) memo(amending).amendment = { from: planVersion(published), route: text("route"), level: text("level") };
  save();
  render();
});
$("amendCancel").addEventListener("click", () => $<HTMLDialogElement>("amend").close());

const tick = () => { $("clock").textContent = `${new Date().toISOString().slice(11, 16)}Z`; };
tick();
render();
void refreshTraffic();
void refreshMetar();
setInterval(tick, 1000);
setInterval(refreshTraffic, 20_000);
setInterval(refreshMetar, 300_000);
new ResizeObserver(() => renderMap()).observe($("map"));

/** The selected flight: checks, clearance, stand, taxi and handoff. */
import { airportInfo, cityName, nextStation, spokenCallsign } from "./clearance";
import { openAmend } from "./dialogs";
import { $, button, clock, el } from "./dom";
import { trueBearing } from "./geo";
import { taxiRoute } from "./ground";
import { ICON, MARK } from "./list";
import { render } from "./refresh";
import { freeStands, planVersion } from "./rules";
import { distanceToRun, minutesToRun, profileDeviation, wakeOf } from "./sequence";
import { memo, peek, save, saved } from "./state";
import { airport, at, departureWait, flights, holdFor, home, isDeparture, isManual, kind, layout, live, occupiedStand, onGround, publishedFlights, review, setStage, squawkFor, stageOf, standName, standOf, starFor } from "./traffic";
import { STAGES, type Check, type Flight, type PlanReview, type Stage } from "./types";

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
  const station = nextStation(live.practice ? [] : live.snapshot?.stations ?? [], airport.icao, "VRMF_", saved.position, isDeparture(f));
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
      fact("Hand off to", handoff(f), saved.position === "GND" && handoff(f).includes("_TWR ") ? (saved.taxiBy === "TWR" ? "For taxi, after pushback" : `Approaching ${hold}`) : undefined)),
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

export function renderDetail() {
  const f = flights().find((x) => x.plan.callsign === live.selected);
  const host = $("detail");
  if (!f) { host.replaceChildren(el("p", { class: "empty" }, live.selected ? `${live.selected} is no longer connected.` : "Select a flight to see its checks.")); return; }
  const { plan } = f;
  const published = publishedFlights().find((x) => x.plan.callsign === live.selected)!.plan;
  const amended = planVersion(published) !== planVersion(plan);
  const spoken = spokenCallsign(plan.callsign);
  const body = isDeparture(f) ? departureDetail(f) : arrivalDetail(f);
  host.replaceChildren(
    el("div", { class: "title" }, el("b", {}, plan.callsign), el("span", {}, `${spoken !== plan.callsign ? `“${spoken}”  ` : ""}${plan.aircraft}/${wakeOf(f)}, ${cityName(plan.departure)} to ${cityName(plan.arrival)}`)),
    ...body.filter((n): n is Node => !!n),
    el("h3", {}, "Note"), input("Note", peek(plan.callsign).note ?? "", "Shown on the strip", (v) => { memo(plan.callsign).note = v || undefined; }, 80),
    el("h3", {}, amended ? "Amended route" : "Filed route"), el("p", { class: "route" }, `${plan.level} ${plan.route || "(none)"}`),
    el("div", { class: "actions" }, button("Amend plan", () => openAmend(plan)), amended && button("Use filed plan", () => { delete memo(plan.callsign).amendment; save(); render(); }), isManual(f) && button("Remove", () => { live.manual = live.manual.filter((x) => x.plan.callsign !== plan.callsign); live.selected = undefined; render(); })),
    ...(amended ? [el("h3", {}, "Published on VATSIM"), el("p", { class: "route note" }, `${published.level} ${published.route || "(none)"}`)] : []));
}

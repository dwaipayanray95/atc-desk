/** Live state and everything worked out from it. No page code in here. */
import data from "../data/vrmm.json";
import layoutData from "../data/vrmm-layout.json";
import { eventsBetween, type Alert } from "./alerts";
import type { Snapshot } from "./feed";
import { distanceNm, exitTrack, vorPosition } from "./geo";
import { render } from "./refresh";
import { applyAmendment, isDomestic, isTurboprop, nearestStand, reviewPlan, suggestSquawk } from "./rules";
import { checkAirways, type Sector } from "./sector";
import { departureSpacing, distanceToRun, minutesToRun, wakeOf } from "./sequence";
import { loadSector, memo, peek, save, saved, touch } from "./state";
import type { Airport, Flight, LatLon, Layout, PlanReview, Procedure, Severity, Stage } from "./types";

export const airport = data as Airport;
export const layout = layoutData as Layout;
export const home = vorPosition(airport);

export const live: {
  snapshot?: Snapshot;
  feedError: boolean;
  metar: string;
  practice?: Flight[];
  manual: Flight[];
  sector?: Sector;
  selected?: string;
  events: (Alert & { at: number })[];
} = { feedError: false, metar: "", manual: [], sector: loadSector(), events: [] };

export function select(callsign: string) { live.selected = callsign; render(); }

export const publishedFlights = (): Flight[] => [...live.manual, ...(live.practice ?? live.snapshot?.flights ?? [])];
export const flights = (): Flight[] => publishedFlights().map((f) => ({ ...f, plan: applyAmendment(f.plan, peek(f.plan.callsign).amendment) }));
export const isManual = (f: Flight) => live.manual.some((m) => m.plan.callsign === f.plan.callsign);
export const at = (f: Flight): LatLon => [f.position!.lat, f.position!.lon];
export const distance = (f: Flight) => (f.position ? distanceNm(home, at(f)) : Infinity);
export const onGround = (f: Flight) => !!f.position && distance(f) < 3 && f.position.groundspeed < 50 && f.position.altitude < 300;
export const isDeparture = (f: Flight) => f.plan.departure === airport.icao;
export const standOf = (f: Flight) => {
  const own = peek(f.plan.callsign).stand;
  return (own && airport.stands.find((s) => s.id === own)) || (onGround(f) ? nearestStand(airport, f) : undefined);
};
/** The stand a flight is taking up now. A departure frees its stand once it taxies. */
export const occupiedStand = (f: Flight) => (isDeparture(f) && !["Waiting", "Cleared", "Pushback"].includes(stageOf(f)) ? undefined : standName(f));
export const standName = (f: Flight) => peek(f.plan.callsign).stand || standOf(f)?.id;
export const stageOf = (f: Flight): Stage => (isDeparture(f) && f.position && !onGround(f) ? "Departed" : peek(f.plan.callsign).stage ?? "Waiting");
export const stageSince = (f: Flight) => peek(f.plan.callsign).since?.[stageOf(f)];

export function review(f: Flight): PlanReview {
  const result = reviewPlan(airport, f.plan, saved.runway);
  if (!live.sector || f.plan.rules.startsWith("V")) return result;
  const checks = [...result.checks, ...checkAirways(f.plan.route, live.sector)];
  const rank: Record<Severity, number> = { error: 0, warning: 1, ok: 2 };
  checks.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return { ...result, checks, worst: checks[0]?.severity ?? "ok" };
}

export function starFor(f: Flight): Procedure | undefined {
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

export interface Arrival { flight: Flight; miles: number; minutes: number }
export function arrivals(): Arrival[] {
  return flights()
    .filter((f) => !isDeparture(f) && f.position && !onGround(f) && f.position.groundspeed >= 50)
    .map((flight) => {
      const miles = distanceToRun(airport, at(flight), saved.runway, starFor(flight));
      return { flight, miles, minutes: minutesToRun(miles, flight.position!.groundspeed) };
    })
    .sort((a, b) => a.minutes - b.minutes);
}

export function squawkFor(f: Flight): { code?: string; source: string } {
  if (f.assignedSquawk) return { code: f.assignedSquawk, source: "Assigned on VATSIM" };
  const own = peek(f.plan.callsign).squawk;
  if (own) return { code: own, source: "Set here" };
  const used = new Set(live.snapshot?.usedSquawks);
  for (const m of Object.values(saved.memos)) if (m.squawk) used.add(m.squawk);
  return { code: suggestSquawk(airport.squawks[isDomestic(f.plan) ? "domestic" : "intlDeparture"], used), source: "Suggested" };
}

export const kind = (f: Flight) => (isTurboprop(f.plan.aircraft) ? "turboprop" as const : "jet" as const);
export const holdFor = (f: Flight) => {
  const own = peek(f.plan.callsign).hold;
  return own && airport.tora[saved.runway]![own] ? own : airport.defaultHold[saved.runway]![kind(f)];
};

export function trackOf(f: Flight): number | undefined {
  const fix = review(f).sid?.fix;
  return fix ? exitTrack(airport, fix) : undefined;
}

export function recordDeparture(f: Flight, time: number) {
  const { callsign } = f.plan;
  if (saved.departures.some((d) => d.callsign === callsign && time - d.at < 30 * 60_000)) return;
  saved.departures.push({ callsign, at: time, wake: wakeOf(f), track: trackOf(f) });
}

export function setStage(f: Flight, stage: Stage) {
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
export function departureWait(f: Flight): { ms: number; text: string } | undefined {
  const last = saved.departures.filter((d) => d.callsign !== f.plan.callsign).sort((a, b) => b.at - a.at)[0];
  if (!last) return undefined;
  const spacing = departureSpacing(last, wakeOf(f), trackOf(f), saved.routeMinutes);
  return { ms: last.at + spacing.minutes * 60_000 - Date.now(), text: `${spacing.minutes} min behind ${last.callsign}: ${spacing.reason}` };
}

export const situation = () => ({ airport, layout, runway: saved.runway, flights: flights(), memos: saved.memos, stage: stageOf, onGround, standOf });

export function onTraffic(before: Flight[]) {
  const now = Date.now();
  const current = flights();
  touch(current.map((f) => f.plan.callsign), now);
  for (const f of current) {
    const m = memo(f.plan.callsign);
    if (isDeparture(f) && onGround(f)) (m.since ??= {}).Waiting ??= now;
    const was = before.find((b) => b.plan.callsign === f.plan.callsign);
    if (was && isDeparture(f) && onGround(was) && f.position && !onGround(f)) { recordDeparture(f, now); m.stage = "Departed"; }
  }
  if (before.length) live.events.push(...eventsBetween(before, publishedFlights(), airport, stageOf).map((e) => ({ ...e, at: now })));
  const waiting = new Set(current.filter((f) => stageOf(f) === "Waiting").map((f) => f.plan.callsign));
  live.events = live.events.filter((e) => now - e.at < 15 * 60_000 && (!e.key.startsWith("new:") || waiting.has(e.callsign!)));
  save();
}

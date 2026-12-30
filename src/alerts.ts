import { distanceNm, vorPosition } from "./geo";
import { distanceBehindStand, isOnRunway, pushbacksConflict } from "./ground";
import { planVersion, standsOverlap } from "./rules";
import type { Airport, Flight, Layout, Memo, Severity, Stage, Stand } from "./types";

export interface Alert {
  /** Stable while the same situation lasts, so a dismissed alert stays dismissed. */
  key: string;
  severity: Exclude<Severity, "ok">;
  callsign?: string;
  text: string;
}

export interface Situation {
  airport: Airport;
  layout: Layout;
  runway: string;
  flights: Flight[];
  memos: Record<string, Memo>;
  stage: (f: Flight) => Stage;
  onGround: (f: Flight) => boolean;
  standOf: (f: Flight) => Stand | undefined;
}

const EMERGENCY: Record<string, string> = { "7500": "unlawful interference", "7600": "radio failure", "7700": "emergency" };

/** Things that are wrong right now. They clear by themselves once fixed. */
export function currentAlerts(s: Situation): Alert[] {
  const alerts: Alert[] = [];
  const add = (severity: Alert["severity"], key: string, text: string, callsign?: string) => alerts.push({ severity, key: `${key}:${callsign ?? ""}`, text, callsign });
  const home = vorPosition(s.airport);
  const away = (f: Flight) => (f.position ? distanceNm(home, [f.position.lat, f.position.lon]) : Infinity);
  const ours = s.flights.filter((f) => f.position && f.plan.departure === s.airport.icao && s.onGround(f));

  for (const f of s.flights) {
    const { callsign } = f.plan;
    if (f.squawk && EMERGENCY[f.squawk] && away(f) < 200) add("error", `sq${f.squawk}`, `Squawking ${f.squawk}, ${EMERGENCY[f.squawk]}`, callsign);
  }

  // Codes shared by everyone, so not worth a warning.
  const common = new Set(["0000", "1000", "1200", "2000", "2200", "7000", ...Object.keys(EMERGENCY)]);
  const local = s.flights.filter((f) => f.squawk && !common.has(f.squawk) && away(f) < 150);
  local.forEach((f, i) => {
    const twin = local.slice(i + 1).find((o) => o.squawk === f.squawk);
    if (twin) add("warning", `same${twin.plan.callsign}`, `Same squawk ${f.squawk} as ${twin.plan.callsign}`, f.plan.callsign);
  });

  for (const f of ours) {
    const { callsign } = f.plan;
    const m = s.memos[callsign] ?? {};
    const stage = s.stage(f);
    const expected = f.assignedSquawk ?? m.squawk;
    if (["Taxi", "Holding", "Lined up"].includes(stage) && expected && f.squawk && f.squawk !== expected) {
      add("warning", `code${expected}`, `Squawking ${f.squawk}, assigned ${expected}`, callsign);
    }
    if (stage !== "Waiting" && m.clearedRunway && m.clearedRunway !== s.runway) {
      add("error", `rwy${s.runway}`, `Cleared for runway ${m.clearedRunway}. Needs a new clearance for ${s.runway}`, callsign);
    }
    if ((stage === "Waiting" || stage === "Cleared") && f.position!.groundspeed > 3) {
      add("warning", `moving${stage}`, `Moving but marked ${stage}`, callsign);
    }
  }

  const pushing = ours.filter((f) => s.stage(f) === "Pushback" && s.standOf(f));
  pushing.forEach((a, i) => {
    const stand = s.standOf(a)!;
    for (const b of pushing.slice(i + 1)) {
      const other = s.standOf(b)!;
      if (pushbacksConflict({ stand, type: a.plan.aircraft }, { stand: other, type: b.plan.aircraft })) {
        add("error", `push${b.plan.callsign}`, `Pushback may block ${b.plan.callsign} (stands ${stand.id} and ${other.id})`, a.plan.callsign);
      }
    }
    for (const b of s.flights) {
      if (b === a || !b.position || !s.onGround(b) || b.position.groundspeed < 3 || pushing.includes(b)) continue;
      if (distanceBehindStand(s.layout, stand, [b.position.lat, b.position.lon]) < 110) {
        add("error", `behind${b.plan.callsign}`, `${b.plan.callsign} is moving behind stand ${stand.id}`, a.plan.callsign);
      }
    }
  });

  const leftStand = (f: Flight) => f.plan.departure === s.airport.icao && !["Waiting", "Cleared", "Pushback"].includes(s.stage(f));
  const parked = s.flights.filter((f) => s.onGround(f) && !leftStand(f) && f.position!.groundspeed < 3 && s.standOf(f));
  for (const f of s.flights) {
    const wanted = s.memos[f.plan.callsign]?.stand;
    if (!wanted || f.plan.arrival !== s.airport.icao || parked.includes(f)) continue;
    const blocker = parked.find((p) => standsOverlap(s.standOf(p)!.id, wanted));
    if (blocker) add("warning", `stand${wanted}`, `Stand ${wanted} is blocked by ${blocker.plan.callsign}`, f.plan.callsign);
  }

  const occupying = s.flights.filter((f) => isOnRunway(s.layout, f));
  for (const f of s.flights) {
    if (f.plan.arrival !== s.airport.icao || !f.position || f.position.altitude > 2500 || s.onGround(f) || away(f) > 5) continue;
    const other = occupying.find((o) => o !== f);
    if (other) add("error", `occupied${other.plan.callsign}`, `On short final with ${other.plan.callsign} on the runway`, f.plan.callsign);
  }
  return alerts;
}

/** Things that just happened between two traffic updates. */
export function eventsBetween(before: Flight[], after: Flight[], airport: Airport, stage: (f: Flight) => Stage): Alert[] {
  const old = new Map(before.map((f) => [f.plan.callsign, f]));
  const events: Alert[] = [];
  const event = (kind: string, text: string, f: Flight) =>
    events.push({ severity: "warning", key: `${kind}:${f.plan.callsign}:${planVersion(f.plan)}`, text, callsign: f.plan.callsign });
  for (const f of after) {
    const was = old.get(f.plan.callsign);
    const departure = f.plan.departure === airport.icao;
    if (departure && f.position && !was?.position) event("new", "New departure connected", f);
    else if (was && planVersion(was.plan) !== planVersion(f.plan)) event("changed", "Flight plan changed. Check it again", f);
  }
  const now = new Set(after.filter((f) => f.position).map((f) => f.plan.callsign));
  for (const f of before) {
    if (f.position && !now.has(f.plan.callsign) && f.plan.departure === airport.icao && !["Waiting", "Departed"].includes(stage(f))) event("left", "Disconnected after clearance", f);
  }
  return events;
}

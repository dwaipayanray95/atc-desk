import { distanceNm, exitTrack } from "./geo";
import type { Airport, Amendment, Check, Flight, FlightPlan, PlanReview, Procedure, RunwayId, Severity, Stand, StandSize, LatLon } from "./types";

const PROCEDURE = /^([A-Z]{3,5})(\d[A-Z])$/;
export const AIRWAY = /^[A-Z]{1,2}\d{1,4}[A-Z]?$/;

export interface ParsedRoute {
  sid?: { name: string; fix: string };
  /** First fix after any SID. Absent when an airway follows the SID directly. */
  firstFix?: string;
}

export function parseRoute(route: string, departure = ""): ParsedRoute {
  const tokens = route.toUpperCase().split(/\s+/)
    .map((t) => t.split("/")[0]!)
    .filter((t) => t && t !== "DCT" && t !== "SID" && t !== departure && !/^[NKM]\d{3,4}F\d{3}$/.test(t));
  const parsed: ParsedRoute = {};
  const procedure = PROCEDURE.exec(tokens[0] ?? "");
  if (procedure && !AIRWAY.test(tokens[0]!)) {
    parsed.sid = { fix: procedure[1]!, name: `${procedure[1]} ${procedure[2]}` };
    tokens.shift();
  }
  // "MLE" is the field itself, so the exit fix is whatever follows it.
  if (tokens[0] === "MLE") tokens.shift();
  // "MLE L894 ELBET": step over the airway to the fix it leads to.
  if (!parsed.sid && tokens[0] && AIRWAY.test(tokens[0])) tokens.shift();
  if (tokens[0] && !AIRWAY.test(tokens[0])) parsed.firstFix = tokens[0];
  return parsed;
}

/** Cruise level in hundreds of feet, from "35000", "FL350", "F350" or "350". */
export function parseLevel(level: string): number | undefined {
  const digits = /^(?:FL|F|A)?(\d{2,5})$/i.exec(level.trim())?.[1];
  if (!digits) return undefined;
  const value = Number(digits);
  return value >= 1000 ? value / 100 : value;
}

export function parityForTrack(track: number): "odd" | "even" {
  return track < 180 ? "odd" : "even";
}

/** ICAO semicircular IFR levels with RVSM: 1000 ft steps to FL410, 2000 ft steps above. */
export function isLevelValid(level: number, parity: "odd" | "even"): boolean {
  if (level % 10 !== 0) return false;
  if (level <= 410) return ((level / 10) % 2 === 1) === (parity === "odd");
  return (level - (parity === "odd" ? 450 : 430)) % 40 === 0;
}

function nearestValidLevels(level: number, parity: "odd" | "even"): string {
  const from = Math.round(level / 10) * 10;
  const below = [10, 20, 30, 40].map((d) => from - d).find((l) => l > 0 && isLevelValid(l, parity));
  const above = [10, 20, 30, 40].map((d) => from + d).find((l) => isLevelValid(l, parity));
  return [below, above].filter((l) => l !== undefined).map((l) => `FL${String(l).padStart(3, "0")}`).join(" or ");
}

/** AIP requires RNAV 1 using GNSS: PBN/D1 (all sensors) or D2 (GNSS). */
export function isRnav1Capable(plan: FlightPlan): boolean {
  const codes = /PBN\/([A-Z0-9]+)/.exec(plan.remarks.toUpperCase())?.[1] ?? "";
  return /D[12]/.test(codes);
}

function equipmentCodes(plan: FlightPlan): string | undefined {
  return /-([A-Z0-9]+)(?:\/|$)/.exec(plan.equipment.toUpperCase())?.[1];
}

export const isDomestic = (plan: FlightPlan) => plan.departure.startsWith("VR") && plan.arrival.startsWith("VR");

export function sidsFor(airport: Airport, fix: string, runway: RunwayId): Procedure[] {
  return airport.sids
    .filter((s) => s.fix === fix && s.runway === runway)
    .sort((a, b) => Number(b.type === "RNAV") - Number(a.type === "RNAV"));
}

export function reviewPlan(airport: Airport, plan: FlightPlan, runway: RunwayId): PlanReview {
  const checks: Check[] = [];
  const add = (severity: Severity, title: string, detail: string) => checks.push({ severity, title, detail });

  if (plan.rules.toUpperCase().startsWith("V")) {
    add("ok", "VFR flight", "SID and IFR level checks do not apply.");
    return { checks, worst: "ok" };
  }

  if (!plan.arrival) add("error", "No destination", "The plan has no arrival airport.");
  if (!plan.route.trim()) {
    add("error", "No route", "Ask the pilot to file a route.");
  }

  const route = parseRoute(plan.route, plan.departure);
  const exits = new Set(airport.sids.map((s) => s.fix));
  let sid: Procedure | undefined;
  let exitFix: string | undefined;

  if (plan.route.trim()) {
    const continuesElsewhere = route.sid && route.firstFix && route.firstFix !== route.sid.fix;
    if (route.sid && !exits.has(route.sid.fix)) {
      add("error", `${route.sid.name} is not a ${airport.icao} SID`, "It is not in the current AIP. The pilot may have an old nav database.");
    }
    if (continuesElsewhere && exits.has(route.sid!.fix)) {
      const alternative = sidsFor(airport, route.firstFix!, runway)[0];
      add("error", "Route does not join the SID",
        `${route.sid!.name} ends at ${route.sid!.fix}, but the route continues from ${route.firstFix}.` +
        (alternative ? ` Amend the route, or use ${alternative.name}.` : " Amend the route."));
    }

    exitFix = [route.sid?.fix, route.firstFix].find((f) => f !== undefined && exits.has(f));
    if (!exitFix && !route.sid) {
      add("error", "No SID matches this route",
        route.firstFix ? `${route.firstFix} is not a ${airport.icao} exit fix.` : "The route does not start with an exit fix.");
    }
    if (exitFix) {
      const options = sidsFor(airport, exitFix, runway);
      const rnav1 = isRnav1Capable(plan);
      const filed = airport.sids.find((s) => s.name === route.sid?.name);
      const suitable = options.find((s) => s.type === "VOR" || rnav1) ?? options[0];
      sid = filed?.runway === runway ? filed : suitable;

      if (!sid) {
        add("error", `No ${exitFix} SID from runway ${runway}`, "Choose another exit fix or give vectors.");
      } else if (route.sid && exitFix === route.sid.fix && !filed) {
        add("error", `${route.sid.name} is not published`, `Use ${sid.name}.`);
      } else if (filed && filed.runway !== runway) {
        add("warning", `${filed.name} is for runway ${filed.runway}`, `Runway ${runway} is active. Clear via ${sid.name}.`);
      } else if (!continuesElsewhere) {
        add("ok", `SID ${sid.name}`, filed ? "Filed SID matches the active runway." : `Route starts at ${exitFix}.`);
      }
      if (sid?.type === "RNAV" && !rnav1) {
        add("warning", "RNAV 1 not shown in plan", "No PBN/D1 or D2 filed. Confirm with the pilot; otherwise the AIP says to vector along the route.");
      }
    }
  }

  const track = exitFix ? exitTrack(airport, exitFix) : undefined;
  const parity = track === undefined ? undefined : parityForTrack(track);
  const level = parseLevel(plan.level);
  if (level === undefined) {
    add("error", "Cruise level missing or unreadable", `Filed: "${plan.level || "nothing"}".`);
  } else if (level % 10 !== 0) {
    add("error", `FL${level} is not a standard level`, "IFR levels are whole thousands of feet.");
  } else if (parity) {
    const heading = `${String(Math.round(track!) % 360).padStart(3, "0")}° to ${exitFix}`;
    const direction = parity === "odd" ? "eastbound" : "westbound";
    if (isLevelValid(level, parity)) add("ok", `FL${String(level).padStart(3, "0")} fits ${direction} track`, `${heading} (magnetic).`);
    else add("warning", `FL${String(level).padStart(3, "0")} is wrong for ${direction} track`, `${heading} (magnetic). Offer ${nearestValidLevels(level, parity)}.`);
  }

  const equipment = equipmentCodes(plan);
  if (level !== undefined && level >= 290 && level <= 410 && equipment && !equipment.includes("W")) {
    add("warning", "Not RVSM approved", "Equipment has no W. Confirm, or offer FL280 or below.");
  }

  const order: Record<Severity, number> = { error: 0, warning: 1, ok: 2 };
  checks.sort((a, b) => order[a.severity] - order[b.severity]);
  return { checks, worst: checks[0]?.severity ?? "ok", sid, parity };
}

/** Identifies the published version of a plan, so an amendment lapses once a new one is filed. */
export const planVersion = (plan: FlightPlan) => `${plan.departure} ${plan.arrival} ${plan.level} ${plan.route}`;

export function applyAmendment(plan: FlightPlan, amendment?: Amendment): FlightPlan {
  if (!amendment || amendment.from !== planVersion(plan)) return plan;
  return { ...plan, route: amendment.route, level: amendment.level };
}

/** Next code in the allocated range that no listed flight is using. */
export function suggestSquawk(range: string[], used: Set<string>): string | undefined {
  const last = parseInt(range[1]!, 8);
  for (let code = parseInt(range[0]!, 8) + 1; code <= last; code++) {
    const text = code.toString(8).padStart(4, "0");
    if (!used.has(text)) return text;
  }
  return undefined;
}

const TURBOPROP = /^(AT[4-7]\w|DH8\w|DHC\d|SF34|SB20|JS\d\d|E120|F50|F27|B190|BE\w\w|C208|PC12|C130|C30J|SW4|D328|D228|L410)$/;
const WIDE = /^(A3[03]\w|A34\w|A35\w|B74\w|B76\w|B77\w|B78\w|MD11|DC10|IL96|A124|C17|C5M?)$/;

export const isTurboprop = (type: string) => TURBOPROP.test(type);
export function standSizeFor(type: string): StandSize {
  if (/^A38\w$/.test(type)) return "A380";
  return WIDE.test(type) ? "wide" : "narrow";
}

const SIZE_ORDER: Record<StandSize, number> = { narrow: 0, wide: 1, A380: 2 };
export const standFits = (stand: Stand, type: string) => SIZE_ORDER[stand.size] >= SIZE_ORDER[standSizeFor(type)];

/** Best guess of the occupied stand. Sim scenery varies, so treat it as approximate. */
/** Rough aircraft length in metres, by size group. */
export const aircraftLength = (type: string) => (standSizeFor(type) !== "narrow" ? 70 : isTurboprop(type) ? 25 : 40);

/**
 * VATSIM reports the middle of the aircraft, but stands are published at the nose position, up to
 * 37 m ahead. So the nose is what gets compared.
 */
export function nearestStand(airport: Airport, flight: Flight): Stand | undefined {
  const { position, plan } = flight;
  if (!position || position.groundspeed > 2) return undefined;
  const maxNm = 0.03;
  const ahead = aircraftLength(plan.aircraft) / 2, heading = (position.heading * Math.PI) / 180;
  const nose: LatLon = [
    position.lat + (ahead * Math.cos(heading)) / 111_000,
    position.lon + (ahead * Math.sin(heading)) / 111_000, // close enough to the equator to ignore latitude
  ];
  return airport.stands
    .filter((s) => standSizeFor(plan.aircraft) === "narrow" ? s.size === "narrow" : standFits(s, plan.aircraft))
    .map((stand) => ({ stand, d: distanceNm([stand.lat, stand.lon], nose) }))
    .filter(({ d }) => d <= maxNm)
    .sort((a, b) => a.d - b.d)[0]?.stand;
}

/** Stand 5 shares its space with 5L and 5R, so occupying one blocks the overlapping ones. */
export function standsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  const base = (id: string) => id.replace(/[LR]$/, "");
  return base(a) === base(b) && (a === base(a) || b === base(b));
}

export function freeStands(airport: Airport, type: string, occupied: string[]): Stand[] {
  const wanted = standSizeFor(type);
  return airport.stands
    .filter((s) => standFits(s, type) && !occupied.some((o) => standsOverlap(o, s.id)))
    .sort((a, b) => Number(a.size !== wanted) - Number(b.size !== wanted));
}

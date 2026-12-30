import { distanceNm, offsetNm } from "./geo";
import type { Airport, Departure, Flight, LatLon, Procedure, RunwayId } from "./types";

export type Wake = "J" | "H" | "M" | "L";

export function wakeOf(flight: Flight): Wake {
  const { equipment, aircraft } = flight.plan;
  if (/^A38\w$/.test(aircraft)) return "J";
  return (/^\w+\/([JHML])\b/.exec(equipment.toUpperCase())?.[1] as Wake | undefined) ?? "M";
}

/** ICAO Doc 4444 time-based departure wake minima in minutes, same runway, full length. */
const DEPARTURE_WAKE: Record<string, number> = { JH: 2, JM: 3, JL: 3, HM: 2, HL: 2, ML: 2 };

/** ICAO Doc 4444 surveillance wake minima on approach, in NM. */
const ARRIVAL_WAKE: Record<string, number> = { JH: 6, JM: 7, JL: 8, HH: 4, HM: 5, HL: 6, ML: 5 };

export interface Spacing { minutes: number; reason: string }

/** Minimum time behind the previous departure: the larger of wake and route spacing. */
export function departureSpacing(previous: Departure, wake: Wake, track: number | undefined, sameRouteMinutes: number): Spacing {
  const wakeMinutes = DEPARTURE_WAKE[previous.wake + wake] ?? 0;
  const angle = track === undefined || previous.track === undefined ? 0 : Math.abs(((track - previous.track + 540) % 360) - 180);
  const route = angle >= 45 ? { minutes: 1, reason: "diverging routes" } : { minutes: sameRouteMinutes, reason: "similar route" };
  return wakeMinutes >= route.minutes ? { minutes: wakeMinutes, reason: `wake, ${previous.wake} then ${wake}` } : route;
}

export function arrivalSpacingNm(lead: Wake, follow: Wake, minimum: number): number {
  return Math.max(minimum, ARRIVAL_WAKE[lead + follow] ?? 0);
}

/** Track miles left to the threshold along the STAR, or direct when no STAR is known. */
export function distanceToRun(airport: Airport, position: LatLon, runway: RunwayId, star?: Procedure): number {
  const end = airport.runways.find((r) => r.id === runway)!;
  const threshold: LatLon = [end.lat, end.lon];
  const path = [...(star?.path ?? []).map((w) => airport.waypoints[w] as LatLon), threshold];
  if (path.length === 1) return distanceNm(position, threshold);
  let next = 0, best = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    const [sx, sy] = offsetNm(path[i]!, path[i + 1]!);
    const [px, py] = offsetNm(path[i]!, position);
    const raw = (px * sx + py * sy) / (sx * sx + sy * sy);
    const t = Math.min(1, Math.max(0, raw));
    const away = Math.hypot(px - t * sx, py - t * sy);
    if (away < best) { best = away; next = i === 0 && raw <= 0 ? 0 : i + 1; }
  }
  let total = distanceNm(position, path[next]!);
  for (let i = next; i < path.length - 1; i++) total += distanceNm(path[i]!, path[i + 1]!);
  return total;
}

/** Minutes to landing, assuming normal speed reductions at 40 and 10 track miles. */
export function minutesToRun(miles: number, groundspeed: number): number {
  const far = Math.max(0, miles - 40), middle = Math.max(0, Math.min(miles, 40) - 10), final = Math.min(miles, 10);
  return (far / Math.max(groundspeed, 200) + middle / Math.min(Math.max(groundspeed, 180), 230) + final / Math.min(Math.max(groundspeed, 110), 150)) * 60;
}

/** Feet above (+) or below (-) a 3 degree path to the threshold. */
export function profileDeviation(altitude: number, miles: number): number {
  return Math.round((altitude - miles * 318) / 100) * 100;
}

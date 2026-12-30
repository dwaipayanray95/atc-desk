import type { Airport, LatLon } from "./types";

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Flat-earth offset in NM (east, north). Accurate enough within a few hundred NM of the equator. */
export function offsetNm(from: LatLon, to: LatLon): [number, number] {
  return [(to[1] - from[1]) * 60 * Math.cos(rad((from[0] + to[0]) / 2)), (to[0] - from[0]) * 60];
}

export function distanceNm(from: LatLon, to: LatLon): number {
  return Math.hypot(...offsetNm(from, to));
}

export function trueBearing(from: LatLon, to: LatLon): number {
  const [east, north] = offsetNm(from, to);
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
}

export const vorPosition = (airport: Airport): LatLon => [airport.vor.lat, airport.vor.lon];

/** Magnetic track from the airport VOR to an exit fix, or undefined if the fix is unknown. */
export function exitTrack(airport: Airport, fix: string): number | undefined {
  const radial = airport.sids.find((s) => s.fix === fix && s.radial !== undefined)?.radial;
  if (radial !== undefined) return radial;
  const point = airport.waypoints[fix];
  if (!point) return undefined;
  return (trueBearing(vorPosition(airport), point as LatLon) - airport.magVar + 360) % 360;
}

export interface Wind { direction: number | null; speed: number; gust?: number }

export function parseWind(metar: string): Wind | undefined {
  const match = /\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT\b/.exec(metar);
  if (!match) return undefined;
  return {
    direction: match[1] === "VRB" ? null : Number(match[1]),
    speed: Number(match[2]),
    gust: match[3] ? Number(match[3]) : undefined,
  };
}

/** Positive headwind means into wind. METAR wind and runway headings are both true. */
export function windComponents(wind: Wind, runwayHeading: number): { head: number; cross: number } {
  if (wind.direction === null) return { head: 0, cross: wind.speed };
  const angle = rad(wind.direction - runwayHeading);
  return { head: Math.round(wind.speed * Math.cos(angle)), cross: Math.round(Math.abs(wind.speed * Math.sin(angle))) };
}

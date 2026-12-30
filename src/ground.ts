import { distanceNm, offsetNm } from "./geo";
import { isTurboprop, standSizeFor } from "./rules";
import type { Flight, LatLon, Layout, Stand } from "./types";

const M = 1852;
const metres = (a: LatLon, b: LatLon) => distanceNm(a, b) * M;
const point = (stand: Stand): LatLon => [stand.lat, stand.lon];

/** Position along (from the south end) and across the runway, in metres. */
export function runwayOffset(layout: Layout, position: LatLon): { along: number; across: number } {
  const south = layout.runway.south as LatLon;
  const [ax, ay] = offsetNm(south, layout.runway.north as LatLon);
  const [px, py] = offsetNm(south, position);
  const length = Math.hypot(ax, ay);
  return { along: ((px * ax + py * ay) / length) * M, across: ((px * ay - py * ax) / length) * M };
}

export function isOnRunway(layout: Layout, flight: Flight): boolean {
  if (!flight.position || flight.position.altitude > 150) return false;
  const { along, across } = runwayOffset(layout, [flight.position.lat, flight.position.lon]);
  return Math.abs(across) < layout.runway.widthM / 2 + 10 && along > -60 && along < layout.runway.lengthM + 60;
}

const lengthOf = (type: string) => (standSizeFor(type) !== "narrow" ? 72 : isTurboprop(type) ? 28 : 42);

/** True if pushing one aircraft back would put it across the taxilane behind the other. */
export function pushbacksConflict(a: { stand: Stand; type: string }, b: { stand: Stand; type: string }): boolean {
  if (a.stand.apron !== b.stand.apron) return false;
  return metres(point(a.stand), point(b.stand)) < (lengthOf(a.type) + lengthOf(b.type)) / 2 + 25;
}

/** Distance in metres from an aircraft to the taxilane directly behind a stand. */
export function distanceBehindStand(layout: Layout, stand: Stand, position: LatLon): number {
  const lane = laneFor(layout, stand);
  return lane ? metres(lane.point, position) : Infinity;
}

interface Lane { from: string; to: string; point: LatLon }
function laneFor(layout: Layout, stand: Stand): Lane | undefined {
  const lane = layout.taxiways.find((t) => t.name === (stand.apron === "East" ? "Lane F" : "A"));
  if (!lane) return undefined;
  const segments = lane.path.slice(1).map((to, i) => {
    const from = lane.path[i]!;
    const a = layout.nodes[from] as LatLon, b = layout.nodes[to] as LatLon;
    const t = Math.min(1, Math.max(0, (stand.lat - a[0]) / (b[0] - a[0] || 1e-9)));
    const at: LatLon = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    return { from, to, point: at, d: metres(at, point(stand)) };
  });
  return segments.sort((x, y) => x.d - y.d)[0];
}

export interface TaxiRoute { names: string[]; points: LatLon[] }

/**
 * Shortest path between a stand and a runway intersection such as "D6". It never uses the runway,
 * so East Apron stands (reached by E, across the runway) return undefined.
 */
export function taxiRoute(layout: Layout, stand: Stand, intersection: string): TaxiRoute | undefined {
  const lane = laneFor(layout, stand);
  const target = layout.taxiways.find((t) => t.name === intersection)?.path.at(-1);
  if (!lane || !target) return undefined;
  const at = (id: string) => (id === "@" ? lane.point : (layout.nodes[id] as LatLon));
  const edges = new Map<string, { to: string; name: string }[]>();
  const link = (a: string, b: string, name: string) => {
    for (const [x, y] of [[a, b], [b, a]] as const) edges.set(x, [...(edges.get(x) ?? []), { to: y, name }]);
  };
  for (const t of layout.taxiways) for (let i = 1; i < t.path.length; i++) link(t.path[i - 1]!, t.path[i]!, t.name);
  const laneName = stand.apron === "East" ? "Lane F" : "A";
  link("@", lane.from, laneName);
  link("@", lane.to, laneName);

  const cost = new Map([["@", 0]]);
  const via = new Map<string, { from: string; name: string }>();
  const open = new Set(["@"]);
  while (open.size) {
    const here = [...open].sort((a, b) => cost.get(a)! - cost.get(b)!)[0]!;
    open.delete(here);
    if (here === target) break;
    if (/^R/.test(here)) continue; // reached a runway: not a through route
    for (const { to, name } of edges.get(here) ?? []) {
      // Prefer TWY C over running along the taxilane behind other stands.
      const next = cost.get(here)! + metres(at(here), at(to)) * (name === laneName ? 1.5 : 1);
      if (next < (cost.get(to) ?? Infinity)) { cost.set(to, next); via.set(to, { from: here, name }); open.add(to); }
    }
  }
  if (!via.has(target)) return undefined;
  const names: string[] = [];
  const points: LatLon[] = [at(target)];
  for (let id = target; id !== "@";) {
    const step = via.get(id)!;
    if (names[0] !== step.name) names.unshift(step.name);
    points.unshift(at(step.from));
    id = step.from;
  }
  return { names, points: [point(stand), ...points] };
}

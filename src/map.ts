import { offsetNm, vorPosition } from "./geo";
import { standsOverlap } from "./rules";
import type { Airport, Flight, LatLon, Procedure } from "./types";

const NS = "http://www.w3.org/2000/svg";
function add(svg: SVGSVGElement, tag: string, attrs: Record<string, string | number>, text?: string) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  svg.append(node);
}

function prepare(svg: SVGSVGElement): [number, number] {
  svg.replaceChildren();
  const { width, height } = svg.getBoundingClientRect();
  svg.setAttribute("viewBox", `0 0 ${width || 500} ${height || 500}`);
  return [width || 500, height || 500];
}

function aircraft(svg: SVGSVGElement, f: Flight, x: number, y: number, selected: boolean) {
  const cls = selected ? "ac sel" : "ac";
  add(svg, "path", { d: "M0,-8 L5,7 L0,4 L-5,7Z", class: cls, transform: `translate(${x} ${y}) rotate(${f.position!.heading})` });
  add(svg, "text", { x: x + 10, y: y + 4, class: cls }, f.plan.callsign);
}

export function drawProcedures(svg: SVGSVGElement, airport: Airport, procedures: Procedure[], traffic: Flight[], chosen?: Procedure, selected?: string) {
  const [w, h] = prepare(svg);
  const centre = vorPosition(airport);
  const rangeNm = 175;
  const scale = Math.min(w, h - 40) / 2 / rangeNm;
  const at = (p: LatLon): [number, number] => {
    const [east, north] = offsetNm(centre, p);
    return [w / 2 + east * scale, h / 2 + 16 - north * scale];
  };
  const [cx, cy] = at(centre);
  for (const r of [50, 100, 150]) {
    add(svg, "circle", { cx, cy, r: r * scale, class: "ring" });
    add(svg, "text", { x: cx - r * scale * 0.94, y: cy + r * scale * 0.34 + 12, "text-anchor": "start" }, `${r} NM`);
  }
  const ordered = [...procedures].sort((a, b) => Number(a === chosen) - Number(b === chosen));
  const labelled = new Set<string>();
  for (const p of ordered) {
    const on = p === chosen ? " on" : "";
    let end: [number, number];
    if (p.path.length) {
      const points = p.path.map((name) => at(airport.waypoints[name] as LatLon));
      // SIDs start at the field; STARs start at their entry fix, which carries the label.
      const isSid = p.path[p.path.length - 1] === p.fix;
      add(svg, "polyline", { points: (isSid ? [[cx, cy], ...points] : points).map((q) => q.join()).join(" "), class: `path${on}` });
      end = isSid ? points[points.length - 1]! : points[0]!;
    } else {
      const angle = ((p.radial! + airport.magVar) * Math.PI) / 180;
      end = [cx + Math.sin(angle) * 60 * scale, cy - Math.cos(angle) * 60 * scale];
      if (!on) continue; // VOR radials would only clutter the overview
      add(svg, "line", { x1: cx, y1: cy, x2: end[0], y2: end[1], class: "path on" });
    }
    add(svg, "circle", { cx: end[0], cy: end[1], r: on ? 5 : 3, class: `fix${on}` });
    if (!labelled.has(p.fix) || on) {
      // Push labels away from the field so neighbours in the south do not collide.
      const left = end[0] > w - 70 || end[0] < cx - 2;
      add(svg, "text", { x: end[0] + (left ? -8 : 8), y: end[1] + (end[1] > cy ? 14 : -6), class: on.trim(), "text-anchor": left ? "end" : "start" }, on ? p.name : p.fix);
      labelled.add(p.fix);
    }
  }
  add(svg, "circle", { cx, cy, r: 4, class: "fix on" });
  for (const f of traffic) {
    const [x, y] = at([f.position!.lat, f.position!.lon]);
    if (x > 0 && y > 0 && x < w && y < h) aircraft(svg, f, x, y, f.plan.callsign === selected);
  }
}

export function drawAirfield(svg: SVGSVGElement, airport: Airport, traffic: Flight[], runway: string, busy: string[], free: string[], selected?: string) {
  const [w, h] = prepare(svg);
  const standLats = airport.stands.map((p) => p.lat);
  const south = Math.min(...standLats), apronNorth = Math.max(...standLats) + 0.0005;
  const fieldNorth = Math.max(...airport.runways.map((p) => p.lat));
  const lons = [...airport.stands, ...airport.runways].map((p) => p.lon);
  const west = Math.min(...lons), east = Math.max(...lons);
  // Diagram, not a chart: the aprons get most of the height and the empty north end is squeezed.
  const top = 85, bottom = h - 45, apronTop = top + (bottom - top) * 0.2;
  const at = ([lat, lon]: LatLon): [number, number] => [
    75 + ((lon - west) / (east - west)) * (w - 150),
    lat <= apronNorth
      ? bottom - ((lat - south) / (apronNorth - south)) * (bottom - apronTop)
      : apronTop - ((lat - apronNorth) / (fieldNorth - apronNorth)) * (apronTop - top),
  ];
  const ends = airport.runways.map((r) => ({ r, xy: at([r.lat, r.lon]) }));
  add(svg, "line", { x1: ends[0]!.xy[0], y1: ends[0]!.xy[1], x2: ends[1]!.xy[0], y2: ends[1]!.xy[1], class: "rwy", "stroke-width": 9 });
  for (const { r, xy } of ends) {
    add(svg, "text", { x: xy[0], y: xy[1] + (r.trueHeading === 0 ? 20 : -10), "text-anchor": "middle", class: r.id === runway ? "on" : "" }, r.id);
  }
  // L/R variants overlap the centre stand, so only label the centre of each group.
  for (const s of airport.stands) {
    const [x, y] = at([s.lat, s.lon]);
    const variant = /\d[LR]$/.test(s.id);
    const state = busy.some((b) => standsOverlap(b, s.id)) ? "busy" : free.includes(s.id) ? "free" : "";
    const isBase = !variant || s.id.startsWith("F1");
    if (isBase || busy.includes(s.id)) {
      const east = s.apron === "East";
      add(svg, "rect", { x: x - 5, y: y - 4, width: 10, height: 8, rx: 1.5, class: `stand ${state}` });
      add(svg, "text", { x: x + (east ? 10 : -10), y: y + 4, "text-anchor": east ? "start" : "end" }, s.id);
    }
  }
  add(svg, "text", { x: w - 12, y: h - 12, "text-anchor": "end" }, "Diagram, not to scale");
  for (const f of traffic) {
    const [x, y] = at([f.position!.lat, f.position!.lon]);
    aircraft(svg, f, x, y, f.plan.callsign === selected);
  }
}

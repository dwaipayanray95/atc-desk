import { offsetNm, vorPosition } from "./geo";
import type { TaxiRoute } from "./ground";
import { standsOverlap } from "./rules";
import type { Sector } from "./sector";
import type { Airport, Flight, LatLon, Layout, Procedure } from "./types";

const NS = "http://www.w3.org/2000/svg";
type XY = [number, number];

export interface MapView { zoom: number; dx: number; dy: number }
export const defaultView = (): MapView => ({ zoom: 1, dx: 0, dy: 0 });

/** Wheel to zoom, drag to pan. The caller redraws, so text keeps its size at any zoom. */
export function enablePanZoom(svg: SVGSVGElement, view: () => MapView, redraw: () => void) {
  const zoomAt = (factor: number, x: number, y: number) => {
    const v = view();
    const zoom = Math.min(12, Math.max(0.5, v.zoom * factor));
    const f = zoom / v.zoom;
    v.dx = x - (x - v.dx) * f;
    v.dy = y - (y - v.dy) * f;
    v.zoom = zoom;
    redraw();
  };
  const local = (e: MouseEvent): XY => {
    const box = svg.getBoundingClientRect();
    return [e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2];
  };
  svg.addEventListener("wheel", (e) => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, ...local(e)); }, { passive: false });
  svg.addEventListener("pointerdown", (e) => {
    svg.setPointerCapture(e.pointerId);
    let [x, y] = [e.clientX, e.clientY];
    const move = (m: PointerEvent) => { const v = view(); v.dx += m.clientX - x; v.dy += m.clientY - y; [x, y] = [m.clientX, m.clientY]; redraw(); };
    const stop = () => { svg.removeEventListener("pointermove", move); svg.removeEventListener("pointerup", stop); svg.removeEventListener("pointercancel", stop); };
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerup", stop);
    svg.addEventListener("pointercancel", stop);
  });
  return zoomAt;
}

class Canvas {
  readonly w: number;
  readonly h: number;
  private parts = document.createDocumentFragment();
  constructor(private svg: SVGSVGElement, private centre: LatLon, private pxPerNm: number, private view: MapView) {
    const box = svg.getBoundingClientRect();
    this.w = box.width || 500;
    this.h = box.height || 500;
  }
  get scale() { return this.pxPerNm * this.view.zoom; }
  at = (p: number[]): XY => {
    const [east, north] = offsetNm(this.centre, p as LatLon);
    return [this.w / 2 + this.view.dx + east * this.scale, this.h / 2 + this.view.dy - north * this.scale];
  };
  add(tag: string, attrs: Record<string, string | number>, text?: string) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (text !== undefined) node.textContent = text;
    this.parts.append(node);
  }
  points = (list: number[][]) => list.map((p) => this.at(p).map((n) => n.toFixed(1)).join()).join(" ");
  text(p: number[], text: string, cls = "", dx = 0, dy = 4, anchor = "middle") {
    const [x, y] = this.at(p);
    if (x > -80 && y > -20 && x < this.w + 80 && y < this.h + 20) this.add("text", { x: x + dx, y: y + dy, class: cls, "text-anchor": anchor }, text);
  }
  aircraft(f: Flight, selected: boolean, detail = "") {
    const [x, y] = this.at([f.position!.lat, f.position!.lon]);
    if (x < -20 || y < -20 || x > this.w + 20 || y > this.h + 20) return;
    const cls = selected ? "ac sel" : "ac";
    this.add("path", { d: "M0,-9 L6,8 L0,4 L-6,8Z", class: cls, transform: `translate(${x} ${y}) rotate(${f.position!.heading})` });
    this.add("text", { x: x + 11, y: y + 1, class: cls }, f.plan.callsign);
    if (detail) this.add("text", { x: x + 11, y: y + 14, class: "acsub" }, detail);
  }
  finish() {
    this.svg.setAttribute("viewBox", `0 0 ${this.w} ${this.h}`);
    this.svg.replaceChildren(this.parts);
  }
}

export interface ProceduresInput {
  airport: Airport; procedures: Procedure[]; traffic: Flight[]; chosen?: Procedure; selected?: string; view: MapView;
}
export function drawProcedures(svg: SVGSVGElement, { airport, procedures, traffic, chosen, selected, view }: ProceduresInput) {
  const centre = vorPosition(airport);
  const box = svg.getBoundingClientRect();
  const c = new Canvas(svg, centre, (Math.min(box.width || 500, (box.height || 500) - 60) / 2) / 165, view);
  const [cx, cy] = c.at(centre);
  for (const r of [25, 50, 100, 150]) {
    c.add("circle", { cx, cy, r: r * c.scale, class: "ring" });
    c.add("text", { x: cx - r * c.scale * 0.94, y: cy + r * c.scale * 0.34 + 12, class: "faint" }, `${r} NM`);
  }
  const labelled = new Set<string>();
  for (const p of [...procedures].sort((a, b) => Number(a === chosen) - Number(b === chosen))) {
    const on = p === chosen ? " on" : "";
    let end: LatLon;
    if (p.path.length) {
      const points = p.path.map((name) => airport.waypoints[name]!);
      // SIDs start at the field. STARs start at their entry fix, which carries the label.
      const isSid = p.path.at(-1) === p.fix;
      c.add("polyline", { points: c.points(isSid ? [centre, ...points] : points), class: `path${on}` });
      end = (isSid ? points.at(-1) : points[0]) as LatLon;
      let last: XY = c.at(end);
      if (on) for (const [i, name] of p.path.entries()) {
        const here = c.at(points[i]!);
        if (name === p.fix || Math.hypot(here[0] - last[0], (here[1] - last[1]) * 3) < 50) continue; // too crowded until zoomed in
        c.text(points[i]!, name, "faint", 7, -5, "start");
        last = here;
      }
    } else {
      if (!on) continue; // VOR radials would only clutter the overview
      const angle = ((p.radial! + airport.magVar) * Math.PI) / 180;
      end = [centre[0] + Math.cos(angle), centre[1] + Math.sin(angle)];
      c.add("polyline", { points: c.points([centre, end]), class: "path on" });
    }
    const [x, y] = c.at(end);
    c.add("circle", { cx: x, cy: y, r: on ? 5 : 3, class: `fix${on}` });
    if (!labelled.has(p.fix) || on) {
      const left = x > c.w - 70 || x < cx - 2; // push labels away from the field
      c.text(end, on ? p.name : p.fix, on.trim(), left ? -8 : 8, y > cy ? 14 : -6, left ? "end" : "start");
      labelled.add(p.fix);
    }
  }
  c.add("circle", { cx, cy, r: 4, class: "fix on" });
  for (const f of traffic) c.aircraft(f, f.plan.callsign === selected, `${Math.round(f.position!.altitude / 100).toString().padStart(3, "0")} ${f.position!.groundspeed}`);
  c.finish();
}

export interface AirfieldInput {
  airport: Airport; layout: Layout; sector?: Sector; traffic: Flight[]; runway: string;
  busy: string[]; free: string[]; route?: TaxiRoute; selected?: string; view: MapView;
}
export function drawAirfield(svg: SVGSVGElement, { airport, layout, sector, traffic, runway, busy, free, route, selected, view }: AirfieldInput) {
  const box = svg.getBoundingClientRect();
  // Opens on the aprons, where ground work happens. Zoom out for the whole runway.
  const c = new Canvas(svg, [4.1857, 73.5305], Math.min((box.height || 500) / 0.92, (box.width || 500) / 0.52), view);
  const metre = c.scale / 1852;
  const nodes = (names: string[]) => names.map((n) => layout.nodes[n]!);

  if (sector?.polygons.length) {
    for (const p of sector.polygons) c.add("polygon", { points: c.points(p.points), fill: p.colour });
    for (const l of sector.lines) {
      const [x1, y1] = c.at(l.a), [x2, y2] = c.at(l.b);
      c.add("line", { x1, y1, x2, y2, stroke: l.colour, "stroke-width": 1 });
    }
  } else {
    for (const a of layout.aprons) c.add("polygon", { points: c.points(a.ring), class: "apron" });
    for (const b of layout.buildings) c.add("polygon", { points: c.points(b.ring), class: "building" });
    for (const t of layout.taxiways) c.add("polyline", { points: c.points(nodes(t.path)), class: "twy", "stroke-width": Math.max(3, 26 * metre) });
    c.add("polyline", { points: c.points([layout.runway.south, layout.runway.north]), class: "rwy", "stroke-width": Math.max(5, 60 * metre) });
    for (const t of layout.taxiways) c.add("polyline", { points: c.points(nodes(t.path)), class: "twyline" });
    for (const b of layout.buildings) {
      const west = Math.min(...b.ring.map((p) => p[1]!));
      c.text([b.ring.reduce((sum, p) => sum + p[0]!, 0) / b.ring.length, west], b.name, "faint", -6, 4, "end");
    }
    for (const s of layout.aprons) {
      const mid = [0, 1].map((k) => s.ring.reduce((sum, p) => sum + p[k]!, 0) / s.ring.length);
      if (s.name !== "Main Apron") c.text(mid, s.name, "faint");
    }
  }
  if (route) c.add("polyline", { points: c.points(route.points), class: "taxiroute" });
  for (const r of airport.runways) {
    c.text(r.id === "36" ? layout.runway.south : layout.runway.north, r.id, r.id === runway ? "on" : "", 0, r.id === "36" ? 18 : -8);
  }
  for (const t of layout.taxiways) {
    if (!/^([A-G]|[BD]\d)$/.test(t.name)) continue;
    const path = nodes(t.path);
    const places = t.name === "C" ? [[path[3]!, path[4]!], [path[10]!, path[11]!], [path[13]!, path[14]!]] : t.name === "A" ? [[path[2]!, path[3]!]] : [[path[0]!, path[1]!]];
    for (const [a, b] of places) c.text([(a![0]! + b![0]!) / 2, (a![1]! + b![1]!) / 2], t.name, "twylabel");
  }
  // L and R stands overlap their centre stand, so they are labelled only when zoomed in or in use.
  for (const s of airport.stands) {
    const variant = /\d[LR]$/.test(s.id) && !s.id.startsWith("F1");
    const occupied = busy.some((b) => standsOverlap(b, s.id));
    if (variant && !busy.includes(s.id) && view.zoom < 2.2) continue;
    const [x, y] = c.at([s.lat, s.lon]);
    const east = s.apron === "East";
    c.add("rect", { x: x - 5, y: y - 4, width: 10, height: 8, rx: 1.5, class: `stand ${occupied ? "busy" : free.includes(s.id) ? "free" : ""}` });
    c.add("text", { x: x + (east ? 9 : -9), y: y + 4, "text-anchor": east ? "start" : "end" }, s.id);
  }
  for (const f of traffic) c.aircraft(f, f.plan.callsign === selected, f.position!.groundspeed > 2 ? `${f.position!.groundspeed} kt` : "");
  c.finish();
}

import { distanceNm } from "./geo";
import { AIRWAY } from "./rules";
import type { Check, LatLon } from "./types";

/**
 * The parts of a EuroScope sector package this app uses. It is read from the controller's own copy
 * and stays in their browser: GNG sector files may not be redistributed, so never commit their data.
 */
export interface Sector {
  name: string;
  polygons: { colour: string; points: LatLon[] }[];
  lines: { colour: string; a: LatLon; b: LatLon }[];
  labels: { text: string; at: LatLon }[];
  /** Airway name to the names of the fixes on it. */
  airways: Record<string, string[]>;
  fixes: string[];
}

const COORD = /([NSEW])(\d{3})\.(\d{2})\.(\d{2}\.\d{3})/g;

function coordinates(text: string): LatLon[] {
  const values = [...text.matchAll(COORD)].map((m) => (Number(m[2]) + Number(m[3]) / 60 + Number(m[4]) / 3600) * (/[SW]/.test(m[1]!) ? -1 : 1));
  const points: LatLon[] = [];
  for (let i = 0; i + 1 < values.length; i += 2) points.push([values[i]!, values[i + 1]!]);
  return points;
}

/** Sector colours are stored as blue-green-red integers. */
function colour(value: number): string {
  return `#${[value & 255, (value >> 8) & 255, (value >> 16) & 255].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

const key = ([lat, lon]: LatLon) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

export function parseSector(sct: string, ese: string, icao: string, centre: LatLon): Sector {
  const colours = new Map<string, string>();
  const named = new Map<string, string>();
  const fixes = new Set<string>();
  const airways: Record<string, Set<string>> = {};
  const sector: Sector = { name: "", polygons: [], lines: [], labels: [], airways: {}, fixes: [] };
  const near = (p?: LatLon) => !!p && distanceNm(centre, p) < 4;
  let section = "", group = "";
  let polygon: Sector["polygons"][number] | undefined;

  const airwayLines: string[] = [];
  for (const raw of sct.split(/\r?\n/)) {
    const line = raw.replace(/;.*$/, "");
    if (!line.trim()) continue;
    const define = /^#define\s+(\S+)\s+(\d+)/.exec(line);
    if (define) { colours.set(define[1]!, colour(Number(define[2]))); continue; }
    const header = /^\[(.+)\]/.exec(line);
    if (header) { section = header[1]!; group = ""; continue; }
    if (section === "INFO") { sector.name ||= line.trim(); continue; }
    if (section === "FIXES" || section === "VOR" || section === "NDB") {
      const name = line.trim().split(/\s+/)[0]!;
      const [at] = coordinates(line);
      if (at) { named.set(key(at), name); fixes.add(name); }
    } else if (section.endsWith("AIRWAY")) {
      airwayLines.push(line); // resolved after every fix is known
    } else if (section === "GEO") {
      const [a, b] = coordinates(line);
      const title = line.slice(0, line.search(COORD)).trim();
      if (title) group = title;
      if (a && b && group.startsWith(icao) && /ground/i.test(group) && near(a)) {
        sector.lines.push({ colour: colours.get(line.trim().split(/\s+/).pop()!) ?? "#888888", a, b });
      }
    } else if (section === "REGIONS") {
      if (line.startsWith("REGIONNAME")) { group = line.slice(10).trim(); polygon = undefined; continue; }
      const [at] = coordinates(line);
      if (!at) continue;
      if (!/^\s/.test(line)) {
        polygon = { colour: colours.get(line.trim().split(/\s+/)[0]!) ?? "#444444", points: [] };
        if (group.startsWith(icao) && near(at)) sector.polygons.push(polygon);
      }
      polygon?.points.push(at);
    }
  }
  for (const line of airwayLines) {
    const name = line.trim().split(/\s+/)[0]!;
    const on = (airways[name] ??= new Set());
    for (const at of coordinates(line)) { const fix = named.get(key(at)); if (fix) on.add(fix); }
  }
  let inText = false;
  for (const line of ese.split(/\r?\n/)) {
    if (line.startsWith("[")) { inText = line.startsWith("[FREETEXT]"); continue; }
    if (!inText) continue;
    const [lat, lon, group, text] = line.split(":");
    const [at] = coordinates(`${lat} ${lon}`);
    if (at && text && group?.startsWith(icao)) sector.labels.push({ text: text.trim(), at });
  }
  sector.airways = Object.fromEntries(Object.entries(airways).map(([k, v]) => [k, [...v]]));
  sector.fixes = [...fixes];
  return sector;
}

/**
 * Checks each "FIX AIRWAY FIX" in a route. Airways and fixes the sector file does not cover are
 * skipped, since long-haul routes soon leave it.
 */
export function checkAirways(route: string, sector: Sector): Check[] {
  const tokens = route.toUpperCase().split(/\s+/).map((t) => t.split("/")[0]!).filter(Boolean);
  const known = new Set(sector.fixes);
  const problems: Check[] = [];
  let checked = 0;
  for (let i = 1; i < tokens.length; i++) {
    const airway = tokens[i]!;
    const on = AIRWAY.test(airway) ? sector.airways[airway] : undefined;
    if (!on?.length) continue;
    // A SID or STAR name stands for the fix it ends or starts at.
    const ends = [tokens[i - 1], tokens[i + 1]].map((t) => t?.replace(/^([A-Z]{3,5})\d[A-Z]$/, "$1"));
    for (const fix of ends) {
      if (!fix || !known.has(fix) || AIRWAY.test(fix)) continue;
      checked++;
      if (!on.includes(fix)) problems.push({ severity: "warning", title: `${fix} is not on ${airway}`, detail: "According to your sector file. Check the route with the pilot." });
    }
  }
  if (!problems.length && checked) problems.push({ severity: "ok", title: "Airways are valid", detail: "Checked as far as your sector file covers." });
  return problems;
}

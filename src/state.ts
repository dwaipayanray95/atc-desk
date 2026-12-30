import type { Sector } from "./sector";
import type { Departure, Memo } from "./types";

export const POSITIONS = ["DEL", "GND", "TWR", "APP"] as const;
export type Position = (typeof POSITIONS)[number];

export interface Saved {
  position: Position;
  runway: string;
  initialClimb: string;
  /** Minutes between departures on similar routes. */
  routeMinutes: number;
  /** Minimum NM between arrivals before wake is considered. */
  arrivalNm: number;
  sound: boolean;
  /** Who gives taxi clearance. The AIP says Tower; practice may differ. */
  taxiBy: "GND" | "TWR";
  memos: Record<string, Memo>;
  departures: Departure[];
}

const STORE = "atc-desk", SECTOR = "atc-desk-sector";
const DEFAULTS: Saved = {
  position: "GND", runway: "36", initialClimb: "", routeMinutes: 2, arrivalNm: 5, sound: false, taxiBy: "GND", memos: {}, departures: [],
};

function read<T>(key: string): T | undefined {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined; } catch { return undefined; }
}
function write(key: string, value: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

export const saved: Saved = { ...DEFAULTS, ...read<Partial<Saved>>(STORE) };
export const save = () => write(STORE, saved);
export const memo = (callsign: string): Memo => (saved.memos[callsign] ??= {});
export const peek = (callsign: string): Memo => saved.memos[callsign] ?? {};

export const loadSector = () => read<Sector>(SECTOR);
export const storeSector = (sector: Sector) => write(SECTOR, sector);
export const forgetSector = () => { try { localStorage.removeItem(SECTOR); } catch { /* nothing stored */ } };

const FORGET_AFTER = 3 * 3600_000;
/** Marks flights as seen and drops notes on flights gone for three hours. */
export function touch(callsigns: string[], now: number) {
  for (const c of callsigns) memo(c).lastSeen = now;
  for (const [c, m] of Object.entries(saved.memos)) if (now - (m.lastSeen ?? now) > FORGET_AFTER) delete saved.memos[c];
  saved.departures = saved.departures.filter((d) => now - d.at < FORGET_AFTER);
}

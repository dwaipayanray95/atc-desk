export type LatLon = [number, number];
export type RunwayId = string;
export type StandSize = "narrow" | "wide" | "A380";

export interface Procedure {
  name: string;
  fix: string;
  runway: RunwayId;
  type: "RNAV" | "VOR";
  path: string[];
  /** Outbound MLE radial, for VOR procedures that have no coded waypoints. */
  radial?: number;
}

export interface Stand { id: string; lat: number; lon: number; size: StandSize; apron: string }

/** Everything specific to one airport. Adding an airport means adding one of these. */
export interface Airport {
  icao: string;
  name: string;
  source: string;
  vor: { id: string; lat: number; lon: number };
  magVar: number;
  transitionAltitude: number;
  runways: { id: RunwayId; trueHeading: number; lat: number; lon: number }[];
  frequencies: Record<string, string>;
  squawks: Record<"intlDeparture" | "intlArrival" | "domestic", string[]>;
  holdingPoints: Record<RunwayId, { jet: string; turboprop: string; northApron: string }>;
  /** Take-off run available in metres from each intersection. */
  tora: Record<RunwayId, Record<string, number>>;
  defaultHold: Record<RunwayId, { jet: string; turboprop: string }>;
  defaultExit: Record<RunwayId, { jet: string; turboprop: string }>;
  /** [from radial, to radial, frequency] */
  vfrSectors: (number | string)[][];
  exits: Record<RunwayId, { jet: string; turboprop: string }>;
  notes: Record<RunwayId, string[]>;
  waypoints: Record<string, number[]>;
  sids: Procedure[];
  stars: Procedure[];
  stands: Stand[];
}

export interface FlightPlan {
  callsign: string;
  rules: string;
  aircraft: string;
  /** Full ICAO type/wake-equipment/surveillance string. */
  equipment: string;
  departure: string;
  arrival: string;
  level: string;
  route: string;
  remarks: string;
}

/** A route or level the controller changed here. `from` is the published plan it replaces. */
export interface Amendment { from: string; route: string; level: string }

export interface Flight {
  plan: FlightPlan;
  /** Absent for pre-filed plans whose pilot is not connected. */
  position?: { lat: number; lon: number; altitude: number; groundspeed: number; heading: number };
  squawk?: string;
  assignedSquawk?: string;
}

export type Severity = "error" | "warning" | "ok";
export interface Check { severity: Severity; title: string; detail: string }

export interface PlanReview {
  checks: Check[];
  worst: Severity;
  sid?: Procedure;
  parity?: "odd" | "even";
}

export interface Shape { name: string; ring: number[][] }
export interface Layout {
  source: string;
  runway: { south: number[]; north: number[]; widthM: number; lengthM: number };
  nodes: Record<string, number[]>;
  taxiways: { name: string; path: string[] }[];
  aprons: Shape[];
  buildings: Shape[];
}

export const STAGES = ["Waiting", "Cleared", "Pushback", "Taxi", "Holding", "Lined up", "Departed"] as const;
export type Stage = (typeof STAGES)[number];

/** What the controller has done with a flight. Kept in the browser, keyed by callsign. */
export interface Memo {
  stage?: Stage;
  /** When each stage began (ms). */
  since?: Partial<Record<Stage, number>>;
  lastSeen?: number;
  squawk?: string;
  stand?: string;
  hold?: string;
  note?: string;
  amendment?: Amendment;
  /** Runway in the clearance the pilot actually holds. */
  clearedRunway?: string;
  readback?: string[];
}

export interface Departure { callsign: string; at: number; wake: string; track?: number }

import type { Flight, FlightPlan } from "./types";

const FEED = "https://data.vatsim.net/v3/vatsim-data.json";
const METAR = "https://metar.vatsim.net/";

interface RawPlan {
  flight_rules: string; aircraft: string; aircraft_short: string; departure: string; arrival: string;
  altitude: string; route: string; remarks: string; assigned_transponder?: string;
}
interface RawPilot {
  callsign: string; latitude: number; longitude: number; altitude: number; groundspeed: number;
  heading: number; transponder: string; flight_plan: RawPlan | null;
}
interface RawStation { callsign: string; frequency: string; atis_code?: string | null }
interface RawFeed {
  general: { update_timestamp: string };
  pilots: RawPilot[]; prefiles: { callsign: string; flight_plan: RawPlan | null }[];
  controllers: RawStation[]; atis: RawStation[];
}

export interface Snapshot {
  updated: Date;
  flights: Flight[];
  stations: { callsign: string; frequency: string; atisCode?: string }[];
  usedSquawks: Set<string>;
}

function toPlan(callsign: string, raw: RawPlan): FlightPlan {
  return {
    callsign, rules: raw.flight_rules ?? "", aircraft: raw.aircraft_short ?? "", equipment: raw.aircraft ?? "",
    departure: raw.departure ?? "", arrival: raw.arrival ?? "", level: raw.altitude ?? "",
    route: raw.route ?? "", remarks: raw.remarks ?? "",
  };
}

async function get(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

export async function fetchSnapshot(icao: string, stationPrefixes: string[]): Promise<Snapshot> {
  const raw = (await (await get(FEED)).json()) as RawFeed;
  const flights: Flight[] = [];
  const usedSquawks = new Set<string>();
  const concerns = (p: RawPlan | null): p is RawPlan => !!p && (p.departure === icao || p.arrival === icao);

  for (const pilot of raw.pilots) {
    usedSquawks.add(pilot.transponder);
    const assigned = pilot.flight_plan?.assigned_transponder;
    if (assigned) usedSquawks.add(assigned);
    if (!concerns(pilot.flight_plan)) continue;
    flights.push({
      plan: toPlan(pilot.callsign, pilot.flight_plan),
      position: {
        lat: pilot.latitude, lon: pilot.longitude, altitude: pilot.altitude,
        groundspeed: pilot.groundspeed, heading: pilot.heading,
      },
      squawk: pilot.transponder,
      assignedSquawk: assigned && assigned !== "0000" ? assigned : undefined,
    });
  }
  const connected = new Set(flights.map((f) => f.plan.callsign));
  for (const prefile of raw.prefiles) {
    if (concerns(prefile.flight_plan) && !connected.has(prefile.callsign)) {
      flights.push({ plan: toPlan(prefile.callsign, prefile.flight_plan) });
    }
  }
  const stations = [...raw.controllers, ...raw.atis]
    .filter((s) => stationPrefixes.some((prefix) => s.callsign.startsWith(prefix)))
    .map((s) => ({ callsign: s.callsign, frequency: s.frequency, atisCode: s.atis_code ?? undefined }));
  return { updated: new Date(raw.general.update_timestamp), flights, stations, usedSquawks };
}

export async function fetchMetar(icao: string): Promise<string> {
  return (await (await get(METAR + icao)).text()).trim();
}

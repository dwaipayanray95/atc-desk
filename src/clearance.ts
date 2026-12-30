import airportText from "../data/airports.txt";
import callsigns from "../data/callsigns.json";
import type { LatLon } from "./types";

const AIRPORTS = new Map(airportText.trim().split("\n").map((line) => {
  const [icao, city, lat, lon] = line.split("|");
  return [icao!, { city: city!, at: [Number(lat), Number(lon)] as LatLon }];
}));

export const airportInfo = (icao: string) => AIRPORTS.get(icao);
export const cityName = (icao: string) => AIRPORTS.get(icao)?.city ?? icao;

/** "GIA52B" to "Indonesia 52B". Unknown operators keep the written callsign. */
export function spokenCallsign(callsign: string): string {
  const match = /^([A-Z]{3})(\d\w*)$/.exec(callsign);
  const name = match && (callsigns as Record<string, string>)[match[1]!];
  return name ? `${name} ${match[2]}` : callsign;
}

export interface Station { callsign: string; frequency: string; atisCode?: string }
export type Role = "DEL" | "GND" | "TWR" | "APP" | "CTR";
const CHAIN: Role[] = ["DEL", "GND", "TWR", "APP", "CTR"];

/** Who takes the flight next: outbound goes up the chain, inbound goes down it, skipping closed positions. */
export function nextStation(stations: Station[], icao: string, centrePrefix: string, from: Role, outbound: boolean): Station | undefined {
  const order = outbound ? CHAIN.slice(CHAIN.indexOf(from) + 1) : CHAIN.slice(0, CHAIN.indexOf(from)).reverse().filter((r) => r !== "DEL");
  for (const role of order) {
    const prefix = role === "CTR" ? centrePrefix : `${icao}_`;
    const found = stations.find((s) => s.callsign.startsWith(prefix) && s.callsign.endsWith(`_${role}`));
    if (found) return found;
  }
  return undefined;
}

import type { Flight } from "./types";

/** Invented flights, each showing one thing the checker looks for. */
export function practiceFlights(): Flight[] {
  const flight = (
    callsign: string, aircraft: string, arrival: string, level: string, route: string,
    position: [number, number] | null, over: Partial<{ rules: string; equipment: string; remarks: string; departure: string; altitude: number; groundspeed: number; heading: number }> = {},
  ): Flight => ({
    plan: {
      callsign, rules: over.rules ?? "I", aircraft, departure: over.departure ?? "VRMM", arrival, level, route,
      equipment: over.equipment ?? `${aircraft}/${/^(B77|A33|A35)/.test(aircraft) ? "H" : "M"}-SDE2E3FGHIRWXY/LB1`, remarks: over.remarks ?? "PBN/A1B1C1D1L1O1S2",
    },
    position: position ? {
      lat: position[0], lon: position[1], altitude: over.altitude ?? 7,
      groundspeed: over.groundspeed ?? 0, heading: over.heading ?? 270,
    } : undefined,
    squawk: position ? "2000" : undefined,
  });
  return [
    flight("TST101", "B77W", "OMDB", "36000", "ELBET1A L894 KITAL N629 TARDI", [4.18448, 73.5277]),
    flight("TST202", "A333", "WSSS", "36000", "TENIV P756 RUXER", [4.18375, 73.5277]),
    flight("TST303", "A20N", "VOBL", "35000", "NASIM1A R457 VEDAS", [4.18948, 73.528]),
    flight("TST404", "B738", "VCBI", "33000", "HOKEY1B M512 KAT", [4.18985, 73.528]),
    flight("TST505", "AT76", "VRMG", "16000", "ATISA R329 GAN", null, { remarks: "" }),
    flight("TST606", "A359", "VRMM", "38000", "KITAL L894 ELBET ELBET1A", [5.2, 72.8], { departure: "OTHH", altitude: 14200, groundspeed: 330, heading: 140 }),
    flight("TST808", "A388", "VRMM", "38000", "KITAL L894 ELBET ELBET1A", [4.055, 73.531], { departure: "OMDB", equipment: "A388/J-SDE2FGIRWY/LB1", altitude: 2600, groundspeed: 145, heading: 0 }),
    flight("TST909", "DHC6", "VRMV", "2000", "VFR", [4.1904, 73.5282], { rules: "V", equipment: "DHC6/L-SDY/S" }),
    flight("TST707", "A321", "VRMM", "34000", "GUNIP N571 ATSON", [4.6, 74.4], { departure: "VTBS", altitude: 9100, groundspeed: 260, heading: 245 }),
  ];
}

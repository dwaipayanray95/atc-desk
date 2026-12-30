import assert from "node:assert/strict";
import test from "node:test";
import data from "../data/vrmm.json";
import layoutData from "../data/vrmm-layout.json";
import { currentAlerts, eventsBetween, type Situation } from "../src/alerts";
import { cityName, nextStation, spokenCallsign } from "../src/clearance";
import { distanceNm } from "../src/geo";
import { isOnRunway, pushbacksConflict, runwayOffset, taxiRoute } from "../src/ground";
import { checkAirways, parseSector } from "../src/sector";
import { arrivalSpacingNm, departureSpacing, distanceToRun, minutesToRun, profileDeviation, wakeOf } from "../src/sequence";
import type { Airport, Flight, LatLon, Layout, Memo, Stage } from "../src/types";

const vrmm = data as Airport;
const layout = layoutData as Layout;
const stand = (id: string) => vrmm.stands.find((s) => s.id === id)!;
const flight = (callsign: string, over: Partial<Flight["plan"]> = {}, position?: Partial<Flight["position"]>, squawk?: string): Flight => ({
  plan: { callsign, rules: "I", aircraft: "A20N", equipment: "A20N/M-SDE2FGIRWY/LB1", departure: "VRMM", arrival: "VOBL", level: "35000", route: "PATLO R457", remarks: "", ...over },
  position: position && { lat: 4.19, lon: 73.528, altitude: 7, groundspeed: 0, heading: 270, ...position }, squawk,
});

test("map intersections match the AIP declared distances", () => {
  for (const [runway, distances] of Object.entries(vrmm.tora)) for (const [name, tora] of Object.entries(distances)) {
    const end = layout.nodes[layout.taxiways.find((t) => t.name === name)!.path.at(-1)!] as LatLon;
    const { along } = runwayOffset(layout, end);
    const measured = runway === "36" ? 3400 - along : along;
    assert.ok(Math.abs(measured - tora) < 25, `${runway} ${name}: map ${Math.round(measured)}, AIP ${tora}`);
  }
});

test("taxi routes", () => {
  assert.deepEqual(taxiRoute(layout, stand("2"), "D6")!.names, ["A", "B6", "C", "D6"]);
  assert.deepEqual(taxiRoute(layout, stand("A3"), "D5")!.names, ["A", "B3", "C", "D5"]);
  assert.equal(taxiRoute(layout, stand("A12"), "D3")!.names[1], "B9");
  assert.equal(taxiRoute(layout, stand("F2"), "D6"), undefined);
});

test("runway occupancy", () => {
  assert.ok(isOnRunway(layout, flight("A", {}, { lat: 4.195, lon: 73.53101 })));
  assert.ok(!isOnRunway(layout, flight("A", {}, { lat: 4.195, lon: 73.5291 })), "TWY C is clear of the runway");
  assert.ok(!isOnRunway(layout, flight("A", {}, { lat: 4.195, lon: 73.53101, altitude: 900 })));
});

test("pushback conflicts", () => {
  const at = (id: string, type: string) => ({ stand: stand(id), type });
  assert.ok(pushbacksConflict(at("1", "B77W"), at("2", "B77W")));
  assert.ok(pushbacksConflict(at("A3", "A20N"), at("A4", "A20N")));
  assert.ok(!pushbacksConflict(at("1", "B77W"), at("5", "B77W")));
  assert.ok(!pushbacksConflict(at("6", "A333"), at("F4", "A333")), "different aprons");
});

test("departure spacing", () => {
  const previous = { callsign: "A", at: 0, wake: "H", track: 98 };
  assert.equal(departureSpacing(previous, "M", 98, 2).minutes, 2);
  assert.match(departureSpacing(previous, "M", 322, 1).reason, /wake/);
  assert.deepEqual(departureSpacing({ ...previous, wake: "M" }, "M", 322, 3), { minutes: 1, reason: "diverging routes" });
  assert.equal(departureSpacing({ ...previous, wake: "M" }, "M", 76, 3).minutes, 3);
  assert.equal(departureSpacing({ ...previous, wake: "J" }, "L", 322, 2).minutes, 3);
});

test("arrival distance, time, spacing and profile", () => {
  const star = vrmm.stars.find((s) => s.name === "ELBET 1A")!;
  const [lat, lon] = vrmm.waypoints.ELBET as LatLon;
  const whole = distanceToRun(vrmm, [lat, lon], "36", star);
  const points = [...star.path.map((w) => vrmm.waypoints[w] as LatLon), [4.185125, 73.531013] as LatLon];
  const sum = points.slice(1).reduce((total, p, i) => total + distanceNm(points[i]!, p), 0);
  assert.ok(Math.abs(whole - sum) < 0.5, `${whole} against ${sum}`);
  const beyond = distanceToRun(vrmm, [lat + 0.5, lon - 0.5], "36", star);
  assert.ok(Math.abs(beyond - whole - 42.3) < 2, String(beyond - whole));
  const later = distanceToRun(vrmm, vrmm.waypoints.RONJI as LatLon, "36", star);
  assert.ok(later < whole - 100, "gets shorter along the STAR");
  assert.ok(distanceToRun(vrmm, [4.1, 73.531], "36", star) < 6, "short final counts only what is left");
  assert.ok(minutesToRun(100, 450) > 15 && minutesToRun(100, 450) < 25);
  assert.equal(arrivalSpacingNm("H", "M", 5), 5);
  assert.equal(arrivalSpacingNm("J", "M", 5), 7);
  assert.equal(profileDeviation(10000, 20), 3600);
  assert.equal(wakeOf(flight("A", { equipment: "B77W/H-SDE2" })), "H");
  assert.equal(wakeOf(flight("A", { equipment: "" })), "M");
});

test("phraseology and handoffs", () => {
  assert.equal(spokenCallsign("GIA52B"), "Indonesia 52B");
  assert.equal(spokenCallsign("8QABC"), "8QABC");
  assert.equal(cityName("WADD"), "Denpasar");
  assert.equal(cityName("ZZZZ"), "ZZZZ");
  const stations = ["VRMM_GND", "VRMM_APP", "VRMF_CTR"].map((callsign) => ({ callsign, frequency: "1" }));
  assert.equal(nextStation(stations, "VRMM", "VRMF_", "GND", true)!.callsign, "VRMM_APP");
  assert.equal(nextStation(stations, "VRMM", "VRMF_", "APP", false)!.callsign, "VRMM_GND");
  assert.equal(nextStation(stations.slice(0, 1), "VRMM", "VRMF_", "GND", true), undefined);
});

const situation = (flights: Flight[], memos: Record<string, Memo>, runway = "36"): Situation => ({
  airport: vrmm, layout, runway, flights, memos,
  stage: (f) => memos[f.plan.callsign]?.stage ?? "Waiting",
  onGround: (f) => !!f.position && f.position.altitude < 300,
  standOf: (f) => vrmm.stands.find((s) => s.id === memos[f.plan.callsign]?.stand),
});
const texts = (s: Situation) => currentAlerts(s).map((a) => a.text);

test("alerts for what is wrong now", () => {
  assert.deepEqual(texts(situation([flight("A", {}, {}, "2000")], {})), []);
  assert.deepEqual(texts(situation([flight("A", {}, {}, "2000")], { A: { stage: "Taxi", squawk: "7401", clearedRunway: "36" } })), ["Squawking 2000, assigned 7401"]);
  assert.deepEqual(texts(situation([flight("A", {}, {}, "7401")], { A: { stage: "Taxi", squawk: "7401", clearedRunway: "36" } }, "18")), ["Cleared for runway 36. Needs a new clearance for 18"]);
  assert.deepEqual(texts(situation([flight("A", {}, { groundspeed: 9 })], {})), ["Moving but marked Waiting"]);
  assert.deepEqual(texts(situation([flight("A", {}, {}, "7700")], {})), ["Squawking 7700, emergency"]);
  const pushing = { A: { stage: "Pushback" as Stage, stand: "A3" }, B: { stage: "Pushback" as Stage, stand: "A4" } };
  assert.deepEqual(texts(situation([flight("A", {}, {}), flight("B", {}, {})], pushing)), ["Pushback may block B (stands A3 and A4)"]);
  const inbound = flight("I", { departure: "OMDB", arrival: "VRMM" }, { lat: 4.14, lon: 73.531, altitude: 900, groundspeed: 140 });
  assert.deepEqual(texts(situation([inbound, flight("P", {}, {})], { I: { stand: "5" }, P: { stand: "5L" } })), ["Stand 5 is blocked by P"]);
  assert.deepEqual(texts(situation([inbound, flight("R", {}, { lat: 4.19, lon: 73.531 })], {})), ["On short final with R on the runway"]);
});

test("duplicate squawks and freed stands", () => {
  const near = { lat: 4.5, lon: 73.5, altitude: 9000, groundspeed: 250 };
  assert.deepEqual(texts(situation([flight("A", {}, near, "7401"), flight("B", {}, near, "7401")], {})), ["Same squawk 7401 as B"]);
  assert.deepEqual(texts(situation([flight("A", {}, near, "2000"), flight("B", {}, near, "2000")], {})), []);
  const inbound = flight("I", { departure: "OMDB", arrival: "VRMM" }, near);
  const memos = (stage: Stage) => ({ I: { stand: "5" }, P: { stand: "5", stage } });
  assert.equal(texts(situation([inbound, flight("P", {}, {})], memos("Pushback"))).length, 1);
  assert.equal(texts(situation([inbound, flight("P", {}, {})], memos("Taxi"))).length, 0, "stand is free once the departure taxies");
});

test("events between updates", () => {
  const a = flight("A", {}, {});
  const run = (before: Flight[], after: Flight[], stage: Stage = "Waiting") => eventsBetween(before, after, vrmm, () => stage).map((e) => e.text);
  assert.deepEqual(run([], [a]), ["New departure connected"]);
  assert.deepEqual(run([flight("A")], [a]), ["New departure connected"], "prefile coming online");
  assert.deepEqual(run([a], [a]), []);
  assert.deepEqual(run([a], [flight("A", { route: "MUNUT" }, {})]), ["Flight plan changed. Check it again"]);
  assert.deepEqual(run([a], [], "Taxi"), ["Disconnected after clearance"]);
  assert.deepEqual(run([a], [], "Departed"), []);
});

// Invented data in the sector file format. Real sector files must not be committed.
const SCT = `#define COLOR_Apron 5329233
[INFO]
Test Sector
[FIXES]
AAAAA N004.00.00.000 E074.00.00.000
BBBBB N004.00.00.000 E075.00.00.000 ; comment
CCCCC N005.00.00.000 E075.00.00.000
[GEO]
VRMM Groundlayout      N004.11.00.000 E073.31.00.000 N004.11.10.000 E073.31.00.000 COLOR_Apron
                       N004.11.10.000 E073.31.00.000 N004.11.20.000 E073.31.00.000 COLOR_Apron
XXXX Groundlayout      N004.11.00.000 E073.31.00.000 N004.11.10.000 E073.31.00.000 COLOR_Apron
[REGIONS]
REGIONNAME VRMM GroundLayout
COLOR_Apron  N004.11.00.000 E073.31.00.000
             N004.11.10.000 E073.31.00.000
             N004.11.10.000 E073.31.10.000
COLOR_Apron  N004.11.00.000 E073.31.00.000
             N004.11.10.000 E073.31.00.000
[HIGH AIRWAY]
Z1 N004.00.00.000 E074.00.00.000 N004.00.00.000 E075.00.00.000
`;
const ESE = "[FREETEXT]\r\nN004.11.00.000:E073.31.00.000:VRMM GroundLayout:A1\r\nN004.11.00.000:E073.31.00.000:XXXX GroundLayout:B1\r\n";

test("sector file reading and airway checks", () => {
  const sector = parseSector(SCT, ESE, "VRMM", [4.19, 73.53]);
  assert.equal(sector.name, "Test Sector");
  assert.deepEqual(sector.polygons.map((p) => p.points.length), [3, 2]);
  assert.equal(sector.polygons[0]!.colour, "#515151");
  assert.equal(sector.lines.length, 2);
  assert.deepEqual(sector.labels.map((l) => l.text), ["A1"]);
  const titles = (route: string) => checkAirways(route, sector).map((c) => c.title);
  assert.deepEqual(titles("AAAAA Z1 BBBBB/N0480F350 DCT CCCCC"), ["Airways are valid"]);
  assert.deepEqual(titles("AAAAA1A Z1 CCCCC"), ["CCCCC is not on Z1"]);
  assert.deepEqual(titles("AAAAA Z1 FARAW"), ["Airways are valid"], "unknown fix is outside coverage");
  assert.deepEqual(titles("AAAAA L999 BBBBB"), []);
});

import assert from "node:assert/strict";
import test from "node:test";
import data from "../data/vrmm.json";
import { distanceNm, exitTrack, parseWind, trueBearing, windComponents } from "../src/geo";
import { applyAmendment, freeStands, isLevelValid, nearestStand, parseLevel, parseRoute, planVersion, reviewPlan, standsOverlap, suggestSquawk } from "../src/rules";
import type { Airport, Flight, FlightPlan, LatLon } from "../src/types";

const vrmm = data as Airport;
const plan = (over: Partial<FlightPlan>): FlightPlan => ({
  callsign: "TST1", rules: "I", aircraft: "B77W", equipment: "B77W/H-SDE2E3FGHIJ1RWXY/LB1D1", departure: "VRMM",
  arrival: "OMDB", level: "36000", route: "ELBET L894 KITAL", remarks: "PBN/A1B1C1D1L1O1S2", ...over,
});
const titles = (p: Partial<FlightPlan>, rwy = "36") => reviewPlan(vrmm, plan(p), rwy).checks.filter((c) => c.severity !== "ok").map((c) => c.title);

test("good plan passes and gets the runway's SID", () => {
  assert.deepEqual(titles({}), []);
  assert.equal(reviewPlan(vrmm, plan({}), "36").sid?.name, "ELBET 1A");
  assert.equal(reviewPlan(vrmm, plan({}), "18").sid?.name, "ELBET 1B");
});

test("live example: SID and route do not join", () => {
  const p = { arrival: "WADD", level: "35000", route: "TENIV1A/36 GOKAM P756 RUXER/N0491F370 P756 OBDAL" };
  assert.deepEqual(titles(p), ["Route does not join the SID"]);
  assert.match(reviewPlan(vrmm, plan(p), "36").checks[0]!.detail, /GOKAM 2A/);
});

test("an amendment applies until the published plan changes", () => {
  const filed = plan({ arrival: "WADD", level: "35000", route: "TENIV1A/36 GOKAM P756 RUXER" });
  const amendment = { from: planVersion(filed), route: "TENIV1A TENIV P756 RUXER", level: "35000" };
  assert.equal(reviewPlan(vrmm, applyAmendment(filed, amendment), "36").worst, "ok");
  const refiled = { ...filed, route: "GOKAM P756 RUXER" };
  assert.equal(applyAmendment(refiled, amendment), refiled);
});

test("wrong-runway, withdrawn and unknown SIDs", () => {
  assert.deepEqual(titles({ route: "ELBET1B L894 KITAL" }), ["ELBET 1B is for runway 18"]);
  assert.deepEqual(titles({ route: "NASIM1A L894 KITAL" }), ["NASIM 1A is not a VRMM SID"]);
  assert.deepEqual(titles({ route: "ELBET9Z L894 KITAL" }), ["ELBET 9Z is not published"]);
  assert.deepEqual(titles({ route: "KITAL N629 TARDI" }), ["No SID matches this route"]);
});

test("route parsing", () => {
  assert.deepEqual(parseRoute("N0480F360 DCT ELBET L894 KITAL"), { firstFix: "ELBET" });
  assert.deepEqual(parseRoute("MLE L894 ELBET"), { firstFix: "ELBET" });
  assert.deepEqual(parseRoute("VRMM/36 TENIV1A TENIV P756", "VRMM"), { sid: { fix: "TENIV", name: "TENIV 1A" }, firstFix: "TENIV" });
});

test("levels", () => {
  assert.equal(parseLevel("FL350"), 350); assert.equal(parseLevel("35000"), 350); assert.equal(parseLevel("350"), 350);
  assert.equal(parseLevel(""), undefined);
  for (const l of [290, 330, 410, 450, 490]) assert.ok(isLevelValid(l, "odd") && !isLevelValid(l, "even"), String(l));
  for (const l of [280, 340, 400, 430, 470]) assert.ok(isLevelValid(l, "even") && !isLevelValid(l, "odd"), String(l));
  assert.ok(!isLevelValid(420, "even") && !isLevelValid(420, "odd"));
  assert.deepEqual(titles({ level: "35000" }), ["FL350 is wrong for westbound track"]);
});

test("equipment", () => {
  assert.deepEqual(titles({ equipment: "B77W/H-SDE2FG/LB1" }), ["Not RVSM approved"]);
  assert.deepEqual(titles({ remarks: "" }), ["RNAV 1 not shown in plan"]);
});

test("squawks stay octal, in range and unused", () => {
  assert.equal(suggestSquawk(["7400", "7447"], new Set(["7401"])), "7402");
  assert.equal(suggestSquawk(["7406", "7411"], new Set(["7407"])), "7410");
  assert.equal(suggestSquawk(["7400", "7401"], new Set(["7401"])), undefined);
});

test("stands", () => {
  assert.ok(standsOverlap("5", "5L") && standsOverlap("5R", "5") && !standsOverlap("5L", "5R") && !standsOverlap("1", "A1"));
  assert.deepEqual(freeStands(vrmm, "A388", ["1L"]).map((s) => s.id), ["2"]);
});

test("wind picks the into-wind runway", () => {
  const wind = parseWind("VRMM 300600Z 36009KT 330V030 9999")!;
  assert.deepEqual(windComponents(wind, 0), { head: 9, cross: 0 });
  assert.equal(windComponents(wind, 180).head, -9);
});

test("data: every waypoint exists, and exits lie on their published radials", () => {
  for (const p of [...vrmm.sids, ...vrmm.stars]) for (const w of p.path) assert.ok(vrmm.waypoints[w], `${p.name} ${w}`);
  for (const fix of ["ESKOL", "KAGUM", "AQAXA", "DOPDO", "ATISA"]) {
    const vor: LatLon = [vrmm.vor.lat, vrmm.vor.lon];
    const bearing = (trueBearing(vor, vrmm.waypoints[fix] as LatLon) + 3) % 360;
    assert.ok(Math.abs(bearing - exitTrack(vrmm, fix)!) < 2.5, `${fix} ${bearing}`);
    assert.ok(distanceNm(vor, vrmm.waypoints[fix] as LatLon) > 40);
  }
});

test("stand detection uses the nose, not the middle of the aircraft", () => {
  const parked = (stand: { lat: number; lon: number }, type: string, half: number, east = 1): Flight => ({
    plan: { callsign: "X", rules: "I", aircraft: type, equipment: "", departure: "VRMM", arrival: "VOBL", level: "", route: "", remarks: "" },
    position: { lat: stand.lat, lon: stand.lon + (east * half) / 111_000, altitude: 7, groundspeed: 0, heading: east > 0 ? 270 : 90 },
  });
  for (const s of vrmm.stands.filter((x) => x.apron === "Main" && !/\d[LR]$/.test(x.id))) {
    const [type, half] = s.size === "narrow" ? ["A20N", 20] as const : ["B77W", 35] as const;
    assert.equal(nearestStand(vrmm, parked(s, type, half))?.id, s.id);
  }
  const taxilane = parked({ lat: 4.1885, lon: 73.5284 }, "A20N", 0);
  taxilane.position!.heading = 180;
  assert.equal(nearestStand(vrmm, taxilane), undefined, "stopped on the taxilane is not on a stand");
});

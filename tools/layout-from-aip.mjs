// Turns points read off the AIP aerodrome chart (VRMM AD 2-17, rendered 2576 px wide, north to the
// left) into coordinates. Edit the pixel positions and rerun: node tools/layout-from-aip.mjs
// Never add data taken from GNG/EuroScope sector files here: their licence forbids redistribution.
import { writeFile } from "node:fs/promises";

const SOUTH_X = 2121, NORTH_X = 422, RUNWAY_Y = 597.5;
const M_PER_PX = 3400 / (SOUTH_X - NORTH_X);
const M_PER_LAT = 110574, M_PER_LON = 111320 * Math.cos((4.19 * Math.PI) / 180);
const SOUTH_LAT = 4.185125 - 363 / M_PER_LAT; // runway 36 threshold is displaced 363 m
const RUNWAY_LON = 73.531008;
const at = ([x, y]) => [
  +(SOUTH_LAT + ((SOUTH_X - x) * M_PER_PX) / M_PER_LAT).toFixed(6),
  +(RUNWAY_LON + ((RUNWAY_Y - y) * M_PER_PX) / M_PER_LON).toFixed(6),
];
const R = RUNWAY_Y;
const nodes = {
  AS: [2310, 727], A9: [2292, 727], A8: [2157, 729], A7: [1957, 731], A6: [1888, 732], A5: [1840, 733], A4: [1710, 735], A3: [1650, 736], AN: [1628, 736],
  C9: [2292, 686], C8: [2157, 688], CD7: [2113, 689], C7: [1957, 692], CD6: [1920, 693], C6: [1888, 693], C5: [1840, 694], C4: [1710, 697],
  CD5: [1665, 698], C3: [1650, 698], CD4: [1290, 706], CF: [1284, 706], CG: [1216, 707], CD3: [915, 712], CN: [680, 713], CD2: [605, 693], CD1: [450, 650], D1N: [430, 630],
  R7: [2113, R], R6: [1920, R], R5: [1665, R], R4: [1290, R], R3: [915, R], R2: [605, R], R1: [430, R],
  RE: [1957, R], EF: [1957, 495], EN: [1795, 491], NF: [1284, 757], NG: [1216, 757],
};
const taxiways = [
  ["A", "AS", "A9", "A8", "A7", "A6", "A5", "A4", "A3", "AN"],
  ["B9", "A9", "C9"], ["B8", "A8", "C8"], ["B7", "A7", "C7"], ["B6", "A6", "C6"], ["B5", "A5", "C5"], ["B4", "A4", "C4"], ["B3", "A3", "C3"],
  ["C", "C9", "C8", "CD7", "C7", "CD6", "C6", "C5", "C4", "CD5", "C3", "CD4", "CF", "CG", "CD3", "CN", "CD2"],
  ["D1", "CD2", "CD1", "D1N", "R1"], ["D2", "CD2", "R2"], ["D3", "CD3", "R3"], ["D4", "CD4", "R4"], ["D5", "CD5", "R5"], ["D6", "CD6", "R6"], ["D7", "CD7", "R7"],
  ["E", "RE", "EF"], ["Lane F", "EF", "EN"], ["F", "CF", "NF"], ["G", "CG", "NG"], ["North Apron", "NF", "NG"],
];
const aprons = {
  "Main Apron": [[1617, 722], [2313, 714], [2313, 800], [1815, 806], [1813, 783], [1617, 784]],
  "South GA": [[2320, 655], [2375, 652], [2420, 705], [2400, 745], [2325, 775], [2313, 714]],
  "East Apron": [[1775, 502], [1788, 430], [1980, 430], [1980, 502]],
  "North Apron": [[1150, 758], [1350, 758], [1350, 790], [1152, 790]],
  "North GA": [[927, 728], [1168, 728], [1168, 755], [927, 757]],
};
const buildings = {
  "New Terminal": [[1818, 815], [2078, 810], [2078, 825], [2005, 845], [2003, 857], [1818, 857]],
  "International": [[1712, 795], [1795, 792], [1795, 855], [1750, 858], [1712, 820]],
  "Domestic": [[1604, 790], [1705, 795], [1705, 815], [1604, 822]],
  "Cargo": [[1197, 804], [1277, 804], [1277, 829], [1197, 829]],
};
const shapes = (o) => Object.entries(o).map(([name, ring]) => ({ name, ring: ring.map(at) }));
const layout = {
  source: "Maldives AIP aerodrome chart VRMM AD 2-17, 10 JUL 25",
  runway: { south: at([SOUTH_X, R]), north: at([NORTH_X, R]), widthM: 60, lengthM: 3400 },
  nodes: Object.fromEntries(Object.entries(nodes).map(([k, p]) => [k, at(p)])),
  taxiways: taxiways.map(([name, ...path]) => ({ name, path })),
  aprons: shapes(aprons), buildings: shapes(buildings),
};
await writeFile("data/vrmm-layout.json", JSON.stringify(layout).replace(/("(?:runway|nodes|taxiways|aprons|buildings)":)/g, "\n$1") + "\n");

/** Amend plan, check a plan, and settings. */
import { $, button, el } from "./dom";
import { dismissed } from "./list";
import { practiceFlights } from "./practice";
import { render } from "./refresh";
import { planVersion } from "./rules";
import { parseSector } from "./sector";
import { forgetSector, memo, save, saved, storeSector } from "./state";
import { airport, home, live, onTraffic, publishedFlights } from "./traffic";
import type { Flight, FlightPlan } from "./types";

let amending = "";
export function openAmend(plan: FlightPlan) {
  amending = plan.callsign;
  const dialog = $<HTMLDialogElement>("amend");
  dialog.querySelector("input")!.value = plan.level;
  dialog.querySelector("textarea")!.value = plan.route;
  dialog.showModal();
}
const formText = (form: EventTarget | null, name: string) => String(new FormData(form as HTMLFormElement).get(name) ?? "").trim().replace(/\s+/g, " ").toUpperCase();

$("amend").addEventListener("submit", (e) => {
  const published = publishedFlights().find((f) => f.plan.callsign === amending)?.plan;
  if (published) memo(amending).amendment = { from: planVersion(published), route: formText(e.target, "route"), level: formText(e.target, "level") };
  save();
  render();
});
$("manual").addEventListener("submit", (e) => {
  const text = (name: string) => formText(e.target, name);
  const flight: Flight = {
    plan: {
      callsign: text("callsign"), rules: text("rules"), aircraft: text("aircraft"), equipment: "", departure: airport.icao,
      arrival: text("arrival"), level: text("level"), route: text("route"), remarks: text("rnav") ? "PBN/D1" : "",
    },
  };
  live.manual = [flight, ...live.manual.filter((m) => m.plan.callsign !== flight.plan.callsign)];
  (memo(flight.plan.callsign).since ??= {}).Waiting ??= Date.now();
  live.selected = flight.plan.callsign;
  if (saved.position === "TWR" || saved.position === "APP") saved.position = "DEL";
  (e.target as HTMLFormElement).reset();
  render();
});

function renderSettings(message = "") {
  const body = $("settingsBody");
  const number = (label: string, value: number, max: number, change: (n: number) => void) => {
    const node = el("input", { type: "number", min: 1, max, step: 1, value }) as HTMLInputElement;
    node.addEventListener("change", () => { const n = Number(node.value); if (n >= 1 && n <= max) { change(n); save(); render(); } });
    return el("label", {}, label, node);
  };
  const taxi = el("select", {}, ...([["GND", "Ground"], ["TWR", "Tower (AIP)"]] as const).map(([v, text]) => el("option", { value: v, selected: v === saved.taxiBy }, text))) as HTMLSelectElement;
  taxi.addEventListener("change", () => { saved.taxiBy = taxi.value as typeof saved.taxiBy; save(); render(); });
  const sound = el("input", { type: "checkbox", checked: saved.sound }) as HTMLInputElement;
  sound.addEventListener("change", () => { saved.sound = sound.checked; save(); });
  const files = el("input", { type: "file", multiple: true, accept: ".sct,.ese", "aria-label": "Sector files" }) as HTMLInputElement;
  files.addEventListener("change", async () => {
    try {
      const read = async (ending: string) => {
        const file = [...(files.files ?? [])].find((x) => x.name.toLowerCase().endsWith(ending));
        return file ? new TextDecoder("windows-1252").decode(await file.arrayBuffer()) : "";
      };
      const sct = await read(".sct");
      if (!sct) return renderSettings("Choose the .sct file, and the .ese file with it for labels.");
      const parsed = parseSector(sct, await read(".ese"), airport.icao, home);
      if (!parsed.polygons.length && !parsed.fixes.length) return renderSettings(`That file has no ${airport.icao} data.`);
      live.sector = parsed;
      renderSettings(storeSector(parsed) ? "Loaded and remembered on this computer." : "Loaded for this session. The browser would not store it.");
      render();
    } catch { renderSettings("Could not read that file."); }
  });
  body.replaceChildren(
    el("div", { class: "grid" },
      number("Similar-route departures, minutes", saved.routeMinutes, 10, (n) => { saved.routeMinutes = n; }),
      number("Arrival spacing, NM", saved.arrivalNm, 20, (n) => { saved.arrivalNm = n; }),
      el("label", {}, "Taxi clearance from", taxi)),
    el("p", { class: "note" }, "Set these to SRM's values. ICAO wake spacing is used instead when it is larger."),
    el("label", { class: "tick" }, sound, " Play a sound for new alerts"),
    el("h3", {}, "EuroScope sector files"),
    el("p", { class: "note" }, live.sector ? `Loaded: ${live.sector.name}` : "Load your own .sct and .ese for the detailed airfield map and airway checks. They stay on this computer."),
    files, message ? el("p", { role: "status" }, message) : "",
    live.sector ? el("div", { class: "actions" }, button("Remove sector files", () => { live.sector = undefined; forgetSector(); renderSettings("Removed."); render(); })) : "",
    el("h3", {}, "Session"),
    el("div", { class: "actions" }, button("Clear all stages and notes", () => { saved.memos = {}; saved.departures = []; live.events = []; dismissed.clear(); onTraffic([]); renderSettings("Cleared."); render(); })));
}
$("openSettings").addEventListener("click", () => { renderSettings(); $<HTMLDialogElement>("settings").showModal(); });
$("openManual").addEventListener("click", () => $<HTMLDialogElement>("manual").showModal());
for (const node of document.querySelectorAll("[data-close]")) node.addEventListener("click", () => node.closest("dialog")!.close());
$("practice").addEventListener("click", () => {
  live.practice = live.practice ? undefined : practiceFlights();
  for (const f of practiceFlights()) delete saved.memos[f.plan.callsign];
  saved.departures = [];
  live.selected = undefined;
  live.events = [];
  onTraffic([]);
  $("practice").textContent = live.practice ? "Back to live" : "Practice";
  render();
});

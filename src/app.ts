/** Starts the page: header, map, redraws, shortcuts and timers. */
import "./dialogs";
import { renderDetail } from "./detail";
import { $, button, clock, el } from "./dom";
import { fetchMetar, fetchSnapshot, type Snapshot } from "./feed";
import { parseWind, windComponents } from "./geo";
import { taxiRoute } from "./ground";
import { renderAlerts, renderList } from "./list";
import { defaultView, drawAirfield, drawProcedures, enablePanZoom, type MapView } from "./map";
import { onRender } from "./refresh";
import { freeStands } from "./rules";
import { POSITIONS, save, saved, type Position } from "./state";
import { airport, flights, holdFor, isDeparture, kind, layout, live, occupiedStand, onGround, onTraffic, publishedFlights, review, select, standName, standOf, starFor } from "./traffic";

type ViewName = "Airfield" | "Procedures";
let viewName: ViewName = saved.position === "APP" ? "Procedures" : "Airfield";
const views: Record<ViewName, MapView> = { Airfield: defaultView(), Procedures: defaultView() };

function pressGroup(id: string, options: readonly string[], current: string, pick: (value: string) => void) {
  $(id).replaceChildren(...options.map((o) => button(o, () => { pick(o); save(); render(); }, { "aria-pressed": o === current })));
}

function renderHeader() {
  pressGroup("positions", POSITIONS, saved.position, (p) => { saved.position = p as Position; viewName = p === "APP" ? "Procedures" : "Airfield"; });
  pressGroup("runways", airport.runways.map((r) => r.id), saved.runway, (r) => { saved.runway = r; });
  pressGroup("views", ["Airfield", "Procedures"], viewName, (v) => { viewName = v as ViewName; });
  const wind = parseWind(live.metar);
  const qnh = qnhOf(live.metar);
  const active = airport.runways.find((r) => r.id === saved.runway)!;
  const weather = $("weather");
  weather.replaceChildren(el("strong", {}, qnh ? `QNH ${qnh}` : "No QNH"), ` ${live.metar.replace(/^VRMM\s+/, "") || "No METAR"}`);
  if (wind) {
    const { head, cross } = windComponents(wind, active.trueHeading);
    if (head < 0) weather.append(el("span", { class: "hint" }, `Tailwind ${-head} kt on ${active.id}`));
    else if (cross >= 15) weather.append(el("span", { class: "hint" }, `Crosswind ${cross} kt`));
  }
  const stations = live.snapshot?.stations ?? [];
  const atis = live.snapshot && atisLetter(live.snapshot);
  const online = stations.filter((s) => !s.callsign.endsWith("_ATIS")).map((s) => s.callsign.replace(`${airport.icao}_`, ""));
  const age = live.snapshot ? Math.round((Date.now() - live.snapshot.updated.getTime()) / 1000) : undefined;
  const stale = live.feedError || (age !== undefined && age > 120);
  const feed = $("feed");
  feed.className = stale ? "bad" : "";
  feed.textContent = [online.length ? `Online: ${online.join(", ")}` : "", atis ? `ATIS ${atis}` : "", stale ? (age !== undefined ? `Traffic is ${Math.max(1, Math.round(age / 60))} min old` : "Traffic offline") : ""].filter(Boolean).join("   ");
}

function renderMap() {
  const f = flights().find((x) => x.plan.callsign === live.selected);
  const svg = $<SVGSVGElement>("svg");
  const located = flights().filter((x) => x.position);
  if (viewName === "Airfield") {
    const ground = located.filter(onGround);
    const busy = ground.map(occupiedStand).filter((s): s is string => !!s);
    const arriving = f && !isDeparture(f);
    const stand = f && standOf(f);
    drawAirfield(svg, {
      airport, layout, sector: live.sector, traffic: ground, runway: saved.runway, busy, selected: live.selected, view: views.Airfield,
      free: arriving ? freeStands(airport, f.plan.aircraft, busy.filter((s) => s !== standName(f))).map((s) => s.id) : [],
      route: f && stand && (onGround(f) || arriving) ? taxiRoute(layout, stand, arriving ? airport.defaultExit[saved.runway]![kind(f)] : holdFor(f)) : undefined,
    });
  } else {
    const inbound = f ? !isDeparture(f) : saved.position === "APP";
    drawProcedures(svg, {
      airport, selected: live.selected, view: views.Procedures, traffic: located.filter((x) => !onGround(x)),
      procedures: (inbound ? airport.stars : airport.sids).filter((p) => p.runway === saved.runway),
      chosen: f && (inbound ? starFor(f) : review(f).sid),
    });
  }
}

// Rebuilding the page between mouse-down and mouse-up would swallow the click, so wait for it to finish.
let pressing = false, renderWaiting = false;
addEventListener("pointerdown", () => { pressing = true; }, true);
addEventListener("click", () => { pressing = false; }, true); // runs before the button's own handler
for (const type of ["pointerup", "pointercancel"]) {
  addEventListener(type, () => setTimeout(() => { pressing = false; if (renderWaiting) render(); }), true);
}

function render() {
  if (pressing) { renderWaiting = true; return; }
  renderWaiting = false;
  const active = document.activeElement as HTMLElement | null;
  const editing = !!active && $("detail").contains(active) && /^(INPUT|SELECT)$/.test(active.tagName) && (active as HTMLInputElement).type !== "checkbox";
  const focused = active?.dataset?.callsign;
  renderHeader();
  renderAlerts();
  renderList();
  if (!editing) renderDetail(); // never wipe a half-typed value when the feed refreshes
  renderMap();
  if (focused) document.querySelector<HTMLElement>(`[data-callsign="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

// ---- Map controls, shortcuts and timers ----

const zoomAt = enablePanZoom($<SVGSVGElement>("svg"), () => views[viewName], renderMap);
$("zoomIn").addEventListener("click", () => zoomAt(1.4, 0, 0));
$("zoomOut").addEventListener("click", () => zoomAt(1 / 1.4, 0, 0));
$("zoomReset").addEventListener("click", () => { views[viewName] = defaultView(); renderMap(); });

addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || document.querySelector("dialog[open]")) return;
  if (e.key === "n") $("nextStep")?.click();
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const list = [...document.querySelectorAll<HTMLElement>("[data-callsign]")].map((x) => x.dataset.callsign!);
    if (!list.length) return;
    e.preventDefault();
    const i = live.selected ? list.indexOf(live.selected) : -1;
    select(list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]!);
    document.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  }
});

const atisLetter = (s: Snapshot) => s.stations.find((x) => x.atisCode)?.atisCode;
const qnhOf = (text: string) => /\bQ(\d{4})\b/.exec(text)?.[1];
const notice = (text: string) => live.events.push({ key: `notice:${text}`, severity: "warning", text, at: Date.now() });

async function refreshTraffic() {
  try {
    const next = await fetchSnapshot(airport.icao, [`${airport.icao}_`, "VRMF_"]);
    const before = live.practice ? [] : publishedFlights();
    const letter = atisLetter(next), old = live.snapshot && atisLetter(live.snapshot);
    if (letter && old && letter !== old) notice(`ATIS is now ${letter}, was ${old}`);
    live.snapshot = next;
    live.feedError = false;
    if (!live.practice) onTraffic(before);
  } catch { live.feedError = true; }
  render();
}
async function refreshMetar() {
  try {
    const next = await fetchMetar(airport.icao);
    const was = qnhOf(live.metar), now = qnhOf(next);
    if (was && now && was !== now) notice(`QNH is now ${now}, was ${was}`);
    live.metar = next;
    render();
  } catch { /* keep the last METAR; its time is in the text */ }
}

function tick() {
  const now = Date.now();
  $("clock").textContent = `${new Date(now).toISOString().slice(11, 19)}Z`;
  for (const n of document.querySelectorAll<HTMLElement>("[data-since]")) n.textContent = `${n.dataset.prefix ?? ""}${clock(now - Number(n.dataset.since))}`;
  let due = false;
  for (const n of document.querySelectorAll<HTMLElement>("[data-until]")) {
    const left = Number(n.dataset.until) - now;
    n.textContent = clock(left);
    if (left <= 0) due = true;
  }
  if (due) render();
}

onRender(render);
tick();
render();
void refreshTraffic();
void refreshMetar();
setInterval(tick, 1000);
setInterval(refreshTraffic, 15_000);
setInterval(refreshMetar, 300_000);
new ResizeObserver(() => renderMap()).observe($("map"));

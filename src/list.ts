/** Alerts and the flight list on the left. */
import { currentAlerts, type Alert } from "./alerts";
import { $, button, clock, el } from "./dom";
import { isOnRunway } from "./ground";
import { render } from "./refresh";
import { parseLevel } from "./rules";
import { arrivalSpacingNm, wakeOf } from "./sequence";
import { peek, saved } from "./state";
import { airport, arrivals, departureWait, distance, flights, isDeparture, isManual, layout, live, onGround, review, select, situation, stageOf, stageSince, standName, type Arrival } from "./traffic";
import type { Flight, Severity, Stage } from "./types";

export const dismissed = new Set<string>();
const announced = new Set<string>();
export const MARK: Record<Severity, string> = { ok: "OK", warning: "Check", error: "Fix plan" };
export const ICON: Record<Severity, string> = { ok: "✓", warning: "!", error: "✕" };

function visibleAlerts(): Alert[] {
  const current = currentAlerts(situation());
  const keys = new Set(current.map((a) => a.key));
  // Forget a dismissal once the situation has cleared, so it can warn again later.
  for (const key of dismissed) if (!keys.has(key) && !live.events.some((e) => e.key === key)) dismissed.delete(key);
  const all = [...current, ...live.events].filter((a) => !dismissed.has(a.key));
  return all.sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error"));
}

function chime(alerts: Alert[]) {
  const fresh = alerts.filter((a) => !announced.has(a.key));
  announced.clear();
  for (const a of alerts) announced.add(a.key);
  if (!fresh.length || !saved.sound) return;
  try {
    const audio = new AudioContext();
    const tone = audio.createOscillator(), volume = audio.createGain();
    tone.frequency.value = fresh.some((a) => a.severity === "error") ? 880 : 587;
    volume.gain.setValueAtTime(0.12, audio.currentTime);
    volume.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
    tone.connect(volume).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.35);
    tone.onended = () => void audio.close();
  } catch { /* no audio device */ }
}

export function renderAlerts() {
  const alerts = visibleAlerts();
  chime(alerts);
  $("alerts").replaceChildren(...alerts.map((a) => el("div", { class: `alert ${a.severity}` },
    el("button", { type: "button", class: "go", onclick: () => { if (a.callsign) select(a.callsign); } }, a.callsign && el("b", {}, `${a.callsign} `), a.text),
    button("Dismiss", () => { dismissed.add(a.key); render(); }, { "aria-label": `Dismiss alert: ${a.callsign ?? ""} ${a.text}` }))));
}

interface Group { name: string; rows: HTMLElement[] }

function strip(f: Flight, options: { order?: number; right?: string; mark?: HTMLElement } = {}): HTMLElement {
  const { plan } = f;
  const departure = isDeparture(f);
  const m = peek(plan.callsign);
  const stage = stageOf(f);
  const worst = departure && stage !== "Departed" ? review(f).worst : undefined;
  const level = parseLevel(plan.level);
  const since = stageSince(f);
  const place = departure ? `to ${plan.arrival || "?"}` : `from ${plan.departure || "?"}`;
  const sub = [`${plan.aircraft || "Type?"}/${wakeOf(f)} ${place}`, departure && level ? (level * 100 <= airport.transitionAltitude ? `${level * 100} ft` : `FL${level}`) : "", departure && !plan.rules.startsWith("V") ? review(f).sid?.name : plan.rules.startsWith("V") ? "VFR" : ""].filter(Boolean).join(", ");
  const mark = options.mark ?? (worst ? el("span", { class: `end mark ${worst}` }, `${ICON[worst]} ${MARK[worst]}`) : el("span", {}));
  const right = options.right ?? [standName(f) ? `Stand ${standName(f)}` : "", since && stage !== "Departed" ? clock(Date.now() - since) : ""].filter(Boolean).join("  ");
  return el("button", { type: "button", class: "strip", "aria-current": plan.callsign === live.selected, "data-callsign": plan.callsign, onclick: () => select(plan.callsign) },
    el("b", {}, options.order ? el("i", {}, `${options.order} `) : undefined, plan.callsign), mark,
    el("span", { class: "sub" }, sub), el("span", { class: "sub end", "data-since": options.right === undefined && since && stage !== "Departed" ? since : undefined, "data-prefix": standName(f) ? `Stand ${standName(f)}  ` : "" }, right),
    m.note ? el("span", { class: "sub note2" }, m.note) : undefined);
}

function arrivalRows(list: Arrival[]): HTMLElement[] {
  const rows: HTMLElement[] = [];
  list.forEach((a, i) => {
    const lead = list[i - 1];
    if (lead) {
      const needed = arrivalSpacingNm(wakeOf(lead.flight), wakeOf(a.flight), saved.arrivalNm);
      const gap = a.miles - lead.miles;
      const tight = gap < needed && a.miles < 80;
      rows.push(el("div", { class: `gap ${tight ? "warning" : ""}` }, `${gap.toFixed(0)} NM behind${tight ? `, needs ${needed}` : ""}`));
    }
    const right = `${Math.round(a.miles)} NM, ${Math.round(a.minutes)} min`;
    const p = a.flight.position!;
    rows.push(strip(a.flight, { order: i + 1, right, mark: el("span", { class: "end sub mono" }, `${Math.round(p.altitude / 100).toString().padStart(3, "0")} ${p.groundspeed}`) }));
  });
  return rows;
}

function groups(): Group[] {
  const all = flights();
  const departures = all.filter((f) => isDeparture(f) && stageOf(f) !== "Departed");
  const connected = departures.filter((f) => f.position || isManual(f));
  const stage = (...stages: Stage[]) => connected.filter((f) => stages.includes(stageOf(f))).sort((a, b) => (stageSince(a) ?? Infinity) - (stageSince(b) ?? Infinity));
  const queue = (name: string, ...stages: Stage[]): Group => ({ name, rows: stage(...stages).map((f, i) => strip(f, { order: i + 1 })) });
  const plain = (name: string, list: Flight[]): Group => ({ name, rows: list.map((f) => strip(f)) });
  const landed = all.filter((f) => !isDeparture(f) && onGround(f));
  const inbound = arrivals();
  const within = (nm: number) => arrivalRows(inbound.filter((a) => a.miles <= nm));
  const departed = all.filter((f) => isDeparture(f) && stageOf(f) === "Departed" && distance(f) <= 150).sort((a, b) => distance(a) - distance(b));
  switch (saved.position) {
    case "DEL": return [
      queue("Waiting for clearance", "Waiting"),
      queue("Cleared", "Cleared"),
      plain("Moving", stage("Pushback", "Taxi", "Holding", "Lined up")),
      plain("Filed, not connected", departures.filter((f) => !connected.includes(f))),
    ];
    case "GND": return [
      queue("Waiting for clearance", "Waiting"), queue("Cleared, waiting to push", "Cleared"), queue("Pushback", "Pushback"), queue(saved.taxiBy === "TWR" ? "Taxi, with Tower" : "Taxi", "Taxi"),
      plain("At the runway", stage("Holding", "Lined up")), plain("Landed", landed),
      { name: "Inbound within 100 NM", rows: within(100) },
    ];
    case "TWR": return [
      queue("Lined up", "Lined up"), queue("Holding", "Holding"), queue("Taxi", "Taxi"), plain("Pushback", stage("Pushback")),
      { name: "Inbound within 40 NM", rows: within(40) }, plain("Landed", landed), plain("Departed", departed.filter((f) => distance(f) < 40)),
    ];
    case "APP": return [
      { name: "Arrival sequence", rows: within(400) }, plain("Departed", departed), plain("At the runway", stage("Holding", "Lined up")),
      { name: "Inbound, further away", rows: inbound.filter((a) => a.miles > 400).map((a) => strip(a.flight, { right: `${Math.round(a.miles)} NM` })) },
      plain("Not departed yet", all.filter((f) => !isDeparture(f) && f.position && !onGround(f) && f.position.groundspeed < 50)),
    ];
  }
}

function runwayPanel(): HTMLElement {
  const occupying = flights().filter((f) => isOnRunway(layout, f));
  const next = arrivals()[0];
  const ready = flights().filter((f) => isDeparture(f) && ["Lined up", "Holding"].includes(stageOf(f)) && onGround(f))
    .sort((a, b) => Number(stageOf(b) === "Lined up") - Number(stageOf(a) === "Lined up") || (stageSince(a) ?? 0) - (stageSince(b) ?? 0))[0];
  const wait = ready && departureWait(ready);
  return el("div", { class: "runway" },
    el("div", {}, el("strong", {}, `Runway ${saved.runway}`), el("span", { class: `mark ${occupying.length ? "warning" : "ok"}` }, occupying.length ? ` In use: ${occupying.map((f) => f.plan.callsign).join(", ")}` : " Clear")),
    el("div", { class: "sub" }, next && next.miles < 100 ? `Next arrival ${next.flight.plan.callsign} in ${Math.round(next.minutes)} min` : "No arrival within 100 NM"),
    ready && el("div", {}, `${ready.plan.callsign}: `, wait && wait.ms > 0
      ? el("strong", { class: "mark warning", "data-until": Date.now() + wait.ms }, clock(wait.ms))
      : el("strong", { class: "mark ok" }, "Spacing met"),
      wait && el("span", { class: "sub" }, ` ${wait.text}`)));
}

export function renderList() {
  const shown = groups().filter((g) => g.rows.length);
  const nodes: (HTMLElement)[] = [];
  if (saved.position === "TWR") nodes.push(runwayPanel());
  for (const g of shown) nodes.push(el("h3", { class: "group" }, g.name), ...g.rows);
  if (!shown.length) {
    nodes.push(el("p", { class: "empty" }, live.snapshot || live.practice ? `No ${airport.icao} traffic for ${saved.position} right now.` : live.feedError ? "Could not load VATSIM traffic. Retrying." : "Loading VATSIM traffic…"));
  }
  $("strips").replaceChildren(...nodes);
  $("listTitle").textContent = live.practice ? "Practice flights" : "Live flights";
}

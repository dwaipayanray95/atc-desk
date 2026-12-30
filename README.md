# ATC-Desk

A controller's desk for VATSIM. It covers DEL, GND, TWR and APP at Velana (VRMM), for the Sri Lanka & Maldives vACC.

**For flight simulation only. Never use it for real aviation.**

## Use it

Open `dist/atc-desk.html` in a browser. There is nothing to install. It needs internet for live traffic and weather.

**Practice** loads invented flights, so you can try every feature without being online.

| Position | What it helps with |
| --- | --- |
| DEL | Clearance queue with waiting times, flight plan checks, ready-to-read clearance, squawk, readback checklist |
| GND | Everything in DEL, plus pushback conflicts, taxi routes, stands and inbound traffic |
| TWR | Runway occupied or clear, departure spacing countdown, next arrival |
| APP | Arrival order with track miles, landing time, spacing and descent profile, free stands |

- **Flight plan checks:** SID, runway, level for direction, RVSM and RNAV 1. With your sector files, airways too.
- **Alerts:** new departures, changed plans, wrong or duplicate squawks, emergency codes, blocked stands, pushback conflicts, an occupied runway on short final, old-runway clearances after a runway change, and new QNH or ATIS.
- **Shortcuts:** up and down arrows pick a flight, `N` moves it to the next stage.
- **Settings:** who gives taxi clearance, spacing values, alert sound, sector files, clear session.

Stages, stands, notes and amendments are stored in your browser. They are not sent to EuroScope or other controllers.

## Sector files

In Settings, load your own EuroScope `.sct` and `.ese` for the detailed airfield map and airway checks. They are read and kept only on your computer.

**Never commit sector files, or data taken from them.** Their licence forbids copying and redistribution. The built-in map comes only from the AIP.

## Limits

- Traffic updates about every 15 seconds. Runway, pushback and spacing warnings can be late or miss something. **Always look at the scope.**
- Route changes made in EuroScope may not appear in VATSIM's public feed. Use **Amend plan** to match them.
- Taxi routes are the shortest path. They do not know about other traffic, closures or wingspan limits.
- Initial climb is not in the AIP pages used, so you type it. Departure and arrival spacing defaults (2 minutes, 5 NM) are placeholders for SRM's values.
- Landing times assume normal speed reductions.

## Data

- `data/vrmm.json`: Maldives AIP, VRMM AD 2. In the AQAXA 1B table one track (183°) disagrees with its own coordinates and chart (118°). The coordinates are used.
- `data/vrmm-layout.json`: traced from the AIP aerodrome chart by `tools/layout-from-aip.mjs`. Tests check it against the declared distances.
- `data/airports.txt`: [OurAirports](https://ourairports.com/data/), public domain.
- `data/callsigns.json`: airline callsigns, typed by hand. Please correct any that are wrong.
- Wake spacing: ICAO Doc 4444 categories (J, H, M, L).
- Traffic and METAR: VATSIM's public data feeds.

## Develop

```bash
npm install
```

```bash
npm run check && npm test && npm run build
```

Rules, with no page code, so they are easy to test: `rules.ts` (plan checks, stands), `ground.ts` (taxi, pushback), `sequence.ts` (spacing, arrivals), `alerts.ts`, `clearance.ts` and `sector.ts`.

State: `traffic.ts` (live traffic and flight stages) and `state.ts` (what the browser remembers).

Page: `list.ts`, `detail.ts`, `dialogs.ts`, `map.ts`, and `app.ts`, which starts everything.

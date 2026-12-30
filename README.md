# ATC-Desk

Controller tool for the VATSIM Sri Lanka & Maldives vACC, starting with VRMM. **Flight simulation use only.**

Open `dist/atc-desk.html` in a browser. It reads live flights from VATSIM's public feed.

## Develop

    npm install
    npm run check && npm test
    npm run build

- `data/vrmm.json`: all airport data. Procedure updates go here, not in code.
- `src/rules.ts`: flight plan checks, squawks and stands. Tests in `test/`.
- `src/feed.ts`: VATSIM traffic and METAR. A EuroScope source would sit beside it.
- `src/app.ts`, `src/map.ts`: the screen.

## Data source

Maldives AIP, VRMM AD 2, AIRAC AMDT 3/25 (10 JUL 25). Squawk ranges come from the vACC SRM crib sheet 22.10.10.

The AIP table for AQAXA 1B gives course 183 for MM421 to AQAXA. Its chart and coordinates both give 118, which is used here.

## Not known yet

- Initial climb: neither document gives one, so the controller types it in.
- Level parity uses the track from MLE to the exit fix. Local airway level rules are not included.
- Stand detection is an estimate, since simulator scenery varies.

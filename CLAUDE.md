# Pick 'Em app

A PWA (plain HTML/JS, no build step) for our NFL pick 'em pool, hosted on GitHub Pages from `main`. See README.md for the full picture.

- The pick 'em Google Sheet is the official record. `apps-script.gs` (pasted into the sheet's Apps Script) reads the "Week N" and "Playoffs" tabs and writes picks into each person's column (bold = mortal lock). It enforces PINs, kickoff locks, one lock per week (per round in the playoffs) and hides picks until kickoff.
- `scoring.js` holds the scoring rules and is shared by the app and the Node tools. The app's score (from ESPN finals) is official; the sheet's hand totals are only checked against it.
- Settings live in `config.json` (players, sheet ID, Apps Script URL, `adjustments` for hand changes to a week's total).
- `data/<season>.json` is the season archive: `NODE_USE_ENV_PROXY=1 node tools/import-sheet.mjs` rebuilds it from the sheet and ESPN. It never stores a pick for a game that hasn't kicked off.
- `node tools/audit.mjs [--colors]` checks the sheet's hand scoring. `node tests/scoring.test.js` runs the tests. If a known scoring difference is fixed in the sheet, re-import and update `known` in the test.
- `data/schedule.json` holds every game's kickoff (from ESPN), refreshed daily by the "Update schedule" Action (`tools/schedule.mjs`). The Apps Script uses it when it can't reach ESPN.
- After changing `apps-script.gs`, the commish must paste it into the sheet's Apps Script and redeploy (Manage deployments → ✏️ → New version). The web app URL stays the same.
- Bump `VERSION` in `sw.js` whenever app code changes. Check changed screens at phone size, in light and dark mode.

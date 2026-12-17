# Pick 'Em app

A PWA (plain HTML/JS, no build step) for our NFL pick 'em pool, hosted on GitHub Pages from `main`. See README.md for the full picture.

- The app replaces the Google Sheet; the sheet is only its database. `apps-script.gs` (pasted into the sheet's Apps Script) reads the "Week N" and "Playoffs" tabs and writes picks into each person's column (bold = mortal lock). It enforces PINs, kickoff locks, one lock per week (per round in the playoffs) and hides picks until kickoff. It also copies posted lines from `data/lines/<season>.json` into the tabs (never overwriting a line), and handles the Commish page's actions (`admincheck`, `setline`, `post`, `adjust`, `unadjust`, `reset`) with `ADMIN_CODE`. Score adjustments live in its "Adjustments" tab.
- Lines post every Wednesday at noon ET, or 24 hours before the first kickoff in a week that starts on a Wednesday (`postAt` in `scoring.js`, used by the tool and the app): `tools/post-lines.mjs` via `.github/workflows/lines.yml`, for weeks from `appLinesFrom` on. App weeks 19 to 22 are the playoff rounds in `data/lines` and `data/schedule.json`; in the sheet and the app they're all the one "Playoffs" tab (week 19), split by round.
- `scoring.js` holds the scoring rules and is shared by the app and the Node tools. The app's score (from ESPN finals) is official; the sheet's hand totals are only checked against it.
- Settings live in `config.json` (players, sheet ID, Apps Script URL, `adjustments` for hand changes to a week's total).
- `data/<season>.json` is the season archive: `NODE_USE_ENV_PROXY=1 node tools/import-sheet.mjs` rebuilds it from the sheet and ESPN. It never stores a pick for a game that hasn't kicked off.
- `node tools/audit.mjs [--colors]` checks the sheet's hand scoring. `node tests/scoring.test.js` runs the tests. If a known scoring difference is fixed in the sheet, re-import and update `known` in the test.
- `data/schedule.json` holds every game's kickoff (from ESPN), refreshed daily by the "Update schedule" Action (`tools/schedule.mjs`). The Apps Script uses it when it can't reach ESPN.
- After changing `apps-script.gs`, the commish must paste it into the sheet's Apps Script and redeploy (Manage deployments → ✏️ → New version). The web app URL stays the same.
- Bump `VERSION` in `sw.js` whenever app code changes. Check changed screens at phone size, in light and dark mode.

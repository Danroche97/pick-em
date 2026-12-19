# Pick 'Em

A phone app for our NFL pick 'em, served by GitHub Pages at `https://danroche97.github.io/pick-em/`. It's a web app that installs to the home screen (iPhone: Safari → Share → Add to Home Screen; Android: Chrome → ⋮ → Install app), so there's no App Store and nothing to pay for. Plain HTML and JavaScript, no build step.

The app is the main way to make picks, and the Google Sheet stays the official record: every app pick is saved into it, final scores are filled into each week's Results column, and anyone who prefers can still type picks straight into the sheet (the app reads them). A pick typed into the sheet after its game kicked off gets a note on the cell saying when. For that, the sheet must be shared as "Anyone with the link: Editor".

- **Lines post by themselves** every Wednesday at noon ET, or 24 hours before the first kickoff in a week that starts with a Wednesday game (from Week 16 of 2026, `appLinesFrom` in `config.json`): the **Post lines** Action saves ESPN's line (DraftKings) for each of that week's games to `data/lines/<season>.json`, and the script copies them into that week's tab the next time anyone opens the app. A game with no line at noon gets one as soon as ESPN has it, before kickoff. A posted line never changes.
- Picks are saved into each person's column (bold = mortal lock). Everything is scored from ESPN's final scores.
- The commish has a **Commish page** (👤 → Commish page, needs `ADMIN_CODE`): fix a line before kickoff, get the lines from ESPN right now if the Action is late, add or remove score adjustments, and reset PINs.

## Screens

- **Picks:** this week's games. Make or change your pick and your mortal lock until each game kicks off. Everyone's picks show on each game (set `"hidePicks": true` in `config.json` to hide them until kickoff), with points live once it starts.
- **Weeks:** any week as a grid, coloured like the sheet (red = underdog won, blue = covered, yellow = favorite won, 🔒 = lock), with totals.
- **Standings:** the leaderboard, the season in thirds, week by week, bragging rights, the preseason playoff picks (scored live from ESPN's seeds), and a **Sheet check** listing every week where the sheet's hand-typed total differs from the app's. The app's score is official (decided Dec 2026).
- **Preseason:** everyone's division-winner and wild-card picks (from the Standings tab), each with its live chance from ESPN's Football Power Index, plus each person's expected bonus points.
- **Survivor:** the survivor pool, worked out from ESPN results.
- **History:** every season on record (2015 on, from the old sheets) plus this one so far: champions, the all-time table, records (best and worst weeks, streaks, mortal lock runs, biggest upsets called), how the group does when it agrees, teams, and a page for each person with their finishes and head-to-head record.
- **Rules:** scoring and how picks work.

## Setup (once, about 10 minutes)

0. **Put it online.** In this repo: Settings → Pages → Build and deployment → Source: *Deploy from a branch*, branch `main`, folder `/ (root)`. The app is live at the address above a minute later.
1. **Connect the sheet.** Open the pick 'em sheet → Extensions → Apps Script. Paste in `apps-script.gs`, change `ADMIN_CODE`, then Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone). Copy the URL into `config.json` → `appsScriptUrl`.
2. **Everyone picks their name** (👤 in the app) and chooses a 4 to 8 digit PIN. The PIN is what stops someone else from changing your picks. Forgotten PINs: the commish resets them on the Commish page.
3. Optional: once everyone's using the app, set the sheet back to private (Share → Restricted). The script still reads and writes it. Leave link-viewing on if you want to keep running `tools/import-sheet.mjs` and `tools/audit.mjs`.

Until step 1 is done, the app is read-only and shows the saved copy in `data/2026.json`.

## What the script enforces

- Only you can change your picks (name + PIN).
- No picking, changing or clearing a pick once that game kicks off (ESPN's kickoff time).
- One mortal lock a week (one per round in the playoffs). You can move it until the game it's on kicks off.
- Everyone sees everyone's picks. With `"hidePicks": true` in `config.json`, nobody sees anyone else's pick (or lock) on a game until it kicks off. The script reads the setting within the hour; no redeploy needed.
- No pick by kickoff is an automatic L (0 points, no lock penalty).

## Scoring

| | Pick | 🔒 Lock |
|---|---|---|
| Underdog wins straight up (ML) | 3 | 6 |
| Covers the spread | 2 | 4 |
| Favorite wins straight up (ML) | 1 | 2 |
| Wrong / no pick | 0 | -3 |

A pick is "TEAM -3.5" / "TEAM +3.5" (against the spread) or "TEAM ML" / just "TEAM" (straight up). Preseason playoff picks: 3 points for the right team in the right spot, 1 for a playoff team in the wrong spot. They count once Week 18 is over.

## Commish

- Score adjustments are added on the Commish page (they're kept in the sheet's "Adjustments" tab). `adjustments` in `config.json` works too:
  `{"week": 8, "name": "Jerry", "pts": -4, "note": "Kept the sheet's score"}`
- Lines: `tools/post-lines.mjs` (run by `.github/workflows/lines.yml` every half hour on Tuesdays and Wednesdays, posting once the week's post time from `postAt` in `scoring.js` has passed, and every 3 hours Thursday to Sunday to fill in missing lines). Run the **Post lines** Action by hand with "force" ticked to post the next week now. The script fills the empty "Week N" template tab (and, in the playoffs, the rows under each round's heading in the "Playoffs" tab), adding rows if a week has more games than the template. If a tab is missing, add it like the others.
- If lines don't show up: in the Apps Script editor, run `syncNow`, or use "Get lines from ESPN now" on the Commish page.
- `NODE_USE_ENV_PROXY=1 node tools/import-sheet.mjs` refreshes `data/2026.json` from the sheet and ESPN (the archive and the read-only fallback). With `hidePicks` on, it never saves a pick for a game that hasn't kicked off.
- `data/schedule.json` (every kickoff, from ESPN) is refreshed daily by the **Update schedule** Action. The sheet's script uses it as a backup when Google can't reach ESPN.
- `node tools/audit.mjs [--colors]` checks the sheet's hand scoring against the app's: mistyped results, picks with the wrong sign, more than one bold pick in a week, and every total that differs.
- `node tests/scoring.test.js` and `node tests/history.test.js` run the tests.
- Old seasons: list each season's sheet under `history` in `config.json` (shared "anyone with the link can view"), then `NODE_USE_ENV_PROXY=1 node tools/import-history.mjs -v` rebuilds `data/history.json`. It prints any pick it can't read. Champions and points come from each sheet's standings tab; who was right is checked against ESPN.
- Bump `VERSION` in `sw.js` whenever the app's code changes.

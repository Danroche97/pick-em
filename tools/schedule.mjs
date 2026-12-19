#!/usr/bin/env node
// Writes data/schedule.json: every game's kickoff for the season from ESPN. Weeks 1-18 are the regular
// season; 19 Wild Card, 20 Divisional, 21 Conference, 22 Super Bowl.
// The sheet's Apps Script uses it as a backup when it can't reach ESPN itself, to know when each game
// kicks off (picks lock and become visible then), and to write each final score into the week's Results column.
// The "Update schedule" Action runs this daily, and the "Post lines" Action every few hours from Thursday to Sunday.
//
//   NODE_USE_ENV_PROXY=1 node tools/schedule.mjs [--season 2026]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import S from '../scoring.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const args = process.argv.slice(2), i = args.indexOf('--season'), season = i >= 0 ? +args[i + 1] : CFG.season;
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const real = t => /^[A-Z]{2,3}$/.test(t) && !['TBD', 'AFC', 'NFC'].includes(t);

const jobs = [...Array(18)].map((_, k) => ({week: k + 1, url: `${ESPN}?dates=${season}&seasontype=2&week=${k + 1}`}))
  .concat([[1, 19], [2, 20], [3, 21], [5, 22]].map(([w, wk]) => ({week: wk, url: `${ESPN}?dates=${season}&seasontype=3&week=${w}`})));
const games = [];
for (const j of jobs){
  const r = await fetch(j.url);
  if (!r.ok) throw new Error(`${r.status} ${j.url}`);
  for (const e of (await r.json()).events || []){
    const c = e.competitions[0], a = c.competitors.find(x => x.homeAway === 'away'), h = c.competitors.find(x => x.homeAway === 'home');
    const away = S.team(a.team.abbreviation), home = S.team(h.team.abbreviation);
    if (!real(away) || !real(home)) continue;   // playoff slots not decided yet (TBD)
    const done = c.status.type.completed;
    games.push({week: j.week, away, home, kickoff: e.date, ...(done ? {as: +a.score, hs: +h.score} : {})});
  }
}
if (games.length < 250) throw new Error(`Only ${games.length} games found; not overwriting the schedule`);
const file = path.join(ROOT, 'data', 'schedule.json');
const next = {season, games};
const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
if (old && JSON.stringify({season: old.season, games: old.games}) === JSON.stringify(next)) { console.log('Schedule unchanged'); process.exit(0); }
fs.writeFileSync(file, JSON.stringify({...next, updated: new Date().toISOString()}) + '\n');
console.log(`Wrote data/schedule.json: ${games.length} games`);

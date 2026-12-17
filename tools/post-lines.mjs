#!/usr/bin/env node
// Posts the week's lines: every Wednesday at noon ET (or 24 hours before the first kickoff, in a week that
// starts on a Wednesday), takes ESPN's line (DraftKings) for each game of the
// week with the next kickoff and saves it to data/lines/<season>.json. The sheet's Apps Script builds that
// week's tab from this file, and the lines never move after that.
//
//   node tools/post-lines.mjs            does nothing until the week's post time (S.postAt)
//   node tools/post-lines.mjs --force    posts now (for the "Post lines" Action button)
//   node tools/post-lines.mjs --dry-run  prints what it would post
//
// A game with no line at noon is posted without one; a later run fills it in (until that game kicks off),
// and the commish can set it in the app. A posted line is never changed here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import S from '../scoring.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const args = process.argv.slice(2), force = args.includes('--force'), dry = args.includes('--dry-run');
const season = CFG.season, ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const ROUND = {19: [3, 1], 20: [3, 2], 21: [3, 3], 22: [3, 5]};   // app week → ESPN [seasontype, week]
const real = t => /^[A-Z]{2,3}$/.test(t) && !['TBD', 'AFC', 'NFC'].includes(t);   // skip undecided playoff slots
const now = process.env.PICKEM_NOW ? new Date(process.env.PICKEM_NOW) : new Date();   // PICKEM_NOW: for testing

// ESPN's scoreboard for an app week: teams, kickoff, line
async function espn(week){
  const [type, w] = ROUND[week] || [2, week];
  const r = await fetch(`${ESPN}?dates=${season}&seasontype=${type}&week=${w}`);
  if (!r.ok) throw new Error(`ESPN ${r.status}`);
  return ((await r.json()).events || []).map(e => {
    const c = e.competitions[0], a = c.competitors.find(x => x.homeAway === 'away'), h = c.competitors.find(x => x.homeAway === 'home');
    return {away: S.team(a.team.abbreviation), home: S.team(h.team.abbreviation), kickoff: e.date, line: lineText((c.odds || [])[0]?.details)};
  }).filter(g => real(g.away) && real(g.home)).sort((a, b) => a.kickoff.localeCompare(b.kickoff));
}
// "HOU -6.5" stays; "EVEN"/"PK" → "PK"; anything else → no line
function lineText(d){
  d = String(d || '').trim();
  if (/^(even|pk|pick)/i.test(d)) return 'PK';
  const m = d.match(/^([A-Za-z]{2,4})\s*-\s*(\d+(?:\.\d+)?)$/);
  return m ? `${S.team(m[1])} -${m[2]}` : '';
}

const file = path.join(ROOT, 'data', 'lines', `${season}.json`);
const book = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {season, weeks: {}};
const sched = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'schedule.json'), 'utf8')).games;
const ny = new Date(now.toLocaleString('en-US', {timeZone: 'America/New_York'}));
let changed = false;

// 1. post this week's lines (the week with the next kickoff)
const next = sched.filter(g => Date.parse(g.kickoff) > now).sort((a, b) => a.kickoff.localeCompare(b.kickoff))[0];
const week = next?.week;
const first = week && sched.filter(g => g.week === week).map(g => g.kickoff).sort()[0];
const postAt = first && S.postAt(first), isPostTime = !!postAt && now >= postAt;
if (!week) console.log('No games left this season.');
else if (week < (CFG.appLinesFrom || 1)) console.log(`Week ${week} is before appLinesFrom (${CFG.appLinesFrom}); its lines are in the sheet.`);
else if (book.weeks[week]) console.log(`Week ${week} lines were posted ${book.weeks[week].posted}.`);
else if (!isPostTime && !force) console.log(`Week ${week}: lines post ${postAt.toLocaleString('en-US', {timeZone: 'America/New_York'})} ET (it's ${ny.toLocaleString('en-US')} ET now).`);
else {
  const games = await espn(week);
  if (!games.length) throw new Error(`ESPN has no games for week ${week}`);
  book.weeks[week] = {posted: now.toISOString(), games};
  changed = true;
  console.log(`Posted week ${week}: ${games.map(g => `${g.away}@${g.home} ${g.line || '(no line yet)'}`).join(', ')}`);
}

// 2. fill in any line that was missing when its week posted (until that game kicks off)
for (const [w, wk] of Object.entries(book.weeks)){
  const blanks = wk.games.filter(g => !g.line && Date.parse(g.kickoff) > now);
  if (!blanks.length) continue;
  const fresh = await espn(+w);
  for (const g of blanks){
    const f = fresh.find(x => x.away === g.away && x.home === g.home);
    if (f?.line){ g.line = f.line; g.filled = now.toISOString(); changed = true; console.log(`Week ${w}: filled ${g.away}@${g.home} ${g.line}`); }
  }
}

if (changed && !dry){
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(book, null, 1) + '\n');
  console.log(`Saved ${path.relative(ROOT, file)}`);
} else if (dry && changed) console.log('(dry run: nothing saved)');

#!/usr/bin/env node
// Imports the old seasons' pick 'em sheets (config.json → "history") into data/history.json for the History tab.
//
//   NODE_USE_ENV_PROXY=1 node tools/import-history.mjs [--raw <dir>] [--only 2019]
//
// For each season it keeps:
//  - the sheet's own standings (game points, bonus points, totals, weekly scores): those are the official
//    results of that year, under that year's rules;
//  - every pick, matched to the real game and its final score from ESPN, so the History tab can work out
//    records that hold across the years (how often each person was right, upsets, locks, favourite teams).
// The sheets changed a lot over the years: straight-up picks only through 2018, lines from 2019, mortal locks,
// and teams written every which way ("Pats", "R Words", "Minnesotta"). Picks it can't read are listed at the end.
// --raw <dir> reads <dir>/<sheetId>.json (a {tab name: grid} dump) instead of fetching the sheet.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tabs, tab } from './sheet-lib.mjs';
import S from '../scoring.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const RAW = opt('--raw'), ONLY = opt('--only');
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';

/* ---------- teams ---------- */
const WORDS = {
  ARI: 'arizona cardinals cards card ari arz az zona', ATL: 'atlanta falcons falcon atl alt', BAL: 'baltimore ravens raven ravems racens bal balt',
  BUF: 'buffalo bills bill buf buff', CAR: 'carolina panthers panther car', CHI: 'chicago bears bear chi',
  CIN: 'cincinnati cincy cinci bengals bengal benagls cin', CLE: 'cleveland browns brown cle clev', DAL: 'dallas cowboys cowboy boys dal',
  DEN: 'denver broncos bronco den', DET: 'detroit detriot lions lion det', GB: 'packers packer pack cheeseheads gb',
  HOU: 'houston texans texnas texan hou', IND: 'indianapolis indy colts colt horse ind', JAX: 'jacksonville jaguars jaguar jags jag jax jac',
  KC: 'chiefs chief cheifs kc', LV: 'oakland raiders raider oak lv lvr lav vegas', LAC: 'chargers charger bolts sd lac',
  LAR: 'rams ram lar stl', MIA: 'miami dolphins dolphin fins phins mia', MIN: 'minnesota minnesotta vikings viking vikngs vikes viks min minn',
  NE: 'patriots patriot pats pat ne', NO: 'saints saint sants no nola', NYG: 'giants giant nyg', NYJ: 'jets jet nyj',
  PHI: 'philadelphia philidelphia philly eagles eagle eags phi phl phil', PIT: 'pittsburgh pittsburg steelers steeler pit pitt',
  SF: '49ers niners 9ers 9ners sf', SEA: 'seattle seahawks seahawk seahwaks seahawls hawks sea', TB: 'tampa buccaneers bucaneers bucs buccs bucks buc tb',
  TEN: 'tennessee titans titan ten tenn', WAS: 'washington redskins skins commanders commies wft was wsh wash'};
const PHRASES = {'green bay': 'GB', 'kansas city': 'KC', 'new england': 'NE', 'new orleans': 'NO', 'san fran': 'SF', 'san francisco': 'SF',
  'tampa bay': 'TB', 'las vegas': 'LV', 'san diego': 'LAC', 'st louis': 'LAR', 'los angeles rams': 'LAR', 'la rams': 'LAR',
  'los angeles chargers': 'LAC', 'la chargers': 'LAC', 'football team': 'WAS', 'r words': 'WAS', 'r word': 'WAS', 's words': 'NO',
  'c words': 'KC', 'g men': 'NYG', 'kc team': 'KC', 'new york giants': 'NYG', 'new york jets': 'NYJ', 'ny giants': 'NYG', 'ny jets': 'NYJ'};
const WORD = {};
for (const [t, ws] of Object.entries(WORDS)) for (const w of ws.split(' ')) WORD[w] = t;
const norm = s => ' ' + String(s || '').toLowerCase().replace(/[’']/g, '').replace(/\br+aiders\b/g, 'raiders').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
// every team named in a piece of text, in order
function teamsIn(text){
  const s = norm(text), found = [];
  for (const [p, t] of Object.entries(PHRASES)) { const i = s.indexOf(' ' + p + ' '); if (i >= 0) found.push([i, t]); }
  let pos = 0;
  for (const w of s.trim().split(' ')){
    const i = s.indexOf(' ' + w + ' ', pos); pos = i + 1;
    let t = WORD[w];
    if (!t && w.length >= 5) t = Object.entries(WORD).find(([k]) => k.length >= 5 && (w.startsWith(k.slice(0, 5)) || k.startsWith(w)))?.[1];
    if (t) found.push([i, t]);
  }
  return [...new Set(found.sort((a, b) => a[0] - b[0]).map(x => x[1]))];
}

/* ---------- people ---------- */
const PEOPLE = {zack: 'Zack', ryan: 'Ryan', nick: 'Nick', nich: 'Nick', nichy: 'Nick', mike: 'Mike', trash: 'Mike', tom: 'Tom',
  jonathan: 'Jonathan', jsulls: 'Jonathan', dan: 'Dan', paul: 'Paul', dj: 'DJ', dr: 'DR', jerry: 'Jerry', will: 'Will', clark: 'Tom', clarko: 'Tom', ds: 'Dan', shelly: 'Shelly', big: 'Big',
  'aj green': 'Nick'};
const person = s => PEOPLE[norm(String(s).replace(/\(.*?\)/g, '')).trim()] || null;

/* ---------- ESPN ---------- */
const espnCache = {};
async function espn(season, type, week){
  const k = `${season}:${type}:${week}`;
  if (!espnCache[k]){
    const j = await fetch(`${ESPN}?dates=${season}&seasontype=${type}&week=${week}`).then(r => r.json());
    espnCache[k] = (j.events || []).map(e => {
      const c = e.competitions[0], a = c.competitors.find(x => x.homeAway === 'away'), h = c.competitors.find(x => x.homeAway === 'home');
      return {away: S.team(a.team.abbreviation), home: S.team(h.team.abbreviation), as: +a.score, hs: +h.score, done: c.status.type.completed,
        kickoff: e.date, type, week};
    });
  }
  return espnCache[k];
}

/* ---------- one week (or playoff) tab ---------- */
function readTab(g, roster){
  // the names row: the row with the most people in it (or, failing that, the most text cells right of the teams)
  let hi = -1, best = 0;
  g.slice(0, 8).forEach((r, i) => { const n = r.filter(c => person(c.v)).length; if (n > best){ best = n; hi = i; } });
  let first;
  if (best < 2){
    // every name is a nickname: take the row of headers right of the teams, in the standings order
    hi = g.slice(0, 6).findIndex(r => r.filter((c, i) => i >= 2 && c.v.trim()).length === roster.length);
    if (hi < 0) return null;
    first = g[hi].findIndex((c, i) => i >= 2 && c.v.trim());
  }
  const head = g[hi], cols = [];
  first ??= head.findIndex(c => person(c.v));
  for (let i = first; i < head.length; i++){
    const v = head[i].v.trim();
    if (!v) { if (cols.length >= roster.length) break; continue; }
    cols.push([i, person(v)]);
  }
  // unknown headers (nicknames) take the standings order by position
  if (cols.some(c => !c[1])){
    if (cols.length >= roster.length) cols.splice(roster.length);
    cols.forEach((c, k) => { if (!c[1]) c[1] = roster[k] || null; });
  }
  const names = cols.filter(c => c[1]);
  const resCol = first - 1;
  const games = [];
  let round = '';
  for (let r = hi + 1; r < g.length; r++){
    const row = g[r] || [], cell = i => row[i]?.v?.trim() || '';
    if (/points w|^totals?$|# of games|total points|mortal lock/i.test(cell(resCol)) || /# of games/i.test(cell(1))) break;
    const left = row.slice(0, resCol).map(c => c.v);
    const lab = left.join(' ').trim();
    if (/^(wild ?card|divisional|conference|championship|super ?bowl|sb)\b/i.test(lab) && teamsIn(lab).length === 0) { round = lab; continue; }
    // spread cell: the one with a number in it (or EVEN/PK)
    const spreadI = left.findIndex(v => /^\s*([a-z .]+\s*)?[-+]?\s*\d+(\.\d+)?\s*$/i.test(v) && teamsIn(v).length === 1 && !/^\s*\d/.test(v) || /^\s*(even|pk|pick ?em)\s*$/i.test(v));
    const teams = [...new Set(left.filter((v, i) => i !== spreadI && !/^\s*\d{1,2}[/:]/.test(v)).flatMap(teamsIn))];
    if (teams.length !== 2) continue;
    let line = null;
    if (spreadI >= 0){
      const v = left[spreadI];
      if (/even|pk|pick/i.test(v)) line = {fav: null, line: 0};
      else { const t = teamsIn(v)[0], n = +(v.match(/(\d+(?:\.\d+)?)/) || [])[1]; if (t && !isNaN(n)) line = {fav: t, line: n}; }
    }
    const picks = {};
    for (const [c, n] of names) picks[n] = {text: cell(c), bold: !!row[c]?.b};
    games.push({row: r, round, teams, line, lineText: spreadI >= 0 ? left[spreadI] : '', result: cell(resCol), picks});
  }
  return {names: names.map(c => c[1]), games};
}

// a pick cell → 'a' | 'h' (straight up) | 'A' | 'H' (against the spread), '!' added for a mortal lock; '' for no pick; null if unreadable
function readPick(p, g, hasLines, hasLocks){
  const s = p.text;
  if (!s || /^(l|-|x|n\/?a|none|no pick|irma|rip.*|tbd)$/i.test(s.trim())) return '';
  let ts = teamsIn(s).filter(t => t === g.away || t === g.home);
  if (ts.length !== 1){
    const f = S.parsePick(s, g);
    ts = f && (f.team === g.away || f.team === g.home) ? [f.team] : [];
  }
  if (ts.length !== 1) return teamsIn(s).length || /[+-]\s*\d/.test(s) ? null : '';   // "Whoops", "tough": no pick
  const side = ts[0] === g.away ? 'a' : 'h';
  const rest = norm(s).replace(/\b49ers\b/g, '');
  const ats = hasLines && g.line && g.fav && (/\d/.test(rest) || /\bcover/.test(rest)) && !/\b(ml|straight|su|s u)\b/.test(rest);
  const lock = hasLocks && (p.bold || /mortal/i.test(s));
  return (ats ? side.toUpperCase() : side) + (lock ? '!' : '');
}

/* ---------- standings tab ---------- */
function readStandings(g){
  const hi = g.findIndex(r => r.filter(c => person(c.v)).length >= 4);
  if (hi < 0) return null;
  // the weekly score table is the run of names whose label column has the "Week N" rows
  const runs = [];
  g[hi].forEach((c, i) => {
    const p = person(c.v);
    if (!p) return;
    if (runs.length && runs.at(-1).at(-1)[0] === i - 1) runs.at(-1).push([i, p]); else runs.push([[i, p]]);
  });
  const cols = runs.find(r => g.some(row => /^week\s*\d+$/i.test((row[r[0][0] - 1]?.v || '').trim()))) || runs[0];
  const lab = cols[0][0] - 1;
  const num = v => { const n = parseFloat(String(v).replace(/[^\d.-]/g, '')); return isNaN(n) ? null : n; };
  const row = re => g.find(r => re.test((r[lab]?.v || '').trim()));
  const vals = r => r ? Object.fromEntries(cols.map(([i, n]) => [n, num(r[i]?.v)])) : null;
  const weekly = {};
  for (const r of g){
    const m = (r[lab]?.v || '').match(/^week\s*(\d+)$/i);
    if (m) weekly[+m[1]] = vals(r);
  }
  const lockRec = row(/^mortal lock record/i);
  return {names: cols.map(c => c[1]), weekly, playoffs: vals(row(/^playoffs$/i)),
    game: vals(row(/^(overall #|game points)/i)), teams: vals(row(/^bonus points \(teams\)/i)),
    bracket: vals(row(/^bonus points \(bracket\)/i)), awards: vals(row(/^bonus points \(awards\)|^awards total/i)),
    total: vals(row(/^total( points)?$/i)),
    lockRecord: lockRec ? Object.fromEntries(cols.map(([i, n]) => [n, (lockRec[i]?.v || '').trim()]).filter(([, v]) => /^\d+-\d+$/.test(v))) : null};
}

/* ---------- survivor tab ---------- */
// {winner:[names], picks:{name:[{w, team, out}]}}: one row per week, one column per person. "NEET" = already out,
// "YEET" = already won; a red cell is the pick that knocked someone out. The winner is whoever the sheet marks
// with YEET, else whoever lasted the most weeks.
function readSurvivor(g){
  const hi = g.findIndex(r => r.filter(c => person(c.v)).length >= 4);
  if (hi < 0) return null;
  const cols = g[hi].map((c, i) => [i, person(c.v)]).filter(c => c[1]);
  const picks = {}, yeet = new Set();
  for (const [, n] of cols) picks[n] = [];
  for (const r of g.slice(hi + 1)){
    const m = (r[0]?.v || '').match(/^week\s*(\d+)/i);
    if (!m) continue;
    for (const [i, n] of cols){
      const v = (r[i]?.v || '').trim();
      if (/^yeet$/i.test(v)) { yeet.add(n); continue; }
      if (!v || /^neet$/i.test(v)) continue;
      const teams = v.split(/[,/&]+/).map(x => teamsIn(x)[0] || S.team(x)).filter(Boolean);
      picks[n].push({w: +m[1], team: teams.join(', '), out: !!r[i]?.bg});
    }
  }
  const last = n => Math.max(0, ...picks[n].map(p => p.w));
  const most = Math.max(...Object.keys(picks).map(last));
  const winner = yeet.size ? [...yeet] : Object.keys(picks).filter(n => last(n) === most && most > 0);
  return {winner, picks};
}

/* ---------- a season ---------- */
async function season({season, sheetId}){
  let grids;
  const rawFile = RAW && path.join(RAW, sheetId + '.json');
  if (rawFile && fs.existsSync(rawFile)) grids = JSON.parse(fs.readFileSync(rawFile, 'utf8'));
  else { grids = {}; for (const t of await tabs(sheetId)) grids[t.name] = await tab(sheetId, t.gid); }
  const stName = Object.keys(grids).find(k => /standings|overall record|playoff teams/i.test(k));
  const st = stName ? readStandings(grids[stName]) : null;
  const roster = st?.names || [];
  const hasLines = season >= 2019, hasLocks = season >= 2019;
  const out = {season, sheetId, names: roster, standings: st, games: [], picks: {}};
  roster.forEach(n => out.picks[n] = []);
  const problems = [], misses = [];
  const weekTabs = Object.keys(grids).map(k => {
    const m = k.match(/^\s*week\s*(\d+)\s*$/i);
    if (m) return {k, type: 2, weeks: [+m[1]], po: false};
    if (/^(playoffs|wild card|divisional|conference|sb|super bowl)/i.test(k) && hasLines) return {k, type: 3, weeks: [1, 2, 3, 5], po: true};
    return null;
  }).filter(Boolean);
  for (const t of weekTabs){
    const d = readTab(grids[t.k], roster);
    if (!d || !d.games.length) { problems.push(`${t.k}: no games found`); continue; }
    const evs = (await Promise.all(t.weeks.map(w => espn(season, t.type, w)))).flat();
    for (const g of d.games){
      const e = evs.find(x => (x.away === g.teams[0] && x.home === g.teams[1]) || (x.away === g.teams[1] && x.home === g.teams[0]));
      if (!e) { misses.push(`${t.k}: ${g.teams.join(' v ')} (${g.result || 'no result'})`); continue; }
      if (!e.done) continue;
      const game = {away: e.away, home: e.home, fav: g.line?.fav ?? null, line: g.line?.line ?? null};
      if (game.fav && game.fav !== game.away && game.fav !== game.home) { game.fav = null; game.line = null; }
      const rec = {w: t.type === 2 ? t.weeks[0] : 18 + [1, 2, 3, 5].indexOf(e.week) + 1, a: e.away, h: e.home, as: e.as, hs: e.hs,
        ...(game.fav ? {fav: game.fav, line: game.line} : game.line === 0 ? {line: 0} : {})};
      if (out.games.some(x => x.w === rec.w && x.a === rec.a && x.h === rec.h)) continue;   // the same game in two tabs
      out.games.push(rec);
      for (const n of roster){
        const p = g.picks[n];
        let code = p ? readPick(p, game, hasLines, hasLocks) : '';
        if (code === null) { problems.push(`${season} ${t.k} ${n}: "${p.text}" on ${e.away}@${e.home}`); code = '?'; }
        out.picks[n].push(code);
      }
    }
  }
  // one lock a week: if the sheet has two bold picks in a week, keep them (the sheet's call) but note it
  const svName = Object.keys(grids).find(k => /survivor/i.test(k));
  if (svName) out.survivor = readSurvivor(grids[svName]);
  return {out, problems, misses};
}

const list = (CFG.history || []).filter(h => !ONLY || String(h.season) === ONLY);
if (!list.length) { console.error('No seasons: add "history": [{"season": 2019, "sheetId": "..."}] to config.json'); process.exit(1); }
const file = path.join(ROOT, 'data', 'history.json');
const book = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {seasons: []};
for (const h of list){
  const {out, problems, misses} = await season(h);
  const n = Object.values(out.picks).flat(), made = n.filter(x => x && x !== '?').length;
  console.log(`${h.season}: ${out.names.join(', ')} · ${out.games.length} games · ${made} picks read, ${problems.length} unreadable, ${misses.length} games not matched to ESPN`);
  if (args.includes('-v')) { problems.forEach(p => console.log('   ? ' + p)); misses.forEach(m => console.log('   ~ ' + m)); }
  book.seasons = book.seasons.filter(s => s.season !== h.season).concat(out).sort((a, b) => a.season - b.season);
}
book.imported = new Date().toISOString();
fs.writeFileSync(file, JSON.stringify(book) + '\n');
console.log(`Wrote ${path.relative(process.cwd(), file)} (${Math.round(fs.statSync(file).size / 1024)} KB)`);

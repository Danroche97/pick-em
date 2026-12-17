/**
 * Pick 'Em app ↔ the pick 'em Google Sheet.
 *
 * The sheet stays the official record: the app reads the "Week N" and "Playoffs" tabs and writes
 * each person's picks into their own column (bold = mortal lock), the same way you type them now.
 *
 * Setup (once, about 5 minutes):
 *  1. Open the pick 'em sheet → Extensions → Apps Script.
 *  2. Delete what's there, paste this whole file, and change ADMIN_CODE below (the commish's code
 *     for resetting someone's PIN).
 *  3. Click Deploy → New deployment → type "Web app". Execute as: Me. Who has access: Anyone.
 *     Click Deploy and approve the permissions.
 *  4. Copy the Web app URL into config.json → "appsScriptUrl".
 *  After editing this file later: Deploy → Manage deployments → ✏️ → Version: New version → Deploy
 *  (the URL stays the same).
 *
 * What it enforces, using ESPN's kickoff times (or, if Google can't reach ESPN, the schedule file the
 * app's GitHub Action keeps up to date):
 *  - Only you can change your picks (your name + your PIN).
 *  - A pick can't be made, changed or cleared once that game has kicked off.
 *  - One mortal lock a week. Moving it is fine until the game it's on kicks off; after that it's set.
 *  - Nobody sees anyone else's pick (or lock) on a game until that game kicks off.
 * PINs are kept in this script's private storage (Project Settings → Script properties), never in the
 * sheet. The first time someone picks their name in the app, they choose their PIN.
 */
const ADMIN_CODE = 'change-me';
const SEASON = 2026;
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const ALIAS = {WSH:'WAS', ARZ:'ARI', JAC:'JAX', LA:'LAR', LVR:'LV', OAK:'LV', SD:'LAC', STL:'LAR', GNB:'GB', KAN:'KC',
  NWE:'NE', NOR:'NO', SFO:'SF', TAM:'TB', PHL:'PHI', PATS:'NE'};
const POST_WEEKS = [1, 2, 3, 5];
const SCHEDULE_URL = 'https://danroche97.github.io/pick-em/data/schedule.json';   // backup kickoff times, kept fresh by a GitHub Action   // ESPN postseason weeks: wild card, divisional, conference, Super Bowl (4 = Pro Bowl)

function team_(t) { t = String(t || '').toUpperCase().replace(/[^A-Z]/g, ''); return ALIAS[t] || t; }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function props_() { return PropertiesService.getScriptProperties(); }

/* ---------- reading the sheet ---------- */
function tabs_() {
  return SpreadsheetApp.getActive().getSheets().map(sh => {
    const n = sh.getName(), m = n.match(/^\s*week\s*(\d+)\s*$/i);
    if (m) return {sh, week: +m[1], label: 'Week ' + m[1], post: false};
    if (/^\s*playoffs\s*$/i.test(n)) return {sh, week: 19, label: 'Playoffs', post: true};
    return null;
  }).filter(Boolean).sort((a, b) => a.week - b.week);
}

// One tab → {names, cols, games:[{r, round, date, away, home, lineText, sheetResult}], picks:{name:[{text, lock}]}, sheet}
// Layout: date | away | home | spread | result | one column per person. The totals rows ("Points W/o ML",
// "Mortal Lock", "Total Points") are labelled in the column just left of the first name.
function readTab_(t) {
  const rng = t.sh.getDataRange(), v = rng.getDisplayValues(), fw = rng.getFontWeights(), rt = rng.getRichTextValues();
  let hi = -1;
  for (let r = 0; r < Math.min(v.length, 10) && hi < 0; r++) if (v[r].filter(x => /^[A-Z][A-Za-z]+$/.test(x.trim())).length >= 5) hi = r;
  if (hi < 0) return {names: [], cols: {}, games: [], picks: {}, sheet: {}};
  const cols = {}, names = [];
  v[hi].forEach((x, i) => { x = x.trim(); if (x && i > 3 && /^[A-Za-z][A-Za-z .'-]*$/.test(x)) { cols[x] = i; names.push(x); } });
  const first = Math.min.apply(null, names.map(n => cols[n])), resCol = first - 1;
  const games = [], picks = {};
  names.forEach(n => picks[n] = []);
  let date = '', round = '';
  for (let r = hi + 1; r < v.length; r++) {
    const row = v[r];
    if (/points w\/o ml/i.test(row[resCol] || '')) break;
    if (row[0] && !row[1] && !row[2] && isNaN(+row[0])) round = row[0].trim();
    if (row[0] && row[1]) date = row[0];
    if (!row[1] || !row[2] || /^away$/i.test(row[1])) continue;
    games.push({r: r + 1, round, date: row[0] || date, away: team_(row[1]), home: team_(row[2]), lineText: row[3], sheetResult: row[resCol]});
    names.forEach(n => {
      const c = cols[n], text = (row[c] || '').trim();
      let bold = fw[r][c] === 'bold';
      if (!bold && text) { const runs = rt[r][c] && rt[r][c].getRuns(); bold = !!runs && runs.some(x => x.getText().trim() && x.getTextStyle().isBold()); }
      picks[n].push({text, lock: !!text && bold});
    });
  }
  const sheet = {};
  [['base', 'points w/o ml'], ['lock', 'mortal lock'], ['total', 'total points']].forEach(([k, label]) => {
    const r = v.find(row => String(row[resCol] || '').trim().toLowerCase() === label);
    if (r) { sheet[k] = {}; names.forEach(n => sheet[k][n] = r[cols[n]]); }
  });
  return {names, cols, games, picks, sheet};
}

/* ---------- kickoffs: ESPN first, the app's schedule file as a backup ---------- */
function espnWeek_(t) {
  const key = 'espn:' + t.week, cache = CacheService.getScriptCache(), hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const urls = t.post ? POST_WEEKS.map(w => `${ESPN}?dates=${SEASON}&seasontype=3&week=${w}`) : [`${ESPN}?dates=${SEASON}&seasontype=2&week=${t.week}`];
  let games = [];
  try {
    UrlFetchApp.fetchAll(urls.map(u => ({url: u, muteHttpExceptions: true}))).forEach(res => {
      if (res.getResponseCode() !== 200) throw new Error('ESPN answered ' + res.getResponseCode());
      (JSON.parse(res.getContentText()).events || []).forEach(e => {
        const c = e.competitions[0], a = c.competitors.find(x => x.homeAway === 'away'), h = c.competitors.find(x => x.homeAway === 'home');
        games.push({kickoff: e.date, state: c.status.type.state, away: team_(a.team.abbreviation), home: team_(h.team.abbreviation)});
      });
    });
  } catch (err) {
    cache.put('espn:error', String(err && err.message || err), 3600);
    return [];
  }
  const done = games.length && games.every(g => g.state === 'post');
  cache.put(key, JSON.stringify(games), done ? 21600 : 60);
  return games;
}

function schedule_() {
  const cache = CacheService.getScriptCache(), hit = cache.get('schedule');
  if (hit) return JSON.parse(hit);
  try {
    const res = UrlFetchApp.fetch(SCHEDULE_URL, {muteHttpExceptions: true});
    if (res.getResponseCode() !== 200) throw new Error('schedule answered ' + res.getResponseCode());
    const games = JSON.parse(res.getContentText()).games || [];
    cache.put('schedule', JSON.stringify(games), 3600);
    return games;
  } catch (err) {
    cache.put('schedule:error', String(err && err.message || err), 3600);
    return [];
  }
}

function attach_(t, d) {
  const now = Date.now(), find = (list, g) => list.find(x => x.away === g.away && x.home === g.home) || list.find(x => x.away === g.home && x.home === g.away);
  const espn = espnWeek_(t);
  let sched = null;
  d.games.forEach(g => {
    let e = find(espn, g);
    if (!e) { sched = sched || schedule_().filter(x => x.week === t.week); e = find(sched, g); }
    g.kickoff = e ? e.kickoff : null;
    g.started = !!e && ((e.state && e.state !== 'pre') || now >= Date.parse(e.kickoff));
  });
  return d;
}

/* ---------- PINs ---------- */
function pinKey_(name) { return 'pin:' + String(name).toLowerCase(); }
function hash_(name, pin) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, SEASON + '|' + String(name).toLowerCase() + '|' + String(pin)));
}
function auth_(name, pin) {
  const h = props_().getProperty(pinKey_(name));
  return !!h && !!pin && h === hash_(name, pin);
}

/* ---------- web app ---------- */
function season_(me) {
  const out = [];
  tabs_().forEach(t => {
    const d = readTab_(t);
    if (!d.games.length) { out.push({week: t.week, label: t.label, post: t.post, names: d.names, games: [], picks: {}}); return; }
    attach_(t, d);
    const picks = {};
    d.names.forEach(n => {
      picks[n] = d.picks[n].map((p, i) => {
        if (d.games[i].started || n === me) return p;
        return p.text ? {hidden: true} : {text: ''};      // shows "picked" without giving the pick (or the lock) away
      });
    });
    out.push({week: t.week, label: t.label, post: t.post, names: d.names,
      games: d.games.map(g => ({round: g.round, date: g.date, away: g.away, home: g.home, lineText: g.lineText, sheetResult: g.sheetResult,
        kickoff: g.kickoff, started: g.started})), picks, sheet: d.sheet});
  });
  const pins = {};
  Object.keys(props_().getProperties()).forEach(k => { if (k.indexOf('pin:') === 0) pins[k.slice(4)] = true; });
  return {ok: true, season: SEASON, now: new Date().toISOString(), weeks: out, pinSet: pins};
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  const me = p.name && auth_(p.name, p.pin) ? p.name : null;
  const res = season_(me);
  res.me = me;
  const c = CacheService.getScriptCache();
  res.kickoffs = {espnError: c.get('espn:error'), scheduleError: c.get('schedule:error')};
  return out_(res);
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (err) { return out_({ok: false, error: 'Bad request'}); }
  const P = props_();
  if (b.action === 'reset') {
    if (ADMIN_CODE === 'change-me' || b.admin !== ADMIN_CODE) return out_({ok: false, error: 'Wrong commish code'});
    P.deleteProperty(pinKey_(b.name));
    return out_({ok: true});
  }
  if (!b.name) return out_({ok: false, error: 'Pick your name first'});
  if (b.action === 'claim') {
    if (!/^\d{4,8}$/.test(String(b.pin || ''))) return out_({ok: false, error: 'Use a PIN of 4 to 8 digits'});
    const lk = LockService.getScriptLock(); lk.waitLock(10000);
    try {
      if (P.getProperty(pinKey_(b.name))) return out_({ok: false, error: 'That name already has a PIN. Ask the commish to reset it if it isn\'t you.'});
      P.setProperty(pinKey_(b.name), hash_(b.name, b.pin));
      return out_({ok: true});
    } finally { lk.releaseLock(); }
  }
  if (!auth_(b.name, b.pin)) return out_({ok: false, error: 'Wrong PIN'});
  if (b.action === 'check') return out_({ok: true});
  if (b.action === 'pick') return out_(pick_(b));
  return out_({ok: false, error: 'Unknown action'});
}

// b = {name, week, game: index in the tab, text: "SEA -3.5" | "NE ML" | "", lock: true|false}
function pick_(b) {
  const lk = LockService.getScriptLock(); lk.waitLock(15000);
  try {
    const t = tabs_().find(x => x.week === +b.week);
    if (!t) return {ok: false, error: 'No tab for that week'};
    const d = attach_(t, readTab_(t)), g = d.games[+b.game], col = d.cols[b.name];
    if (!g) return {ok: false, error: 'That game is not on the sheet any more. Refresh.'};
    if (col == null) return {ok: false, error: b.name + ' has no column on ' + t.label};
    if (g.started) return {ok: false, error: 'That game has kicked off. Picks are locked.'};
    if (!g.kickoff) return {ok: false, error: 'Couldn\'t find ' + g.away + ' @ ' + g.home + ' on ESPN, so its kickoff is unknown. Ask the commish to check the team names.'};
    const text = String(b.text || '').trim().slice(0, 20);
    if (text && !text.toUpperCase().startsWith(g.away) && !text.toUpperCase().startsWith(g.home)) return {ok: false, error: 'Pick ' + g.away + ' or ' + g.home};
    const want = !!b.lock && !!text;
    if (want) {
      // one per week; in the Playoffs tab, one per round
      const other = d.picks[b.name].findIndex((p, i) => p.lock && i !== +b.game && d.games[i].round === g.round);
      if (other >= 0 && d.games[other].started) return {ok: false, error: 'Your mortal lock is already on ' + d.games[other].away + ' @ ' + d.games[other].home + ', which has kicked off.'};
      if (other >= 0) t.sh.getRange(d.games[other].r, col + 1).setFontWeight('normal');
    }
    const cell = t.sh.getRange(g.r, col + 1);
    cell.setValue(text).setFontWeight(want ? 'bold' : 'normal');
    SpreadsheetApp.flush();
    return {ok: true, week: t.week, game: +b.game, text, lock: want};
  } finally { lk.releaseLock(); }
}

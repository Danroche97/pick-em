/**
 * Pick 'Em app ↔ the pick 'em Google Sheet.
 *
 * The sheet is the official record. The app reads the "Week N" and "Playoffs" tabs and writes each person's
 * picks into their own column (bold = mortal lock). Anyone who'd rather can still type picks straight into the
 * sheet: the app reads them too. A pick typed after its game kicked off gets a note saying so (see onEdit).
 * Final scores are filled into each week's Results column from the app's schedule file.
 *
 * Lines: every Wednesday at noon ET a GitHub Action saves ESPN's line for each game of the week to
 * data/lines/<season>.json on the app's site. This script copies them into that week's tab (the empty
 * template tab; in the Playoffs tab, under the round's heading) the next time anyone opens the app, and
 * fills in a line that was missing at noon until that game kicks off. A line already in the tab is never
 * changed, so lines don't move. The commish can also post a week or fix a line from the app's Commish page.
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
 * What it enforces, using each game's kickoff from the app's schedule file (ESPN's times, refreshed daily):
 *  - Only you can change your picks (your name + your PIN).
 *  - A pick can't be made, changed or cleared once that game has kicked off.
 *  - One mortal lock a week. Moving it is fine until the game it's on kicks off; after that it's set.
 *  - Everyone sees everyone's picks. With "hidePicks": true in the app's config.json, nobody sees anyone else's
 *    pick (or lock) on a game until that game kicks off.
 * PINs are kept in this script's private storage (Project Settings → Script properties), never in the
 * sheet. The first time someone picks their name in the app, they choose their PIN.
 */
const ADMIN_CODE = 'change-me';
const SEASON = 2026;
const ALIAS = {WSH:'WAS', ARZ:'ARI', JAC:'JAX', LA:'LAR', LVR:'LV', OAK:'LV', SD:'LAC', STL:'LAR', GNB:'GB', KAN:'KC',
  NWE:'NE', NOR:'NO', SFO:'SF', TAM:'TB', PHL:'PHI', PATS:'NE'};
const SITE = 'https://danroche97.github.io/pick-em/';
const SCHEDULE_URL = SITE + 'data/schedule.json';                // every kickoff, refreshed daily by a GitHub Action
const LINES_URL = SITE + 'data/lines/' + SEASON + '.json';       // the posted lines, saved Wednesdays at noon ET
const CONFIG_URL = SITE + 'config.json';                         // the players
const ROUNDS = {19: /^wild/i, 20: /^div/i, 21: /^(champ|conf)/i, 22: /^(sb|super)/i};   // app week → Playoffs tab heading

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
  const rng = t.sh.getDataRange(), v = rng.getDisplayValues(), fw = rng.getFontWeights();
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
      picks[n].push({text, lock: !!text && fw[r][c] === 'bold'});
    });
  }
  const sheet = {};
  [['base', 'points w/o ml'], ['lock', 'mortal lock'], ['total', 'total points']].forEach(([k, label]) => {
    const r = v.find(row => String(row[resCol] || '').trim().toLowerCase() === label);
    if (r) { sheet[k] = {}; names.forEach(n => sheet[k][n] = r[cols[n]]); }
  });
  return {names, cols, games, picks, sheet};
}

/* ---------- kickoffs ---------- */
// ESPN refuses requests from Google's servers, so kickoffs come from the app's schedule file, which a
// GitHub Action refreshes from ESPN every day.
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
  const now = Date.now(), sched = schedule_().filter(x => x.week === t.week);
  d.games.forEach(g => {
    const e = sched.find(x => x.away === g.away && x.home === g.home) || sched.find(x => x.away === g.home && x.home === g.away);
    g.kickoff = e ? e.kickoff : null;
    g.started = !!e && now >= Date.parse(e.kickoff);
  });
  return d;
}

/* ---------- tab cache ----------
 * Reading a tab is the slow part, so each tab is kept in the script cache. A week that has fully kicked
 * off is kept up to 6 hours; the current week 2 minutes. Typing in a tab clears its copy right away (onEdit),
 * and so does every pick saved from the app. Bolding a cell by hand doesn't trigger onEdit, so a lock
 * changed by hand in a finished week shows after the 6 hours, or at once with the app's refresh button. */
function tabKey_(t) { return 'tab:' + t.sh.getSheetId(); }
function readTabCached_(t, fresh) {
  const c = CacheService.getScriptCache(), k = tabKey_(t);
  if (!fresh) { const hit = c.get(k); if (hit) return JSON.parse(hit); }
  const d = readTab_(t);
  const done = d.games.length && attach_(t, JSON.parse(JSON.stringify(d))).games.every(g => g.started);
  try { c.put(k, JSON.stringify(d), done ? 21600 : 120); } catch (err) {}
  return d;
}
// Typing in a tab clears its cached copy, and a pick typed into the sheet after that game kicked off gets a note
// saying when, and what was there before, so the commish can check it. (Picks made in the app can't be late.)
function onEdit(e) {
  try { CacheService.getScriptCache().remove('tab:' + e.range.getSheet().getSheetId()); } catch (err) {}
  try {
    if (e.range.getNumRows() !== 1 || e.range.getNumColumns() !== 1) return;
    const t = tabs_().find(x => x.sh.getSheetId() === e.range.getSheet().getSheetId());
    if (!t) return;
    const hit = CacheService.getScriptCache().get('schedule');
    if (!hit) return;
    const d = readTab_(t), col = e.range.getColumn() - 1, name = d.names.find(n => d.cols[n] === col);
    const g = name && d.games.find(x => x.r === e.range.getRow());
    if (!g) return;
    const sched = JSON.parse(hit).filter(x => x.week === t.week || (t.post && x.week > 18));
    const k = sched.find(x => (x.away === g.away && x.home === g.home) || (x.away === g.home && x.home === g.away));
    if (!k || Date.now() < Date.parse(k.kickoff)) return;
    const when = Utilities.formatDate(new Date(), 'America/New_York', 'EEE MMM d h:mm a');
    const was = e.oldValue == null ? '(blank)' : '"' + e.oldValue + '"';
    e.range.setNote(((e.range.getNote() || '') + '\nChanged in the sheet after kickoff, ' + when + ' ET. Was ' + was + '.').trim());
  } catch (err) {}
}

/* ---------- posting lines into the tabs ---------- */
function fetchJson_(url, key, secs) {
  const c = CacheService.getScriptCache(), hit = key && c.get(key);
  if (hit) return JSON.parse(hit);
  const res = UrlFetchApp.fetch(url + (url.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now(), {muteHttpExceptions: true});
  if (res.getResponseCode() !== 200) throw new Error(url + ' answered ' + res.getResponseCode());
  const txt = res.getContentText();
  if (key) try { c.put(key, txt, secs); } catch (err) {}
  return JSON.parse(txt);
}
function lines_() { try { return fetchJson_(LINES_URL, 'lines', 300); } catch (err) { return {weeks: {}}; } }
function hidePicks_() { try { return fetchJson_(CONFIG_URL, 'config', 3600).hidePicks === true; } catch (err) { return false; } }
function players_() { try { return fetchJson_(CONFIG_URL, 'config', 3600).players || []; } catch (err) { return []; } }

const kickText_ = iso => Utilities.formatDate(new Date(iso), 'America/New_York', 'EEE h:mma').toUpperCase();
function tabFor_(week) { return tabs_().find(t => week > 18 ? t.post : t.week === week); }

// Writes games [{away, home, kickoff, line}] into a week's tab: a game already there only gets its line filled
// in if that cell is blank (and it hasn't kicked off); a new game goes in the first empty row of the week (or of
// its round in the Playoffs tab). Returns what changed.
function postGames_(week, games) {
  const t = tabFor_(week);
  if (!t) return {ok: false, error: 'No tab for ' + (week > 18 ? 'the playoffs' : 'Week ' + week) + ' in the sheet'};
  const sh = t.sh, v = sh.getDataRange().getDisplayValues(), d = readTab_(t), now = Date.now(), done = [];
  if (!d.names.length) return {ok: false, error: 'Couldn\'t find the names row on ' + t.label};
  const first = Math.min.apply(null, d.names.map(n => d.cols[n])), resCol = first - 1;
  // where this week's (round's) game rows are: from the "Away" row (or the round's heading) to the totals or next heading
  let start = v.findIndex(r => /^away$/i.test(String(r[1]).trim())) + 1, end = v.findIndex(r => /points w\/o ml/i.test(r[resCol] || ''));
  if (end < 0) end = v.length;
  if (week > 18) {
    const h = v.findIndex((r, i) => i >= start && i < end && ROUNDS[week].test(String(r[0]).trim()) && !r[1]);
    if (h < 0) return {ok: false, error: 'No ' + ['Wild Card', 'Divisional', 'Championship', 'SB'][week - 19] + ' heading in the Playoffs tab'};
    start = h + 1;
    const nx = v.findIndex((r, i) => i >= start && i < end && r[0] && !r[1] && !r[2] && isNaN(+r[0]));
    if (nx >= 0) end = nx;
  }
  // add anyone missing from the names row (e.g. a new player), right after the last name
  const hi = v.findIndex(r => d.names.every(n => r[d.cols[n]] === n));
  let last = Math.max.apply(null, d.names.map(n => d.cols[n]));
  players_().forEach(p => {
    if (d.cols[p] != null || hi < 0) return;
    if (String(v[hi][last + 1] || '').trim()) return;
    last++; sh.getRange(hi + 1, last + 1).setValue(p); done.push('added ' + p);
  });
  let prev = '';
  games.slice().sort((a, b) => String(a.kickoff).localeCompare(String(b.kickoff))).forEach(g => {
    const started = g.kickoff && now >= Date.parse(g.kickoff);
    let r = -1;
    for (let i = start; i < end; i++) if ((team_(v[i][1]) === g.away && team_(v[i][2]) === g.home) || (team_(v[i][1]) === g.home && team_(v[i][2]) === g.away)) { r = i; break; }
    if (r >= 0) {
      if (g.line && !String(v[r][3]).trim() && !started) { sh.getRange(r + 1, 4).setNumberFormat('@').setValue(g.line); v[r][3] = g.line; done.push(g.away + '@' + g.home + ' ' + g.line); }
      return;
    }
    for (let i = start; i < end; i++) if (!String(v[i][1]).trim() && !String(v[i][2]).trim()) { r = i; break; }
    if (r < 0) { sh.insertRowBefore(end + 1); v.splice(end, 0, v[end - 1].map(() => '')); r = end; end++; }
    const when = g.kickoff ? kickText_(g.kickoff) : '';
    sh.getRange(r + 1, 1, 1, 4).setNumberFormat('@').setValues([[when === prev ? '' : when, g.away, g.home, g.line || '']]);
    prev = when; v[r][0] = when; v[r][1] = g.away; v[r][2] = g.home; v[r][3] = g.line || '';
    done.push(g.away + '@' + g.home + ' ' + (g.line || 'no line yet'));
  });
  if (done.length) { SpreadsheetApp.flush(); CacheService.getScriptCache().remove(tabKey_(t)); }
  return {ok: true, week, changed: done};
}

// Copies newly posted lines into the tabs. Cheap when nothing's new: the lines file is checked every 5 minutes.
function sync_() {
  const L = lines_(), sig = JSON.stringify(L.weeks || {}).length + ':' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(L.weeks || {})));
  const c = CacheService.getScriptCache();
  if (c.get('synced') === sig) return;
  const lk = LockService.getScriptLock();
  if (!lk.tryLock(5000)) return;
  try {
    const log = [];
    Object.keys(L.weeks || {}).forEach(w => {
      const games = (L.weeks[w].games || []).filter(g => !g.kickoff || Date.now() < Date.parse(g.kickoff) + 864e5 * 3);
      if (games.length) { const r = postGames_(+w, games); if (!r.ok || r.changed.length) log.push('Week ' + w + ': ' + (r.error || r.changed.join(', '))); }
    });
    if (log.length) console.log(log.join('\n'));
    c.put('synced', sig, 21600);
  } finally { lk.releaseLock(); }
}
// Writes each final score into the Results column ("27-20 KC"), for any game whose Results cell is blank.
function results_() {
  const finals = schedule_().filter(x => x.as != null);
  const c = CacheService.getScriptCache(), sig = 'r' + finals.length;
  if (!finals.length || c.get('results') === sig) return;
  const lk = LockService.getScriptLock();
  if (!lk.tryLock(5000)) return;
  try {
    tabs_().forEach(t => {
      const d = readTab_(t);
      if (!d.games.length) return;
      const resCol = Math.min.apply(null, d.names.map(n => d.cols[n]));    // 1-based column of Results = first name column (0-based)
      let n = 0;
      d.games.forEach(g => {
        if (String(g.sheetResult || '').trim()) return;
        const f = finals.find(x => (t.post ? x.week > 18 : x.week === t.week) && ((x.away === g.away && x.home === g.home) || (x.away === g.home && x.home === g.away)));
        if (!f) return;
        const text = f.as === f.hs ? f.as + '-' + f.hs + ' TIE' : Math.max(f.as, f.hs) + '-' + Math.min(f.as, f.hs) + ' ' + (f.as > f.hs ? f.away : f.home);
        t.sh.getRange(g.r, resCol).setNumberFormat('@').setValue(text); n++;
      });
      if (n) CacheService.getScriptCache().remove(tabKey_(t));
    });
    c.put('results', sig, 21600);
  } finally { lk.releaseLock(); }
}
function syncNow() { CacheService.getScriptCache().removeAll(['synced', 'lines']); sync_(); }   // run by hand from the editor if needed

/* ---------- commish adjustments ---------- */
function adjTab_(make) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName('Adjustments');
  if (!sh && make) { sh = ss.insertSheet('Adjustments'); sh.appendRow(['Week', 'Name', 'Points', 'Why', 'Added']); sh.setFrozenRows(1); }
  return sh;
}
function adjustments_() {
  const sh = adjTab_(false);
  if (!sh) return [];
  return sh.getDataRange().getDisplayValues().slice(1).map((r, i) => ({row: i + 2, week: +r[0], name: r[1], pts: +r[2], note: r[3]}))
    .filter(a => a.week && a.name && !isNaN(a.pts));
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
function season_(me, fresh) {
  const out = [], hide = hidePicks_();
  tabs_().forEach(t => {
    const d = readTabCached_(t, fresh);
    if (!d.games.length) { out.push({week: t.week, label: t.label, post: t.post, names: d.names, games: [], picks: {}}); return; }
    attach_(t, d);
    const picks = {};
    d.names.forEach(n => {
      picks[n] = d.picks[n].map((p, i) => {
        if (!hide || d.games[i].started || n === me) return p;
        return p.text ? {hidden: true} : {text: ''};      // shows "picked" without giving the pick (or the lock) away
      });
    });
    out.push({week: t.week, label: t.label, post: t.post, names: d.names,
      games: d.games.map(g => ({round: g.round, date: g.date, away: g.away, home: g.home, lineText: g.lineText, sheetResult: g.sheetResult,
        kickoff: g.kickoff, started: g.started})), picks, sheet: d.sheet});
  });
  const pins = {};
  Object.keys(props_().getProperties()).forEach(k => { if (k.indexOf('pin:') === 0) pins[k.slice(4)] = true; });
  return {ok: true, season: SEASON, now: new Date().toISOString(), weeks: out, pinSet: pins, adjustments: adjustments_(), sheetUrl: SpreadsheetApp.getActive().getUrl(),
    posted: Object.keys(lines_().weeks || {}).map(Number)};
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  try { sync_(); } catch (err) { console.warn(err); }
  try { results_(); } catch (err) { console.warn(err); }
  const me = p.name && auth_(p.name, p.pin) ? p.name : null;
  const res = season_(me, p.fresh === '1');
  res.me = me;
  const err = CacheService.getScriptCache().get('schedule:error');
  if (err) res.scheduleError = err;
  return out_(res);
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (err) { return out_({ok: false, error: 'Bad request'}); }
  const P = props_();
  if (['reset', 'admincheck', 'setline', 'post', 'adjust', 'unadjust'].indexOf(b.action) >= 0) {
    if (ADMIN_CODE === 'change-me' || b.admin !== ADMIN_CODE) return out_({ok: false, error: 'Wrong commish code'});
    return out_(admin_(b));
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

function admin_(b) {
  if (b.action === 'admincheck') return {ok: true};
  if (b.action === 'reset') { props_().deleteProperty(pinKey_(b.name)); return {ok: true}; }
  const lk = LockService.getScriptLock(); lk.waitLock(15000);
  try {
    if (b.action === 'post') {             // {week, games:[{away, home, kickoff, line}]}: the commish's "Post lines now"
      const games = (b.games || []).map(g => ({away: team_(g.away), home: team_(g.home), kickoff: g.kickoff, line: lineOk_(g.line) ? lineNorm_(g.line) : ''}));
      if (!games.length) return {ok: false, error: 'No games to post'};
      return postGames_(+b.week, games);
    }
    if (b.action === 'setline') {          // {week, game: index in the tab, line: "SEA -3.5" | "PK"}
      const t = tabs_().find(x => x.week === +b.week);
      if (!t) return {ok: false, error: 'No tab for that week'};
      const d = attach_(t, readTab_(t)), g = d.games[+b.game];
      if (!g) return {ok: false, error: 'That game is not on the sheet any more. Refresh.'};
      if (g.started) return {ok: false, error: 'That game has kicked off. Its line is set.'};
      const line = lineNorm_(b.line);
      if (!lineOk_(line) || (line !== 'PK' && [g.away, g.home].indexOf(line.split(' ')[0]) < 0)) return {ok: false, error: 'Write the line like "' + g.home + ' -3.5" or "PK"'};
      t.sh.getRange(g.r, 4).setNumberFormat('@').setValue(line);
      SpreadsheetApp.flush(); CacheService.getScriptCache().remove(tabKey_(t));
      return {ok: true, line};
    }
    if (b.action === 'adjust') {           // {week, name, pts, note}
      if (!(+b.week >= 1) || !b.name || !+b.pts) return {ok: false, error: 'Give a week, a name and the points'};
      adjTab_(true).appendRow([+b.week, String(b.name), +b.pts, String(b.note || '').slice(0, 200), new Date()]);
      return {ok: true, adjustments: adjustments_()};
    }
    if (b.action === 'unadjust') {         // {row}
      const sh = adjTab_(false), a = adjustments_().find(x => x.row === +b.row);
      if (!sh || !a) return {ok: false, error: 'That adjustment is gone. Refresh.'};
      sh.deleteRow(a.row);
      return {ok: true, adjustments: adjustments_()};
    }
  } finally { lk.releaseLock(); }
  return {ok: false, error: 'Unknown action'};
}
function lineNorm_(x) {
  x = String(x || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (/^(PK|PICK|EVEN)$/.test(x)) return 'PK';
  const m = x.match(/^([A-Z]{2,4}) ?-(\d+(?:\.\d)?)$/);
  return m ? team_(m[1]) + ' -' + m[2] : x;
}
function lineOk_(x) { return /^([A-Z]{2,3} -\d+(\.\d)?|PK)$/.test(lineNorm_(x)); }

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
    if (!g.kickoff) return {ok: false, error: 'Couldn\'t find ' + g.away + ' @ ' + g.home + ' on the NFL schedule, so its kickoff is unknown. Ask the commish to check the team names.'};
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
    CacheService.getScriptCache().remove(tabKey_(t));
    return {ok: true, week: t.week, game: +b.game, text, lock: want};
  } finally { lk.releaseLock(); }
}

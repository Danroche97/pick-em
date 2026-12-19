/* Pick 'Em: weekly NFL picks against the line. The Apps Script keeps everything in a Google Sheet behind the scenes. */
const Sc = window.PickemScoring;
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
const S = {cfg: null, archive: null, weeks: [], live: false, lastHash: null, me: null, pin: null, pinSet: {}, adj: [], seeds: null, loading: false, saving: {}};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const store = {get: (k, d) => { try { return JSON.parse(localStorage.getItem('pk:' + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('pk:' + k, JSON.stringify(v))};
const DIV = {AFC: {East: ['BUF', 'MIA', 'NE', 'NYJ'], North: ['BAL', 'CIN', 'CLE', 'PIT'], South: ['HOU', 'IND', 'JAX', 'TEN'], West: ['DEN', 'KC', 'LV', 'LAC']},
  NFC: {East: ['DAL', 'NYG', 'PHI', 'WAS'], North: ['CHI', 'DET', 'GB', 'MIN'], South: ['ATL', 'CAR', 'NO', 'TB'], West: ['ARI', 'LAR', 'SF', 'SEA']}};
const OUT = {dog: ['Underdog won', 'o-dog'], ats: ['Covered', 'o-ats'], fav: ['Favorite won', 'o-fav'], miss: ['Wrong', 'o-miss'], none: ['No pick', 'o-miss'], push: ['Push', 'o-push'], bad: ['No pick', 'o-miss']};

/* ---------- data ---------- */
async function getJSON(u, opt){ const r = await fetch(u, opt); if (!r.ok) throw new Error(r.status + ' ' + u); return r.json(); }

// Shows the last copy at once (this phone's last answer from the sheet, or the saved season file),
// then asks the sheet for the latest and redraws when it answers.
async function load(fresh){
  if (S.loading){ S.again = true; return; }   // run once more when this one finishes
  S.loading = true; $('#refresh').classList.add('spin');
  try {
    if (!S.cfg){
      S.cfg = await getJSON('config.json', {cache: 'no-cache'});
      S.archive = await getJSON(`data/${S.cfg.season}.json`, {cache: 'no-cache'}).catch(() => null);
      $('#appName').textContent = S.cfg.appName;
    }
    S.me = store.get('me', null); S.pin = store.get('pin', null);
    const key = `live:${S.cfg.season}:${S.me || ''}`;
    if (!S.weeks.length){
      const cached = S.cfg.appsScriptUrl && store.get(key, null);
      const first = cached?.weeks ? cached.weeks : (S.archive?.weeks || []);
      if (cached){ S.live = true; S.pinSet = cached.pinSet || {}; S.adj = cached.adjustments || []; }
      S.weeks = await prep(first);
      header(); render();
    }
    if (S.cfg.appsScriptUrl){
      try {
        const q = new URLSearchParams();
        if (S.me && S.pin){ q.set('name', S.me); q.set('pin', S.pin); }
        if (fresh) q.set('fresh', '1');
        const j = await getJSON(S.cfg.appsScriptUrl + (q.toString() ? '?' + q : ''));
        if (j.ok){
          S.live = true; S.pinSet = j.pinSet || {}; S.adj = j.adjustments || [];
          if (S.me && S.pin && j.me !== S.me){ toast('Your PIN didn\'t work. Pick your name again.'); store.set('pin', null); S.pin = null; }
          try { store.set(key, {weeks: j.weeks, pinSet: j.pinSet, adjustments: j.adjustments}); } catch (e) { /* storage full: fine */ }
          const weeks = await prep(j.weeks);
          if (!Object.keys(S.saving).length){ S.weeks = weeks; render(); }   // don't redraw under a save in progress
        }
      } catch (e) { console.warn('Apps Script', e); toast('Couldn\'t reach the server. Showing the last saved copy.'); }
    }
    loadSeeds(); loadFpi();
    if (!S.sched) getJSON('data/schedule.json').then(j => { S.sched = j.games; if (/^#(picks|weeks|commish)|^$/.test(location.hash)) render(); }).catch(() => {});
  } catch (e) {
    console.error(e); $('#view').innerHTML = `<p class="empty">Couldn't load: ${esc(e.message)}</p>`;
  } finally {
    S.loading = false; $('#refresh').classList.remove('spin'); header();
    if (S.again){ S.again = false; load(); }
  }
}
async function prep(src){
  const weeks = JSON.parse(JSON.stringify(src)).map(w => {
    const old = S.archive?.weeks?.find(x => x.week === w.week);
    return {...w, label: w.label || `Week ${w.week}`, sheet: w.sheet && Object.keys(w.sheet).length ? w.sheet : old?.sheet};
  });
  await addScores(weeks);
  return weeks;
}
function header(){
  if (S.cfg) $('#sub').textContent = `${S.cfg.season} season · ${S.me ? 'You are ' + S.me : 'Tap 👤 to pick who you are'}`;
}

// ESPN scoreboard per week: kickoff, status, scores. Finished weeks are kept on the phone.
async function espnWeek(w){
  const key = `espn:${S.cfg.season}:${w.week}`, hit = store.get(key, null);
  if (hit) return hit;
  const urls = w.week > 18 ? [1, 2, 3, 5].map(n => `${ESPN}/scoreboard?dates=${S.cfg.season}&seasontype=3&week=${n}`)
    : [`${ESPN}/scoreboard?dates=${S.cfg.season}&seasontype=2&week=${w.week}`];
  const evs = (await Promise.all(urls.map(u => getJSON(u).catch(() => ({events: []}))))).flatMap(j => j.events || []);
  const games = evs.map(e => {
    const c = e.competitions[0], a = c.competitors.find(x => x.homeAway === 'away'), h = c.competitors.find(x => x.homeAway === 'home');
    return {id: e.id, kickoff: e.date, state: c.status.type.state, detail: c.status.type.shortDetail,
      away: Sc.team(a.team.abbreviation), home: Sc.team(h.team.abbreviation), as: a.score != null ? +a.score : null, hs: h.score != null ? +h.score : null};
  });
  if (games.length && games.every(g => g.state === 'post') && w.week <= 18) store.set(key, games);
  return games;
}

async function addScores(weeks){
  await Promise.all(weeks.filter(w => w.games?.length).map(async w => {
    const espn = await espnWeek(w);
    for (const g of w.games){
      const L = Sc.parseLine(g.lineText) || {};
      g.fav = L.fav ?? g.fav ?? null; g.line = L.line ?? g.line ?? null;
      const e = espn.find(x => x.away === g.away && x.home === g.home), flip = !e && espn.find(x => x.away === g.home && x.home === g.away), m = e || flip;
      g.kickoff = m?.kickoff || g.kickoff || null; g.state = m?.state || (g.awayScore != null ? 'post' : 'pre'); g.detail = m?.detail || '';
      if (m && m.as != null && m.state !== 'pre'){ g.awayScore = e ? m.as : m.hs; g.homeScore = e ? m.hs : m.as; }
      g.final = g.state === 'post' && g.awayScore != null;
      g.started = g.started || g.state !== 'pre' || (g.kickoff && Date.now() >= Date.parse(g.kickoff));
    }
  }));
}

async function loadSeeds(){
  const hit = store.get('seeds', null);
  if (hit && Date.now() - hit.at < 3600e3){ S.seeds = hit.seeds; return; }
  try {
    const j = await getJSON(`https://site.api.espn.com/apis/v2/sports/football/nfl/standings?season=${S.cfg.season}`);
    const seeds = {};
    for (const c of j.children || []) for (const e of c.standings?.entries || []){
      const st = Object.fromEntries((e.stats || []).map(s => [s.name, s.value]));
      seeds[Sc.team(e.team.abbreviation)] = {conf: c.abbreviation, seed: st.playoffSeed, clincher: (e.stats.find(s => s.name === 'clincher') || {}).displayValue || ''};
    }
    S.seeds = seeds; store.set('seeds', {at: Date.now(), seeds});
    if (/^#standings/.test(location.hash)) render();
  } catch (e) { console.warn('standings', e); }
}

// ESPN's Football Power Index: each team's chance to win its division and make the playoffs
async function loadFpi(){
  const hit = store.get('fpi', null);
  if (hit && Date.now() - hit.at < 3600e3){ S.fpi = hit.fpi; return; }
  try {
    const j = await getJSON(`https://site.api.espn.com/apis/fitt/v3/sports/football/nfl/powerindex?season=${S.cfg.season}`);
    const keys = (j.categories || []).find(c => c.name === 'projections')?.names || [];
    const fpi = {};
    for (const t of j.teams || []){
      const v = t.categories.find(c => c.name === 'projections')?.values || [], at = k => +v[keys.indexOf(k)] || 0;
      const div = at('probwindiv'), po = at('probmakeplayoffs');
      fpi[Sc.team(t.team.abbreviation)] = {div, po, wc: Math.max(0, po - div),
        rec: `${t.categories.find(c => c.name === 'fpi')?.values?.slice(11, 13).join('-') || ''}`};
    }
    S.fpi = fpi; store.set('fpi', {at: Date.now(), fpi});
    if (/^#preseason/.test(location.hash)) render();
  } catch (e) { console.warn('fpi', e); }
}

/* ---------- scoring helpers ---------- */
const names = () => S.cfg.players;
const cell = (w, n, i) => (w.picks?.[n] || [])[i] || {text: ''};
function result(w, n, i){
  const g = w.games[i], c = cell(w, n, i);
  if (c.hidden) return {outcome: 'hidden', pts: 0};
  if (!g.started && !g.final) return {outcome: 'open', pts: 0};
  const r = Sc.scorePick(c.text, !!c.lock, {...g, final: g.final});
  if (r.outcome === 'pending' && g.started && g.awayScore != null){
    const p = Sc.scorePick(c.text, !!c.lock, {...g, final: true});
    return {...r, live: p};
  }
  if (r.outcome === 'none' && !g.final) return {outcome: g.started ? 'pending' : 'open', pts: 0};
  return r;
}
function weekScore(w, n){
  let base = 0, lock = 0, lockGame = null, wins = 0, done = 0;
  (w.games || []).forEach((g, i) => {
    const r = result(w, n, i), c = cell(w, n, i);
    if (!g.final) return;
    done++;
    if (c.lock && c.text){ lock += r.pts; lockGame = {i, ...r}; } else base += r.pts;
    if (['dog', 'ats', 'fav'].includes(r.outcome)) wins++;
  });
  const adj = (S.cfg.adjustments || []).concat(S.adj || []).filter(a => a.week === w.week && a.name === n).reduce((a, b) => a + b.pts, 0);
  return {base, lock, lockGame, wins, done, adj, total: base + lock + adj};
}
function season(){
  const rows = names().map(n => ({n, total: 0, weeks: {}, lockW: 0, lockL: 0, lockPts: 0, wins: 0, picks: 0, dog: 0, best: null, segs: S.cfg.segments.map(() => 0)}));
  for (const w of S.weeks){
    if (!w.games?.length) continue;
    for (const r of rows){
      const s = weekScore(w, r.n);
      if (!s.done) continue;
      r.weeks[w.week] = s; r.total += s.total; r.wins += s.wins; r.picks += s.done;
      const si = S.cfg.segments.findIndex(([a, b]) => w.week >= a && w.week <= b);
      if (si >= 0) r.segs[si] += s.total;
      if (s.lockGame){ s.lockGame.pts > 0 ? r.lockW++ : s.lockGame.pts < 0 ? r.lockL++ : 0; r.lockPts += s.lockGame.pts; }
      w.games.forEach((g, i) => { if (g.final && result(w, r.n, i).outcome === 'dog') r.dog++; });
      if (w.games.every(g => g.final) && (!r.best || s.total > r.best.total)) r.best = {week: w.week, total: s.total};
    }
  }
  // the playoff-picks bonus only counts once the regular season is over; until then it's a projection
  const bonus = playoffBonus(), w18 = S.weeks.find(w => w.week === 18), over = !!w18?.games?.length && w18.games.every(g => g.final);
  rows.forEach(r => { r.bonus = bonus?.[r.n]?.pts || 0; r.bonusFinal = over; r.grand = r.total + (over ? r.bonus : 0); });
  return rows.sort((a, b) => b.grand - a.grand);
}
function currentWeek(){
  const ws = S.weeks.filter(w => w.week <= 18 || w.games?.length);
  return (ws.find(w => !w.games?.length || w.games.some(g => !g.final)) || ws.at(-1))?.week || 1;
}

// preseason playoff picks: 3 for the right team in the right spot, 1 for a playoff team in the wrong spot
function playoffBonus(){
  const spots = S.archive?.standings?.playoffPicks, seeds = S.seeds;
  if (!spots?.length || !seeds) return null;
  const out = {};
  for (const n of names()){
    let pts = 0; const marks = [];
    for (const s of spots){
      const t = s.picks[n], sd = seeds[t], div = (s.spot.match(/East|North|South|West/) || [])[0];
      let m = 0;
      if (sd && sd.seed >= 1 && sd.seed <= 7){
        const divWinner = sd.seed <= 4;
        if (div) m = divWinner && DIV[s.conf][div].includes(t) ? 3 : 1;
        else m = divWinner ? 1 : 3;
      }
      pts += m; marks.push(m);
    }
    out[n] = {pts, marks};
  }
  return out;
}

/* ---------- views ---------- */
const sheetLink = (txt = 'Open the Google Sheet') => S.cfg.sheetId ? `<a href="https://docs.google.com/spreadsheets/d/${esc(S.cfg.sheetId)}/edit" target="_blank" rel="noopener">${txt} ↗</a>` : '';
const VIEWS = {preseason: viewPreseason, picks: viewPicks, weeks: viewWeeks, standings: viewStandings, survivor: viewSurvivor, rules: viewRules, me: viewMe, commish: viewCommish, history: viewHistory};
function render(){
  if (!S.cfg || !S.weeks) return;
  const [t, arg] = (location.hash.slice(1) || 'picks').split('/');
  const v = VIEWS[t] || viewPicks;
  document.querySelectorAll('#tabs a').forEach(a => a.toggleAttribute('aria-current', a.dataset.t === t || (!VIEWS[t] && a.dataset.t === 'picks')));
  const y = window.scrollY, same = S.lastHash === location.hash;
  S.lastHash = location.hash;
  $('#view').innerHTML = v(arg);
  if (same) window.scrollTo(0, y);
  // centre the current week's chip by scrolling only the chip row, never the page
  const nav = $('.weeknav'), chip = nav?.querySelector('[aria-current]');
  if (chip) nav.scrollLeft += chip.getBoundingClientRect().left - nav.getBoundingClientRect().left - (nav.clientWidth - chip.offsetWidth) / 2;
  wire();
}
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

const kick = iso => iso ? new Date(iso).toLocaleString([], {weekday: 'short', hour: 'numeric', minute: '2-digit'}) : '';
function weekNav(base, wk){
  const ws = S.weeks.filter(w => w.games?.length || w.week === currentWeek());
  return `<div class="weeknav" role="navigation" aria-label="Weeks">${ws.map(w =>
    `<a href="#${base}/${w.week}" class="chip"${w.week === wk ? ' aria-current="page"' : ''}>${w.week > 18 ? 'Playoffs' : 'Wk ' + w.week}</a>`).join('')}</div>`;
}
function optionsFor(g){
  const dog = g.fav === g.away ? g.home : g.away, lineTxt = g.line ? String(g.line) : '0';
  const ats = t => g.line ? `${t} ${t === g.fav ? '-' : '+'}${lineTxt}` : null;
  return [
    {text: ats(g.away), team: g.away, kind: 'ats', hint: '+2'},
    {text: ats(g.home), team: g.home, kind: 'ats', hint: '+2'},
    {text: `${g.away} ML`, team: g.away, kind: 'su', hint: g.away === dog && g.line ? '+3' : '+1'},
    {text: `${g.home} ML`, team: g.home, kind: 'su', hint: g.home === dog && g.line ? '+3' : '+1'}].filter(o => o.text);
}
function badge(r, lock){
  if (!r || r.outcome === 'open' || r.outcome === 'hidden') return '';
  if (r.outcome === 'pending'){
    if (r.live) return `<span class="badge live ${OUT[r.live.outcome]?.[1] || ''}" title="If it ended now">${r.live.pts > 0 ? '+' : ''}${r.live.pts} if it ends now</span>`;
    return `<span class="badge">Live</span>`;
  }
  const [label, cls] = OUT[r.outcome] || ['', ''];
  return `<span class="badge ${cls}">${label} · ${r.pts > 0 ? '+' : ''}${r.pts}${lock ? ' 🔒' : ''}</span>`;
}

function viewPicks(arg){
  const wk = +arg || currentWeek(), w = S.weeks.find(x => x.week === wk);
  let h = weekNav('picks', wk);
  if (!S.me) h += `<div class="card notice"><b>Who are you?</b><p class="small">Pick your name to make picks. ${S.cfg.hidePicks ? 'Everyone\'s picks show up once each game kicks off.' : 'Everyone\'s picks show on each game.'}</p><a class="btn" href="#me">Pick my name</a></div>`;
  else if (S.live && !S.pin) h += `<div class="card notice"><b>Enter your PIN</b><p class="small">Your PIN keeps your picks yours.</p><a class="btn" href="#me">Enter PIN</a></div>`;
  if (!S.live) h += `<p class="small mute">Can't reach the server right now, so picks can't be saved. This is the last saved copy.</p>`;
  if (!w || !w.games?.length) return h + `<p class="empty">No lines for ${wk > 18 ? 'the playoffs' : 'Week ' + wk} yet. ${nextPost(wk)}</p>`;
  const open = w.games.filter(g => !g.started).length;
  h += `<div class="weekhead"><h2>${esc(w.label || 'Week ' + wk)}</h2><span class="mute small">${open ? `${open} game${open > 1 ? 's' : ''} still open · picks lock at kickoff` : 'All games locked'}</span></div>`;
  h += weekLine(w);
  let round = null;
  w.games.forEach((g, i) => {
    if (g.round && g.round !== round){ round = g.round; h += `<h3 class="round">${esc(round)}</h3>`; }
    h += gameCard(w, i);
  });
  if (S.cfg.sheetId) h += `<p class="small mute sheetnote">Every pick is saved in the Google Sheet too, and you can make picks there instead if you like. ${sheetLink()}</p>`;
  return h;
}
// when a week's lines post: Wednesday at noon ET, or 24 hours before kickoff in a week that starts on a Wednesday
function nextPost(wk){
  const ks = (S.sched || []).filter(g => g.week === wk).map(g => g.kickoff).sort();
  if (!ks.length) return 'They post Wednesday at noon ET.';
  const at = Sc.postAt(ks[0]);
  if (Date.now() >= at) return 'They should be up any minute. Tap ↻ to check.';
  const f = o => at.toLocaleString('en-US', {timeZone: 'America/New_York', ...o});
  const time = f({hour: 'numeric', minute: '2-digit'}).replace(':00', ''), early = at.getTime() === Date.parse(ks[0]) - 864e5;
  return `They post ${f({weekday: 'long', month: 'short', day: 'numeric'})} at ${time === '12 PM' ? 'noon' : time} ET${early ? ', 24 hours before the first kickoff' : ''}.`;
}
function weekLine(w){
  if (!S.me) return '';
  const mine = weekScore(w, S.me), lockI = (w.picks?.[S.me] || []).findIndex(c => c.lock && c.text), open = w.games.filter(g => !g.started).length;
  return `<p class="small" id="weekline">${esc(S.me)}: <b>${mine.total} pts</b> ${open || w.games.some(g => !g.final) ? 'so far this week' : 'this week'}${lockI >= 0 ? ` · 🔒 on ${esc(cell(w, S.me, lockI).text)}` : open ? ' · no mortal lock yet' : ' · no mortal lock'}</p>`;
}
function gameCard(w, i){
  const g = w.games[i], wk = w.week;
  const c = S.me ? cell(w, S.me, i) : null, p = c && Sc.parsePick(c.text, g);
  const canEdit = S.live && S.me && S.pin && !g.started && !c?.hidden;
  const status = g.final ? 'Final' : g.started ? esc(g.detail || 'Live') : kick(g.kickoff) || esc(g.date);
  const sc = t => g.awayScore != null && g.started ? `<b class="sc">${t === 'a' ? g.awayScore : g.homeScore}</b>` : '';
  let h = `<article class="card game${g.started ? ' locked' : ''}" data-i="${i}">
    <div class="gtop"><span class="mute small">${status}</span><span class="line">${esc(g.lineText || 'No line')}</span></div>
    <div class="teams"><span>${esc(g.away)} ${sc('a')}</span><span class="at">@</span><span>${esc(g.home)} ${sc('h')}</span></div>`;
  if (canEdit){
    h += `<div class="opts">${optionsFor(g).map(o => {
      const on = p && p.team === o.team && p.kind === o.kind;
      return `<button class="opt${on ? ' on' : ''}" data-act="pick" data-i="${i}" data-text="${esc(o.text)}" aria-pressed="${on}">${esc(o.text)}<small>${c.lock && on ? (o.hint === '+3' ? '+6' : o.hint === '+2' ? '+4' : '+2') + ' / -3' : o.hint}</small></button>`;
    }).join('')}</div>
    <div class="gfoot">${c.text ? `<button class="lockbtn${c.lock ? ' on' : ''}" data-act="lock" data-i="${i}" aria-pressed="${!!c.lock}">🔒 ${c.lock ? 'Mortal lock' : 'Make this my mortal lock'}</button>
      <button class="link" data-act="clear" data-i="${i}">Clear</button>` : '<span class="mute small">No pick yet. No pick by kickoff is an L.</span>'}
      ${S.saving[wk + ':' + i] ? '<span class="mute small">Saving…</span>' : ''}</div>`;
  } else if (S.me && c){
    const r = result(w, S.me, i);
    h += `<div class="mine"><span>${c.text ? `You: <b>${c.lock ? '🔒 ' : ''}${esc(c.text)}</b>` : g.started ? 'You: <b>L</b> (no pick)' : 'No pick yet'}</span>${badge(r, c.lock)}</div>`;
  }
  h += g.started || !S.cfg.hidePicks ? everyone(w, i) : pickedCount(w, i);
  return h + `</article>`;
}
function pickedCount(w, i){
  const done = names().filter(n => cell(w, n, i).text || cell(w, n, i).hidden);
  return `<p class="small mute who">${done.length} of ${names().length} picked${done.length ? ': ' + done.map(esc).join(', ') : ''}</p>`;
}
function everyone(w, i){
  const g = w.games[i], tally = {};
  const rows = names().map(n => {
    const c = cell(w, n, i), r = result(w, n, i), p = Sc.parsePick(c.text, g);
    if (p?.team) tally[p.team] = (tally[p.team] || 0) + 1;
    return `<li class="${n === S.me ? 'me' : ''}"><span>${esc(n)}</span><span class="${c.lock ? 'b' : ''}${c.text || g.started ? '' : ' mute'}">${c.lock ? '🔒 ' : ''}${esc(c.hidden ? 'picked' : c.text || (g.started ? 'L' : 'no pick yet'))}</span>${badge(r, c.lock)}</li>`;
  }).join('');
  const t = [g.away, g.home].map(x => `${tally[x] || 0} on ${x}`).join(' · ');
  return `<details class="all"><summary class="small">Everyone's picks <span class="mute">(${t})</span></summary><ul class="plist">${rows}</ul></details>`;
}

function viewWeeks(arg){
  const wk = +arg || currentWeek(), w = S.weeks.find(x => x.week === wk);
  let h = weekNav('weeks', wk);
  if (!w || !w.games?.length) return h + `<p class="empty">No lines for this week yet. ${nextPost(wk)}</p>`;
  const ns = names(), sc = Object.fromEntries(ns.map(n => [n, weekScore(w, n)]));
  const hi = Math.max(...ns.map(n => sc[n].total)), fin = w.games.every(g => g.final);
  h += `<div class="weekhead"><h2>${esc(w.label || 'Week ' + wk)}</h2><span class="small mute">Red = underdog won · blue = covered · yellow = favorite won · 🔒 = mortal lock</span></div>
  <div class="gridwrap" tabindex="0" role="region" aria-label="Every pick for ${esc(w.label)}"><table class="grid"><thead><tr><th>Game</th>${ns.map(n => `<th class="${n === S.me ? 'me' : ''}">${esc(n)}</th>`).join('')}</tr></thead><tbody>`;
  w.games.forEach((g, i) => {
    h += `<tr><th><b>${esc(g.away)} @ ${esc(g.home)}</b><small>${esc(g.lineText)}${g.final ? ` · ${g.awayScore}-${g.homeScore}` : g.started ? ' · live' : ''}</small></th>`;
    for (const n of ns){
      const c = cell(w, n, i), r = result(w, n, i);
      const txt = c.hidden ? '✓' : c.text || (g.started ? 'L' : '');
      const cls = r.outcome === 'pending' && r.live ? 'pend' : (OUT[r.outcome]?.[1] || '');
      h += `<td class="${cls}${c.lock ? ' b' : ''}" title="${esc(OUT[r.outcome]?.[0] || '')}${r.pts ? ` ${r.pts > 0 ? '+' : ''}${r.pts}` : ''}">${c.lock ? '🔒' : ''}${esc(txt)}</td>`;
    }
    h += `</tr>`;
  });
  const row = (label, f, cls = '') => `<tr class="${cls}"><th>${label}</th>${ns.map(n => `<td>${f(n)}</td>`).join('')}</tr>`;
  h += row('Picks', n => sc[n].base, 'tot');
  h += row('Mortal lock', n => sc[n].lockGame ? (sc[n].lock > 0 ? '+' : '') + sc[n].lock : '', 'tot');
  if (ns.some(n => sc[n].adj)) h += row('Commish adj.', n => sc[n].adj || '', 'tot');
  h += row('Total', n => `<b class="${fin && sc[n].total === hi ? 'hi' : ''}">${sc[n].total}</b>`, 'tot');
  if (fin && w.sheet?.total){
    const diff = ns.filter(n => w.sheet.total[n] !== '' && +w.sheet.total[n] !== sc[n].total);
    if (diff.length) h += row('Sheet says', n => diff.includes(n) ? `<span class="warn">${esc(w.sheet.total[n])}</span>` : '', 'tot');
  }
  h += `</tbody></table></div>`;
  if (!fin) h += `<p class="small mute">Totals count finished games only.${S.cfg.hidePicks ? ' ✓ means picked, shown once that game kicks off.' : ''}</p>`;
  return h;
}

function viewStandings(){
  const rows = season(), lead = rows[0]?.grand || 0, bonus = playoffBonus(), cw = currentWeek();
  const segNames = S.cfg.segments.map(([a, b]) => `Wk ${a}–${b}`);
  let h = `<h2>Standings</h2><ol class="board">`;
  rows.forEach((r, k) => {
    const last = r.weeks[cw] || r.weeks[cw - 1];
    h += `<li class="card${r.n === S.me ? ' me' : ''}"><span class="rk">${k + 1}</span><div><b>${esc(r.n)}</b>
      <span class="small mute">🔒 ${r.lockW}-${r.lockL} (${r.lockPts > 0 ? '+' : ''}${r.lockPts}) · ${r.picks ? Math.round(100 * r.wins / r.picks) : 0}% right${r.bonus ? ` · ${r.bonusFinal ? '' : 'on pace for '}+${r.bonus} playoff picks` : ''}</span></div>
      <div class="pts"><b>${r.grand}</b><span class="small mute">${k ? `−${lead - r.grand}` : 'leader'}</span></div></li>`;
  });
  h += `</ol>`;
  // segments
  h += `<h2>By thirds</h2><div class="tablewrap"><table class="tbl"><thead><tr><th></th>${segNames.map(s => `<th>${s}</th>`).join('')}</tr></thead><tbody>`;
  const segMax = S.cfg.segments.map((_, i) => Math.max(...rows.map(r => r.segs[i])));
  for (const r of [...rows].sort((a, b) => a.n.localeCompare(b.n))) h += `<tr><th>${esc(r.n)}</th>${r.segs.map((v, i) => `<td class="${v && v === segMax[i] ? 'hi' : ''}">${v}</td>`).join('')}</tr>`;
  h += `</tbody></table></div>`;
  // week by week
  const ws = S.weeks.filter(w => w.games?.some(g => g.final));
  h += `<h2>Week by week</h2><div class="gridwrap" tabindex="0" role="region" aria-label="Points each week"><table class="grid wk"><thead><tr><th>Wk</th>${names().map(n => `<th>${esc(n)}</th>`).join('')}</tr></thead><tbody>`;
  for (const w of ws){
    const vals = names().map(n => rows.find(r => r.n === n).weeks[w.week]?.total ?? ''), fin = w.games.every(g => g.final);
    const hi = Math.max(...vals.filter(v => v !== '')), lo = Math.min(...vals.filter(v => v !== ''));
    h += `<tr><th><a href="#weeks/${w.week}">${w.week > 18 ? 'PO' : w.week}</a>${fin ? '' : '*'}</th>${vals.map(v => `<td class="${fin && v === hi ? 'hi' : fin && v === lo ? 'lo' : ''}">${v}</td>`).join('')}</tr>`;
  }
  h += `</tbody></table></div><p class="small mute">Green = week's best, red = week's worst. * = week still going.</p>`;
  // fun facts
  const best = rows.filter(r => r.best).sort((a, b) => b.best.total - a.best.total)[0];
  const locks = [...rows].sort((a, b) => b.lockPts - a.lockPts), dogs = [...rows].sort((a, b) => b.dog - a.dog);
  h += `<h2>Bragging rights</h2><div class="facts">
    ${best ? `<div class="card"><span class="small mute">Best week</span><b>${best.best.total}</b>${esc(best.n)}, week ${best.best.week}</div>` : ''}
    <div class="card"><span class="small mute">Mortal lock king</span><b>${locks[0].lockPts > 0 ? '+' : ''}${locks[0].lockPts}</b>${esc(locks[0].n)} (${locks[0].lockW}-${locks[0].lockL})</div>
    <div class="card"><span class="small mute">Worst locks</span><b>${locks.at(-1).lockPts}</b>${esc(locks.at(-1).n)} (${locks.at(-1).lockW}-${locks.at(-1).lockL})</div>
    <div class="card"><span class="small mute">Underdog whisperer</span><b>${dogs[0].dog}</b>${esc(dogs[0].n)}'s outright upsets</div></div>`;
  if (S.archive?.standings?.playoffPicks?.length) h += `<p class="small"><a href="#preseason">Preseason picks and each one's chances →</a></p>`;
  h += sheetCheck();
  return h;
}

// Where the sheet's hand-typed totals differ from the app's (ESPN scores + the rules)
function sheetCheck(){
  const items = [];
  for (const w of S.weeks){
    if (!w.games?.length || !w.games.every(g => g.final) || !w.sheet?.total) continue;
    for (const n of names()){
      const s = weekScore(w, n), st = w.sheet.total[n];
      if (st === '' || st == null || +st === s.total - s.adj) continue;
      const why = [];
      w.games.forEach((g, i) => {
        const c = cell(w, n, i), r = result(w, n, i);
        if (c.mark !== undefined && !c.lock){
          const sheetPts = {dog: 3, ats: 2, fav: 1}[c.mark] || 0;
          if (sheetPts !== r.pts) why.push(`${c.text} (${g.away} ${g.awayScore}, ${g.home} ${g.homeScore}) is worth ${r.pts}, the sheet counted ${sheetPts}`);
        }
      });
      items.push(`<li><b>Week ${w.week}, ${esc(n)}:</b> sheet ${esc(st)}, app ${s.total - s.adj}${s.adj ? ` (${s.total} with the commish's ${s.adj > 0 ? '+' : ''}${s.adj})` : ''}.${why.length ? ' ' + esc(why.join('; ')) + '.' : ''}</li>`);
    }
  }
  return `<details class="card check"><summary><b>Sheet check</b> <span class="mute small">${items.length ? `${items.length} difference${items.length > 1 ? 's' : ''}` : 'all weeks match'}</span></summary>
    <p class="small mute">The app scores every pick from ESPN's final scores and the rules, and the app's score is the one that counts. This lists every finished week where the sheet's hand-typed total doesn't match, so the sheet can be fixed. To keep a different score for a week, the commish adds an adjustment on the <a href="#commish">Commish page</a>.</p><ul class="small">${items.join('') || '<li>Every week matches.</li>'}</ul></details>`;
}

// Preseason picks: division winners and wild cards, with the
// chance each one comes true from ESPN's FPI. A division pick hits if that team wins the division; a wild-card
// pick hits if that team gets a wild card. A playoff team in the wrong spot still earns 1.
function spotChance(s, t){
  const f = S.fpi?.[t]; if (!f) return null;
  const div = /East|North|South|West/.test(s.spot);
  return {hit: div ? f.div : f.wc, any: f.po, exp: div ? 3 * f.div + (f.po - f.div) : 3 * f.wc + f.div};
}
const pct = x => x == null ? '–' : x >= 99.95 ? '✓' : x < 0.05 ? '✗' : x < 1 ? '<1%' : x > 99 ? '>99%' : Math.round(x) + '%';
const heat = x => x == null ? '' : x >= 99.95 ? 'o-ats' : x < 0.05 ? 'dead' : x >= 50 ? 'p-hi' : x >= 15 ? 'p-mid' : 'p-lo';
function viewPreseason(arg){
  const spots = S.archive?.standings?.playoffPicks || [], ns = names();
  if (!spots.length) return `<h2>Preseason picks</h2><p class="empty">No preseason picks in the sheet.</p>`;
  const who = ns.includes(arg) ? arg : ns.includes(S.me) ? S.me : ns[0];
  let h = `<h2>Preseason picks</h2><p class="small mute">Made before Week 1 and locked for the season. Chances are ESPN's Football Power Index${S.fpi ? '' : ' (loading…)'}: for a division pick, the chance that team wins the division; for a wild card, the chance it gets a wild card.</p>`;
  // projected bonus
  if (S.fpi){
    const rows = ns.map(n => ({n, exp: spots.reduce((a, s) => a + (spotChance(s, s.picks[n])?.exp || 0) / 100, 0),
      max: 3 * spots.length, now: playoffBonus()?.[n]?.pts})).sort((a, b) => b.exp - a.exp);
    h += `<div class="tablewrap"><table class="tbl"><thead><tr><th>Projected bonus</th><th>Expected</th><th>If it ended today</th></tr></thead><tbody>
      ${rows.map(r => `<tr class="${r.n === S.me ? 'me' : ''}"><td><a href="#preseason/${encodeURIComponent(r.n)}">${esc(r.n)}</a></td><td><b>${r.exp.toFixed(1)}</b></td><td>${r.now ?? '–'}</td></tr>`).join('')}
      </tbody></table></div><p class="small mute">Expected = 3 × chance of the exact spot + 1 × chance of making the playoffs in another spot, added up over all 14 picks.</p>`;
  }
  // one person's card
  h += `<div class="weeknav" role="navigation" aria-label="People">${ns.map(n => `<a class="chip" href="#preseason/${encodeURIComponent(n)}"${n === who ? ' aria-current="page"' : ''}>${esc(n)}</a>`).join('')}</div>`;
  h += `<div class="card"><h3>${esc(who)}'s picks</h3>`;
  for (const conf of ['AFC', 'NFC']){
    h += `<p class="small mute conf">${conf}</p><ul class="fut">`;
    for (const s of spots.filter(x => x.conf === conf)){
      const t = s.picks[who], c = spotChance(s, t), x = c?.hit;
      h += `<li><span class="spot">${esc(s.spot.replace(/^(AFC|NFC) /, ''))}</span><b>${esc(t || '—')}</b>
        <span class="bar" aria-hidden="true"><i class="${heat(x)}" style="width:${x == null ? 0 : Math.max(2, x)}%"></i></span><span class="p ${heat(x)}">${pct(x)}</span></li>`;
    }
    h += `</ul>`;
  }
  h += `</div>`;
  // everyone
  h += `<h2>Everyone's picks</h2><div class="gridwrap" tabindex="0" role="region" aria-label="Everyone's preseason picks"><table class="grid fgrid"><thead><tr><th>Spot</th>${ns.map(n => `<th class="${n === S.me ? 'me' : ''}">${esc(n)}</th>`).join('')}</tr></thead><tbody>`;
  for (const s of spots) h += `<tr><th>${esc(s.conf)} ${esc(s.spot.replace(/^(AFC|NFC) /, ''))}</th>${ns.map(n => {
    const x = spotChance(s, s.picks[n])?.hit; return `<td class="${heat(x)}">${esc(s.picks[n] || '')}<small>${pct(x)}</small></td>`; }).join('')}</tr>`;
  h += `</tbody></table></div><p class="small mute">✓ = locked in, ✗ = can't happen any more.</p>`;
  return h;
}

function viewSurvivor(){
  const sv = S.archive?.survivor;
  if (!sv) return `<h2>Survivor</h2><p class="empty">No survivor picks.</p>`;
  const winOf = {};
  for (const w of S.weeks) for (const g of w.games || []) if (g.final && g.awayScore !== g.homeScore){
    winOf[w.week] = winOf[w.week] || {};
    winOf[w.week][g.away] = g.awayScore > g.homeScore; winOf[w.week][g.home] = g.homeScore > g.awayScore;
  }
  // Lose (or skip a week) and you're out, unless everyone still alive loses that week: then the week is skipped
  // and nobody is. Each team can only be used once, including teams picked in a skipped week.
  const ns = names(), out = {}, cells = {}, used = Object.fromEntries(ns.map(n => [n, new Set()]));
  for (const row of sv.weeks){
    const alive = ns.filter(n => !out[n]), lost = [];
    cells[row.week] = {};
    for (const n of ns){
      const txt = row.picks[n] || '', t = Sc.team(txt.split(/[\s(]/)[0]), won = winOf[row.week]?.[t];
      if (out[n]){ cells[row.week][n] = ['dead', txt]; continue; }
      const again = t && used[n].has(t);
      if (t) used[n].add(t);
      if (again){ lost.push(n); cells[row.week][n] = ['o-miss b', txt + ' (used) ✗']; }
      else if (!txt || won === false){ lost.push(n); cells[row.week][n] = ['o-miss b', txt ? txt + ' ✗' : '—']; }
      else cells[row.week][n] = [won ? 'o-ats' : '', txt];
    }
    if (lost.length && lost.length === alive.length) lost.forEach(n => cells[row.week][n] = ['o-fav', (row.picks[n] || '—') + ' ✗']);
    else lost.forEach(n => out[n] = row.week);
  }
  const left = ns.filter(n => !out[n]), champ = left.length === 1 ? left[0] : S.cfg.survivorChampion;
  let h = `<h2>Survivor</h2>`;
  if (champ) h += `<div class="card champ"><span class="small">Survivor champion</span><b>🏆 ${esc(champ)}</b></div>`;
  else if (left.length) h += `<p>Still alive: <b>${left.map(esc).join(', ')}</b></p>`;
  h += `<div class="gridwrap" tabindex="0" role="region" aria-label="Survivor picks"><table class="grid"><thead><tr><th>Wk</th>${ns.map(n => `<th>${esc(n)}</th>`).join('')}</tr></thead><tbody>`;
  for (const row of sv.weeks)
    h += `<tr><th>${row.week}</th>${ns.map(n => { const [c, t] = cells[row.week][n]; return `<td class="${c}">${esc(t)}</td>`; }).join('')}</tr>`;
  h += `</tbody></table></div><p class="small mute">Blue = survived the week. ✗ = knocked out. Yellow ✗ = everyone left lost that week, so the week was skipped (those teams are still used up). Faded picks came after being knocked out (for the love of the game).</p>`;
  h += `<p class="small"><a href="#history">Past survivor winners are on the History tab →</a></p>`;
  return h;
}

function viewRules(){
  const P = Sc.POINTS;
  return `<h2>How it works</h2>
  <div class="card"><h3>Picks</h3><p>Every Wednesday at noon ET the app posts a line for each game: ESPN's line (DraftKings) at that moment. In a week that starts with a Wednesday game, all of that week's lines post 24 hours before that first kickoff instead. Lines don't move after that.</p>
  <p>For each game, pick one:</p><ul><li><b>A side against the spread</b>, like <i>SEA -3.5</i> or <i>NE +3.5</i>. Right if that team covers.</li>
  <li><b>A team straight up</b> (<i>ML</i>). Right if that team wins. Riskier on the underdog, so it pays more.</li></ul>
  <p>You can change a pick until that game kicks off. After kickoff it's locked. <b>No pick by kickoff is an automatic L.</b></p>
  <p>${S.cfg.hidePicks ? 'Nobody sees anyone else\'s pick on a game until it kicks off.' : 'Everyone can see everyone\'s picks, before and after kickoff.'}</p></div>
  <div class="card"><h3>Points</h3><table class="tbl"><thead><tr><th></th><th>Pick</th><th>🔒 Lock</th></tr></thead><tbody>
  <tr><td><span class="dot o-dog"></span>Underdog wins straight up</td><td>${P.reg.dog}</td><td>${P.lock.dog}</td></tr>
  <tr><td><span class="dot o-ats"></span>Covers the spread</td><td>${P.reg.ats}</td><td>${P.lock.ats}</td></tr>
  <tr><td><span class="dot o-fav"></span>Favorite wins straight up</td><td>${P.reg.fav}</td><td>${P.lock.fav}</td></tr>
  <tr><td><span class="dot o-miss"></span>Wrong</td><td>${P.reg.miss}</td><td>${P.lock.miss}</td></tr></tbody></table></div>
  <div class="card"><h3>Mortal lock</h3><p>One per week (one per round in the playoffs). It doubles the points if you're right and costs 3 if you're wrong. You can move it until the game it's on kicks off.</p></div>
  <div class="card"><h3>Season</h3><p>Points add up all season. The standings also split the season into thirds (weeks ${S.cfg.segments.map(s => s.join('–')).join(', ')}). </p></div>
  <div class="card"><h3>Preseason picks</h3><p>Before Week 1, everyone picks each division winner and three wild cards per conference. They can't be changed once the season starts.</p>
  <ul><li><b>3 points</b> for each correct division winner, and for each correct wild card (any of the three wild-card slots).</li>
  <li><b>1 point</b> if you picked a team as a wild card and it won its division instead, or picked it to win the division and it got a wild card.</li></ul>
  <p>The points count once Week 18 is over. Until then, the Preseason tab shows each pick's chances.</p></div>
  <div class="card"><h3>Playoffs</h3><p>Same picks and points, one round at a time. One mortal lock per round.</p></div>
  <div class="card"><h3>Survivor</h3><p>Pick one team to win each week. Lose, or miss a week, and you're out. You can use each team only once.</p>
  <p>If everyone still alive loses in the same week, that week is skipped and nobody's out. The teams picked that week are still used up.</p></div>
  <div class="card"><h3>Lines</h3><p>Lines post on their own every Wednesday at noon ET for that week's games (or 24 hours before the first kickoff, when a week starts on a Wednesday). If ESPN has no line on a game at noon, it gets one as soon as ESPN posts it, before kickoff. A line never changes once it's posted, unless the commish fixes a mistake before that game kicks off.</p>
  <p>Scores come from ESPN, and the app does the scoring.</p></div>
  <div class="card"><h3>The sheet</h3><p>The Google Sheet is the official record. Every pick made in the app is saved into your column there (bold = mortal lock), and final scores go in the Results column, so anyone can check the math by hand.</p>
  <p>You can also type your picks straight into the sheet, the old way. The app picks them up. The sheet can't lock at kickoff, so a pick typed there after its game started gets a note on the cell saying when, for the commish to check. Picks typed in the sheet can be seen by anyone who opens it.</p>
  <p>${sheetLink()}</p></div>`;
}

function viewMe(){
  const ns = names();
  let h = `<h2>Who are you?</h2><p class="small mute">Pick your name. ${S.live ? 'The first time, you choose a PIN, and you\'ll need it to change your picks on any phone.' : ''}</p>
  <div class="namegrid">${ns.map(n => `<button class="opt${n === S.me ? ' on' : ''}" data-act="name" data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div>`;
  const n = S.pending || S.me;
  if (S.live && n && (S.pending || !S.pin)){
    const isNew = !S.pinSet[n.toLowerCase()];
    h += `<form class="card pinform" data-n="${esc(n)}" data-new="${isNew}"><h3>${esc(n)}</h3>
      <label>${isNew ? 'Choose a PIN (4 to 8 digits)' : 'Your PIN'}<input name="pin" inputmode="numeric" pattern="[0-9]*" minlength="4" maxlength="8" autocomplete="${isNew ? 'new-password' : 'current-password'}" required></label>
      ${isNew ? '<label>Type it again<input name="pin2" inputmode="numeric" pattern="[0-9]*" minlength="4" maxlength="8" autocomplete="new-password" required></label>' : '<p class="small mute">Forgot it? The commish can reset it.</p>'}
      <button class="btn" type="submit">${isNew ? 'Save my PIN' : 'Sign in'}</button></form>`;
  } else if (S.me) h += `<p>You're <b>${esc(S.me)}</b>${S.pin ? ' and signed in' : ''}. <button class="link" data-act="signout">Sign out</button></p>`;
  if (S.live) h += `<p class="small"><a href="#commish">Commish page</a></p>`;
  return h;
}

/* ---------- history ---------- */
// Every season on record (data/history.json, from the old sheets) plus this one so far.
async function loadHistory(){
  if (S.histLoading) return;
  S.histLoading = true;
  try { S.hist = await getJSON('data/history.json'); }
  catch (e) { S.hist = {seasons: [], error: e.message}; }
  if (/^#history/.test(location.hash)) render();
}
function histStats(){
  const done = S.weeks.filter(w => w.games?.length && w.games.every(g => g.final) && w.week <= 18);
  const cur = PickemHistory.fromWeeks(S.cfg.season, names(), S.weeks);
  const rows = season();
  cur.standings = {weekly: Object.fromEntries(done.map(w => [w.week, Object.fromEntries(rows.map(r => [r.n, r.weeks[w.week]?.total ?? 0]))]))};
  const past = S.hist.seasons.filter(x => x.season < S.cfg.season);
  const sv = S.archive?.survivor?.weeks;
  if (sv?.length){
    const picks = Object.fromEntries(names().map(n => [n, sv.filter(w => (w.picks[n] || '').trim()).map(w => ({w: w.week, team: w.picks[n].trim()}))]).filter(([, p]) => p.length));
    cur.survivor = {winner: S.cfg.survivorChampion ? [S.cfg.survivorChampion] : [], picks};
  }
  const key = past.length + ':' + cur.games.length + ':' + JSON.stringify(cur.standings.weekly).length;
  if (S.histKey !== key){ S.histKey = key; S.histData = PickemHistory.compute([...past, cur.games.length ? cur : null].filter(Boolean)); }
  return S.histData;
}
const pc = x => x == null ? '–' : (100 * x).toFixed(1) + '%';
const ord = k => k + (['th', 'st', 'nd', 'rd'][k % 100 > 10 && k % 100 < 14 ? 0 : k % 10] || 'th');
const wk = (season, w) => `${season} ${PickemHistory.wkLabel(w).replace('Week ', 'Wk ')}`;
function viewHistory(arg){
  if (!S.hist){ loadHistory(); return `<h2>History</h2><p class="empty">Loading every season…</p>`; }
  if (!S.hist.seasons.length) return `<h2>History</h2><p class="empty">No old seasons yet.</p>`;
  const H = histStats(), years = S.hist.seasons.map(x => x.season).concat(S.cfg.season);
  const first = Math.min(...years), missing = [];
  for (let y = first; y < S.cfg.season; y++) if (!years.includes(y)) missing.push(y);
  const who = arg && H.people.find(p => p.n === decodeURIComponent(arg));
  const chips = `<div class="weeknav" role="navigation" aria-label="People"><a href="#history" class="chip"${who ? '' : ' aria-current="page"'}>Everyone</a>${H.people.map(p =>
    `<a href="#history/${encodeURIComponent(p.n)}" class="chip"${who?.n === p.n ? ' aria-current="page"' : ''}>${esc(p.n)}</a>`).join('')}</div>`;
  if (who) return chips + personCard(H, who);
  const R = H.records, fact = (label, big, line) => `<div class="card"><span class="small mute">${label}</span><b>${big}</b>${line}</div>`;
  let h = chips + `<h2>History</h2><p class="small mute">${first}–${S.cfg.season} from the old sheets${missing.length ? ` (no sheet for ${missing.join(', ')}${S.cfg.historyNotes?.[2021] && missing.includes(2021) ? '; 2021 was played on Yahoo' : ''})` : ''}. Through 2018 every pick was straight up for a point; lines and mortal locks came in 2019. Points and champions are each year's own sheet totals, bonus points included. Who was right is checked against ESPN's final scores.</p>`;
  // trophy case
  h += `<h2>Champions</h2><div class="tablewrap"><table class="tbl"><thead><tr><th>Year</th><th>Champion</th><th>Pts</th><th>Runner-up</th></tr></thead><tbody>`;
  // seasons with no sheet but something on record (config.json → historyNotes), e.g. 2021 on Yahoo
  const notes = Object.entries(S.cfg.historyNotes || {}).map(([y, n]) => ({season: +y, note: n}));
  for (const c of [...H.champions, ...notes].sort((a, b) => b.season - a.season)){
    if (c.note){
      const f = Object.entries(c.note.finishes || {}).map(([n, k]) => `${esc(n)} ${ord(k)}`).join(', ');
      h += `<tr><td>${c.season}</td><td>${c.note.champion ? `🏆 <b>${esc(c.note.champion)}</b>` : '<i class="mute">not on record</i>'}</td><td></td><td class="small">${esc(c.note.where || '')}${c.note.teams ? `, ${c.note.teams} teams` : ''}${f ? ` · ${f}` : ''}</td></tr>`;
      continue;
    }
    const ru = c.rows.find(r => r.rank > 1);
    h += c.live ? `<tr><td>${c.season}</td><td><i>${esc(c.rows[0]?.n || '')} leads</i></td><td>${c.rows[0]?.total ?? ''}</td><td class="mute">in progress</td></tr>`
      : `<tr><td>${c.season}</td><td>🏆 <b>${c.champ.map(esc).join(' & ')}</b></td><td>${c.rows[0].total}</td><td>${ru ? `${esc(ru.n)} <span class="mute">−${c.rows[0].total - ru.total}</span>` : ''}</td></tr>`;
  }
  h += `</tbody></table></div>`;
  // all-time table
  h += `<h2>All-time</h2><div class="gridwrap" tabindex="0" role="region" aria-label="All-time table"><table class="grid"><thead><tr><th></th><th>🏆</th><th>Yrs</th><th>Avg finish</th><th>Right</th><th>🔒 W-L</th><th>🔒 pts</th><th>Weekly highs</th></tr></thead><tbody>`;
  for (const p of H.people) h += `<tr><th><a href="#history/${encodeURIComponent(p.n)}">${esc(p.n)}</a></th><td>${p.titles || ''}</td><td>${p.seasons.length}</td><td>${p.avgFinish ? p.avgFinish.toFixed(1) : '–'}</td><td>${pc(p.pct)}</td><td>${p.lockW + p.lockL ? `${p.lockW}-${p.lockL}` : '–'}</td><td>${p.lockW + p.lockL ? (p.lockPts > 0 ? '+' : '') + p.lockPts : '–'}</td><td>${p.weekWins}</td></tr>`;
  h += `</tbody></table></div><p class="small mute">Right = picks that won (straight up) or covered, out of picks made, every season. Weekly highs = weeks with the top score (ties count). Tap a name for their page.</p>`;
  // records
  const bw = R.bestWeek[0], ww = R.worstWeek[0], sw = R.bestSuWeek[0], bs = R.bestSeason[0], bp = R.bestPct[0], wp = R.worstPct[0], st = R.streak[0];
  const ls = R.lockStreak[0], lk = R.lockSkid[0], bl = R.blowout[0], ph = R.photo[0];
  h += `<h2>Records</h2><div class="facts">
    ${bw ? fact('Best week', bw.pts, `${esc(bw.n)}, ${wk(bw.season, bw.w)}`) : ''}
    ${ww ? fact('Worst week', ww.pts, `${esc(ww.n)}, ${wk(ww.season, ww.w)}`) : ''}
    ${sw ? fact('Most right in a week (straight-up years)', sw.pts, `${esc(sw.n)}, ${wk(sw.season, sw.w)}`) : ''}
    ${bs ? fact('Best season (since 2019)', bs.total, `${esc(bs.n)}, ${bs.season}`) : ''}
    ${bp ? fact('Best season, right', pc(bp.pct), `${esc(bp.n)}, ${bp.season} (${bp.W}-${bp.L})`) : ''}
    ${wp ? fact('Worst season, right', pc(wp.pct), `${esc(wp.n)}, ${wp.season} (${wp.W}-${wp.L})`) : ''}
    ${st ? fact('Hottest streak', `${st.len} in a row`, `${esc(st.n)}, ${st.season}, ending ${st.end}`) : ''}
    ${ls ? fact('Mortal lock streak', `${ls.lockStreak.len} straight`, `${esc(ls.n)}, ending ${ls.lockStreak.season} ${ls.lockStreak.end}`) : ''}
    ${lk ? fact('Mortal lock skid', `${lk.lockSkid.len} straight`, `${esc(lk.n)}, ending ${lk.lockSkid.season} ${lk.lockSkid.end}`) : ''}
    ${bl ? fact('Biggest title win', `by ${bl.margin}`, `${bl.champ.map(esc).join(' & ')}, ${bl.season}`) : ''}
    ${ph ? fact('Closest title race', ph.margin ? `by ${ph.margin}` : 'a tie', `${ph.champ.map(esc).join(' & ')}, ${ph.season}`) : ''}</div>`;
  h += `<div class="card"><h3>Top weeks (since 2019)</h3><ol class="small">${R.bestWeek.map(r => `<li><b>${r.pts}</b> ${esc(r.n)}, ${wk(r.season, r.w)}</li>`).join('')}</ol>
    <h3>Rock bottom</h3><ol class="small">${R.worstWeek.map(r => `<li><b>${r.pts}</b> ${esc(r.n)}, ${wk(r.season, r.w)}</li>`).join('')}</ol></div>`;
  if (R.upsets.length) h += `<div class="card"><h3>Biggest upsets called</h3><p class="small mute">Underdogs taken straight up that won outright.</p><ol class="small">${R.upsets.map(u =>
    `<li><b>${esc(u.team)} +${u.line}</b> over ${esc(u.opp)}, ${u.score}${u.lock ? ' 🔒' : ''} · ${esc(u.n)}, ${wk(u.season, u.w)}</li>`).join('')}</ol></div>`;
  // survivor
  const SV = H.survivor;
  if (SV.years.length) h += `<div class="card"><h3>Survivor</h3><ul class="plain small">${[...SV.years].reverse().map(y =>
    `<li><b>${y.season}</b> ${y.winner.length ? `🏆 <b>${y.winner.map(esc).join(' & ')}</b>` : '<i>still going</i>'}${y.winner.length ? ` · last pick week ${Math.max(...y.runs.filter(r => y.winner.includes(r.n)).map(r => r.weeks))}` : ''}</li>`).join('')}</ul>
    <p class="small mute">Survivor tabs start in 2023.</p></div>`;
  // the crowd
  const C = H.crowd, last = C.big.slice(-5).reverse();
  if (C.n) h += `<div class="card"><h3>When you all agree</h3><p>When at least 3 in 4 of you took the same team, that team won <b>${pc(C.W / (C.W + C.L))}</b> of the time (${C.W}-${C.L}).</p>
    ${C.big.length ? `<p class="small">Everyone on the same team and it lost: <b>${C.big.length}</b> times. Latest:</p><ul class="small">${last.map(b => `<li>${esc(b.team)} lost to ${esc(b.opp)} ${b.score} · ${wk(b.season, b.w)}</li>`).join('')}</ul>` : ''}</div>`;
  // teams
  const T = H.teams, top = T.filter(t => t.n >= 60);
  h += `<div class="card"><h3>Teams</h3><p class="small">Most backed: ${T.slice(0, 5).map(t => `<b>${t.t}</b> ${t.n}`).join(' · ')}</p>
    <p class="small">Best to back: ${[...top].sort((a, b) => b.pct - a.pct).slice(0, 3).map(t => `<b>${t.t}</b> ${pc(t.pct)}`).join(' · ')}</p>
    <p class="small">Worst to back: ${[...top].sort((a, b) => a.pct - b.pct).slice(0, 3).map(t => `<b>${t.t}</b> ${pc(t.pct)}`).join(' · ')}</p></div>`;
  return h;
}
function personCard(H, p){
  const fin = p.finishes, others = Object.entries(p.h2h).sort((a, b) => (b[1].W + b[1].L + b[1].T) - (a[1].W + a[1].L + a[1].T));
  let h = `<h2>${esc(p.n)}</h2><div class="facts">
    <div class="card"><span class="small mute">Titles</span><b>${p.titles}</b>${p.podiums} top-3 finish${p.podiums === 1 ? '' : 'es'}</div>
    <div class="card"><span class="small mute">Right</span><b>${pc(p.pct)}</b>${p.W}-${p.L}${p.Pu ? `-${p.Pu}` : ''}</div>
    <div class="card"><span class="small mute">Mortal locks</span><b>${p.lockW + p.lockL ? `${p.lockW}-${p.lockL}` : '–'}</b>${p.lockW + p.lockL ? `${p.lockPts > 0 ? '+' : ''}${p.lockPts} pts` : 'none on record'}</div>
    <div class="card"><span class="small mute">Weekly highs</span><b>${p.weekWins}</b>in ${p.weeks} weeks</div>
    ${p.fav ? `<div class="card"><span class="small mute">Most backed</span><b>${p.fav.t}</b>${p.fav.n} times, ${p.fav.W}-${p.fav.L}</div>` : ''}
    ${p.luckiest ? `<div class="card"><span class="small mute">Lucky charm</span><b>${p.luckiest.t}</b>${pc(p.luckiest.pct)} right (${p.luckiest.W}-${p.luckiest.L})</div>` : ''}
    ${p.kryptonite ? `<div class="card"><span class="small mute">Kryptonite</span><b>${p.kryptonite.t}</b>${pc(p.kryptonite.pct)} right (${p.kryptonite.W}-${p.kryptonite.L})</div>` : ''}
    ${H.survivor.years.some(y => y.runs.some(r => r.n === p.n)) ? `<div class="card"><span class="small mute">Survivor</span><b>${H.survivor.titles[p.n] || 0} won</b>${H.survivor.years.filter(y => y.winner.includes(p.n)).map(y => y.season).join(', ') || `in ${H.survivor.years.filter(y => y.runs.some(r => r.n === p.n)).length} played`}</div>` : ''}
    ${p.dogWins ? `<div class="card"><span class="small mute">Upsets called</span><b>${p.dogWins}</b>underdogs that won outright (since 2019)</div>` : ''}</div>`;
  h += `<h3>Every season</h3><div class="tablewrap"><table class="tbl"><thead><tr><th>Year</th><th>Finish</th><th>Pts</th><th>Right</th></tr></thead><tbody>${[...H.champions].reverse().map(c => {
    const r = c.rows.find(x => x.n === p.n);
    return r ? `<tr><td>${c.season}</td><td>${c.live ? `<i>${ord(r.rank)} so far</i>` : `${r.rank === 1 ? '🏆 ' : ''}${ord(r.rank)} of ${c.rows.length}`}</td><td>${r.total}</td><td>${pc(r.pct)}</td></tr>` : '';
  }).join('')}</tbody></table></div>`;
  h += `<h3>Head to head</h3><p class="small mute">Weeks ${esc(p.n)} outscored them, and weeks they outscored ${esc(p.n)}.</p><div class="tablewrap"><table class="tbl"><thead><tr><th></th><th>Won</th><th>Lost</th><th>Tied</th></tr></thead><tbody>${others.map(([o, r]) =>
    `<tr><td><a href="#history/${encodeURIComponent(o)}">${esc(o)}</a></td><td class="${r.W > r.L ? 'hi' : ''}">${r.W}</td><td>${r.L}</td><td>${r.T}</td></tr>`).join('')}</tbody></table></div>`;
  return h;
}

/* ---------- commish ---------- */
// Lines (post now from ESPN, fix one before kickoff), score adjustments and PIN resets. Needs the commish code,
// which this phone remembers.
function viewCommish(arg){
  if (!S.live) return `<h2>Commish</h2><p class="empty">Can't reach the server right now.</p>`;
  const ns = names();
  if (!store.get('admin', null)) return `<h2>Commish</h2><form class="card adminform"><label>Commish code<input name="admin" type="password" autocomplete="current-password" required></label>
    <button class="btn" type="submit">Open</button></form><p class="small mute">The code is ADMIN_CODE in the Apps Script.</p>`;
  const wk = +arg || currentWeek(), w = S.weeks.find(x => x.week === wk), games = w?.games || [];
  let h = weekNav('commish', wk) + `<h2>Commish</h2>`;
  h += `<div class="card"><h3>Lines: ${esc(w?.label || 'Week ' + wk)}</h3>`;
  if (!games.length) h += `<p class="small">No lines yet. ${nextPost(wk)}</p>`;
  else h += `<p class="small mute">A line can be fixed until that game kicks off. Write it like <i>SEA -3.5</i> or <i>PK</i>.</p>` + games.map((g, i) =>
    `<form class="lineform row" data-i="${i}"><span class="lg">${g.round && wk > 18 ? `<small class="mute">${esc(g.round)}</small> ` : ''}${esc(g.away)} @ ${esc(g.home)}</span>
      <input name="line" value="${esc(g.lineText)}" ${g.started ? 'disabled' : ''} aria-label="Line for ${esc(g.away)} at ${esc(g.home)}" autocapitalize="characters">
      ${g.started ? '<span class="mute small">Kicked off</span>' : '<button class="btn sm" type="submit">Save</button>'}</form>`).join('');
  h += `<p class="small">Lines post by themselves Wednesday at noon ET (24 hours before kickoff in a week that starts on Wednesday). If they're late, or a game is missing its line, this gets ESPN's lines now. It only fills in what's missing and never changes a posted line.</p>
    <button class="btn" data-act="postlines" data-w="${wk}">Get ${wk > 18 ? 'this round\'s' : 'Week ' + wk} lines from ESPN now</button></div>`;
  h += `<div class="card"><h3>Score adjustments</h3><p class="small mute">Adds to (or takes from) someone's total for a week, on top of what the app scores.</p>
    <ul class="plist">${(S.adj || []).map(a => `<li><span>Week ${a.week} · ${esc(a.name)}</span><span>${a.pts > 0 ? '+' : ''}${a.pts}${a.note ? ` <small class="mute">${esc(a.note)}</small>` : ''}</span><button class="link" data-act="unadjust" data-row="${a.row}">Remove</button></li>`).join('') || '<li class="mute">None</li>'}</ul>
    <form class="adjform grid2"><label>Week<input name="week" type="number" min="1" max="22" value="${wk}" required></label>
      <label>Name<select name="n">${ns.map(x => `<option>${esc(x)}</option>`).join('')}</select></label>
      <label>Points<input name="pts" type="number" step="1" required></label><label>Why<input name="note" maxlength="200"></label>
      <button class="btn" type="submit">Add adjustment</button></form></div>`;
  h += `<div class="card"><h3>Reset a PIN</h3><form class="resetform"><label>Name<select name="n">${ns.map(x => `<option>${esc(x)}</option>`).join('')}</select></label>
    <button class="btn" type="submit">Reset PIN</button></form><p class="small mute">They choose a new PIN the next time they pick their name.</p></div>
    <p class="small">${sheetLink()}</p>
    <p class="small"><button class="link" data-act="adminout">Forget the commish code on this phone</button></p>`;
  return h;
}
// ESPN's lines for an app week (playoffs: the next round still to start) → {week, games:[{away, home, kickoff, line}]}
async function espnLines(wk){
  const pull = async (type, n) => ((await getJSON(`${ESPN}/scoreboard?dates=${S.cfg.season}&seasontype=${type}&week=${n}`)).events || []).map(e => {
    const c = e.competitions[0], a = c.competitors.find(x => x.homeAway === 'away'), h = c.competitors.find(x => x.homeAway === 'home');
    const d = String(c.odds?.[0]?.details || '').trim(), m = d.match(/^([A-Za-z]{2,4})\s*-\s*(\d+(?:\.\d+)?)$/);
    return {away: Sc.team(a.team.abbreviation), home: Sc.team(h.team.abbreviation), kickoff: e.date, pre: c.status.type.state === 'pre',
      line: /^(even|pk|pick)/i.test(d) ? 'PK' : m ? `${Sc.team(m[1])} -${m[2]}` : ''};
  }).filter(g => [g.away, g.home].every(t => /^[A-Z]{2,3}$/.test(t) && !['TBD', 'AFC', 'NFC'].includes(t)));
  if (wk <= 18) return {week: wk, games: await pull(2, wk)};
  for (const [i, n] of [1, 2, 3, 5].entries()){
    const gs = await pull(3, n);
    if (gs.some(g => g.pre)) return {week: 19 + i, games: gs};
  }
  return {week: wk, games: []};
}

/* ---------- actions ---------- */
async function post(body){
  const r = await fetch(S.cfg.appsScriptUrl, {method: 'POST', headers: {'Content-Type': 'text/plain'}, body: JSON.stringify(body)});
  return r.json();
}
function wire(){
  $('#view').querySelectorAll('[data-act]').forEach(b => b.onclick = () => act(b.dataset.act, b));
  const f = $('.pinform');
  if (f) f.onsubmit = async e => {
    e.preventDefault();
    const n = f.dataset.n, pin = f.pin.value.trim(), isNew = f.dataset.new === 'true';
    if (isNew && pin !== f.pin2.value.trim()) return toast('The PINs don\'t match');
    const j = await post({action: isNew ? 'claim' : 'check', name: n, pin}).catch(() => ({ok: false, error: 'No connection'}));
    if (!j.ok) return toast(j.error || 'That didn\'t work');
    store.set('me', n); store.set('pin', pin); S.pending = null;
    toast(`Signed in as ${n}`); S.weeks = []; location.hash = '#picks'; load();
  };
  const af = $('.adminform');
  if (af) af.onsubmit = async e => {
    e.preventDefault();
    const code = af.admin.value, j = await post({action: 'admincheck', admin: code}).catch(() => ({ok: false, error: 'No connection'}));
    if (!j.ok) return toast(j.error);
    store.set('admin', code); render();
  };
  const admin = () => store.get('admin', '');
  document.querySelectorAll('.lineform').forEach(lf => lf.onsubmit = async e => {
    e.preventDefault();
    const wk = +(location.hash.split('/')[1]) || currentWeek();
    const j = await post({action: 'setline', admin: admin(), week: wk, game: +lf.dataset.i, line: lf.line.value}).catch(() => ({ok: false, error: 'No connection'}));
    if (!j.ok) return toast(j.error);
    lf.line.value = j.line; toast(`Line saved: ${j.line}`); load(true);
  });
  const jf = $('.adjform');
  if (jf) jf.onsubmit = async e => {
    e.preventDefault();
    const j = await post({action: 'adjust', admin: admin(), week: +jf.week.value, name: jf.n.value, pts: +jf.pts.value, note: jf.note.value}).catch(() => ({ok: false, error: 'No connection'}));
    if (!j.ok) return toast(j.error);
    S.adj = j.adjustments; toast('Adjustment added'); render(); load(true);
  };
  const rf = $('.resetform');
  if (rf) rf.onsubmit = async e => {
    e.preventDefault();
    const j = await post({action: 'reset', name: rf.n.value, admin: admin()}).catch(() => ({ok: false, error: 'No connection'}));
    toast(j.ok ? `${rf.n.value}'s PIN is cleared. They choose a new one next time.` : j.error);
    if (j.ok) load();
  };
}
async function act(a, el){
  if (a === 'name'){
    const n = el.dataset.n;
    if (!S.live){ store.set('me', n); S.me = n; S.weeks = []; location.hash = '#picks'; return load(); }
    if (n === S.me && S.pin) return;
    S.pending = n; return render();
  }
  if (a === 'signout'){ store.set('me', null); store.set('pin', null); S.me = S.pin = null; S.weeks = []; return load(); }
  if (a === 'adminout'){ store.set('admin', null); return render(); }
  if (a === 'unadjust'){
    const j = await post({action: 'unadjust', admin: store.get('admin', ''), row: +el.dataset.row}).catch(() => ({ok: false, error: 'No connection'}));
    if (!j.ok) return toast(j.error);
    S.adj = j.adjustments; toast('Adjustment removed'); render(); return load(true);
  }
  if (a === 'postlines'){
    el.disabled = true; el.textContent = 'Getting lines from ESPN…';
    try {
      const L = await espnLines(+el.dataset.w);
      if (!L.games.length) throw new Error('ESPN has no games for that week yet');
      const j = await post({action: 'post', admin: store.get('admin', ''), week: L.week, games: L.games.map(({pre, ...g}) => g)});
      if (!j.ok) throw new Error(j.error);
      toast(j.changed.length ? `Posted ${j.changed.length} line${j.changed.length > 1 ? 's' : ''}` : 'Nothing was missing');
      S.weeks = []; return load(true);
    } catch (e) { toast(e.message || 'That didn\'t work'); el.disabled = false; el.textContent = 'Try again'; }
    return;
  }
  const wk = +(location.hash.split('/')[1]) || currentWeek(), w = S.weeks.find(x => x.week === wk), i = +el.dataset.i, g = w.games[i];
  const c = {...cell(w, S.me, i)};
  let text = c.text, lock = !!c.lock;
  if (a === 'pick'){ text = el.dataset.text === c.text ? '' : el.dataset.text; if (!text) lock = false; }
  if (a === 'clear'){ text = ''; lock = false; }
  if (a === 'lock') lock = !lock;
  if (g.started) return toast('That game has kicked off');
  const before = (w.picks[S.me] || []).map(x => ({...x}));
  // optimistic: one lock per week (per round in the playoffs)
  w.picks[S.me] = w.picks[S.me] || [];
  if (lock) w.picks[S.me].forEach((x, j) => { if (j !== i && x.lock && w.games[j].round === g.round) x.lock = false; });
  w.picks[S.me][i] = {text, lock: lock && !!text};
  S.saving[wk + ':' + i] = true; redraw(w, before, i);
  const j = await post({action: 'pick', name: S.me, pin: S.pin, week: wk, game: i, text, lock}).catch(() => ({ok: false, error: 'No connection. Your pick was not saved.'}));
  delete S.saving[wk + ':' + i];
  const shown = w.picks[S.me].map(x => ({...x}));
  if (!j.ok){ w.picks[S.me] = before; toast(j.error || 'Not saved'); }
  else toast(text ? `Saved: ${text}${lock ? ' 🔒' : ''}` : 'Pick cleared');
  redraw(w, shown, i);
  // keep this phone's saved copy in step, so the next open shows the pick straight away
  const key = `live:${S.cfg.season}:${S.me}`, cached = store.get(key, null), cw = cached?.weeks?.find(x => x.week === wk);
  if (j.ok && cw){ cw.picks[S.me] = w.picks[S.me].map(x => ({text: x.text, lock: !!x.lock})); try { store.set(key, cached); } catch (e) {} }
}
// Swap in fresh copies of the cards whose pick or lock changed, and the week line. Nothing else on the
// page moves, so the scroll position stays put.
function redraw(w, prev, tapped){
  const now = w.picks[S.me] || [];
  w.games.forEach((g, i) => {
    const a = prev[i] || {}, b = now[i] || {}, el = $(`#view .game[data-i="${i}"]`);
    if (el && (i === tapped || a.text !== b.text || !!a.lock !== !!b.lock)) el.outerHTML = gameCard(w, i);
  });
  const line = $('#weekline'); if (line) line.outerHTML = weekLine(w);
  wire();
}

let toastT;
function toast(m){
  const t = $('#toast'); t.textContent = m; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 3500);
}

$('#refresh').onclick = () => load(true);
$('#meBtn').onclick = () => location.hash = '#me';
// refresh every minute while a game is on, and when the app comes back to the front
setInterval(() => { const w = S.weeks.find(x => x.week === currentWeek()); if (!document.hidden && w?.games?.some(g => g.started && !g.final)) load(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.cfg && !S.loading) load(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
load();

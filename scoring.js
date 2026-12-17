// Pick 'em scoring, shared by the app (browser global PickemScoring) and the Node tools.
//
// A pick is the text in a person's cell, as typed in the sheet or saved by the app:
//   "SEA -3.5", "NE +3.5", "NE cover"  → against the spread (ATS)
//   "NE ML", "NE"                      → straight up (SU)
//   "L" or blank                       → no pick (an automatic L)
// A bold pick is that person's mortal lock for the week (one per week).
//
//                         regular   mortal lock
//   underdog wins SU         3          6
//   covers the spread        2          4
//   favorite wins SU         1          2
//   wrong / no pick          0         -3
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PickemScoring = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const ALIAS = {WSH:'WAS', ARZ:'ARI', JAC:'JAX', LA:'LAR', LVR:'LV', OAK:'LV', SD:'LAC', STL:'LAR', GNB:'GB', KAN:'KC', NWE:'NE', NOR:'NO', SFO:'SF', TAM:'TB',
    PHL:'PHI', PATS:'NE'};
  const team = t => { t = String(t || '').toUpperCase().replace(/[^A-Z]/g, ''); return ALIAS[t] || t; };
  const POINTS = {reg:{dog:3, ats:2, fav:1, miss:0}, lock:{dog:6, ats:4, fav:2, miss:-3}};

  // "SEA -3.5" → {fav:'SEA', line:3.5}; "PK" or "EVEN" → {fav:null, line:0} (straight-up picks only)
  function parseLine(s){
    if (/^\s*(pk|pick|pick'?em|even)\s*$/i.test(String(s || ''))) return {fav: null, line: 0};
    const m = String(s || '').trim().match(/^([A-Za-z]{2,4})\s*-?\s*(\d+(?:\.\d+)?)?/);
    if (!m) return null;
    return {fav: team(m[1]), line: m[2] != null ? +m[2] : 0};
  }

  // A cell's text → {team, kind:'ats'|'su'} or null for no pick. game = {away, home}.
  function parsePick(text, game){
    const s = String(text || '').trim();
    if (!s || /^(L|-|x|n\/?a|none|no pick)$/i.test(s)) return null;
    const m = s.match(/^([A-Za-z]{2,6})\b\s*(.*)$/);
    if (!m) return {team:null, kind:null, raw:s};
    let t = team(m[1]);
    const rest = m[2].trim();
    if (game && t !== game.away && t !== game.home){
      // a nickname or typo: match by first letters
      const sorted = x => x.split('').sort().join('');
      const g = [game.away, game.home].find(x => sorted(x) === sorted(t)) || [game.away, game.home].find(x => x[0] === t[0] && x[1] === t[1]);
      t = g || t;
    }
    const kind = /\d|cover|ats/i.test(rest) ? 'ats' : 'su';
    return {team:t, kind, raw:s};
  }

  // game = {away, home, fav, line, awayScore, homeScore}; returns
  // {outcome:'dog'|'ats'|'fav'|'miss'|'push'|'none'|'pending', pts}
  function scorePick(pickText, isLock, game){
    const P = isLock ? POINTS.lock : POINTS.reg;
    const p = parsePick(pickText, game);
    const final = game && game.awayScore != null && game.homeScore != null && game.final !== false;
    if (!p) return {outcome:'none', pts: final || !game ? 0 : 0, pick:null};
    if (!final) return {outcome:'pending', pts:0, pick:p};
    if (p.team !== game.away && p.team !== game.home) return {outcome:'bad', pts:0, pick:p};
    const mine = p.team === game.away ? game.awayScore : game.homeScore;
    const theirs = p.team === game.away ? game.homeScore : game.awayScore;
    const margin = mine - theirs;
    const isFav = p.team === game.fav;
    if (p.kind === 'su'){
      if (margin > 0) return {outcome: isFav || !game.line ? 'fav' : 'dog', pts: isFav || !game.line ? P.fav : P.dog, pick:p};
      if (margin === 0) return {outcome:'push', pts:0, pick:p};
      return {outcome:'miss', pts:P.miss, pick:p};
    }
    const adj = margin + (isFav ? -game.line : game.line);
    if (adj > 0) return {outcome:'ats', pts:P.ats, pick:p};
    if (adj === 0) return {outcome:'push', pts:0, pick:p};
    return {outcome:'miss', pts:P.miss, pick:p};
  }

  // week = {games:[...], picks:{name:[{text, lock}] per game index}}
  function scoreWeek(week, names){
    const out = {};
    for (const n of names){
      const row = {base:0, lock:null, lockPts:0, total:0, wins:0, losses:0, results:[], locks:0};
      (week.games || []).forEach((g, i) => {
        const c = (week.picks[n] || [])[i] || {};
        const r = scorePick(c.text, !!c.lock, g);
        row.results.push(r);
        if (c.lock && c.text) row.locks++;
        if (c.lock && c.text){ row.lock = {game:i, ...r}; row.lockPts += r.pts; }
        else row.base += r.pts;
        if (['dog', 'ats', 'fav'].includes(r.outcome)) row.wins++;
        else if (['miss', 'none'].includes(r.outcome) && (g.awayScore != null)) row.losses++;
      });
      row.total = row.base + row.lockPts;
      out[n] = row;
    }
    return out;
  }

  // When a week's lines post: Wednesday at noon ET, or 24 hours before the week's first kickoff if that's
  // earlier (a week that starts on a Wednesday). firstKick: the week's first kickoff (ISO). Returns a Date.
  function postAt(firstKick){
    const k = Date.parse(firstKick), et = t => Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York',
      year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', hour12: false}).formatToParts(new Date(t)).map(x => [x.type, x.value]));
    const p = et(k), back = (['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) + 4) % 7;   // days since Wednesday
    const day = Date.UTC(+p.year, +p.month - 1, +p.day - back);
    const noon = [16, 17].map(h => day + h * 3600e3).find(t => +et(t).hour === 12);    // noon ET is 16:00 or 17:00 UTC
    return new Date(Math.min(noon, k - 864e5));
  }
  return {team, parseLine, parsePick, scorePick, scoreWeek, postAt, POINTS};
});

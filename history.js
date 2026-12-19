// All-time records from data/history.json (past seasons) plus the current season. Shared by the app
// (browser global PickemHistory) and Node (tests). No DOM here: compute() returns plain numbers and lists.
//
// A season in history.json: {season, names, standings, games:[{w, a, h, as, hs, fav?, line?}], picks:{name:[code per game]}}
// Pick codes: '' no pick, '?' unreadable (ignored), 'a'/'h' straight up on the away/home team, 'A'/'H' against the
// spread, with '!' added for a mortal lock. Weeks 19 to 22 are the playoff rounds.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./scoring.js'));
  else root.PickemHistory = factory(root.PickemScoring);
})(typeof self !== 'undefined' ? self : this, function (Sc) {
  const ROUND = {19: 'Wild Card', 20: 'Divisional', 21: 'Conference', 22: 'Super Bowl'};
  const wkLabel = w => ROUND[w] || 'Week ' + w;

  // one pick → {team, opp, kind, lock, res:'W'|'L'|'P', cat:'dog'|'ats'|'fav'|'su'|'miss'|'push', pts (lined seasons), dogLine}
  function grade(code, g, lined){
    if (!code || code === '?') return null;
    const away = /a/i.test(code[0]), team = away ? g.a : g.h, opp = away ? g.h : g.a;
    const margin = away ? g.as - g.hs : g.hs - g.as, ats = code[0] === code[0].toUpperCase(), lock = code.includes('!');
    const isFav = g.fav === team, dog = g.fav && !isFav && g.line > 0;
    let res, cat;
    if (ats && g.fav){
      const adj = margin + (isFav ? -g.line : g.line);
      res = adj > 0 ? 'W' : adj < 0 ? 'L' : 'P'; cat = res === 'W' ? 'ats' : res === 'P' ? 'push' : 'miss';
    } else {
      res = margin > 0 ? 'W' : margin < 0 ? 'L' : 'P';
      cat = res === 'P' ? 'push' : res === 'L' ? 'miss' : !lined ? 'su' : dog ? 'dog' : 'fav';
    }
    const P = lock ? Sc.POINTS.lock : Sc.POINTS.reg;
    const pts = lined ? (cat === 'push' ? 0 : cat === 'su' ? 1 : P[cat]) : res === 'W' ? 1 : 0;
    return {team, opp, kind: ats ? 'ats' : 'su', lock, res, cat, pts, dog, line: g.line, margin};
  }

  // seasons: [{season, names, standings?, games, picks, live?}] oldest first. Returns everything the History tab shows.
  function compute(seasons){
    const people = {}, P = n => people[n] ||= {n, seasons: [], titles: 0, podiums: 0, finishes: [], W: 0, L: 0, Pu: 0, none: 0,
      lockW: 0, lockL: 0, lockP: 0, lockPts: 0, weekWins: 0, weeks: 0, dogWins: 0, teams: {}, h2h: {}, picksFav: 0, picksDog: 0};
    const champions = [], weekRecs = [], seasonRecs = [], upsets = [], streaks = [], lockStreaks = {}, crowd = {W: 0, L: 0, n: 0, big: []};
    const teamAll = {};

    for (const s of seasons){
      const lined = s.games.some(g => g.fav), live = !!s.live;
      // weekly scores: the sheet's own numbers when it has them (that year's rules), else worked out from the picks
      const weeks = {}, mine = {};
      s.names.forEach(n => { mine[n] = {W: 0, L: 0, Pu: 0, none: 0, lockW: 0, lockL: 0, pts: 0, run: 0, best: null}; P(n).seasons.push(s.season); });
      const computed = {};
      s.games.forEach((g, i) => {
        const tally = {};
        for (const n of s.names){
          const code = (s.picks[n] || [])[i], m = mine[n], p = P(n);
          if (code === '?') continue;
          const r = grade(code, g, lined);
          if (g.w <= 18 || lined){ computed[g.w] ||= {}; computed[g.w][n] = (computed[g.w][n] || 0) + (r ? r.pts : 0); }
          if (!r){ if (code === '') { m.none++; p.none++; m.run = 0; } continue; }
          tally[r.team] = (tally[r.team] || 0) + 1;
          if (r.res === 'W'){ m.W++; p.W++; m.run++; if (!m.best || m.run > m.best.len) m.best = {len: m.run, end: wkLabel(g.w)}; }
          else if (r.res === 'L'){ m.L++; p.L++; m.run = 0; } else { m.Pu++; p.Pu++; }
          if (r.cat === 'dog') p.dogWins++;
          if (lined && g.fav){ if (r.team === g.fav) p.picksFav++; else if (g.line > 0) p.picksDog++; }
          const t = p.teams[r.team] ||= {n: 0, W: 0, L: 0}; t.n++; if (r.res === 'W') t.W++; else if (r.res === 'L') t.L++;
          const ta = teamAll[r.team] ||= {n: 0, W: 0, L: 0}; ta.n++; if (r.res === 'W') ta.W++; else if (r.res === 'L') ta.L++;
          if (r.lock){
            if (r.res === 'W'){ m.lockW++; p.lockW++; } else if (r.res === 'L'){ m.lockL++; p.lockL++; } else p.lockP++;
            p.lockPts += r.pts;
            const ls = lockStreaks[n] ||= {cur: 0, curL: 0, best: null, worst: null};
            if (r.res === 'W'){ ls.cur++; ls.curL = 0; if (!ls.best || ls.cur > ls.best.len) ls.best = {len: ls.cur, season: s.season, end: wkLabel(g.w)}; }
            else if (r.res === 'L'){ ls.curL++; ls.cur = 0; if (!ls.worst || ls.curL > ls.worst.len) ls.worst = {len: ls.curL, season: s.season, end: wkLabel(g.w)}; }
          }
          if (r.cat === 'dog' && r.kind === 'su' && r.line >= 3)
            upsets.push({n, season: s.season, w: g.w, team: r.team, opp: r.opp, line: r.line, score: `${Math.max(g.as, g.hs)}-${Math.min(g.as, g.hs)}`, lock: r.lock});
        }
        // the crowd: three in four (or more) on the same team, at least five picks
        const picks = Object.values(tally).reduce((a, b) => a + b, 0), top = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
        if (top && picks >= 5 && top[1] / picks >= 0.75){
          const won = (top[0] === g.a ? g.as - g.hs : g.hs - g.as) > 0, lost = (top[0] === g.a ? g.as - g.hs : g.hs - g.as) < 0;
          crowd.n++; if (won) crowd.W++; else if (lost){ crowd.L++;
            if (top[1] === picks) crowd.big.push({season: s.season, w: g.w, team: top[0], opp: top[0] === g.a ? g.h : g.a, score: `${Math.max(g.as, g.hs)}-${Math.min(g.as, g.hs)}`, picks}); }
        }
      });
      // weekly points: sheet first
      const wkNums = [...new Set(s.games.map(g => g.w))].filter(w => w <= 18).sort((a, b) => a - b);
      for (const w of wkNums){
        const row = {};
        for (const n of s.names){
          const v = s.standings?.weekly?.[w]?.[n];
          row[n] = v != null ? v : computed[w]?.[n] ?? 0;
        }
        // skip someone who plainly wasn't playing yet (no picks that week and nothing on the sheet)
        const playing = s.names.filter(n => s.games.some((g, i) => g.w === w && (s.picks[n] || [])[i]) || s.standings?.weekly?.[w]?.[n]);
        if (playing.length < 2) continue;
        weeks[w] = Object.fromEntries(playing.map(n => [n, row[n]]));
        const vals = playing.map(n => row[n]), hi = Math.max(...vals);
        for (const n of playing){
          P(n).weeks++;
          if (row[n] === hi) P(n).weekWins++;
          weekRecs.push({n, season: s.season, w, pts: row[n], lined, live});
          for (const o of playing) if (o !== n){
            const h = P(n).h2h[o] ||= {W: 0, L: 0, T: 0};
            if (row[n] > row[o]) h.W++; else if (row[n] < row[o]) h.L++; else h.T++;
          }
        }
      }
      // season finish: the sheet's total (with its bonus points) when it has one
      const totals = s.names.map(n => {
        const t = s.standings?.total?.[n] ?? Object.values(weeks).reduce((a, r) => a + (r[n] || 0), 0)
          + Object.entries(computed).filter(([w]) => +w > 18).reduce((a, [, r]) => a + (r[n] || 0), 0);
        const m = mine[n], dec = m.W + m.L;
        return {n, total: t, game: s.standings?.game?.[n] ?? null, bonus: s.standings?.total?.[n] != null && s.standings?.game?.[n] != null ? s.standings.total[n] - s.standings.game[n] : null,
          W: m.W, L: m.L, pct: dec ? m.W / dec : null, lockW: m.lockW, lockL: m.lockL, best: m.best};
      }).filter(r => r.total || r.W + r.L).sort((a, b) => b.total - a.total);
      totals.forEach((r, k) => { r.rank = totals.findIndex(x => x.total === r.total) + 1; });
      if (!live){
        totals.forEach(r => {
          const p = P(r.n); p.finishes.push({season: s.season, rank: r.rank, of: totals.length});
          if (r.rank === 1) p.titles++; if (r.rank <= 3) p.podiums++;
        });
        champions.push({season: s.season, lined, rows: totals, champ: totals.filter(r => r.rank === 1).map(r => r.n), margin: totals[0].total - (totals.find(r => r.rank > 1)?.total ?? totals[0].total)});
        totals.forEach(r => seasonRecs.push({...r, season: s.season, lined, players: totals.length}));
      } else champions.push({season: s.season, live: true, lined, rows: totals});
      for (const n of s.names) if (mine[n].best) streaks.push({n, season: s.season, len: mine[n].best.len, end: mine[n].best.end, live});
    }

    const list = Object.values(people).map(p => {
      const dec = p.W + p.L, fins = p.finishes;
      const teams = Object.entries(p.teams).map(([t, v]) => ({t, ...v, pct: v.W + v.L ? v.W / (v.W + v.L) : 0}));
      return {...p, pct: dec ? p.W / dec : 0, avgFinish: fins.length ? fins.reduce((a, f) => a + f.rank, 0) / fins.length : null,
        bestFinish: fins.length ? Math.min(...fins.map(f => f.rank)) : null,
        fav: teams.sort((a, b) => b.n - a.n)[0],
        luckiest: teams.filter(t => t.n >= 15).sort((a, b) => b.pct - a.pct || b.n - a.n)[0],
        kryptonite: teams.filter(t => t.n >= 15).sort((a, b) => a.pct - b.pct || b.n - a.n)[0],
        lockStreak: lockStreaks[p.n]?.best || null, lockSkid: lockStreaks[p.n]?.worst || null};
    }).sort((a, b) => b.titles - a.titles || (a.avgFinish ?? 99) - (b.avgFinish ?? 99));

    const by = (arr, f, dir = -1) => [...arr].sort((a, b) => dir * (f(a) - f(b)));
    const linedWeeks = weekRecs.filter(r => r.lined), suWeeks = weekRecs.filter(r => !r.lined);
    const done = seasonRecs.filter(r => r.pct != null);
    return {
      champions, people: list,
      records: {
        bestWeek: by(linedWeeks, r => r.pts).slice(0, 5),
        worstWeek: by(linedWeeks, r => r.pts, 1).slice(0, 5),
        bestSuWeek: by(suWeeks, r => r.pts).slice(0, 5),
        bestSeason: by(seasonRecs.filter(r => r.lined), r => r.total).slice(0, 5),
        bestPct: by(done.filter(r => r.W + r.L >= 100), r => r.pct).slice(0, 5),
        worstPct: by(done.filter(r => r.W + r.L >= 100), r => r.pct, 1).slice(0, 5),
        streak: by(streaks, r => r.len).slice(0, 5),
        lockStreak: by(list.filter(p => p.lockStreak), p => p.lockStreak.len).slice(0, 3),
        lockSkid: by(list.filter(p => p.lockSkid), p => p.lockSkid.len).slice(0, 3),
        upsets: by(upsets, r => r.line).slice(0, 8),
        blowout: by(champions.filter(c => !c.live), c => c.margin).slice(0, 3),
        photo: by(champions.filter(c => !c.live && c.rows.length > 1), c => c.margin, 1).slice(0, 3),
      },
      survivor: survivorStats(seasons),
      crowd, teams: Object.entries(teamAll).map(([t, v]) => ({t, ...v, pct: v.W + v.L ? v.W / (v.W + v.L) : 0})).sort((a, b) => b.n - a.n),
    };
  }

  // Survivor seasons → [{season, winner:[names], runs:[{n, weeks, last, out}] longest first}], plus titles per person
  function survivorStats(seasons){
    const years = seasons.filter(s => s.survivor && Object.keys(s.survivor.picks || {}).length).map(s => {
      const runs = Object.entries(s.survivor.picks).map(([n, ps]) => {
        const last = ps[ps.length - 1];
        return {n, weeks: ps.length ? last.w : 0, last: last ? last.team : '', out: !s.survivor.winner.includes(n)};
      }).sort((a, b) => b.weeks - a.weeks || a.n.localeCompare(b.n));
      return {season: s.season, winner: s.survivor.winner || [], runs, live: !!s.live};
    });
    const titles = {};
    for (const y of years) for (const n of y.winner) titles[n] = (titles[n] || 0) + 1;
    return {years, titles};
  }

  // The current season (the app's weeks) → the same shape as a history.json season, finished games only.
  function fromWeeks(season, names, weeks){
    const out = {season, names, live: true, games: [], picks: Object.fromEntries(names.map(n => [n, []]))};
    for (const w of weeks){
      (w.games || []).forEach((g, i) => {
        if (!g.final) return;
        out.games.push({w: w.week > 18 ? 19 : w.week, a: g.away, h: g.home, as: g.awayScore, hs: g.homeScore, ...(g.fav ? {fav: g.fav, line: g.line} : {line: g.line || 0})});
        for (const n of names){
          const c = (w.picks?.[n] || [])[i] || {}, p = Sc.parsePick(c.text, g);
          out.picks[n].push(!p ? '' : p.team === g.away || p.team === g.home ? (p.team === g.away ? 'a' : 'h')[p.kind === 'ats' ? 'toUpperCase' : 'toLowerCase']() + (c.lock ? '!' : '') : '?');
        }
      });
    }
    return out;
  }

  return {compute, fromWeeks, grade, wkLabel};
});

// History: the old sheets' champions and a few records stay put. Run: node tests/history.test.js
const assert = require('assert'), H = require('../history.js'), book = require('../data/history.json');
const r = H.compute(book.seasons);
const champs = Object.fromEntries(r.champions.map(c => [c.season, c.champ.join('/')]));
assert.deepStrictEqual(champs, {2015: 'Ryan', 2016: 'Zack', 2017: 'Jonathan', 2018: 'Nick', 2019: 'Nick', 2020: 'Mike', 2022: 'Jonathan', 2023: 'Paul', 2024: 'Ryan', 2025: 'Dan'});
assert.strictEqual(r.champions.find(c => c.season === 2022).rows[0].total, 372);
assert.strictEqual(r.records.bestWeek[0].pts, 30);
// every pick was read (a few typos aside)
const unread = book.seasons.flatMap(s => Object.values(s.picks).flat()).filter(c => c === '?').length;
assert.ok(unread <= 5, unread + ' unreadable picks');
// a grade: an underdog straight up that won
assert.strictEqual(H.grade('a', {a: 'NYJ', h: 'KC', as: 20, hs: 17, fav: 'KC', line: 7.5}, true).cat, 'dog');
console.log('history tests passed');
const sv = Object.fromEntries(r.survivor.years.map(y => [y.season, y.winner.join('/')]));
assert.deepStrictEqual(sv, {2023: 'DJ', 2024: 'Paul', 2025: 'DR'});
console.log('survivor history passed');

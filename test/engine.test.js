'use strict';
const assert = require('assert');
const ipl = require('../src/iplData');
const { simulateMatch, autoXI } = require('../src/engine/match');
const SC = require('../public/scorecard');
const Commentary = require('../src/engine/commentary');

const pool = ipl.buildPool(ipl.LATEST);
const rnd = (() => { let s = 12345; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; })();
function team(id, name) {
  const sq = [...pool].sort(() => rnd() - 0.5).slice(0, 14);
  const xi = autoXI(sq);
  return { id, name, xi };
}
function metaOf(a, b) {
  const m = { teams: {} };
  [a, b].forEach(t => { m.teams[t.id] = { name: t.name, players: t.xi.map(p => ({ id: p.id, name: p.name })) }; });
  return m;
}

let firstInn = [], wk = [], rr = [], sixes = 0, balls = 0, supers = 0, chases = 0;
const N = 400;
for (let n = 0; n < N; n++) {
  const a = team('A', 'Team A'), b = team('B', 'Team B');
  const venue = ipl.venues[n % ipl.venues.length].name;
  const pitch = ['flat', 'balanced', 'green', 'turning', 'slow'][n % 5], weather = ['clear', 'overcast', 'dew', 'hot'][n % 4];
  const cfg = { home: a, away: b, seed: 1000 + n, conditions: { venue, pitch, weather } };
  const m = simulateMatch(cfg);
  // determinism (same seed => identical log)
  if (n < 20) assert.deepStrictEqual(simulateMatch(cfg).events, m.events, 'deterministic');
  const meta = metaOf(a, b);
  const inns = SC.decorate(SC.build(m.events, meta), meta);
  const reg = inns.filter(i => !i.superOver);
  assert.strictEqual(reg.length, 2, 'two innings');
  reg.forEach(inn => {
    const batRuns = inn.batters.reduce((x, y) => x + y.runs, 0);
    assert.strictEqual(batRuns + inn.extras.total, inn.runs, 'batting runs + extras = total');
    assert(inn.legalBalls <= 120, '<=20 overs');
    const bw = inn.bowlers.reduce((x, y) => x + y.runs, 0);
    assert.strictEqual(bw + inn.extras.b + inn.extras.lb, inn.runs, 'bowler runs + byes = total');
    inn.bowlers.forEach(w => assert(w.balls <= 24, 'max 4 overs'));
    assert.strictEqual(inn.bowlers.reduce((x, y) => x + y.balls, 0), inn.legalBalls, 'bowler balls = legal balls');
    const outs = inn.batters.filter(x => x.out).length;
    assert.strictEqual(outs, inn.wkts, 'dismissed batters = wickets');
    assert(inn.wkts <= 10);
    assert.strictEqual(inn.fow.length, inn.wkts, 'FoW = wickets');
    assert.strictEqual(inn.partnerships.length + (inn.currentPartnership ? 1 : 0) >= inn.wkts, true);
    inn.bowlers.forEach(w => { assert(w.wkts <= inn.wkts); });
  });
  // every over has exactly 6 legal balls (except last/ended)
  const byOver = {};
  m.events.filter(e => e.type === 'ball' && !e.superOver).forEach(e => { const k = e.inn + '-' + e.over; byOver[k] = (byOver[k] || 0) + (e.legal ? 1 : 0); });
  Object.values(byOver).forEach(c => assert(c <= 6, 'max 6 legal balls per over'));
  // results consistent with scores
  const [i1, i2] = reg;
  if (m.result.superOver) { supers++; assert.strictEqual(i1.runs, i2.runs); } else if (m.result.winner === i2.battingTeam) { assert(i2.runs > i1.runs); chases++; } else assert(i1.runs > i2.runs);
  assert(m.events.filter(e => e.type === 'match_end').length === 1);
  const potm = SC.playerOfMatch(inns, m.result.winner); assert(potm);
  const text = Commentary.generate(m.events, meta); assert.strictEqual(text.length, m.events.length);
  firstInn.push(i1.runs); wk.push(i1.wkts); rr.push(i1.runRate);
  m.events.filter(e => e.type === 'ball' && !e.superOver).forEach(e => { balls += e.legal ? 1 : 0; if (e.runsBat === 6) sixes++; });
}
const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
console.log(`${N} matches OK | 1st-innings avg ${avg(firstInn).toFixed(1)} runs, ${avg(wk).toFixed(1)} wkts, RR ${avg(rr).toFixed(2)} | sixes/legal ball ${(sixes / balls * 100).toFixed(2)}% | chases won ${(chases / N * 100).toFixed(0)}% | super overs ${supers}`);

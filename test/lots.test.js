'use strict';
/* Lot sizing, category rotation, 10s timer default and match-winner correctness. */
const assert = require('assert');
const ipl = require('../src/iplData');
const lots = require('../src/lots');
const config = require('../src/config');
const { simulateMatch, compareInnings, autoXI } = require('../src/engine/match');
const SC = require('../public/scorecard');

const ok = m => console.log('  ok -', m);

/* ---------- 1. dynamic lot size ---------- */
{
  const size = n => lots.lotSizeFor(n, { minSquad: 11, poolSize: 172 });
  assert(size(4) >= 68 && size(4) <= 80, '4 teams -> 70-80: ' + size(4));
  assert(size(5) >= 70 && size(5) <= 80, '5 teams -> 70-80: ' + size(5));
  assert(size(8) > size(5) && size(10) > size(8), 'grows with teams');
  assert(size(8) >= 8 * 11, 'enough players to fill squads');
  assert(size(4) < 120, 'never 120+ for small rooms');
  assert.strictEqual(lots.lotSizeFor(10, { minSquad: 11, poolSize: 60 }), 60, 'capped by pool');
  ok(`lot sizes: 4->${size(4)}, 5->${size(5)}, 8->${size(8)}, 10->${size(10)}`);
}

/* ---------- 2. categories, selection and rotation ---------- */
for (const season of [ipl.LATEST, ipl.LEGENDS]) {
  const pool = ipl.buildPool(season);
  const cats = lots.categorize(pool);
  const count = {};
  Object.values(cats).forEach(c => { count[c] = (count[c] || 0) + 1; });
  (season === ipl.LATEST ? lots.CATEGORIES : lots.CATEGORIES.filter(c => c !== 'uncapped')).forEach(c => assert(count[c] > 0, `${season}: category ${c} exists`)); // legends pool is all stars: no uncapped
  const topIds = pool.filter(p => cats[p.id] === 'top');
  const worstTop = Math.min(...topIds.filter(p => !ipl.ICONS.has(p.name)).map(p => p.impact));
  const bestOther = Math.max(...pool.filter(p => cats[p.id] !== 'top').map(p => p.impact));
  assert(worstTop >= bestOther, 'top category really holds the highest-rated players');

  for (const teams of [4, 5, 8, 10]) {
    const size = lots.lotSizeFor(teams, { minSquad: 11, poolSize: pool.length, stars: pool.filter(p => p.star).length });
    for (let run = 0; run < 25; run++) {
      const lot = lots.selectLot(pool, size, undefined, cats);
      assert.ok(lot.length >= size, 'lot is at least the target size (stars may enlarge it)');
      assert.strictEqual(new Set(lot.map(p => p.id)).size, lot.length, 'no duplicate players');
      // elite players are never missed: the best `top` players that fit the lot are all in it
      const lotTop = lot.filter(p => cats[p.id] === 'top' && !p.star);
      const bestTop = [...topIds].filter(p => !p.star).sort((a, b) => (ipl.ICONS.has(b.name) - ipl.ICONS.has(a.name)) || b.impact - a.impact).slice(0, lotTop.length).map(p => p.id);
      assert.deepStrictEqual(lotTop.map(p => p.id).sort(), bestTop.sort(), 'best top players selected first');
      assert(lot.filter(p => cats[p.id] === 'top').length >= Math.min(topIds.length, Math.floor(size * 0.2)), 'top players get real visibility');
      const have = new Set(lot.map(p => cats[p.id]));
      lots.CATEGORIES.filter(c => count[c] > 0).forEach(c => assert(have.has(c), `${season}/${teams} teams: ${c} present in lot`));

      const q = lots.buildQueue(lot, Math.min(10, Math.floor(lot.length / 10)), undefined, cats);
      assert.strictEqual(q.order.length, lot.length, 'every lot player queued exactly once');
      assert.strictEqual(new Set(q.order).size, q.order.length);
      const seq = q.order.slice(q.marquee.size).map(id => cats[id]);
      let repeats = 0;
      for (let i = 1; i < seq.length; i++) if (seq[i] === seq[i - 1]) repeats++;
      // a category may only repeat when it is the last one standing
      assert(repeats <= Math.ceil(seq.length * 0.25), `no long single-category runs (${repeats} repeats)`);
      // top players are spread across the whole auction, not only at the start
      const topPos = seq.map((c, i) => c === 'top' ? i : -1).filter(i => i >= 0);
      if (topPos.length >= 4) assert(topPos[topPos.length - 1] > seq.length * 0.5, 'top players keep appearing late');
    }
  }
  ok(`${season}: categories ${JSON.stringify(count)}, sizes/rotation/top coverage hold for 4,5,8,10 teams`);
}

/* ---------- icons (MS Dhoni etc.) are in every season's pool and every lot ---------- */
for (const season of [...ipl.seasons, ipl.LEGENDS]) {
  const pool = ipl.buildPool(season);
  assert(pool.some(p => p.name === 'MS Dhoni'), season + ': MS Dhoni in pool');
  assert.strictEqual(new Set(pool.map(p => p.id)).size, pool.length, season + ': unique ids');
  assert.strictEqual(pool.filter(p => p.name === 'MS Dhoni').length, 1, 'no duplicate Dhoni');
  for (const teams of [2, 4, 8]) {
    const lot = lots.selectLot(pool, lots.lotSizeFor(teams, { minSquad: 11, poolSize: pool.length, stars: pool.filter(p => p.star).length }));
    ipl.ICONS.forEach(n => { if (pool.some(p => p.name === n)) assert(lot.some(p => p.name === n), season + '/' + teams + ' teams: ' + n + ' in lot'); });
  }
}
ok('icons (MS Dhoni, Gayle, AB de Villiers...) present in every pool and every lot, no duplicates');

/* ---------- 3. timer config ---------- */
assert.strictEqual(config.FIRST_TIMER_MS, 10000, 'first timer = 10s');
assert.strictEqual(config.BID_TIMER_MS, 10000, 'bid reset timer = 10s');
ok('default auction timer is 10 seconds (first window and after each bid)');

/* ---------- 4. winner logic ---------- */
assert.strictEqual(compareInnings(100, 80), 'setter', 'A 100 v B 80 -> A (batted first) wins');
assert.strictEqual(compareInnings(80, 100), 'chaser', 'B chases 100 > 80 -> B wins');
assert.strictEqual(compareInnings(100, 101), 'chaser', 'B 101 v A 100 -> B wins');
assert.strictEqual(compareInnings(100, 100), 'tie', '100 v 100 -> tie');
ok('compareInnings: 100v80 -> A, 100v101 -> B, 100v100 -> tie, chase passes target -> chaser');

const pool = ipl.buildPool(ipl.LATEST);
let s = 99; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
const mk = (id, name) => ({ id, name, xi: autoXI([...pool].sort(() => rnd() - 0.5).slice(0, 14)) });
let ties = 0, chases = 0, defended = 0, awayFirst = 0;
for (let n = 0; n < 300; n++) {
  const a = mk('A', 'Team A'), b = mk('B', 'Team B');
  const m = simulateMatch({ home: a, away: b, seed: 5000 + n });
  const meta = { teams: { A: { name: 'Team A', players: a.xi.map(p => ({ id: p.id, name: p.name })) }, B: { name: 'Team B', players: b.xi.map(p => ({ id: p.id, name: p.name })) } } };
  const inns = SC.decorate(SC.build(m.events, meta), meta).filter(i => !i.superOver);
  const byTeam = id => inns.find(i => i.battingTeam === id);
  const [f, c] = inns;           // first / second innings as played
  const r = m.result;
  // result innings must agree with the scorecard built from the ball events
  r.innings.forEach(i => assert.strictEqual(byTeam(i.team).runs, i.runs, 'result runs = scorecard runs'));
  const w = byTeam(r.winner), l = byTeam(r.loser);
  if (f.runs === c.runs) { ties++; assert(r.superOver, 'tie decided by a super over'); }
  else {
    assert(!r.superOver, 'no super over without a tie');
    assert(w.runs > l.runs, `winner scored more (${w.runs} v ${l.runs})`);
    if (c.runs > f.runs) { chases++; assert.strictEqual(r.winner, c.battingTeam, 'chasing team that passes target wins'); assert(c.runs > f.runs); }
    else { defended++; assert.strictEqual(r.winner, f.battingTeam, 'defending team wins when chase falls short'); }
  }
  if (f.battingTeam === 'B') awayFirst++;
  // the summary text names the real winner
  assert(r.summary.includes(r.winner === 'A' ? 'Team A' : 'Team B'), 'summary names winner');
}
assert(awayFirst > 50 && awayFirst < 250, 'both home and away bat first sometimes (card pairing must use team ids)');
ok(`300 simulated matches: winner always matches scorecard (chases ${chases}, defended ${defended}, ties->super over ${ties}, away batted first ${awayFirst}x)`);

/* ---------- 5. real Room: size per participant count, categories, exact 10 s clock ---------- */
const { Room } = require('../src/room');
const mkRoom = n => {
  const r = new Room('T' + n, { MAX_PLAYERS: 10 });
  for (let i = 0; i < n; i++) { const { player } = r.addPlayer('Team' + i); player.connected = true; player.ready = true; }
  return r;
};
for (const n of [4, 5, 8, 10]) {
  const r = mkRoom(n);
  assert(r.startAuction(r.hostId).ok, 'auction starts with ' + n + ' teams');
  const want = lots.lotSizeFor(n, { minSquad: r.config.MIN_SQUAD, poolSize: 172, stars: ipl.buildPool(r.settings.season).filter(p => p.star).length });
  assert.strictEqual(r.pool.length, want, n + ' teams -> lot of ' + want);
  assert.strictEqual(r.queue.length, want);
  assert.strictEqual(new Set(r.pool.map(p => p.id)).size, want, 'no duplicate player records');
  const present = new Set(r.poolStatic.map(p => p.lotCategory));
  lots.CATEGORIES.forEach(c => assert(present.has(c), n + ' teams: ' + c + ' lot present'));
  assert(r.poolStatic.every(p => lots.CATEGORIES.includes(p.lotCategory)), 'every player labelled');
  ok(n + ' teams: lot of ' + want + ' players, all 5 categories present, queue = lot');
  r.destroy();
}

(async () => {
  const r = mkRoom(4);
  r.startAuction(r.hostId); r.nextLot(r.hostId);
  const lot = r.lot, t0 = lot.startedAt;
  assert.strictEqual(lot.window, 10000, 'first window is 10000 ms');
  assert.strictEqual(lot.endsAt - t0, 10000, 'endsAt is exactly 10 s after the lot starts');
  assert.strictEqual(r.stateFor(r.hostId).rules.firstTimer, 10000, 'client is told 10 s');
  // a bid after ~1.5 s resets the clock to 10 s from the bid; no second transition happens early
  await new Promise(res => setTimeout(res, 1500));
  const bidder = r.players[1];
  const b = r.placeBid(bidder.id, lot.nextBid);
  assert(b.ok, 'valid bid accepted: ' + JSON.stringify(b));
  const rem = r.lot.endsAt - Date.now();
  assert(rem > 9800 && rem <= 10000, 'bid resets clock to 10 s (' + rem + ')');
  const before = r.history.length;
  await new Promise(res => setTimeout(res, 8700));            // 1.5 + 8.7 = 10.2 s after start: old 10 s deadline passed
  assert.strictEqual(r.history.length, before, 'old deadline did not close the lot (no duplicate countdown)');
  await new Promise(res => setTimeout(res, 2000));            // now past the reset deadline
  assert.strictEqual(r.history.length, before + 1, 'lot resolved exactly once at zero');
  assert.strictEqual(r.history[before].result, 'sold', 'highest bidder won the player');
  assert.strictEqual(r.lot, null, 'lot cleared; waits for the next action');
  ok('timer: 10 s first window, bid resets to 10 s, single resolution at zero');
  r.destroy();
    { const P = require('../src/photos'); assert.strictEqual(P.slug('MS Dhoni'), 'ms-dhoni'); assert.strictEqual(P.slug('Kagiso Rabada'), 'kagiso-rabada'); assert.strictEqual(P.photoFor('Nobody Here'), null); P.setIndex({ 'X Y': { u: '/player-images/x.jpg', a: 'a', l: 'l', f: 'f' } }); assert.strictEqual(P.photoFor('X Y').u, '/player-images/x.jpg'); P.setIndex({}); assert.strictEqual(P.photoFor('X Y'), null); ok('photo resolution: slug names, verified index only, none'); }
  console.log('lots tests passed');
})().catch(e => { console.error(e); process.exit(1); });

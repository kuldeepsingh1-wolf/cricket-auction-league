'use strict';
/* Bid strategy (auto-bid, watchlist), marquee set, accelerated round, unsold recall price drop. */
const assert = require('assert');
const { io: ioc } = require('socket.io-client');
const { createServer } = require('../server');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, label, t = 15000) { const s = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - s > t) throw new Error('timeout: ' + label); await sleep(15); } }
function client(url, name) {
  const socket = ioc(url, { transports: ['websocket'], forceNew: true });
  const c = { name, socket, state: null, events: [] };
  socket.on('room:state', s => { c.state = s; });
  socket.on('room:event', e => c.events.push(e));
  c.call = (ev, p = {}) => new Promise(r => socket.emit(ev, p, r));
  c.connected = new Promise(r => socket.on('connect', r));
  return c;
}
let passed = 0;
async function test(n, fn) { process.stdout.write(`- ${n} ... `); try { await fn(); passed++; console.log('ok'); } catch (e) { console.log('FAILED'); console.error(e); process.exitCode = 1; } }

(async () => {
  const srv = createServer({ dbPath: ':memory:', config: { FIRST_TIMER_MS: 600, BID_TIMER_MS: 400, FAST_FIRST_MS: 150, FAST_BID_MS: 120, FAST_GAP_MS: 60, POOL_SIZE: 30, MIN_SQUAD: 3, MAX_SQUAD: 8, BUDGET: 20000 } });
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.server.address().port}`;
  const cs = ['Alpha', 'Bravo', 'Charlie'].map(n => client(url, n));
  await Promise.all(cs.map(c => c.connected));
  const [A, B, C] = cs;
  const r = await A.call('room:create', { team: 'Alpha' });
  for (const c of [B, C]) { await c.call('room:join', { code: r.code, team: c.name }); await c.call('player:ready', { ready: true }); }
  await until(() => A.state.teams.length === 3, 'lobby');
  const id = c => c.state.you;
  assert((await A.call('auction:start')).ok);
  await until(() => A.state.pool.length === 30, 'pool');
  const pool = (await (await fetch(`${url}/api/pool/${r.code}`)).json()).players;
  const baseOf = pid => pool.find(p => p.id === pid).basePrice;
  const lotsSeen = [];
  async function nextLot() {
    assert((await A.call('auction:next')).ok);
    const lot = await until(() => A.state.lot, 'lot');
    lotsSeen.push(lot); return lot;
  }
  const settled = n => until(() => !A.state.lot && A.state.lastResult && A.state.lastResult.n === n, 'settled ' + n);

  await test('marquee set comes first (top 10% by real impact)', async () => {
    for (let i = 1; i <= 3; i++) {
      const lot = await nextLot();
      assert.strictEqual(lot.marquee, true, 'lot ' + i + ' marquee');
      await settled(lot.n);
    }
    const l4 = await nextLot();
    assert.strictEqual(l4.marquee, false);
    await settled(l4.n);
  });

  await test('auto-bid: proxy bidding up to each ceiling, highest ceiling wins', async () => {
    assert.strictEqual((await B.call('auction:auto', { max: 100 })).ok, false, 'no lot yet');
    assert((await A.call('auction:next')).ok);
    const lot = await until(() => A.state.lot, 'lot');
    assert.strictEqual((await B.call('auction:auto', { max: -5 })).ok, false);
    assert.strictEqual((await B.call('auction:auto', { max: 99999999 })).ok, false, 'above purse');
    const base = baseOf(lot.playerId);
    assert((await C.call('auction:auto', { max: 400 })).ok);
    assert((await B.call('auction:auto', { max: 600 })).ok);
    await until(() => A.state.lot && A.state.lot.myAuto === 0 && B.state.lot.myAuto === 600, 'private auto view');
    assert.strictEqual(C.state.lot.myAuto, 400);
    await settled(lot.n);
    const res = A.state.lastResult;
    assert.strictEqual(res.result, 'sold');
    assert.strictEqual(res.teamId, id(B), 'higher ceiling wins');
    assert(res.price >= base && res.price <= 600);
    if (base <= 375) assert(res.price >= 400, 'beat the other ceiling: ' + res.price);
    assert(A.events.some(e => e.type === 'bid' && e.auto), 'auto bids were flagged');
  });

  await test('a human bid is answered by the auto-bidder; ceiling is respected', async () => {
    assert((await A.call('auction:next')).ok);
    const lot = await until(() => A.state.lot, 'lot');
    assert((await B.call('auction:auto', { max: 150 })).ok);
    await until(() => A.state.lot.bids >= 0, 'x');
    // B auto-bids immediately if base <= 150; A tries to outbid when possible
    await sleep(30);
    if (A.state.lot.bidderId !== id(A)) await A.call('auction:bid', { amount: A.state.lot.nextBid });
    await settled(lot.n);
    const res = A.state.lastResult;
    if (res.result === 'sold' && res.teamId === id(B)) assert(res.price <= 175);
    assert(res.result === 'unsold' || res.price > 0);
  });

  await test('watchlist: private, capped by purse, becomes auto-bid when the player comes up', async () => {
    assert.strictEqual((await C.call('auction:watch', { playerId: 99999, max: 100 })).ok, false, 'unknown player');
    assert.strictEqual((await C.call('auction:watch', { playerId: 1, max: 99999999 })).ok, false, 'over purse');
    const remaining = A.state.pool.filter(p => p[1] === 'available').map(p => p[0]);
    for (const pid of remaining.slice(0, 25)) assert((await C.call('auction:watch', { playerId: pid, max: 120 })).ok);
    await until(() => Object.keys(C.state.watch).length === remaining.slice(0, 25).length, 'watch state');
    assert.deepStrictEqual(A.state.watch, {}, 'other teams cannot see my watchlist');
    const w = remaining[0];
    assert((await C.call('auction:watch', { playerId: w, max: null })).ok);
    await until(() => C.state.watch[w] === undefined, 'unwatched');
    // bring up lots until one of the watched players shows up
    let hit = null;
    for (let i = 0; i < 6 && !hit; i++) {
      const lot = await nextLot();
      if (C.state.watch[lot.playerId] !== undefined) hit = lot;
      await settled(lot.n);
    }
    assert(hit, 'a watched player came up');
    const ev = A.events.find(e => e.type === 'lot' && e.playerId === hit.playerId);
    assert(ev && ev.watchers.includes(id(C)));
    assert.strictEqual(C.events.filter(e => e.type === 'lot' && e.playerId === hit.playerId).length, 1);
    // a sold player drops off the watchlist
    const bought = A.state.history.filter(h => h.result === 'sold').map(h => h.playerId);
    await until(() => bought.every(b => C.state.watch[b] === undefined), 'sold players leave watchlists');
    for (const pid of Object.keys(C.state.watch)) await C.call('auction:watch', { playerId: +pid, max: null });
  });

  await test('accelerated round: host only, short timers, lots roll on by themselves', async () => {
    assert.strictEqual((await B.call('auction:fast')).ok, false, 'host only');
    const before = A.state.history.length;
    assert((await A.call('auction:fast')).ok);
    assert.strictEqual(A.state.fast, true);
    await until(() => A.state.history.length >= before + 4, 'lots rolled on without Next', 8000);
    assert.strictEqual((await A.call('auction:next')).ok, false, 'no manual next during a lot or fast round');
    await until(() => A.state.queueLeft === 0 && !A.state.lot, 'queue exhausted', 20000);
    await until(() => A.state.fast === false, 'fast round ended');
    assert(A.events.some(e => e.type === 'fast_start') && A.events.some(e => e.type === 'fast_end'));
  });

  await test('unsold recall cuts base price by 20% and bumps the pool version', async () => {
    const unsold = A.state.pool.filter(p => p[1] === 'unsold');
    assert(unsold.length > 0, 'something went unsold in the fast round');
    const v = A.state.poolVersion;
    const baseBefore = baseOf(unsold[0][0]);
    assert((await A.call('auction:reauction')).ok);
    await until(() => A.state.poolVersion === v + 1 && A.state.recalls === 1, 'recall state');
    const pool2 = (await (await fetch(`${url}/api/pool/${r.code}`)).json()).players;
    const after = pool2.find(p => p.id === unsold[0][0]).basePrice;
    assert(after <= baseBefore && after >= 50);
    if (baseBefore >= 100) assert(after < baseBefore, `${baseBefore} -> ${after}`);
    assert(A.events.some(e => e.type === 'recall'));
  });

  await test('state exposes the record price', async () => {
    assert(A.state.recordPrice.price > 0 && A.state.recordPrice.playerId);
  });

  console.log(`\n${passed} auction test groups passed.`);
  cs.forEach(c => c.socket.close());
  srv.server.close();
  setTimeout(() => process.exit(process.exitCode || 0), 100);
})();

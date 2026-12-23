'use strict';
/* Match invitations, toss, saved results, leaderboards, voice signalling and an 8-player room. */
const assert = require('assert');
const { io: ioc } = require('socket.io-client');
const { createServer } = require('../server');
const SC = require('../public/scorecard');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, label, t = 15000) { const s = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - s > t) throw new Error('timeout: ' + label); await sleep(15); } }
function client(url, name) {
  const socket = ioc(url, { transports: ['websocket'], forceNew: true });
  const c = { name, socket, state: null, events: [], signals: [], roster: null };
  socket.on('room:state', s => { c.state = s; });
  socket.on('room:event', e => c.events.push(e));
  socket.on('voice:signal', s => c.signals.push(s));
  socket.on('voice:roster', r => { c.roster = r; });
  c.call = (ev, p = {}) => new Promise(r => socket.emit(ev, p, r));
  c.connected = new Promise(r => socket.on('connect', r));
  return c;
}
let passed = 0;
async function test(n, fn) { process.stdout.write(`- ${n} ... `); try { await fn(); passed++; console.log('ok'); } catch (e) { console.log('FAILED'); console.error(e); process.exitCode = 1; } }

(async () => {
  const srv = createServer({ dbPath: ':memory:', config: { FIRST_TIMER_MS: 250, BID_TIMER_MS: 150, POOL_SIZE: 40, MIN_SQUAD: 11, MAX_SQUAD: 15, BUDGET: 20000 } });
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.server.address().port}`;
  const names = ['Alpha', 'Bravo', 'Charlie'];
  const cs = names.map(n => client(url, n));
  await Promise.all(cs.map(c => c.connected));
  const [A, B, C] = cs;
  const r = await A.call('room:create', { team: 'Alpha' });
  for (const c of [B, C]) { await c.call('room:join', { code: r.code, team: c.name }); await c.call('player:ready', { ready: true }); }
  await until(() => A.state.teams.length === 3, 'lobby');
  const id = c => c.state.you;

  await test('invitations are refused before the auction is complete', async () => {
    assert.strictEqual((await A.call('match:invite', { to: id(B) })).ok, false);
  });

  // quick auction: each team just bids base price on 12 of 40 players
  assert((await A.call('auction:start')).ok);
  await until(() => A.state.pool.length === 40, 'pool');
  const poolRes = await (await fetch(`${url}/api/pool/${r.code}`)).json();
  assert.strictEqual(poolRes.players.length, 40);
  const p0 = poolRes.players[0];
  assert(p0.stats && p0.stats.career && p0.categories.length, 'real stats and categories served over HTTP');
  assert(p0.priceSource === 'simulation-tier', 'prices are labelled as simulation tiers');
  let guard = 0;
  while (A.state.phase === 'auction' && guard++ < 400) {
    if (!A.state.lot) {
      const nx = A.state.queueLeft ? await A.call('auction:next') : null; if (nx && !nx.ok) console.log('NEXT ERR', nx.error, A.state.phase, A.state.queueLeft); if (!nx) await A.call('auction:finish');
      if (nx) await until(() => A.state.lot || A.state.phase !== 'auction', 'lot'); else await sleep(40);
    }
    const lot = A.state.lot;
    if (lot) {
      const bidder = cs[lot.n % 3];
      if (bidder.state.teams.find(t => t.id === id(bidder)).squad.length < 12) await bidder.call('auction:bid', { amount: lot.nextBid });
      await until(() => !A.state.lot || A.state.lot.n !== lot.n, 'resolve');
    }
  }
  await until(() => A.state.phase === 'auction_done', 'auction done');
  const squads = A.state.teams.map(t => t.squad.length);
  assert(squads.every(n => n >= 1), 'everyone bought someone: ' + squads);

  let matchId;
  await test('invite -> reject, invite -> accept -> XI -> toss -> shared match', async () => {
    assert.strictEqual((await A.call('match:invite', { to: id(A) })).ok, false, 'cannot challenge yourself');
    const inv1 = await A.call('match:invite', { to: id(B), venue: 'Wankhede Stadium, Mumbai', pitch: 'flat', weather: 'dew' });
    assert(inv1.ok);
    await until(() => B.state.matches.some(m => m.id === inv1.id && m.status === 'pending'), 'B sees invite');
    assert.strictEqual((await C.call('match:respond', { id: inv1.id, accept: true })).ok, false, 'only invited team answers');
    assert.strictEqual((await A.call('match:invite', { to: id(C) })).ok, false, 'challenger already busy');
    assert((await B.call('match:respond', { id: inv1.id, accept: false })).ok);
    await until(() => A.state.matches.find(m => m.id === inv1.id).status === 'rejected', 'rejected');

    const inv = await A.call('match:invite', { to: id(B), venue: 'Eden Gardens, Kolkata', pitch: 'turning', weather: 'overcast' });
    assert((await B.call('match:respond', { id: inv.id, accept: true })).ok);
    await until(() => A.state.matches.find(m => m.id === inv.id).status === 'setup', 'setup');
    // XI validation
    assert.strictEqual((await A.call('match:xi', { id: inv.id, xi: [1, 2, 3] })).ok, false, 'bad XI rejected');
    const xiA = (await A.call('match:suggest')).xi, xiB = (await B.call('match:suggest')).xi;
    const foreign = xiB[0];
    assert.strictEqual((await A.call('match:xi', { id: inv.id, xi: [foreign, ...xiA.slice(1)] })).ok, false, 'cannot pick a player you do not own');
    assert((await A.call('match:xi', { id: inv.id, xi: xiA, bat: 'aggressive', bowl: 'attacking' })).ok);
    assert.strictEqual(A.state.matches.find(m => m.id === inv.id).status, 'setup', 'waits for the other team');
    assert((await B.call('match:xi', { id: inv.id, xi: xiB })).ok);
    await until(() => A.state.matches.find(m => m.id === inv.id).status === 'toss', 'toss');
    const toss = A.state.matches.find(m => m.id === inv.id).toss;
    const loser = toss.winner === id(A) ? B : A, winner = toss.winner === id(A) ? A : B;
    assert.strictEqual((await loser.call('match:toss', { id: inv.id, decision: 'bat' })).ok, false, 'only winner decides');
    assert.strictEqual((await winner.call('match:toss', { id: inv.id, decision: 'dance' })).ok, false);
    const res = await winner.call('match:toss', { id: inv.id, decision: 'bowl' });
    assert(res.ok && res.matchId);
    matchId = res.matchId;
    await until(() => B.state.matches.find(m => m.id === inv.id).status === 'done', 'done on both');
    const sa = A.state.matches.find(m => m.id === inv.id), sb = B.state.matches.find(m => m.id === inv.id);
    assert.deepStrictEqual(sa.result, sb.result, 'both teams see identical results');
    assert.strictEqual(sa.matchId, sb.matchId);
  });

  await test('saved match: event log + scorecard are consistent and permanent', async () => {
    const m = await (await fetch(`${url}/api/match/${matchId}`)).json();
    assert(m.events.length > 200 && m.commentary.length === m.events.length);
    assert.strictEqual(m.conditions.venue, 'Eden Gardens, Kolkata');
    assert.strictEqual(m.events.find(e => e.type === 'setup').toss.decision, 'bowl');
    // Rebuilding the scorecard from the stored events reproduces the stored scorecard exactly
    const again = SC.decorate(SC.build(m.events, m.meta), m.meta);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(again)), m.scorecard, 'scorecard == f(events)');
    m.scorecard.filter(i => !i.superOver).forEach(inn => {
      assert.strictEqual(inn.batters.reduce((a, b) => a + b.runs, 0) + inn.extras.total, inn.runs);
    });
    assert(m.potm && m.potm.name);
    const list = await (await fetch(`${url}/api/matches/${r.code}`)).json();
    assert(list.some(x => x.id === matchId));
    assert.strictEqual((await fetch(`${url}/api/match/nope`)).status, 404);
  });

  await test('tournament matches are saved and feed leaderboards', async () => {
    assert((await A.call('tournament:start')).ok);
    assert((await A.call('tournament:all')).ok);
    await until(() => A.state.phase === 'finished', 'finished');
    const fx = A.state.tournament.fixtures;
    assert(fx.every(f => f.matchId && f.result.innings.length === 2));
    const lb = await (await fetch(`${url}/api/leaderboards/${r.code}`)).json();
    assert(lb.runs.length && lb.wickets.length && lb.sixes.length && lb.potm.length, 'leaderboards populated');
    for (let i = 1; i < lb.runs.length; i++) assert(lb.runs[i - 1].runs >= lb.runs[i].runs);
    // top run scorer total equals the sum of that player's saved innings
    const top = lb.runs[0];
    const rows = srv.persist.db.prepare('SELECT SUM(runs) s FROM batting_stats WHERE room_code=? AND player_id=?').get(r.code, top.id);
    assert.strictEqual(rows.s, top.runs);
    const nMatches = srv.persist.db.prepare('SELECT COUNT(*) n FROM matches WHERE room_code=?').get(r.code).n;
    const nPlayoff = A.state.tournament.playoffs.matches.length;
    assert(A.state.tournament.playoffs.matches.every(m => m.matchId), 'playoff matches saved');
    assert.strictEqual(nMatches, fx.length + nPlayoff + 1, 'friendly + league + playoff matches saved');
    assert(srv.persist.db.prepare('SELECT COUNT(*) n FROM sim_auction_sales').get().n > 0, 'auction saved separately from historical_auctions');
    assert.strictEqual(srv.persist.db.prepare('SELECT COUNT(*) n FROM historical_auctions').get().n, 0, 'no fabricated historical prices');
  });

  await test('voice signalling: join/leave/mute/roster/relay + validation', async () => {
    const ja = await A.call('voice:join'); assert(ja.ok && ja.iceServers[0].urls.length && ja.peers.length === 0);
    const jb = await B.call('voice:join'); assert(jb.ok && jb.peers.length === 1, 'B sees A already in voice');
    await until(() => A.roster && A.roster.length === 2, 'roster');
    assert.strictEqual((await C.call('voice:signal', { to: id(A), data: { description: { type: 'offer' } } })).ok, false, 'must be in voice to signal');
    assert((await B.call('voice:signal', { to: id(A), data: { description: { type: 'offer', sdp: 'x' } } })).ok);
    await until(() => A.signals.length === 1, 'signal relayed');
    assert.strictEqual(A.signals[0].from, id(B));
    assert((await B.call('voice:mute', { muted: true })).ok);
    await until(() => A.roster.find(p => p.id === id(B)).muted, 'mute shown');
    B.socket.close(); // peer drops -> removed from roster
    await until(() => A.roster.length === 1, 'dropped peer removed');
    assert((await A.call('voice:leave')).ok);
    assert.strictEqual((await A.call('voice:mute', { muted: true })).ok, false);
  });

  cs.forEach(c => c.socket.close());
  await srv.close();
  console.log(`\n${passed} match/voice test groups passed.`);
  process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });

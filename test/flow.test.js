'use strict';
/* End-to-end tests over real Socket.IO connections. Run with: npm test */

const assert = require('assert');
const { io: ioc } = require('socket.io-client');
const { createServer } = require('../server');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0;

async function until(fn, label, timeout = 15000) {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeout) throw new Error('Timed out waiting for: ' + label);
    await sleep(15);
  }
}

function makeClient(url, name) {
  const socket = ioc(url, { transports: ['websocket'], forceNew: true });
  const c = { name, socket, state: null, events: [], token: null, code: null };
  socket.on('room:state', s => { c.state = s; });
  socket.on('room:event', e => c.events.push(e));
  c.call = (ev, payload = {}) => new Promise(res => socket.emit(ev, payload, res));
  c.connected = new Promise(res => socket.on('connect', res));
  return c;
}

async function boot(config) {
  const srv = createServer({ config });
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.server.address().port}`;
  return { srv, url };
}

async function makeRoom(url, teams) {
  const clients = teams.map(t => makeClient(url, t));
  await Promise.all(clients.map(c => c.connected));
  const host = clients[0];
  let r = await host.call('room:create', { team: teams[0] });
  assert(r.ok, 'create failed: ' + r.error);
  host.code = r.code; host.token = r.token;
  for (const c of clients.slice(1)) {
    r = await c.call('room:join', { code: host.code, team: c.name });
    assert(r.ok, 'join failed: ' + r.error);
    c.code = r.code; c.token = r.token;
    await c.call('player:ready', { ready: true });
  }
  await until(() => host.state && host.state.teams.length === teams.length, 'lobby filled');
  return clients;
}

async function test(name, fn) {
  process.stdout.write(`- ${name} ... `);
  try { await fn(); passed++; console.log('ok'); }
  catch (e) { console.log('FAILED'); console.error(e); process.exitCode = 1; }
}

/** Play a whole auction: everybody bids on every player at base price (competitively). */
async function runAuction(clients, { bidRounds = 2 } = {}) {
  const host = clients[0];
  for (let guard = 0; guard < 500; guard++) {
    const s = host.state;
    if (s.phase === 'auction_done') return;
    if (s.phase !== 'auction') throw new Error('unexpected phase ' + s.phase);
    if (!s.lot) {
      let r;
      if (s.queueLeft) r = await host.call('auction:next');
      else r = await host.call('auction:reauction');
      if (!r.ok) {
        // If nobody can afford/fit anyone anymore, just finish.
        if (/unsold/i.test(r.error)) { await host.call('auction:finish'); continue; }
        throw new Error(r.error);
      }
      const n = s.lastResult ? s.lastResult.n : 0;
      await until(() => host.state.lot, 'lot to appear');
      // Some players bid
      const lotN = host.state.lot.n;
      for (let i = 0; i < bidRounds; i++) {
        const bidder = clients[(lotN + i) % clients.length];
        const cur = host.state.lot;
        if (!cur || cur.n !== lotN) break;
        await bidder.call('auction:bid', { amount: cur.nextBid });
      }
      await until(() => !host.state.lot || host.state.lot.n !== lotN, 'lot to resolve');
      void n;
    } else {
      await sleep(20);
    }
  }
  throw new Error('auction did not finish');
}

(async () => {
  const fast = { FIRST_TIMER_MS: 400, BID_TIMER_MS: 250, POOL_SIZE: 12, MIN_SQUAD: 2, MAX_SQUAD: 6, BUDGET: 3000 };
  const { srv, url } = await boot(fast);

  await test('room validation: names, capacity (2-8), codes, franchise profile', async () => {
    const cs = ['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1', 'H1', 'I1'].map(n => makeClient(url, n));
    await Promise.all(cs.map(x => x.connected));
    const [a] = cs;
    assert.strictEqual((await a.call('room:create', { team: 'x' })).ok, false, 'short name rejected');
    const r = await a.call('room:create', { team: 'Alpha', owner: 'Asha', primary: '#112233', secondary: 'nothex' });
    assert(r.ok && /^[A-Z0-9]{5}$/.test(r.code));
    assert.strictEqual((await cs[1].call('room:join', { code: 'ZZZZZ', team: 'Bee' })).ok, false, 'bad code');
    assert.strictEqual((await cs[1].call('room:join', { code: r.code, team: 'alpha' })).ok, false, 'duplicate team name');
    assert((await cs[1].call('room:join', { code: r.code.toLowerCase(), team: 'Bee' })).ok, 'lowercase code works');
    for (let i = 2; i < 8; i++) assert((await cs[i].call('room:join', { code: r.code, team: 'Team' + i })).ok, 'player ' + (i + 1));
    const full = await cs[8].call('room:join', { code: r.code, team: 'Nine' });
    assert.strictEqual(full.ok, false);
    assert(/full/i.test(full.error));
    await until(() => a.state && a.state.teams.length === 8, '8 teams');
    const me = a.state.teams[0];
    assert.strictEqual(me.owner, 'Asha'); assert.strictEqual(me.primary, '#112233'); assert.strictEqual(me.secondary, '#f6c744', 'bad colour falls back');
    // profile edit + logo validation
    assert((await a.call('room:profile', { owner: 'Asha K', primary: '#abcdef' })).ok);
    assert.strictEqual((await a.call('room:profile', { logo: 'data:text/html;base64,AAAA' })).ok, false, 'non-image logo rejected');
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    assert((await a.call('room:profile', { logo: png })).ok);
    await until(() => a.state.teams[0].logoV === 1, 'logo version');
    const lg = await fetch(`${url}/api/logo/${r.code}/${me.id}`);
    assert.strictEqual(lg.status, 200); assert.strictEqual(lg.headers.get('content-type'), 'image/png');
    // host settings
    assert.strictEqual((await cs[1].call('room:settings', { budget: 5000 })).ok, false, 'only host changes settings');
    assert.strictEqual((await a.call('room:settings', { budget: 100 })).ok, false, 'budget range enforced');
    assert((await a.call('room:settings', { budget: 5000, season: '2024' })).ok);
    await until(() => a.state.settings.budget === 5000 && a.state.teams[3].purse === 5000, 'budget applied');
    cs.forEach(x => x.socket.close());
  });

  await test('lobby rules: need 2+ ready & connected teams, only host starts', async () => {
    const solo = makeClient(url, 'Solo'); await solo.connected;
    const rs = await solo.call('room:create', { team: 'Solo' });
    assert.strictEqual((await solo.call('auction:start')).ok, false, 'needs at least 2 teams');
    const p2 = makeClient(url, 'Two'); await p2.connected;
    assert((await p2.call('room:join', { code: rs.code, team: 'Two' })).ok);
    assert.strictEqual((await solo.call('auction:start')).ok, false, 'second team not ready');
    assert.strictEqual((await p2.call('auction:start')).ok, false, 'non-host cannot start');
    await p2.call('player:ready', { ready: true });
    assert((await solo.call('auction:start')).ok, 'start once everyone ready');
    solo.socket.close(); p2.socket.close();
  });

  await test('3-player game: auction -> tournament -> champion', async () => {
    const clients = await makeRoom(url, ['Mumbai', 'Chennai', 'Delhi']);
    const host = clients[0];
    assert((await host.call('auction:start')).ok);
    assert.strictEqual((await host.call('tournament:start')).ok, false, 'tournament needs finished auction');
    await runAuction(clients);
    const s = host.state;
    // Same cricketer never in two squads, budgets consistent
    const seen = new Set();
    let spentTotal = 0;
    s.teams.forEach(t => {
      assert(t.purse >= 0, 'purse never negative');
      assert(t.squad.length <= 6, 'squad cap');
      t.squad.forEach(id => { assert(!seen.has(id), 'player bought twice'); seen.add(id); });
      const spent = t.squad.reduce((a, id) => a + s.pool.find(p => p[0] === id)[2], 0);
      assert.strictEqual(spent, t.spent, 'spent matches squad prices');
      spentTotal += spent;
    });
    assert(spentTotal > 0 && seen.size > 0, 'something was sold');
    s.pool.forEach(p => assert(['sold', 'unsold', 'available'].includes(p[1])));
    assert(s.history.length >= seen.size);

    assert.strictEqual((await clients[1].call('tournament:start')).ok, false, 'non-host cannot start tournament');
    assert((await host.call('tournament:start')).ok);
    await until(() => host.state.phase === 'tournament', 'tournament phase');
    assert.strictEqual(host.state.tournament.fixtures.length, 3, '3 teams -> 3 matches');
    assert((await host.call('tournament:next')).ok);
    await until(() => host.state.tournament.fixtures.filter(f => f.result).length === 1, 'one match played');
    assert((await host.call('tournament:all')).ok);
    await until(() => host.state.phase === 'finished', 'finished');
    const t = host.state.tournament;
    assert(t.fixtures.every(f => f.result && f.result.innings.length === 2));
    const pts = t.standings.reduce((a, r) => a + r.points, 0);
    assert.strictEqual(pts, 2 * t.fixtures.length, '2 points per match');
    // 3 teams: Eliminator (2v3) then Final (1 v winner); champion = Final winner
    const po = t.playoffs;
    assert(po && po.matches.map(m => m.id).join() === 'el,fn', 'eliminator + final');
    assert(po.matches.every(m => m.result && m.matchId), 'playoffs played and saved');
    assert.strictEqual(po.matches[0].home, t.standings[1].teamId);
    assert.strictEqual(po.matches[0].away, t.standings[2].teamId);
    assert.strictEqual(po.matches[1].home, t.standings[0].teamId);
    assert.strictEqual(po.matches[1].away, po.matches[0].result.winner);
    assert.strictEqual(t.champion, po.matches[1].result.winner);
    assert.strictEqual(pts, 2 * t.fixtures.length, 'playoffs do not touch the points table');
    for (let i = 1; i < t.standings.length; i++) {
      const a = t.standings[i - 1], b = t.standings[i];
      assert(a.points > b.points || (a.points === b.points && a.nrr >= b.nrr), 'sorted by points then NRR');
    }
    // Clients cannot see tokens
    assert(!JSON.stringify(clients[1].state).includes(clients[0].token), 'tokens are never broadcast');
    // Rematch returns to lobby
    assert((await host.call('room:rematch')).ok);
    await until(() => host.state.phase === 'lobby', 'lobby again');
    clients.forEach(c => c.socket.close());
  });

  await test('4-player game gets 6 fixtures and a champion', async () => {
    const clients = await makeRoom(url, ['Kolkata', 'Punjab', 'Rajasthan', 'Gujarat']);
    const host = clients[0];
    assert((await host.call('auction:start')).ok);
    await runAuction(clients, { bidRounds: 3 });
    assert((await host.call('tournament:start')).ok);
    await until(() => host.state.tournament, 'fixtures');
    assert.strictEqual(host.state.tournament.fixtures.length, 6);
    const pairs = new Set(host.state.tournament.fixtures.map(f => [f.home, f.away].sort().join('-')));
    assert.strictEqual(pairs.size, 6, 'every pair meets exactly once');
    await host.call('tournament:all');
    await until(() => host.state.phase === 'finished', 'finished');
    const t4 = host.state.tournament, ms = Object.fromEntries(t4.playoffs.matches.map(m => [m.id, m]));
    assert.deepStrictEqual(Object.keys(ms), ['q1', 'el', 'q2', 'fn']);
    const st = t4.standings.map(r => r.teamId);
    assert.deepStrictEqual([ms.q1.home, ms.q1.away, ms.el.home, ms.el.away], [st[0], st[1], st[2], st[3]], 'seeding 1v2, 3v4');
    assert.strictEqual(ms.q2.home, ms.q1.result.loser);
    assert.strictEqual(ms.q2.away, ms.el.result.winner);
    assert.strictEqual(ms.fn.home, ms.q1.result.winner);
    assert.strictEqual(ms.fn.away, ms.q2.result.winner);
    assert.strictEqual(t4.champion, ms.fn.result.winner);
    assert(!JSON.stringify(t4.playoffs).includes('undefined'));
    clients.forEach(c => c.socket.close());
  });

  await test('bid validation, races and reconnection', async () => {
    const slow = await boot({ FIRST_TIMER_MS: 2500, BID_TIMER_MS: 2500, POOL_SIZE: 12, MIN_SQUAD: 3, MAX_SQUAD: 6, BUDGET: 400 });
    const clients = await makeRoom(slow.url, ['Red', 'Blue', 'Green']);
    const [red, blue, green] = clients;
    assert((await red.call('auction:start')).ok);
    assert.strictEqual((await blue.call('auction:next')).ok, false, 'only host brings players');
    assert.strictEqual((await blue.call('auction:bid', { amount: 50 })).ok, false, 'no bid without a lot');
    assert((await red.call('auction:next')).ok);
    await until(() => red.state.lot, 'lot');
    const base = red.state.lot.nextBid;

    assert.strictEqual((await blue.call('auction:bid', { amount: base + 25 })).ok, false, 'wrong amount rejected');
    assert.strictEqual((await blue.call('auction:bid', { amount: 'lots' })).ok, false, 'garbage rejected');
    assert.strictEqual((await blue.call('auction:bid', { amount: base - 25 })).ok, false, 'low bid rejected');

    // Race: two teams send the same valid bid at once -> exactly one wins
    const [r1, r2] = await Promise.all([
      blue.call('auction:bid', { amount: base }),
      green.call('auction:bid', { amount: base })
    ]);
    assert.strictEqual([r1, r2].filter(r => r.ok).length, 1, 'exactly one of two simultaneous bids is accepted');
    const winnerBid = r1.ok ? blue : green;
    const loser = r1.ok ? green : blue;
    assert.strictEqual((await winnerBid.call('auction:bid', { amount: base + 25 })).ok, false, 'cannot outbid yourself');
    await sleep(50);
    assert.strictEqual(red.state.lot.bidderId, red.state.teams.find(t => t.team === winnerBid.name).id);

    // Budget: purse 400 with 100 reserve (min squad 3) -> max single bid 300. Alternate until refused.
    let refusal = null, bidder = loser, other = winnerBid, top = base;
    for (let i = 0; i < 40 && !refusal; i++) {
      const next = red.state.lot.nextBid;
      const r = await bidder.call('auction:bid', { amount: next });
      if (!r.ok) refusal = r.error; else top = next;
      [bidder, other] = [other, bidder];
      await sleep(10);
    }
    assert(refusal, 'a bid must eventually be refused');
    assert(/reserve|purse/i.test(refusal), 'refusal is about budget: ' + refusal);
    assert(top <= 300, 'accepted bids never exceed purse minus reserve (got ' + top + ')');

    // Reconnect: new socket with the token takes the seat over
    const old = blue.socket;
    const fresh = makeClient(slow.url, 'Blue');
    await fresh.connected;
    const rj = await fresh.call('room:rejoin', { code: blue.code, token: blue.token });
    assert(rj.ok, 'rejoin ok');
    await until(() => fresh.state && fresh.state.you === blue.state.you, 'state after rejoin');
    assert(fresh.state.lot, 'mid-auction state restored');
    assert((await fresh.call('room:rejoin', { code: blue.code, token: 'nope' })).ok === false, 'bad token rejected');
    old.close();
    await sleep(100);
    assert(red.state.teams.find(t => t.team === 'Blue').connected, 'still connected via new socket');
    fresh.socket.close();
    await until(() => !red.state.teams.find(t => t.team === 'Blue').connected, 'blue shows offline');
    clients.forEach(c => c.socket.close());
    await slow.srv.close();
  });

  await srv.close();
  console.log(`\n${passed} test groups passed${process.exitCode ? ' (with failures)' : ''}.`);
  process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });

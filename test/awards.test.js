'use strict';
// Tournament awards, permanent history, combined player pool, wishlist. Real server, real engine, real SQLite file.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');
const { io } = require('socket.io-client');
const ipl = require('../src/iplData');

let n = 0;
const ok = m => { n++; console.log('  ok - ' + m); };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // ---- combined pool ----
  const pool = ipl.buildPool('combined');
  assert.strictEqual(new Set(pool.map(p => p.cricsheetId)).size, pool.length, 'unique ids');
  assert.strictEqual(new Set(pool.map(p => p.name)).size, pool.length, 'no duplicate names');
  assert.strictEqual(new Set(pool.map(p => p.id)).size, pool.length);
  assert(pool.length > 250);
  assert(pool.every(p => p.squadOnly || p.seasonsPlayed.length && p.seasonsPlayed.every(s => ['2024', '2025', '2026'].includes(s))));
  assert(pool.every(p => p.squadOnly || Object.keys(p.teamHistory).every(s => p.seasonsPlayed.includes(s))), 'team history only for seasons played');
  assert(pool.every(p => p.battingStyle === null), 'batting style is never invented');
  const mover = pool.find(p => new Set(Object.values(p.teamHistory).map(t => t.join())).size > 1);
  assert(mover && Object.keys(mover.teamHistory).length > 1, 'players who changed teams keep each season separately');
  ['2024', '2025', '2026'].forEach(s => assert(pool.some(p => p.seasonsPlayed.includes(s))));
  ok(`combined 2024-26 pool: ${pool.length} unique players, separate season history, nothing invented`);

  // ---- admin-added player appears once, no stats ----
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-'));
  const dbFile = path.join(tmp, 't.sqlite');
  let srv = createServer({ dbPath: dbFile });
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  let url = 'http://127.0.0.1:' + srv.server.address().port;
  const put = await fetch(url + '/api/admin/players', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Test Custom Player', role: 'Bowler', countryCode: 'IND' }) });
  assert.strictEqual(put.status, 200);
  const withCustom = ipl.buildPool('combined').filter(p => p.name === 'Test Custom Player');
  assert.strictEqual(withCustom.length, 1); assert.strictEqual(withCustom[0].stats, null);
  await fetch(url + '/api/admin/players', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Test Custom Player' }) });
  assert.strictEqual(ipl.buildPool('combined').filter(p => p.name === 'Test Custom Player').length, 0);
  ok('admin can add/edit/remove a player; no stats are invented');

  // ---- a full tournament on the combined pool, two rooms (tournaments must stay separate) ----
  const connect = () => new Promise(res => { const s = io(url, { transports: ['websocket'] }); s.on('connect', () => res(s)); });
  const call = (s, e, p) => new Promise(r => s.emit(e, p || {}, r));
  async function runTournament(label) {
    const socks = [];
    let code;
    for (let i = 0; i < 3; i++) {
      const s = await connect(); s.state = null; s.on('room:state', st => { s.state = st; }); socks.push(s);
      const r = i === 0 ? await call(s, 'room:create', { team: label + 'Team' + i }) : await call(s, 'room:join', { code, team: label + 'Team' + i });
      assert(r.ok, r.error); code = r.code; if (i) await call(s, 'player:ready', { ready: true });
    }
    assert((await call(socks[0], 'room:settings', { season: 'combined' })).ok);
    // wishlist is private per team and does not reserve anybody
    assert((await call(socks[0], 'auction:start')).ok);
    await wait(150);
    const st = socks[0].state, target = st.pool[3][0];
    assert((await call(socks[0], 'auction:watch', { playerId: target, max: 0 })).ok);
    await wait(100);
    assert.strictEqual(socks[0].state.watch[target], 0);
    assert.strictEqual(socks[1].state.watch[target], undefined, 'other team does not see my wishlist');
    assert.strictEqual(socks[1].state.pool.find(p => p[0] === target)[1], 'available', 'wishlisting reserves nobody');
    assert.strictEqual(socks[1].state.pool.find(p => p[0] === target)[5], 1, 'only the count is shared');
    // quick auction: bid on every lot with team 0 and 1
    for (let g = 0; g < 400 && socks[0].state.phase === 'auction'; g++) {
      const s0 = socks[0].state;
      if (!s0.lot) { if (s0.queueLeft) await call(socks[0], 'auction:next'); else break; await wait(20); continue; }
      const who = socks[g % 2], lot = who.state && who.state.lot;
      if (lot && lot.bidderId !== who.state.you) await call(who, 'auction:bid', { amount: lot.nextBid });
      await wait(15);
      if (g > 30 && socks[0].state.teams.every(t => t.squad.length >= 11)) break;
    }
    await wait(300);
    await call(socks[0], 'auction:finish').catch(() => {});
    for (let k = 0; k < 40 && socks[0].state.lot; k++) await wait(100);
    if (socks[0].state.phase === 'auction') await call(socks[0], 'auction:finish');
    assert.strictEqual(socks[0].state.phase, 'auction_done');
    return { socks, code };
  }
  // short timers
  await srv.close();
  srv = createServer({ dbPath: dbFile, config: { FIRST_TIMER_MS: 250, BID_TIMER_MS: 250, ROOM_TTL_MS: 1e9 } });
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  url = 'http://127.0.0.1:' + srv.server.address().port;

  const ids = [];
  for (const label of ['A', 'B']) {
    const { socks } = await runTournament(label);
    // give every team enough players for a playable XI if the quick auction was thin
    assert((await call(socks[0], 'tournament:start')).ok);
    await wait(100);
    const tid = socks[0].state.tournament.id;
    assert(/^[a-f0-9]{10}$/.test(tid)); ids.push(tid);
    assert((await call(socks[0], 'tournament:all')).ok);
    await wait(300);
    assert.strictEqual(socks[0].state.phase, 'finished');
    socks.forEach(s => s.close());
  }
  assert.notStrictEqual(ids[0], ids[1]);
  ok('each tournament gets its own unique id');

  // ---- awards are derived from the saved scorecards ----
  const check = async tid => {
    const aw = await (await fetch(`${url}/api/tournament/${tid}/awards`)).json();
    const t = await (await fetch(`${url}/api/tournament/${tid}`)).json();
    assert(aw.matches > 0 && aw.matches === t.matches.length);
    // recompute independently from the stored scorecards
    const bat = {}, bowl = {};
    for (const m of t.matches) {
      const full = await (await fetch(`${url}/api/match/${m.id}`)).json();
      full.scorecard.filter(i => !i.superOver).forEach(inn => {
        inn.batters.forEach(b => { const x = bat[b.id] = bat[b.id] || { runs: 0, sixes: 0, fours: 0 }; x.runs += b.runs; x.sixes += b.sixes; x.fours += b.fours; });
        inn.bowlers.forEach(w => { const x = bowl[w.id] = bowl[w.id] || { wkts: 0 }; x.wkts += w.wkts; });
      });
    }
    const max = (o, k) => Math.max(...Object.values(o).map(v => v[k]));
    assert.strictEqual(aw.orange[0].runs, max(bat, 'runs'), 'orange cap = highest run scorer');
    assert.strictEqual(aw.purple[0].wkts, max(bowl, 'wkts'), 'purple cap = highest wicket taker');
    assert.strictEqual(aw.sixes[0].sixes, max(bat, 'sixes'));
    assert.strictEqual(aw.fours[0].fours, max(bat, 'fours'));
    assert(aw.orange.length <= 5 || aw.orange.filter(x => x.rank === 1).length > 5);
    for (let i = 1; i < aw.orange.length; i++) assert(aw.orange[i - 1].runs >= aw.orange[i].runs);
    assert.strictEqual(aw.orange[0].avg === null || aw.orange[0].avg > 0, true);
    return { aw, t };
  };
  const a = await check(ids[0]), b = await check(ids[1]);
  ok('orange cap, purple cap, most sixes and most fours match the saved scorecards (both tournaments)');
  assert.notDeepStrictEqual(a.aw.orange[0], b.aw.orange[0]);
  const aMatchIds = new Set(a.t.matches.map(m => m.id));
  assert(b.t.matches.every(m => !aMatchIds.has(m.id)), 'tournaments never share matches');
  ok('stats stay linked to the correct tournament');

  // ---- history ----
  const list = await (await fetch(url + '/api/tournaments')).json();
  assert(ids.every(i => list.some(x => x.id === i && x.status === 'complete' && x.championName && x.runnerUp && x.teams.length === 3)));
  const full = await (await fetch(`${url}/api/tournament/${ids[0]}`)).json();
  assert(full.standings.length === 3 && full.fixtures.length >= 5 && full.finalAwards && full.finalAwards.orange.length && full.startedAt && full.endedAt && full.finalSummary);
  assert(full.players.bat.length && full.players.bowl.length);
  ok('finished tournaments are saved with teams, standings, fixtures, final result and awards');

  // ---- joint leaders ----
  const { createStore } = require('../src/db');
  const st = createStore(':memory:');
  const rec = (id, runs1, runs2) => ({
    id, room: 'R', kind: 'league', season: '2026', homeId: 'h', awayId: 'a', homeName: 'H', awayName: 'A', winnerId: 'h', summary: 's', potm: null, seed: 1, conditions: {}, commentary: [], events: [], playedAt: Date.now(), tournamentId: 'abc123',
    meta: { teams: { h: { name: 'H' }, a: { name: 'A' } } },
    scorecard: [{ no: 1, battingTeam: 'h', bowlingTeam: 'a', batters: [{ id: 'p1', name: 'P One', runs: runs1, balls: 50, fours: 2, sixes: 1, out: true, how: 'b' }, { id: 'p2', name: 'P Two', runs: runs2, balls: 50, fours: 3, sixes: 1, out: false, how: '' }], bowlers: [{ id: 'b1', name: 'B One', balls: 24, runs: 30, wkts: 2, dots: 5, maidens: 0, wides: 0, noballs: 0 }] }]
  });
  st.saveMatch(rec('m1', 50, 50));
  const tie = st.awards('abc123');
  assert.strictEqual(tie.orange.length, 2); assert(tie.orange.every(x => x.rank === 1 && x.joint), 'equal runs and strike rate => joint leaders');
  st.saveMatch(rec('m2', 10, 30));
  const after = st.awards('abc123');
  assert.strictEqual(after.orange[0].name, 'P Two'); assert.strictEqual(after.orange[0].rank, 1); assert(!after.orange[0].joint);
  assert.strictEqual(after.matches, 2);
  ok('ties produce joint leaders; rankings update after every match');
  st.close();

  // ---- permanence: restart the server on the same database file ----
  srv.io && void 0;
  await srv.close();
  const srv2 = createServer({ dbPath: dbFile, config: {} });
  await new Promise(r => srv2.server.listen(0, '127.0.0.1', r));
  const url2 = 'http://127.0.0.1:' + srv2.server.address().port;
  const list2 = await (await fetch(url2 + '/api/tournaments')).json();
  assert(ids.every(i => list2.some(x => x.id === i)));
  const again = await (await fetch(`${url2}/api/tournament/${ids[1]}`)).json();
  assert(again.matches.length && again.finalAwards.orange.length);
  const oldMatch = await (await fetch(`${url2}/api/match/${again.matches[0].id}`)).json();
  assert(oldMatch.scorecard && oldMatch.commentary && oldMatch.events.length);
  ok('after a restart, old tournaments, awards and ball-by-ball scorecards are still there');
  await srv2.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`awards.test.js passed (${n})`);
  process.exit(0);
})().catch(e => { console.error('FAILED', e); process.exit(1); });

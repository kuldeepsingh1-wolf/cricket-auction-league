'use strict';
// Star players (star round, never lost) and unanimous skip voting, on a real Room.
const assert = require('assert');
const { Room } = require('../src/room');

let n = 0;
const ok = m => { n++; console.log('  ok - ' + m); };

function room(teams) {
  const r = new Room('S' + teams, { MAX_PLAYERS: 10 });
  for (let i = 0; i < teams; i++) { const { player } = r.addPlayer('Team' + i); player.connected = true; player.ready = true; }
  assert.ok(r.startAuction(r.hostId).ok);
  return r;
}

for (const teams of [2, 3, 4, 6]) {
  const r = room(teams), ids = r.players.map(p => p.id);
  const queued = [...r.queue];
  const target = queued[queued.length - 1];            // last in the queue

  // ---- skip voting: needs EVERY team ----
  for (let i = 0; i < teams - 1; i++) {
    assert.ok(r.voteSkip(ids[i], target).ok);
    assert.strictEqual(r.getPoolPlayer(target).status, 'available', 'not skipped until all agree');
    assert.ok(r.queue.includes(target));
  }
  assert.ok(!r.voteSkip(ids[0], target).ok, 'duplicate vote refused');
  assert.strictEqual(r.stateFor(ids[0]).pool.find(x => x[0] === target)[4], teams - 1, 'vote count shown');
  assert.ok(r.voteSkip(ids[teams - 1], target).ok);
  assert.strictEqual(r.getPoolPlayer(target).status, 'skipped');
  assert.ok(!r.queue.includes(target), 'skipped player leaves the queue');
  assert.strictEqual(r.stateFor(ids[0]).skippedCount, 1);
  ok(`${teams} teams: skip needs all ${teams} votes, no duplicates, leaves queue`);

  // ---- restore is host only and returns him to the front ----
  if (teams > 1) assert.ok(!r.restoreSkipped(ids[1], target).ok, 'non-host cannot restore');
  assert.ok(r.restoreSkipped(r.hostId, target).ok);
  assert.strictEqual(r.queue[0], target);
  assert.strictEqual(r.getPoolPlayer(target).status, 'available');
  ok(`${teams} teams: skipped player can be restored by the host`);

  // ---- votes can be withdrawn ----
  const other = r.queue[5];
  r.voteSkip(ids[0], other);
  assert.ok(r.voteSkip(ids[0], other, false).ok);
  assert.ok(!r.voteSkip(ids[0], other, false).ok);
  ok(`${teams} teams: vote withdrawal`);

  // ---- stars: pulled to the front, can't be skipped by the starrer, never lost ----
  const buried = r.queue[r.queue.length - 2];
  assert.ok(r.setWatch(ids[teams - 1], buried, 0).ok);
  assert.strictEqual(r.queue[0], buried, 'starred player jumps to the front (star round)');
  assert.ok(!r.voteSkip(ids[teams - 1], buried).ok, 'cannot skip a player you starred');
  const st = r.stateFor(ids[0]);
  assert.strictEqual(st.starsLeft, 1);
  assert.deepStrictEqual(st.starQueue, [buried]);
  assert.strictEqual(st.pool.find(x => x[0] === buried)[5], 1);
  for (let i = 0; i < teams - 1; i++) r.voteSkip(ids[i], buried);
  assert.strictEqual(r.getPoolPlayer(buried).status, 'available', 'a starred player cannot be skipped unanimously');
  // starring after voting clears that team's skip vote
  const v = r.queue[7];
  r.voteSkip(ids[0], v); r.setWatch(ids[0], v, 0);
  assert.ok(!r.getPoolPlayer(v).skipVotes.includes(ids[0]));
  ok(`${teams} teams: star round, starred players protected from skip`);

  // ---- the starred player really is the next lot, and the normal flow still works ----
  r.nextLot(r.hostId);
  assert.strictEqual(r.lot.playerId, buried);
  assert.ok(r.stateFor(ids[0]).lot.stars >= 1);
  assert.ok(!r.voteSkip(ids[0], buried).ok, 'player on the block cannot be skipped');
  ok(`${teams} teams: starred player is brought up first`);
  r.destroy();
}

// an offline team no longer blocks a unanimous skip
{
  const r = room(3), ids = r.players.map(p => p.id), t = r.queue[3];
  r.voteSkip(ids[0], t); r.voteSkip(ids[1], t);
  assert.strictEqual(r.getPoolPlayer(t).status, 'available');
  r.setConnection(ids[2], null, false);
  r.players[2].socketId = null;
  assert.strictEqual(r.getPoolPlayer(t).status, 'skipped');
  ok('disconnected team does not block a skip');
  r.destroy();
}

console.log(`skip.test.js passed (${n})`);

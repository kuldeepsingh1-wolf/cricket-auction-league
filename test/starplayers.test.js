'use strict';
// Mandatory star-player audit: every famous IPL player must exist in the combined pool, show in All Players,
// be searchable by full name, be selectable for auction, be wishlistable, and carry real season records.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ipl = require('../src/iplData');
const { Room } = require('../src/room');

const CHECKLIST = `Rohit Sharma|Virat Kohli|Shubman Gill|Suryakumar Yadav|Yashasvi Jaiswal|Ruturaj Gaikwad|Rishabh Pant|KL Rahul|Shreyas Iyer|Sanju Samson|Rinku Singh|Ishan Kishan|Abhishek Sharma|Tilak Varma|Ajinkya Rahane|Prithvi Shaw|Devdutt Padikkal|Nitish Kumar Reddy|Vaibhav Suryavanshi|Ravindra Jadeja|Hardik Pandya|Axar Patel|Shivam Dube|Krunal Pandya|Washington Sundar|Venkatesh Iyer|Vijay Shankar|Rahul Tewatia|Shardul Thakur|Ravichandran Ashwin|Jasprit Bumrah|Mohammed Shami|Mohammed Siraj|Arshdeep Singh|Kuldeep Yadav|Yuzvendra Chahal|Varun Chakravarthy|Bhuvneshwar Kumar|T Natarajan|Prasidh Krishna|Harshal Patel|Yash Dayal|Mayank Yadav|Avesh Khan|Tushar Deshpande|David Warner|Jos Buttler|Glenn Maxwell|Andre Russell|Sunil Narine|Pat Cummins|Travis Head|Mitchell Starc|Rashid Khan|Nicholas Pooran|Heinrich Klaasen|Faf du Plessis|David Miller|Quinton de Kock|Trent Boult|Jofra Archer|Marcus Stoinis|Liam Livingstone|Cameron Green|Phil Salt|Tim David|Aiden Markram|Mitchell Marsh|Shimron Hetmyer|Devon Conway|Matheesha Pathirana|Noor Ahmad|Kagiso Rabada|Anrich Nortje|Rachin Ravindra|Sam Curran|Wanindu Hasaranga|Moeen Ali|Jonny Bairstow|Harry Brook|Jake Fraser-McGurk`.split('|');
const unique = [...new Set(CHECKLIST)];
let n = 0; const ok = m => { n++; console.log('  ok - ' + m); };

const pool = ipl.buildPool('combined');
const label = p => p.fullName || p.name;
const search = (q) => { q = q.toLowerCase(); return pool.filter(p => p.name.toLowerCase().includes(q) || (p.fullName || '').toLowerCase().includes(q)); }; // same rule as the All Players box

// a real room on the combined pool
const r = new Room('STAR', { MAX_PLAYERS: 10 });
for (let i = 0; i < 4; i++) { const { player } = r.addPlayer('T' + i); player.connected = true; player.ready = true; }
assert.ok(r.setSettings(r.hostId, { season: 'combined' }).ok);
assert.ok(r.startAuction(r.hostId).ok);
const view = r.stateFor(r.hostId);
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'ipl-players.json'), 'utf8')).players;
const rawById = new Map(Object.values(raw).map(p => [p.id, p]));

const missing = [];
for (const name of unique) {
  const p = pool.find(x => label(x) === name);
  if (!p) { missing.push(name); continue; }
  // All Players (client receives the static list + the live tuple)
  assert.ok(r.poolStatic.some(s => s.id === p.id && (s.fullName || s.name) === name), name + ': in All Players');
  assert.ok(view.pool.some(t => t[0] === p.id), name + ': in live pool state');
  // searchable by full name and by surname
  assert.ok(search(name).some(x => x.id === p.id), name + ': searchable by full name');
  assert.ok(search(name.split(' ').pop()).some(x => x.id === p.id), name + ': searchable by surname');
  // selectable for auction
  const t = r.getPoolPlayer(p.id);
  assert.ok(t && ['available', 'sold', 'unsold'].includes(t.status), name + ': selectable for auction');
  assert.ok(r.queue.includes(p.id) || r.lot && r.lot.playerId === p.id, name + ': is in the auction queue');
  // wishlist
  assert.ok(r.setWatch(r.hostId, p.id, 0).ok, name + ': can be wishlisted');
  assert.ok(r.getPlayer(r.hostId).watch[p.id] !== undefined, name + ': stored on wishlist');
  assert.ok(r.setWatch(r.hostId, p.id, null).ok);   // free the slot (wishlist holds 30)
  // season records must match the raw ball-by-ball data exactly
  const rp = rawById.get(p.cricsheetId);
  const real = ['2024', '2025', '2026'].filter(s => rp.seasons[s]);
  assert.deepStrictEqual(p.seasonsPlayed, real, name + ': season list matches data');
  real.forEach(s => assert.ok(p.statsBySeason[s] && p.statsBySeason[s].matches === rp.seasons[s].matches, name + ' ' + s + ': stats match data'));
  if (!p.squadOnly) assert.ok(real.length >= 1, name + ': played at least one of 2024-26');
}
assert.deepStrictEqual(missing, [], 'missing from the pool: ' + missing.join(', '));
ok(`all ${unique.length} mandatory players: exist, in All Players, searchable, auctionable, wishlistable, correct season records`);

// no duplicates: one entry per Cricsheet id, per name and per full name
assert.strictEqual(new Set(pool.map(p => p.cricsheetId)).size, pool.length);
assert.strictEqual(new Set(pool.map(p => p.name)).size, pool.length);
const fulls = pool.filter(p => p.fullName).map(p => p.fullName);
assert.strictEqual(new Set(fulls).size, fulls.length, 'no two players share a full name');
ok('no duplicate players (by id, name or full name)');

// every full-name alias points at a real player (no stale mappings)
const names = new Set(Object.values(raw).map(p => p.name));
const stale = Object.keys(ipl.FULL).filter(k => !names.has(k));
assert.deepStrictEqual(stale, [], 'stale aliases: ' + stale.join(', '));
ok('every full-name alias maps to a real Cricsheet player');

// the other season pools still work with full names
for (const s of ipl.seasons.slice(-3)) { const sp = ipl.buildPool(s); assert.ok(sp.length > 100); assert.strictEqual(new Set(sp.map(p => p.id)).size, sp.length); }
ok('single-season pools unaffected');

console.log(`\nstarplayers.test.js: ${n} groups passed (${unique.length} players)`);

// stars are in the lot at every table size (2..10 teams) - the lot grows if it has to
for (const teams of [2, 4, 6, 8, 10]) {
  const rr = new Room('Z' + teams, { MAX_PLAYERS: 10 });
  for (let i = 0; i < teams; i++) { const { player } = rr.addPlayer('T' + i); player.connected = true; player.ready = true; }
  rr.setSettings(rr.hostId, { season: 'combined' });
  assert.ok(rr.startAuction(rr.hostId).ok);
  const inLot = new Set(rr.pool.map(p => p.id));
  const lost = unique.filter(nm => !inLot.has(pool.find(x => label(x) === nm).id));
  assert.deepStrictEqual(lost, [], `${teams} teams: stars missing from the lot: ${lost.join(', ')}`);
}
console.log('  ok - every mandatory star is in the auction lot for 2, 4, 6, 8 and 10 teams');

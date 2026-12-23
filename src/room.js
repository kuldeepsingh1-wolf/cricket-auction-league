'use strict';

const crypto = require('crypto');
const BASE_CONFIG = require('./config');
const { buildPool: legacyPool, ROLES } = require('./players');
const ipl = require('./iplData');
const T = require('./tournament');
const { Hub } = require('./matches');
const SC = require('../public/scorecard');

const fail = error => ({ ok: false, error });
const shuffle = arr => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

function cleanName(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const HEX = /^#[0-9a-fA-F]{6}$/;
function cleanProfile(raw = {}, prev = {}) {
  const owner = cleanName(raw.owner != null ? raw.owner : prev.owner || '').slice(0, 24);
  const primary = HEX.test(raw.primary) ? raw.primary : (prev.primary || '#19d46f');
  const secondary = HEX.test(raw.secondary) ? raw.secondary : (prev.secondary || '#f6c744');
  return { owner, primary, secondary };
}
const LOGO_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

function formatMoney(lakh) {
  if (lakh >= 100) {
    const cr = lakh / 100;
    return '₹' + (Number.isInteger(cr) ? cr : cr.toFixed(2).replace(/0$/, '')) + ' Cr';
  }
  return '₹' + lakh + ' L';
}

/**
 * One private game room. The server is authoritative: clients only ever send
 * intentions (bid on the current lot, start, ...) and the room validates them.
 *
 * Persistence hook: all game data lives in plain fields; see serialize().
 */
class Room {
  constructor(code, overrides = {}) {
    this.code = code;
    this.config = { ...BASE_CONFIG, ...overrides };
    this.createdAt = Date.now();
    this.lastActive = Date.now();
    this.players = [];
    this.hostId = null;
    this.phase = 'lobby'; // lobby | auction | auction_done | tournament | finished
    this.pool = [];
    this.queue = [];
    this.lot = null;
    this.lastResult = null;
    this.lotCounter = 0;
    this.feed = [];
    this.history = [];
    this.tournament = null;
    this.timer = null;
    this.hostTimer = null;
    this._seq = 0;
    this.settings = { budget: this.config.BUDGET, season: ipl.LATEST };
    this.poolStatic = [];
    this.poolVersion = 0;
    this.persist = null; // {saveMatch, saveAuction} injected by the server
    this.hub = new Hub(this);
    // Wired up by the socket layer
    this.notify = () => {};
    this.emit = () => {};
  }

  /* ------------------------------ helpers ------------------------------ */

  touch() { this.lastActive = Date.now(); }
  getPlayer(id) { return this.players.find(p => p.id === id); }
  getPoolPlayer(id) { return this.pool.find(p => p.id === id); }
  isHost(id) { return id === this.hostId; }

  log(type, text) {
    this.feed.push({ id: ++this._seq, t: Date.now(), type, text });
    if (this.feed.length > 200) this.feed.shift();
  }

  requireHost(pid) {
    return this.isHost(pid) ? null : fail('Only the host can do that.');
  }

  roleCounts(team) {
    const counts = {};
    ROLES.forEach(r => { counts[r] = 0; });
    team.squad.forEach(id => {
      const p = this.getPoolPlayer(id);
      if (p) counts[p.role]++;
    });
    return counts;
  }

  /* ------------------------------- lobby -------------------------------- */

  addPlayer(rawTeam, profile = {}) {
    if (this.phase !== 'lobby') return fail('The auction has already started.');
    if (this.players.length >= this.config.MAX_PLAYERS) return fail('This room is full.');
    const team = cleanName(rawTeam);
    if (team.length < 2 || team.length > 20) return fail('Team name must be 2-20 characters.');
    if (this.players.some(p => p.team.toLowerCase() === team.toLowerCase())) {
      return fail('That team name is already taken in this room.');
    }
    const player = {
      id: crypto.randomBytes(4).toString('hex'),
      token: crypto.randomBytes(16).toString('hex'),
      team,
      socketId: null,
      connected: false,
      ready: false,
      purse: this.settings.budget,
      squad: [],
      ...cleanProfile(profile),
      logo: null,
      logoV: 0
    };
    this.players.push(player);
    if (!this.hostId) { this.hostId = player.id; player.ready = true; }
    this.log('info', `${team} joined the room.`);
    this.touch();
    this.notify();
    return { ok: true, player };
  }

  removePlayer(pid, reason = 'left') {
    if (this.phase !== 'lobby') return fail('You cannot leave during a game - just close the tab and rejoin later.');
    const p = this.getPlayer(pid);
    if (!p) return fail('Player not found.');
    this.players = this.players.filter(x => x.id !== pid);
    this.log('info', `${p.team} ${reason}.`);
    if (this.hostId === pid) {
      const next = this.players.find(x => x.connected) || this.players[0];
      this.hostId = next ? next.id : null;
      if (next) { next.ready = true; this.log('info', `${next.team} is now the host.`); }
    }
    this.touch();
    this.notify();
    return { ok: true, removed: p };
  }

  kick(pid, targetId) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'lobby') return fail('You can only remove players in the lobby.');
    if (targetId === pid) return fail('You cannot remove yourself.');
    return this.removePlayer(targetId, 'was removed by the host');
  }

  setReady(pid, ready) {
    if (this.phase !== 'lobby') return fail('Not in the lobby.');
    const p = this.getPlayer(pid);
    if (!p) return fail('Player not found.');
    p.ready = this.isHost(pid) ? true : !!ready;
    this.touch();
    this.notify();
    return { ok: true };
  }

  setProfile(pid, profile = {}) {
    if (this.phase !== 'lobby') return fail('Franchise details can only be changed in the lobby.');
    const p = this.getPlayer(pid);
    if (!p) return fail('Player not found.');
    if (profile.team !== undefined) {
      const team = cleanName(profile.team);
      if (team.length < 2 || team.length > 20) return fail('Team name must be 2-20 characters.');
      if (this.players.some(x => x.id !== pid && x.team.toLowerCase() === team.toLowerCase())) return fail('That team name is already taken in this room.');
      p.team = team;
    }
    Object.assign(p, cleanProfile(profile, p));
    if (profile.logo === null || profile.logo === '') { p.logo = null; p.logoV++; }
    else if (profile.logo) {
      const m = LOGO_RE.exec(String(profile.logo));
      if (!m) return fail('Logo must be a PNG, JPEG or WebP image.');
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 120 * 1024) return fail('Logo is too large (max 120 KB).');
      p.logo = { mime: m[1], buf };
      p.logoV++;
    }
    this.touch();
    this.notify();
    return { ok: true };
  }

  setSettings(pid, { budget, season } = {}) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'lobby') return fail('Settings can only be changed in the lobby.');
    if (budget !== undefined) {
      const b = Math.round(Number(budget));
      if (!Number.isFinite(b) || b < 3000 || b > 30000 || b % 100) return fail('Budget must be between Rs 30 Cr and Rs 300 Cr.');
      this.settings.budget = b;
      this.players.forEach(p => { p.purse = b; });
    }
    if (season !== undefined) {
      if (String(season) !== ipl.LEGENDS && !ipl.seasons.includes(String(season))) return fail('Unknown season.');
      this.settings.season = String(season);
    }
    this.touch();
    this.notify();
    return { ok: true };
  }

  setConnection(pid, socketId, connected) {
    const p = this.getPlayer(pid);
    if (!p) return;
    if (connected) {
      p.socketId = socketId;
      p.connected = true;
      if (this.hostTimer && this.hostId === pid) { clearTimeout(this.hostTimer); this.hostTimer = null; }
    } else {
      if (p.socketId !== socketId) return; // an old socket closing after a newer one took over
      p.socketId = null;
      p.connected = false;
      if (this.hostId === pid) this.scheduleHostTransfer();
    }
    this.touch();
    this.notify();
  }

  scheduleHostTransfer() {
    clearTimeout(this.hostTimer);
    this.hostTimer = setTimeout(() => {
      this.hostTimer = null;
      const host = this.getPlayer(this.hostId);
      if (host && host.connected) return;
      const next = this.players.find(p => p.connected);
      if (!next) return;
      this.hostId = next.id;
      next.ready = true;
      this.log('info', `${next.team} is now the host (previous host was away).`);
      this.notify();
    }, this.config.HOST_GRACE_MS);
    if (this.hostTimer.unref) this.hostTimer.unref();
  }

  /* ------------------------------- auction ------------------------------ */

  startAuction(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'lobby') return fail('The auction has already started.');
    if (this.players.length < this.config.MIN_PLAYERS) {
      return fail(`You need at least ${this.config.MIN_PLAYERS} teams to start.`);
    }
    const notReady = this.players.filter(p => !p.ready).map(p => p.team);
    if (notReady.length) return fail(`Waiting for: ${notReady.join(', ')} to get ready.`);
    const offline = this.players.filter(p => !p.connected).map(p => p.team);
    if (offline.length) return fail(`These teams are offline: ${offline.join(', ')}.`);

    this.pool = this.config.PLAYER_SOURCE === 'legacy'
      ? legacyPool()
      : ipl.buildPool(this.settings.season).map(p => ({ ...p, status: 'available', price: 0, teamId: null }));
    if (this.config.POOL_SIZE > 0) this.pool = shuffle(this.pool).slice(0, this.config.POOL_SIZE);
    this.poolStatic = this.pool.map(p => this.staticPlayer(p));
    this.poolVersion++;
    this.queue = shuffle(this.pool.map(p => p.id));
    this.players.forEach(p => { p.purse = this.settings.budget; p.squad = []; });
    this.history = [];
    this.lot = null;
    this.lastResult = null;
    this.lotCounter = 0;
    this.phase = 'auction';
    this.log('info', `The auction has begun! ${this.pool.length} players (${this.settings.season === 'legends' ? 'IPL legends, peak-season' : 'IPL ' + this.settings.season} data), ${formatMoney(this.settings.budget)} purse each.`);
    this.emit({ type: 'auction_start' });
    this.touch();
    this.notify();
    return { ok: true };
  }

  nextLot(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'auction') return fail('The auction is not running.');
    if (this.lot) return fail('A player is already on the block.');
    if (!this.queue.length) return fail('No more players in the queue.');

    const id = this.queue.shift();
    const p = this.getPoolPlayer(id);
    const now = Date.now();
    this.lotCounter++;
    this.lot = {
      n: this.lotCounter,
      playerId: id,
      bid: 0,
      bidderId: null,
      nextBid: p.basePrice,
      version: 0,
      startedAt: now,
      window: this.config.FIRST_TIMER_MS,
      endsAt: now + this.config.FIRST_TIMER_MS
    };
    this.lastResult = null;
    this.armTimer();
    this.log('lot', `Lot #${this.lot.n}: ${p.name} (${p.role}, ${p.country}) - base ${formatMoney(p.basePrice)}`);
    this.emit({ type: 'lot', playerId: id });
    this.touch();
    this.notify();
    return { ok: true };
  }

  armTimer() {
    clearTimeout(this.timer);
    const lot = this.lot;
    if (!lot) return;
    const version = lot.version;
    const delay = Math.max(0, lot.endsAt - Date.now());
    this.timer = setTimeout(() => this.resolveLot(version), delay);
  }

  /** Reserve purse so a team can always still afford a minimum squad. */
  reserveFor(team) {
    const slotsAfterThis = Math.max(0, this.config.MIN_SQUAD - team.squad.length - 1);
    return slotsAfterThis * this.config.MIN_BASE;
  }

  placeBid(pid, amount) {
    if (this.phase !== 'auction' || !this.lot) return fail('There is no player on the block right now.');
    const team = this.getPlayer(pid);
    if (!team) return fail('You are not in this room.');
    const lot = this.lot;
    const now = Date.now();
    if (now >= lot.endsAt) return fail('Bidding has closed for this player.');
    if (!Number.isInteger(amount)) return fail('Invalid bid amount.');
    if (amount !== lot.nextBid) {
      return fail(`Too slow - the bid has moved. The next valid bid is ${formatMoney(lot.nextBid)}.`);
    }
    if (lot.bidderId === pid) return fail('You already hold the highest bid.');
    const p = this.getPoolPlayer(lot.playerId);
    if (p.status === 'sold' || team.squad.includes(p.id)) return fail('You already own this player.');
    if (team.squad.length >= this.config.MAX_SQUAD) {
      return fail(`Your squad is full (${this.config.MAX_SQUAD} players).`);
    }
    if (amount > team.purse) return fail(`Not enough purse. You have ${formatMoney(team.purse)} left.`);
    const reserve = this.reserveFor(team);
    if (amount + reserve > team.purse) {
      return fail(`You must keep ${formatMoney(reserve)} in reserve to fill your minimum squad of ${this.config.MIN_SQUAD}.`);
    }

    lot.bid = amount;
    lot.bidderId = pid;
    lot.nextBid = amount + this.config.INCREMENT;
    lot.version++;
    lot.window = this.config.BID_TIMER_MS;
    lot.endsAt = now + lot.window;
    this.armTimer();
    this.log('bid', `${team.team} bid ${formatMoney(amount)} for ${p.name}`);
    this.emit({ type: 'bid', playerId: p.id, bidderId: pid, amount });
    this.touch();
    this.notify();
    return { ok: true };
  }

  resolveLot(version) {
    const lot = this.lot;
    if (!lot || lot.version !== version) return; // stale timer
    clearTimeout(this.timer);
    this.timer = null;
    const p = this.getPoolPlayer(lot.playerId);
    const buyer = lot.bidderId && this.getPlayer(lot.bidderId);
    if (buyer && buyer.purse >= lot.bid && !buyer.squad.includes(p.id)) {
      buyer.purse -= lot.bid;
      buyer.squad.push(p.id);
      p.status = 'sold';
      p.price = lot.bid;
      p.teamId = buyer.id;
      this.history.push({ n: lot.n, playerId: p.id, result: 'sold', price: lot.bid, teamId: buyer.id, at: Date.now() });
      this.lastResult = { n: lot.n, playerId: p.id, result: 'sold', price: lot.bid, teamId: buyer.id };
      this.log('sold', `SOLD! ${p.name} goes to ${buyer.team} for ${formatMoney(lot.bid)}`);
      this.emit({ type: 'sold', playerId: p.id, teamId: buyer.id, price: lot.bid });
    } else {
      p.status = 'unsold';
      this.history.push({ n: lot.n, playerId: p.id, result: 'unsold', price: 0, teamId: null, at: Date.now() });
      this.lastResult = { n: lot.n, playerId: p.id, result: 'unsold', price: 0, teamId: null };
      this.log('unsold', `${p.name} went UNSOLD.`);
      this.emit({ type: 'unsold', playerId: p.id });
    }
    this.lot = null;

    const unsold = this.pool.filter(x => x.status === 'unsold').length;
    if (!this.queue.length && !unsold) this.completeAuction();
    this.touch();
    this.notify();
  }

  completeAuction() {
    clearTimeout(this.timer);
    this.phase = 'auction_done';
    if (this.persist && this.persist.saveAuction) {
      try {
        this.persist.saveAuction({
          room: this.code, season: this.settings.season, budget: this.settings.budget,
          franchises: this.players.map(p => ({ team: p.team, owner: p.owner, primary: p.primary, secondary: p.secondary })),
          sales: this.pool.filter(p => p.status !== 'available').map(p => ({
            cricsheetId: p.cricsheetId || String(p.id), name: p.name, franchise: p.teamId ? this.getPlayer(p.teamId).team : null,
            owner: p.teamId ? this.getPlayer(p.teamId).owner : null, price: p.price, result: p.status
          }))
        });
      } catch (e) { console.error('saveAuction failed', e); }
    }
    this.log('info', 'The auction is complete! Check out the squads.');
    this.emit({ type: 'auction_done' });
  }

  reauction(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'auction' || this.lot) return fail('Wait until the current player is resolved.');
    if (this.queue.length) return fail('There are still players left in the queue.');
    const unsold = this.pool.filter(p => p.status === 'unsold');
    if (!unsold.length) return fail('There are no unsold players.');
    unsold.forEach(p => { p.status = 'available'; });
    this.queue = shuffle(unsold.map(p => p.id));
    this.lastResult = null;
    this.log('info', `Re-auctioning ${unsold.length} unsold player${unsold.length === 1 ? '' : 's'}.`);
    this.touch();
    this.notify();
    return { ok: true };
  }

  finishAuction(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'auction') return fail('The auction is not running.');
    if (this.lot) return fail('Wait until the current player is resolved.');
    this.completeAuction();
    this.touch();
    this.notify();
    return { ok: true };
  }

  /* ------------------------------ tournament ---------------------------- */

  squadOf(team) {
    return team.squad.map(id => this.getPoolPlayer(id)).filter(Boolean);
  }

  startTournament(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'auction_done') return fail('Finish the auction first.');
    this.tournament = T.createTournament(this.players.map(p => p.id));
    this.phase = 'tournament';
    this.log('info', `The tournament begins! ${this.tournament.fixtures.length} matches in a round-robin.`);
    this.emit({ type: 'tournament_start' });
    this.touch();
    this.notify();
    return { ok: true };
  }

  playOne() {
    const t = this.tournament;
    const f = t.fixtures.find(x => !x.result);
    if (!f) return null;
    const a = this.getPlayer(f.home), b = this.getPlayer(f.away);
    const res = this.hub.playMatch({ kind: 'league', homeId: a.id, awayId: b.id });
    const rec = res.record;
    const inns = res.sim.result.innings.map(i => ({
      teamId: i.team, runs: i.runs, wkts: i.wkts, balls: i.balls, nrrBalls: i.wkts >= 10 ? 120 : i.balls
    }));
    const reg = res.scorecard.filter(i => !i.superOver);
    const best = reg.flatMap(inn => inn.batters.map(x => ({ ...x, team: inn.battingTeam }))).sort((x, y) => y.runs - x.runs)[0];
    const bowl = reg.flatMap(inn => inn.bowlers.map(x => ({ ...x, team: inn.bowlingTeam }))).sort((x, y) => y.wkts - x.wkts || x.runs - y.runs)[0];
    f.matchId = rec.id;
    f.result = {
      innings: inns, winner: res.sim.result.winner, loser: res.sim.result.loser, summary: res.sim.result.summary, superOver: res.sim.result.superOver,
      topScorer: best && { name: best.name, runs: best.runs, teamId: best.team },
      topBowler: bowl && { name: bowl.name, wkts: bowl.wkts, runs: bowl.runs, teamId: bowl.team },
      potm: rec.potm && { name: rec.potm.name, teamId: rec.potm.team }
    };
    const [i1, i2] = inns;
    this.log('match', `${a.team} ${i1.runs}/${i1.wkts} vs ${b.team} ${i2.runs}/${i2.wkts} - ${f.result.summary}`);
    this.emit({ type: 'match', fixtureId: f.id, winner: f.result.winner });
    if (t.fixtures.every(x => x.result)) this.finishTournament();
    return f;
  }

  finishTournament() {
    const t = this.tournament;
    const table = T.computeStandings(t.fixtures, this.players.map(p => p.id));
    t.champion = table[0].teamId;
    t.status = 'complete';
    this.phase = 'finished';
    const champ = this.getPlayer(t.champion);
    this.log('info', `${champ.team} are the CHAMPIONS!`);
    this.emit({ type: 'champion', teamId: t.champion });
  }

  playNext(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'tournament') return fail('The tournament is not running.');
    if (!this.playOne()) return fail('All matches have been played.');
    this.touch();
    this.notify();
    return { ok: true };
  }

  playAll(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'tournament') return fail('The tournament is not running.');
    while (this.phase === 'tournament' && this.playOne()) { /* keep going */ }
    this.touch();
    this.notify();
    return { ok: true };
  }

  rematch(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'finished' && this.phase !== 'auction_done') return fail('Finish the current game first.');
    clearTimeout(this.timer);
    this.phase = 'lobby';
    this.pool = [];
    this.queue = [];
    this.lot = null;
    this.lastResult = null;
    this.history = [];
    this.tournament = null;
    this.players.forEach(p => { p.purse = this.settings.budget; p.squad = []; p.ready = this.isHost(p.id); });
    this.hub.destroy();
    this.hub.items = [];
    this.log('info', 'New game! Back in the lobby.');
    this.touch();
    this.notify();
    return { ok: true };
  }

  /* -------------------------------- state ------------------------------- */

  /** Heavy per-player data (stats, categories) is served once over HTTP, not on every state push. */
  staticPlayer(p) {
    return {
      id: p.id, name: p.name, country: p.country, countryCode: p.countryCode, role: p.role, categories: p.categories || [p.role],
      basePrice: p.basePrice, priceSource: p.priceSource || null, bowlingStyle: p.bowlingStyle || null, stats: p.stats || null,
      firstSeason: p.firstSeason || null, statSeason: p.statSeason || null, teams: p.teams || null
    };
  }

  publicTeam(p) {
    return {
      id: p.id,
      team: p.team,
      connected: p.connected,
      ready: p.ready,
      purse: p.purse,
      spent: this.settings.budget - p.purse,
      owner: p.owner, primary: p.primary, secondary: p.secondary, logoV: p.logo ? p.logoV : 0,
      squad: p.squad,
      roles: this.roleCounts(p)
    };
  }

  /** Everything a client may see. Tokens, socket ids and timers never leave the server. */
  stateFor(pid) {
    const c = this.config;
    const t = this.tournament;
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      you: pid,
      serverNow: Date.now(),
      rules: {
        minPlayers: c.MIN_PLAYERS, maxPlayers: c.MAX_PLAYERS, budget: this.settings.budget, increment: c.INCREMENT,
        maxSquad: c.MAX_SQUAD, minSquad: c.MIN_SQUAD, firstTimer: c.FIRST_TIMER_MS, bidTimer: c.BID_TIMER_MS
      },
      teams: this.players.map(p => this.publicTeam(p)),
      settings: { ...this.settings, seasons: ipl.seasons, source: c.PLAYER_SOURCE },
      poolVersion: this.poolVersion,
      pool: this.pool.map(p => [p.id, p.status, p.price, p.teamId]),
      matches: this.hub.state(),
      lot: this.lot && {
        n: this.lot.n, playerId: this.lot.playerId, bid: this.lot.bid, bidderId: this.lot.bidderId,
        nextBid: this.lot.nextBid, endsAt: this.lot.endsAt, window: this.lot.window
      },
      lastResult: this.lastResult,
      queueLeft: this.queue.length,
      unsoldCount: this.pool.filter(p => p.status === 'unsold').length,
      feed: this.feed.slice(-80),
      history: this.history,
      tournament: t && {
        status: t.status,
        champion: t.champion,
        fixtures: t.fixtures,
        standings: T.computeStandings(t.fixtures, this.players.map(p => p.id))
      }
    };
  }

  /** Plain snapshot, the starting point for a future database-backed store. */
  serialize() {
    return JSON.parse(JSON.stringify({
      code: this.code, phase: this.phase, hostId: this.hostId, players: this.players,
      pool: this.pool, queue: this.queue, history: this.history, tournament: this.tournament,
      feed: this.feed, createdAt: this.createdAt
    }));
  }

  destroy() {
    this.hub.destroy();
    clearTimeout(this.timer);
    clearTimeout(this.hostTimer);
  }
}

module.exports = { Room, cleanName, formatMoney };

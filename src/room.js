'use strict';

const crypto = require('crypto');
const BASE_CONFIG = require('./config');
const { buildPool: legacyPool, ROLES } = require('./players');
const ipl = require('./iplData');
const T = require('./tournament');
const lots = require('./lots');
const { photoFor } = require('./photos');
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
      if (String(season) !== ipl.LEGENDS && String(season) !== ipl.COMBINED && !ipl.seasons.includes(String(season))) return fail('Unknown season.');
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
      if (this.phase === 'auction') this.recheckSkips(); // an offline team no longer blocks a unanimous skip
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
    // Lot size follows the number of teams (4 teams ~70 players, 5 ~78, 8 ~100) and is chosen so every
    // category is represented and the elite players are never dropped. POOL_SIZE (tests) overrides it.
    const cats = lots.categorize(this.pool);
    const size = this.config.POOL_SIZE > 0 ? this.config.POOL_SIZE
      : lots.lotSizeFor(this.players.length, { minSquad: this.config.MIN_SQUAD, poolSize: this.pool.length, stars: this.pool.filter(p => p.star).length });
    const full = this.pool.length;
    this.pool = this.config.POOL_SIZE > 0 ? shuffle(this.pool).slice(0, size) : lots.selectLot(this.pool, size, undefined, cats);
    this.lotCategory = Object.fromEntries(this.pool.map(p => [p.id, cats[p.id]]));
    this.poolStatic = this.pool.map(p => this.staticPlayer(p));
    this.poolVersion++;
    // Marquee set: the ~10% best players (by real impact) go under the hammer first, then categories rotate.
    const nMarq = this.pool.some(p => p.impact) ? Math.min(10, Math.floor(this.pool.length / 10)) : 0;
    const plan = lots.buildQueue(this.pool, nMarq, undefined, cats);
    this.marquee = plan.marquee;
    this.queue = plan.order;
    this.fast = false; clearTimeout(this.fastTimer); this.recalls = 0;
    this.players.forEach(p => { p.purse = this.settings.budget; p.squad = []; p.watch = {}; });
    this.history = [];
    this.lot = null;
    this.lastResult = null;
    this.lotCounter = 0;
    this.phase = 'auction';
    this.log('info', `The auction has begun! ${this.pool.length} of ${full} players (${this.settings.season === 'legends' ? 'IPL legends, peak-season' : 'IPL ' + this.settings.season} data), ${formatMoney(this.settings.budget)} purse each.`);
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
    if (this.fast) return fail('The accelerated round brings up players automatically.');
    if (!this.queue.length) return fail('No more players in the queue.');
    this.startLot();
    return { ok: true };
  }

  firstWindow() { return this.fast ? this.config.FAST_FIRST_MS || 6000 : this.config.FIRST_TIMER_MS; }
  bidWindow() { return this.fast ? this.config.FAST_BID_MS || 4000 : this.config.BID_TIMER_MS; }

  startLot() {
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
      window: this.firstWindow(),
      endsAt: now + this.firstWindow(),
      bids: 0, bidderIds: [], autos: {}, marquee: this.marquee.has(id),
      stars: this.starCounts()[id] || 0
    };
    this.lastResult = null;
    // watchlist entries with a max bid become auto-bids for this lot
    const watchers = [];
    this.players.forEach(t => {
      if (t.watch && t.watch[id] !== undefined) watchers.push(t.id);
      if (t.watch && t.watch[id] > 0) this.lot.autos[t.id] = t.watch[id];
    });
    this.armTimer();
    this.log('lot', `${this.lot.marquee ? '⭐ MARQUEE: ' : this.lot.stars ? '★ STAR PLAYER: ' : ''}Lot #${this.lot.n}: ${p.name} (${p.role}, ${p.country}) - base ${formatMoney(p.basePrice)}`);
    this.emit({ type: 'lot', playerId: id, marquee: this.lot.marquee, watchers });
    this.runAutos();
    this.touch();
    this.notify();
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

    this.applyBid(team, amount, false);
    this.runAutos();
    this.touch();
    this.notify();
    return { ok: true };
  }

  applyBid(team, amount, auto) {
    const lot = this.lot, p = this.getPoolPlayer(lot.playerId);
    lot.bid = amount;
    lot.bidderId = team.id;
    lot.nextBid = amount + this.config.INCREMENT;
    lot.version++;
    lot.bids++;
    if (!lot.bidderIds.includes(team.id)) lot.bidderIds.push(team.id);
    lot.window = this.bidWindow();
    lot.endsAt = Date.now() + lot.window;
    this.armTimer();
    this.log('bid', `${team.team} ${auto ? 'auto-bid' : 'bid'} ${formatMoney(amount)} for ${p.name}`);
    this.emit({ type: 'bid', playerId: p.id, bidderId: team.id, amount, auto: !!auto, bids: lot.bids });
  }

  /** Why this team cannot bid `amount` right now (null when it can). */
  bidBlock(team, amount) {
    const lot = this.lot;
    if (team.squad.includes(lot.playerId)) return 'owned';
    if (team.squad.length >= this.config.MAX_SQUAD) return 'squad full';
    if (amount > team.purse) return 'purse';
    if (amount + this.reserveFor(team) > team.purse) return 'reserve';
    return null;
  }

  /** Proxy bidding: auto-bidders answer until nobody can (or wants to) go higher. */
  runAutos() {
    const lot = this.lot;
    if (!lot) return;
    for (let i = 0; i < 400; i++) {
      if (Date.now() >= lot.endsAt) return;
      let best = null;
      for (const [id, max] of Object.entries(lot.autos)) {
        if (String(id) === String(lot.bidderId) || max < lot.nextBid) continue;
        const team = this.getPlayer(id);
        if (!team || this.bidBlock(team, lot.nextBid)) continue;
        if (!best || max > best.max) best = { team, max };
      }
      if (!best) return;
      this.applyBid(best.team, lot.nextBid, true);
    }
  }

  /** Set (max > 0) or clear (max = 0) my auto-bid ceiling for the player on the block. */
  setAuto(pid, max) {
    const team = this.getPlayer(pid);
    if (!team) return fail('You are not in this room.');
    if (this.phase !== 'auction' || !this.lot) return fail('There is no player on the block.');
    if (!Number.isInteger(max) || max < 0 || max > team.purse) return fail('Pick a ceiling within your purse.');
    if (Date.now() >= this.lot.endsAt) return fail('Bidding has closed for this player.');
    if (max === 0) delete this.lot.autos[pid]; else this.lot.autos[pid] = max;
    if (max > 0) this.log('info', `${team.team} is bidding on autopilot.`);
    this.runAutos();
    this.touch();
    this.notify();
    return { ok: true };
  }

  /** Watchlist: max = null removes, 0 just stars the player, > 0 also auto-bids up to max when he comes up. */
  setWatch(pid, playerId, max) {
    const team = this.getPlayer(pid);
    if (!team) return fail('You are not in this room.');
    if (this.phase !== 'auction') return fail('The auction is not running.');
    const p = this.getPoolPlayer(playerId);
    if (!p) return fail('Unknown player.');
    team.watch = team.watch || {};
    if (max === null || max === undefined) { delete team.watch[playerId]; }
    else {
      if (p.status === 'sold') return fail('That player is already sold.');
      if (!Number.isInteger(max) || max < 0 || max > team.purse) return fail('Pick a ceiling within your purse.');
      if (Object.keys(team.watch).length >= 30 && team.watch[playerId] === undefined) return fail('Watchlist is full (30).');
      team.watch[playerId] = max;
      // starring and voting to skip the same player contradict each other: the star wins
      if (p.skipVotes && p.skipVotes.includes(pid)) p.skipVotes = p.skipVotes.filter(x => x !== pid);
    }
    this.prioritiseStars();
    this.touch();
    this.notify();
    return { ok: true };
  }

  /* ------------------------- star players & skip voting ----------------------- */

  /** How many teams have starred each player (private per team; only the count is shared). */
  starCounts() {
    const counts = {};
    this.players.forEach(t => Object.keys(t.watch || {}).forEach(id => { counts[id] = (counts[id] || 0) + 1; }));
    return counts;
  }

  /**
   * Star round: players any team has starred are pulled to the front of the queue (most-starred first,
   * otherwise keeping their existing order) so a favourite can never be buried or forgotten.
   */
  prioritiseStars() {
    if (this.phase !== 'auction' || this.settings.starFirst === false || !this.queue.length) return;
    const counts = this.starCounts();
    const idx = new Map(this.queue.map((id, i) => [id, i]));
    const starred = this.queue.filter(id => counts[id]);
    if (!starred.length) return;
    starred.sort((a, b) => counts[b] - counts[a] || idx.get(a) - idx.get(b));
    const rest = this.queue.filter(id => !counts[id]);
    this.queue = [...starred, ...rest];
  }

  /** Teams whose agreement a skip needs: everyone currently seated and connected. */
  skipVoters() { return this.players.filter(t => t.connected); }

  /** Vote (on = true) or withdraw (on = false) a vote to skip a player who has not come up yet. */
  voteSkip(pid, playerId, on = true) {
    const team = this.getPlayer(pid);
    if (!team) return fail('You are not in this room.');
    if (this.phase !== 'auction') return fail('The auction is not running.');
    const p = this.getPoolPlayer(playerId);
    if (!p) return fail('Unknown player.');
    if (p.status !== 'available' || (this.lot && this.lot.playerId === p.id)) return fail('Only players still waiting in the queue can be skipped.');
    p.skipVotes = p.skipVotes || [];
    if (on) {
      if (p.skipVotes.includes(pid)) return fail('You already voted to skip this player.');
      if (team.watch && team.watch[p.id] !== undefined) return fail('You starred this player - remove the star before voting to skip.');
      p.skipVotes.push(pid);
    } else {
      if (!p.skipVotes.includes(pid)) return fail('You have not voted to skip this player.');
      p.skipVotes = p.skipVotes.filter(x => x !== pid);
    }
    this.checkSkip(p);
    this.touch();
    this.notify();
    return { ok: true };
  }

  /** Skip the player once every connected team has voted for it (also re-checked when teams leave). */
  checkSkip(p) {
    if (p.status !== 'available' || !p.skipVotes || !p.skipVotes.length) return false;
    const voters = this.skipVoters();
    const ids = new Set(this.players.map(t => t.id));
    p.skipVotes = p.skipVotes.filter(id => ids.has(id));
    if (!voters.length || !voters.every(t => p.skipVotes.includes(t.id))) return false;
    p.status = 'skipped';
    p.skipVotes = [];
    this.queue = this.queue.filter(id => id !== p.id);
    this.log('info', `⏭ ${p.name} was SKIPPED - every team agreed.`);
    this.emit({ type: 'skipped', playerId: p.id });
    return true;
  }
  recheckSkips() { this.pool.forEach(p => this.checkSkip(p)); }

  /** Host: put a skipped player back at the front of the queue. */
  restoreSkipped(pid, playerId) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'auction') return fail('The auction is not running.');
    const p = this.getPoolPlayer(playerId);
    if (!p || p.status !== 'skipped') return fail('That player is not in the skipped list.');
    p.status = 'available';
    p.skipVotes = [];
    this.queue.unshift(p.id);
    this.log('info', `↩ ${p.name} is back in the auction.`);
    this.emit({ type: 'restored', playerId: p.id });
    this.touch();
    this.notify();
    return { ok: true };
  }

  /** Host event: rapid-fire round for everything left in the queue. */
  startFast(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'auction') return fail('The auction is not running.');
    if (this.lot) return fail('Wait until the current player is resolved.');
    if (this.fast) return fail('The accelerated round is already running.');
    if (!this.queue.length) return fail('No players left in the queue for an accelerated round.');
    this.fast = true;
    this.log('info', `⚡ ACCELERATED ROUND! ${this.queue.length} players, short timers, no waiting.`);
    this.emit({ type: 'fast_start' });
    this.startLot();
    return { ok: true };
  }

  stopFast(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (!this.fast) return fail('No accelerated round is running.');
    this.endFast('The host ended the accelerated round.');
    this.touch(); this.notify();
    return { ok: true };
  }

  endFast(msg) {
    this.fast = false;
    clearTimeout(this.fastTimer);
    this.log('info', msg);
    this.emit({ type: 'fast_end' });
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
      this.players.forEach(t => { if (t.watch) delete t.watch[p.id]; });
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
    else if (this.fast) {
      if (this.queue.length) {
        clearTimeout(this.fastTimer);
        this.fastTimer = setTimeout(() => { if (this.fast && !this.lot && this.phase === 'auction' && this.queue.length) { this.startLot(); } }, this.config.FAST_GAP_MS || 2500);
      } else this.endFast('Accelerated round complete.');
    }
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
          sales: this.pool.filter(p => p.status === 'sold' || p.status === 'unsold').map(p => ({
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
    unsold.forEach(p => {
      p.status = 'available';
      p.basePrice = Math.max(this.config.MIN_BASE, Math.round(p.basePrice * 0.8 / this.config.INCREMENT) * this.config.INCREMENT);
    });
    this.recalls = (this.recalls || 0) + 1;
    this.poolStatic = this.pool.map(x => this.staticPlayer(x));
    this.poolVersion++;
    this.queue = shuffle(unsold.map(p => p.id));
    this.prioritiseStars();
    this.lastResult = null;
    this.log('info', `Unsold recall #${this.recalls}: ${unsold.length} player${unsold.length === 1 ? '' : 's'} back on the block with base prices cut by 20%.`);
    this.emit({ type: 'recall', n: this.recalls });
    this.touch();
    this.notify();
    return { ok: true };
  }

  finishAuction(pid) {
    const err = this.requireHost(pid);
    if (err) return err;
    if (this.phase !== 'auction') return fail('The auction is not running.');
    if (this.lot) return fail('Wait until the current player is resolved.');
    this.fast = false; clearTimeout(this.fastTimer);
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
    // every tournament has its own id, so its matches, stats, awards and history are never mixed with another one
    this.tournament.id = crypto.randomBytes(5).toString('hex');
    this.tournament.startedAt = Date.now();
    this.phase = 'tournament';
    this.persistTournament();
    this.log('info', `The tournament begins! ${this.tournament.fixtures.length} league matches, then playoffs for the top teams.`);
    this.emit({ type: 'tournament_start' });
    this.touch();
    this.notify();
    return { ok: true };
  }

  /** Save (or refresh) this tournament's permanent record: teams, standings, fixtures, awards. Never overwrites another tournament. */
  persistTournament() {
    const t = this.tournament;
    if (!t || !this.persist || !this.persist.saveTournament) return;
    try {
      const nm = id => (this.getPlayer(id) || {}).team || '?';
      const standings = T.computeStandings(t.fixtures, this.players.map(p => p.id)).map(r => ({ ...r, team: nm(r.teamId) }));
      const all = [...t.fixtures, ...((t.playoffs && t.playoffs.matches) || [])];
      const fixtures = all.map(f => ({ id: f.id, label: f.label || null, home: nm(f.home), away: nm(f.away), homeId: f.home, awayId: f.away, matchId: f.matchId || null,
        summary: f.result ? f.result.summary : null, winner: f.result ? nm(f.result.winner) : null, innings: f.result ? f.result.innings : null }));
      const final = t.playoffs && t.playoffs.matches.find(m => m.id === 'fn' && m.result);
      const done = t.status === 'complete';
      const runnerUp = done ? (final ? nm(final.result.loser) : (standings[1] || {}).team || null) : null;
      this.persist.saveTournament({
        id: t.id, room: this.code, name: t.name || (this.settings.season === ipl.COMBINED ? 'IPL 2024-26 combined' : this.settings.season === ipl.LEGENDS ? 'IPL Legends' : 'IPL ' + this.settings.season) + ' League · room ' + this.code,
        season: this.settings.season, status: done ? 'complete' : 'running', startedAt: t.startedAt, endedAt: done ? (t.endedAt || Date.now()) : null,
        championId: t.champion || null, championName: t.champion ? nm(t.champion) : null, runnerUp,
        finalSummary: final ? final.result.summary : null,
        teams: this.players.map(p => ({ id: p.id, team: p.team, owner: p.owner || null, primary: p.primary, secondary: p.secondary, squad: this.squadOf(p).map(x => x.name) })),
        standings, fixtures, awards: done && this.persist.awards ? this.persist.awards(t.id) : null
      });
    } catch (e) { console.error('persistTournament failed', e); }
  }

  /** Simulate one fixture or playoff match with the ball-by-ball engine and store its summary on `f`. */
  playFixture(f, kind) {
    const a = this.getPlayer(f.home), b = this.getPlayer(f.away);
    const res = this.hub.playMatch({ kind, homeId: a.id, awayId: b.id });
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
    const ia = inns.find(i => i.teamId === a.id), ib = inns.find(i => i.teamId === b.id);
    this.log('match', `${f.label ? f.label + ': ' : ''}${a.team} ${ia.runs}/${ia.wkts} vs ${b.team} ${ib.runs}/${ib.wkts} - ${f.result.summary}`);
    this.emit({ type: 'match', fixtureId: f.id, winner: f.result.winner });
    this.persistTournament();
    return f;
  }

  playOne() {
    const t = this.tournament;
    const f = t.fixtures.find(x => !x.result);
    if (f) {
      this.playFixture(f, 'league');
      if (t.fixtures.every(x => x.result)) this.startPlayoffs();
      return f;
    }
    if (t.playoffs) {
      const m = T.nextPlayoff(t.playoffs);
      if (!m) return null;
      this.playFixture(m, 'playoff');
      T.resolvePlayoffs(t.playoffs);
      if (m.id === 'fn') this.finishTournament(m.result.winner);
      else {
        const nx = T.nextPlayoff(t.playoffs);
        if (nx) this.log('info', `Next: ${nx.label} - ${this.getPlayer(nx.home).team} vs ${this.getPlayer(nx.away).team}`);
      }
      return m;
    }
    return null;
  }

  startPlayoffs() {
    const t = this.tournament;
    const table = T.computeStandings(t.fixtures, this.players.map(p => p.id));
    t.playoffs = T.createPlayoffs(table.map(r => r.teamId));
    if (!t.playoffs) return this.finishTournament(table[0].teamId);
    t.status = 'playoffs';
    this.log('info', `🏁 League stage over! Playoffs: ${t.playoffs.seeds.map(id => this.getPlayer(id).team).join(', ')}.`);
    this.emit({ type: 'playoffs_start' });
  }

  finishTournament(championId) {
    const t = this.tournament;
    t.champion = championId;
    t.status = 'complete';
    t.endedAt = Date.now();
    this.phase = 'finished';
    const champ = this.getPlayer(t.champion);
    this.log('info', `${champ.team} are the CHAMPIONS!`);
    this.emit({ type: 'champion', teamId: t.champion });
    this.persistTournament();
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
    clearTimeout(this.fastTimer);
    this.fast = false;
    this.players.forEach(p => { p.watch = {}; });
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
      id: p.id, name: p.name, fullName: p.fullName || null, squadOnly: !!p.squadOnly, country: p.country, countryCode: p.countryCode, role: p.role, categories: p.categories || [p.role],
      basePrice: p.basePrice, priceSource: p.priceSource || null, bowlingStyle: p.bowlingStyle || null, stats: p.stats || null,
      firstSeason: p.firstSeason || null, statSeason: p.statSeason || null, teams: p.teams || null,
      photo: photoFor(p.name),
      seasonsPlayed: p.seasonsPlayed || null, teamHistory: p.teamHistory || null, statsBySeason: p.statsBySeason || null,
      battingStyle: p.battingStyle || null, playerStatus: p.status || null, custom: !!p.custom,
      lotCategory: (this.lotCategory && this.lotCategory[p.id]) || null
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
    const starCounts = this.starCounts();
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      you: pid,
      serverNow: Date.now(),
      rules: {
        minPlayers: c.MIN_PLAYERS, maxPlayers: c.MAX_PLAYERS, budget: this.settings.budget, increment: c.INCREMENT,
        maxSquad: c.MAX_SQUAD, minSquad: c.MIN_SQUAD, minBase: c.MIN_BASE, firstTimer: c.FIRST_TIMER_MS, bidTimer: c.BID_TIMER_MS
      },
      teams: this.players.map(p => this.publicTeam(p)),
      settings: { ...this.settings, seasons: ipl.seasons, source: c.PLAYER_SOURCE },
      poolVersion: this.poolVersion,
      pool: this.pool.map(p => [p.id, p.status, p.price, p.teamId, (p.skipVotes || []).length, starCounts[p.id] || 0]),
      skip: { need: this.skipVoters().length, mine: this.pool.filter(p => (p.skipVotes || []).includes(pid)).map(p => p.id) },
      starQueue: this.queue.filter(id => starCounts[id]).slice(0, 12),
      starsLeft: this.queue.filter(id => starCounts[id]).length,
      skippedCount: this.pool.filter(p => p.status === 'skipped').length,
      matches: this.hub.state(),
      lot: this.lot && {
        n: this.lot.n, playerId: this.lot.playerId, bid: this.lot.bid, bidderId: this.lot.bidderId,
        nextBid: this.lot.nextBid, endsAt: this.lot.endsAt, window: this.lot.window,
        bids: this.lot.bids, bidders: this.lot.bidderIds.length, marquee: this.lot.marquee, stars: this.lot.stars || 0,
        myAuto: this.lot.autos[pid] || 0, autoCount: Object.keys(this.lot.autos).length
      },
      fast: !!this.fast, recalls: this.recalls || 0,
      watch: (this.getPlayer(pid) || {}).watch || {},
      recordPrice: this.pool.reduce((m, p) => p.status === 'sold' && p.price > m.price ? { price: p.price, playerId: p.id, teamId: p.teamId } : m, { price: 0 }),
      lastResult: this.lastResult,
      queueLeft: this.queue.length,
      unsoldCount: this.pool.filter(p => p.status === 'unsold').length,
      feed: this.feed.slice(-80),
      history: this.history,
      tournament: t && {
        id: t.id, played: t.fixtures.filter(x => x.result).length + ((t.playoffs && t.playoffs.matches.filter(m => m.result).length) || 0),
        status: t.status,
        champion: t.champion,
        fixtures: t.fixtures,
        playoffs: t.playoffs || null,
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
    clearTimeout(this.fastTimer);
    clearTimeout(this.hostTimer);
  }
}

module.exports = { Room, cleanName, formatMoney };

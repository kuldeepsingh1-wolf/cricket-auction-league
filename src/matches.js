'use strict';
/**
 * Match hub for one room: friendly-match invitations + the shared "simulate and save" pipeline
 * (also used for tournament fixtures). The server owns toss, seed, simulation and results;
 * clients only send choices (accept, XI, strategy, bat/bowl).
 */
const crypto = require('crypto');
const E = require('./engine/match');
const Commentary = require('./engine/commentary');
const SC = require('../public/scorecard');
const ipl = require('./iplData');

const fail = error => ({ ok: false, error });
const ALLOWED_PHASES = ['auction_done', 'tournament', 'finished'];
const TOSS_TIMEOUT_MS = 30000;

function randomSeed() { return crypto.randomInt(1, 2 ** 31); }
const shortName = n => n.split(/\s+/).map(w => w[0]).join('').slice(0, 4).toUpperCase();

class Hub {
  constructor(room) {
    this.room = room;
    this.items = [];
    this.seq = 0;
    this.timers = new Map();
  }

  /* --------------------------- shared pipeline --------------------------- */
  squadOf(teamId) {
    const t = this.room.getPlayer(teamId);
    return t ? t.squad.map(id => this.room.getPoolPlayer(id)).filter(Boolean) : [];
  }

  validateXI(teamId, ids) {
    const squad = this.squadOf(teamId);
    if (!Array.isArray(ids)) return fail('Pick your playing XI.');
    const uniq = [...new Set(ids.map(Number))];
    if (uniq.length !== ids.length) return fail('A player appears twice in your XI.');
    const need = Math.min(11, squad.length);
    if (uniq.length !== need) return fail(`Your XI needs ${need} players${squad.length < 11 ? ' (that is your whole squad)' : ''}.`);
    if (uniq.some(id => !squad.some(p => p.id === id))) return fail('Your XI contains a player you do not own.');
    const picked = uniq.map(id => squad.find(p => p.id === id));
    if (picked.filter(E.canBowl).length < 4 && squad.some(E.canBowl) && picked.length >= 8) {
      return fail('Pick at least 4 players who can bowl.');
    }
    return { ok: true, xi: picked };
  }

  suggestedXI(teamId) { return E.autoXI(this.squadOf(teamId)).filter(p => !p.standIn).map(p => p.id); }

  /** Run the simulation, build the scorecard from the event log, store permanently. */
  playMatch({ kind, homeId, awayId, xiHome, xiAway, conditions, toss, strategy, seed }) {
    const room = this.room;
    const home = room.getPlayer(homeId), away = room.getPlayer(awayId);
    const mk = (t, xi) => ({ id: t.id, name: t.team, xi: E.autoXI(xi && xi.length ? xi : this.squadOf(t.id)).slice(0, 11) });
    const H = mk(home, xiHome), A = mk(away, xiAway);
    seed = seed || randomSeed();
    if (!conditions || !conditions.venue) {
      const r = E.mulberry32(seed ^ 0x9e3779b9);
      const v = ipl.venues[Math.floor(r() * Math.min(ipl.venues.length, 12))];
      const pitches = Object.keys(E.PITCHES), weathers = Object.keys(E.WEATHERS);
      conditions = { venue: v.name, pitch: pitches[Math.floor(r() * pitches.length)], weather: weathers[Math.floor(r() * weathers.length)], ...(conditions || {}) };
    }
    const sim = E.simulateMatch({ home: H, away: A, conditions, toss, strategy, seed });
    const bat = {}; // batting order per team for the card
    const meta = { teams: {} };
    [[H, home], [A, away]].forEach(([t, pl]) => {
      meta.teams[t.id] = { name: t.name, short: shortName(t.name), players: E.battingOrder(t.xi).map(p => ({ id: p.id, name: p.name })), primary: pl.primary, secondary: pl.secondary };
    });
    void bat;
    const scorecard = SC.decorate(SC.build(sim.events, meta), meta);
    const potm = SC.playerOfMatch(scorecard, sim.result.winner);
    const commentary = Commentary.generate(sim.events, meta);
    const id = crypto.randomBytes(6).toString('hex');
    const record = {
      id, room: room.code, kind, season: room.settings.season, homeId, awayId, homeName: home.team, awayName: away.team,
      winnerId: sim.result.winner, summary: sim.result.summary, potm, seed: sim.seed, conditions: sim.conditions,
      meta, events: sim.events, commentary, scorecard, playedAt: Date.now(),
      tournamentId: kind !== 'friendly' && room.tournament ? room.tournament.id : null
    };
    if (room.persist) {
      try { room.persist.saveMatch(record); } catch (e) { console.error('saveMatch failed', e); }
    }
    return { record, sim, scorecard, potm };
  }

  /* ------------------------------ invitations ----------------------------- */
  busy(teamId) {
    return this.items.some(i => ['pending', 'setup', 'toss'].includes(i.status) && (i.home === teamId || i.away === teamId));
  }

  invite(pid, { to, venue, pitch, weather, minutes }) {
    const room = this.room;
    if (!ALLOWED_PHASES.includes(room.phase)) return fail('Finish the auction first, then you can challenge other teams.');
    if (!room.getPlayer(to) || to === pid) return fail('Choose another team to challenge.');
    if (this.busy(pid)) return fail('You already have a match in progress.');
    if (this.busy(to)) return fail('That team is already in a match.');
    if (this.squadOf(pid).length < 1 || this.squadOf(to).length < 1) return fail('Both teams need players in their squad.');
    const conditions = {
      venue: ipl.venues.some(v => v.name === venue) ? venue : ipl.venues[0].name,
      pitch: E.PITCHES[pitch] ? pitch : 'balanced',
      weather: E.WEATHERS[weather] ? weather : 'clear'
    };
    const m = Math.max(0, Math.min(1440, parseInt(minutes, 10) || 0));
    const item = {
      id: 'f' + (++this.seq), kind: 'friendly', home: pid, away: to, status: 'pending', conditions,
      scheduledAt: Date.now() + m * 60000, createdAt: Date.now(), xi: {}, strategy: {}, ready: {}, toss: null, matchId: null
    };
    this.items.push(item);
    room.log('info', `${room.getPlayer(pid).team} challenged ${room.getPlayer(to).team} to a match at ${conditions.venue}.`);
    room.emit({ type: 'invite', to, from: pid });
    room.touch(); room.notify();
    return { ok: true, id: item.id };
  }

  find(id) { return this.items.find(i => i.id === id); }

  respond(pid, id, accept) {
    const it = this.find(id);
    if (!it || it.status !== 'pending') return fail('That invitation is no longer open.');
    if (it.away !== pid) return fail('Only the invited team can answer.');
    const room = this.room;
    if (!accept) {
      it.status = 'rejected';
      room.log('info', `${room.getPlayer(pid).team} declined the challenge from ${room.getPlayer(it.home).team}.`);
    } else {
      if (this.items.some(i => i !== it && ['setup', 'toss'].includes(i.status) && (i.home === pid || i.away === pid))) return fail('You are already in a match.');
      it.status = 'setup';
      room.log('info', `${room.getPlayer(pid).team} accepted the challenge from ${room.getPlayer(it.home).team}! Pick your XI.`);
    }
    room.emit({ type: 'invite_reply', from: pid, accepted: !!accept });
    room.touch(); room.notify();
    return { ok: true };
  }

  cancel(pid, id) {
    const it = this.find(id);
    if (!it || !['pending', 'setup'].includes(it.status)) return fail('Nothing to cancel.');
    if (it.home !== pid && !(it.status === 'setup' && it.away === pid)) return fail('Only the challenger can cancel.');
    it.status = 'cancelled';
    this.room.log('info', 'A match was cancelled.');
    this.room.touch(); this.room.notify();
    return { ok: true };
  }

  setXI(pid, id, { xi, bat, bowl }) {
    const it = this.find(id);
    if (!it || it.status !== 'setup') return fail('This match is not in the team-selection stage.');
    if (it.home !== pid && it.away !== pid) return fail('You are not in this match.');
    const v = this.validateXI(pid, xi);
    if (!v.ok) return v;
    it.xi[pid] = v.xi.map(p => p.id);
    it.strategy[pid] = {
      bat: E.STRATS.bat.includes(bat) ? bat : 'balanced',
      bowl: E.STRATS.bowl.includes(bowl) ? bowl : 'balanced'
    };
    it.ready[pid] = true;
    this.room.touch(); this.room.notify();
    this.tryAdvance(it);
    return { ok: true };
  }

  tryAdvance(it) {
    if (it.status !== 'setup' || !it.ready[it.home] || !it.ready[it.away]) return;
    const wait = it.scheduledAt - Date.now();
    if (wait > 1000) {
      clearTimeout(this.timers.get(it.id));
      const t = setTimeout(() => this.tryAdvance(it), wait);
      if (t.unref) t.unref();
      this.timers.set(it.id, t);
      this.room.notify();
      return;
    }
    // toss: server-side, unpredictable
    const winner = crypto.randomInt(2) ? it.home : it.away;
    it.status = 'toss';
    it.toss = { winner, decision: null, deadline: Date.now() + TOSS_TIMEOUT_MS };
    const room = this.room;
    room.log('info', `Toss: ${room.getPlayer(winner).team} won the toss.`);
    room.emit({ type: 'toss', winner });
    clearTimeout(this.timers.get(it.id));
    const t = setTimeout(() => this.chooseToss(winner, it.id, 'bat', true), TOSS_TIMEOUT_MS);
    if (t.unref) t.unref();
    this.timers.set(it.id, t);
    room.touch(); room.notify();
  }

  chooseToss(pid, id, decision, auto = false) {
    const it = this.find(id);
    if (!it || it.status !== 'toss') return fail('No toss decision is pending.');
    if (it.toss.winner !== pid) return fail('Only the toss winner decides.');
    if (!['bat', 'bowl'].includes(decision)) return fail('Choose bat or bowl.');
    clearTimeout(this.timers.get(it.id));
    it.toss.decision = decision; it.toss.auto = auto;
    const room = this.room;
    const res = this.playMatch({
      kind: 'friendly', homeId: it.home, awayId: it.away,
      xiHome: it.xi[it.home].map(i => room.getPoolPlayer(i)), xiAway: it.xi[it.away].map(i => room.getPoolPlayer(i)),
      conditions: it.conditions, toss: { winner: it.toss.winner, decision }, strategy: it.strategy
    });
    it.matchId = res.record.id; it.status = 'done'; it.summary = res.record.summary;
    it.result = { winner: res.sim.result.winner, innings: res.sim.result.innings.map(i => ({ teamId: i.team, runs: i.runs, wkts: i.wkts, balls: i.balls })) };
    room.log('match', `${room.getPlayer(it.home).team} vs ${room.getPlayer(it.away).team}: ${res.record.summary}`);
    room.emit({ type: 'match_ready', id: it.id, matchId: it.matchId, home: it.home, away: it.away });
    room.touch(); room.notify();
    return { ok: true, matchId: it.matchId };
  }

  state() {
    return this.items.slice(-30).map(i => ({
      id: i.id, kind: i.kind, home: i.home, away: i.away, status: i.status, conditions: i.conditions, scheduledAt: i.scheduledAt,
      ready: i.ready, toss: i.toss && { winner: i.toss.winner, decision: i.toss.decision, deadline: i.toss.deadline, auto: i.toss.auto },
      matchId: i.matchId, summary: i.summary || null, result: i.result || null
    }));
  }

  destroy() { this.timers.forEach(t => clearTimeout(t)); this.timers.clear(); }
}

module.exports = { Hub, ALLOWED_PHASES };

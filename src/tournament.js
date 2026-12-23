'use strict';

/**
 * Tournament engine: round-robin fixtures, T20 match simulation, points table.
 * Pure functions - no sockets, no timers - so it is easy to test and to persist.
 */

const rand = () => Math.random();
const randInt = (a, b) => a + Math.floor(rand() * (b - a + 1));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function gauss() {
  let u = 0, v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Circle-method round robin. Returns an array of rounds, each a list of [a, b]. */
function roundRobin(ids) {
  const list = [...ids];
  if (list.length % 2) list.push(null); // bye
  const n = list.length;
  const rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) {
      const a = list[i], b = list[n - 1 - i];
      if (a && b) pairs.push(r % 2 ? [b, a] : [a, b]);
    }
    rounds.push(pairs);
    list.splice(1, 0, list.pop());
  }
  return rounds;
}

function createTournament(teamIds) {
  const fixtures = [];
  roundRobin(teamIds).forEach((pairs, r) => {
    pairs.forEach(([home, away]) => {
      fixtures.push({ id: 'm' + (fixtures.length + 1), round: r + 1, home, away, result: null });
    });
  });
  return { status: 'running', fixtures, champion: null };
}

/** Team strength from the squad's ratings. Missing players are padded with weak ratings. */
function strength(squad) {
  const bats = squad.map(p => p.bat).sort((a, b) => b - a).slice(0, 7);
  while (bats.length < 7) bats.push(30);
  const bowls = squad.map(p => p.bowl).sort((a, b) => b - a).slice(0, 5);
  while (bowls.length < 5) bowls.push(15);
  const hasKeeper = squad.some(p => p.role === 'Wicketkeeper');
  const bat = bats.reduce((a, b) => a + b, 0) / bats.length - (hasKeeper ? 0 : 3);
  const bowl = bowls.reduce((a, b) => a + b, 0) / bowls.length;
  return { bat, bowl };
}

function potentialInnings(batStrength, oppBowl) {
  const expected = 155 + (batStrength - 72) * 1.1 - (oppBowl - 70) * 1.0;
  const runs = clamp(Math.round(expected + gauss() * 22), 80, 250);
  const wkts = clamp(Math.round(6 + (oppBowl - batStrength) / 10 + gauss() * 1.8), 2, 10);
  return { runs, wkts };
}

/**
 * Simulate one T20 match.
 * a / b: { id, name, squad: [player...] }  (a bats first)
 */
function simulateMatch(a, b) {
  const sa = strength(a.squad), sb = strength(b.squad);
  const i1 = potentialInnings(sa.bat, sb.bowl);
  const i2 = potentialInnings(sb.bat, sa.bowl);

  const first = {
    teamId: a.id, runs: i1.runs, wkts: Math.min(i1.wkts, 10),
    balls: i1.wkts >= 10 ? randInt(84, 119) : 120, nrrBalls: 120
  };
  const target = first.runs;
  let second, winner, summary, superOver = false;

  if (i2.runs > target) {
    const runs = target + 1 + randInt(0, 5);
    const balls = clamp(Math.round(120 * (runs / i2.runs) * (0.92 + rand() * 0.12)), 60, 119);
    const wkts = Math.min(i2.wkts, 9);
    second = { teamId: b.id, runs, wkts, balls, nrrBalls: balls };
    winner = b.id;
    summary = `${b.name} won by ${10 - wkts} wicket${10 - wkts === 1 ? '' : 's'} (${120 - balls} balls left)`;
  } else if (i2.runs < target) {
    const allOut = i2.wkts >= 10;
    second = {
      teamId: b.id, runs: i2.runs, wkts: Math.min(i2.wkts, 10),
      balls: allOut ? randInt(84, 119) : 120, nrrBalls: 120
    };
    winner = a.id;
    summary = `${a.name} won by ${target - i2.runs} runs`;
  } else {
    // Tie -> Super Over decided by relative strength
    superOver = true;
    const pA = clamp(0.5 + ((sa.bat + sa.bowl) - (sb.bat + sb.bowl)) / 200, 0.2, 0.8);
    winner = rand() < pA ? a.id : b.id;
    second = { teamId: b.id, runs: target, wkts: Math.min(i2.wkts, 9), balls: 120, nrrBalls: 120 };
    summary = `Scores tied - ${winner === a.id ? a.name : b.name} won the Super Over`;
  }

  const teams = { [a.id]: a, [b.id]: b };
  const scorerOf = (team, runs) => {
    const top = [...team.squad].sort((x, y) => y.bat - x.bat).slice(0, 4);
    if (!top.length) return null;
    const p = top[Math.floor(rand() * rand() * top.length)];
    return { name: p.name, runs: clamp(Math.round(runs * (0.2 + rand() * 0.22)), 12, runs) };
  };
  const bowlerOf = (team, wkts) => {
    const top = [...team.squad].sort((x, y) => y.bowl - x.bowl).slice(0, 4);
    if (!top.length) return null;
    const p = top[Math.floor(rand() * rand() * top.length)];
    return { name: p.name, wkts: clamp(randInt(1, 4), 1, Math.max(1, wkts)) };
  };

  const bestInnings = first.runs >= second.runs ? first : second;
  const topScorer = scorerOf(teams[bestInnings.teamId], bestInnings.runs);
  const bowlingTeam = teams[winner];
  const wicketsTaken = winner === a.id ? second.wkts : first.wkts;
  const topBowler = bowlerOf(bowlingTeam, wicketsTaken);

  return {
    innings: [first, second],
    winner,
    loser: winner === a.id ? b.id : a.id,
    summary,
    superOver,
    topScorer: topScorer && { ...topScorer, teamId: bestInnings.teamId },
    topBowler: topBowler && { ...topBowler, teamId: winner }
  };
}

const ballsToOvers = balls => `${Math.floor(balls / 6)}.${balls % 6}`;

/** Points table: 2 points per win, net run rate as tie-breaker. */
function computeStandings(fixtures, teamIds) {
  const rows = {};
  teamIds.forEach(id => {
    rows[id] = { teamId: id, played: 0, won: 0, lost: 0, points: 0, rf: 0, bf: 0, ra: 0, ba: 0, nrr: 0 };
  });
  fixtures.forEach(f => {
    if (!f.result) return;
    f.result.innings.forEach((inn, idx) => {
      const opp = f.result.innings[1 - idx];
      const r = rows[inn.teamId];
      r.rf += inn.runs; r.bf += inn.nrrBalls;
      r.ra += opp.runs; r.ba += opp.nrrBalls;
    });
    const w = rows[f.result.winner], l = rows[f.result.loser];
    w.played++; w.won++; w.points += 2;
    l.played++; l.lost++;
  });
  const list = Object.values(rows);
  list.forEach(r => {
    r.nrr = (r.bf ? r.rf / (r.bf / 6) : 0) - (r.ba ? r.ra / (r.ba / 6) : 0);
  });
  list.sort((x, y) => y.points - x.points || y.nrr - x.nrr || x.teamId.localeCompare(y.teamId));
  return list.map(r => ({ ...r, nrr: Math.round(r.nrr * 1000) / 1000 }));
}

/**
 * IPL-style playoffs from the final table (top-first team ids).
 * 4+ teams: Qualifier 1 (1v2), Eliminator (3v4), Qualifier 2 (loser Q1 v winner Elim), Final.
 * 3 teams : Eliminator (2v3), Final (1 v winner).  Fewer than 3 teams: no playoffs.
 */
function createPlayoffs(ranked) {
  const n = ranked.length;
  if (n < 3) return null;
  const seed = k => ({ seed: k, team: ranked[k - 1] });
  const m = (id, label, home, away) => ({ id, label, home: null, away: null, src: { home, away }, result: null, matchId: null });
  const matches = n >= 4
    ? [m('q1', 'Qualifier 1', seed(1), seed(2)), m('el', 'Eliminator', seed(3), seed(4)),
       m('q2', 'Qualifier 2', { loser: 'q1' }, { winner: 'el' }), m('fn', 'Final', { winner: 'q1' }, { winner: 'q2' })]
    : [m('el', 'Eliminator', seed(2), seed(3)), m('fn', 'Final', seed(1), { winner: 'el' })];
  const po = { matches, seeds: ranked.slice(0, Math.min(4, n)) };
  resolvePlayoffs(po);
  return po;
}

/** Fill in teams of later matches from earlier results. */
function resolvePlayoffs(po) {
  const byId = Object.fromEntries(po.matches.map(x => [x.id, x]));
  const pick = ref => {
    if (!ref) return null;
    if (ref.team) return ref.team;
    const src = byId[ref.winner || ref.loser];
    if (!src || !src.result) return null;
    return ref.winner ? src.result.winner : src.result.loser;
  };
  po.matches.forEach(x => { if (!x.result) { x.home = pick(x.src.home); x.away = pick(x.src.away); } });
}

function nextPlayoff(po) { return po.matches.find(x => !x.result && x.home && x.away) || null; }

module.exports = { createPlayoffs, resolvePlayoffs, nextPlayoff, roundRobin, createTournament, simulateMatch, computeStandings, strength, ballsToOvers };

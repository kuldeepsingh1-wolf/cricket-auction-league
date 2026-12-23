'use strict';
/**
 * Ball-by-ball T20 engine.
 *
 * Each delivery's outcome distribution comes from the REAL IPL outcome histograms of the batter and the
 * bowler in the current phase (powerplay / middle / death), shrunk towards league averages and combined
 * with the odds-ratio (log5) method. It is then adjusted by context: pitch, stadium (computed from real
 * venue data), weather, player form, pressure, batting intent, bowling strategy, field placement, fatigue.
 *
 * The result is a complete EVENT LOG. The scorecard is built only from that log (public/scorecard.js)
 * and the UI replays exactly that log, so pausing/speeding up can never change a result.
 * Same seed + same inputs => identical match.
 */
const ipl = require('../iplData');

const OUT = ['0', '1', '2', '3', '4', '6', 'W'];
const PHASES = ['pp', 'mid', 'death'];

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const phaseOf = o => (o < 6 ? 'pp' : o < 15 ? 'mid' : 'death');

/* ---- league priors ---- */
const LEAGUE = {};
PHASES.forEach(ph => {
  const h = ipl.league[ph]; const n = OUT.reduce((a, k) => a + h[k], 0);
  LEAGUE[ph] = OUT.map(k => h[k] / n);
});
const EX = ipl.league.extras;
const P_WIDE = EX.wides / EX.legal, P_NB = EX.noballs / EX.legal, P_BYE = (EX.byes + EX.legbyes) / EX.legal * 0.85;

const probsFrom = (hist, ph, k) => {
  const n = OUT.reduce((a, o) => a + (hist ? hist[o] : 0), 0);
  return OUT.map((o, i) => ((hist ? hist[o] : 0) + k * LEAGUE[ph][i]) / (n + k));
};

/* ---- conditions ---- */
const PITCHES = {
  flat: { label: 'Flat batting track', bf: 1.10, wf: { pace: 0.92, spin: 0.92 }, dot: 0.96 },
  balanced: { label: 'Balanced', bf: 1, wf: { pace: 1, spin: 1 }, dot: 1 },
  green: { label: 'Green seamer', bf: 0.95, wf: { pace: 1.18, spin: 0.96 }, dot: 1.04 },
  turning: { label: 'Dry turner', bf: 0.97, wf: { pace: 0.97, spin: 1.2 }, dot: 1.04 },
  slow: { label: 'Slow & low', bf: 0.9, wf: { pace: 1, spin: 1.05 }, dot: 1.12 }
};
const WEATHERS = {
  clear: { label: 'Clear' },
  overcast: { label: 'Overcast (swing)' },
  dew: { label: 'Heavy dew (evening)' },
  hot: { label: 'Hot & humid' }
};
const STRATS = { bat: ['cautious', 'balanced', 'aggressive'], bowl: ['defensive', 'balanced', 'attacking'] };

function venueFactors(name) {
  const v = ipl.venues.find(x => x.name === name);
  if (!v) return { bf: 1, wf: 1, runs: 1, venue: null };
  const L = ipl.leagueVenue;
  const shrink = v.matches / (v.matches + 12);
  const mix = x => 1 + (x - 1) * shrink;
  const bf = mix(Math.sqrt((v.sixRate * 1.4 + v.fourRate) / (L.sixRate * 1.4 + L.fourRate)));
  const wf = mix(Math.sqrt(v.wicketRate / L.wicketRate));
  return { bf, wf, runs: v.runRate / L.runRate, venue: v };
}

/* ---- player helpers ---- */
const profileOf = p => (p && p.sim) || null;
const batProbs = (p, ph) => probsFrom(profileOf(p) ? profileOf(p).bat[ph] : null, ph, 45);
const bowlProbs = (p, ph) => probsFrom(profileOf(p) ? profileOf(p).bowl[ph] : null, ph, 70);
const canBowl = p => !!(p.sim && p.sim.bowlBalls >= 24) || p.role === 'Bowler' || p.role === 'All-rounder';
const bowlerKind = p => (p.bowlingStyle === 'spin' ? 'spin' : 'pace');
const wideRate = p => { const s = profileOf(p); return s && s.bowlBalls ? (s.wides + 40 * P_WIDE) / (s.bowlBalls + 40) : P_WIDE; };
const nbRate = p => { const s = profileOf(p); return s && s.bowlBalls ? (s.noballs + 120 * P_NB) / (s.bowlBalls + 120) : P_NB; };

function expectedBowlRuns(p, ph) {
  const pr = bowlProbs(p, ph); const val = [0, 1, 2, 3, 4, 6, 0];
  return pr.reduce((a, x, i) => a + x * val[i], 0) * 6;
}

/* ---- squad selection ---- */
function autoXI(squad) {
  const pool = squad.filter(Boolean);
  const chosen = [];
  const add = p => { if (p && !chosen.includes(p) && chosen.length < 11) chosen.push(p); };
  const impact = p => (p.impact || 0);
  const keeper = pool.filter(p => p.role === 'Wicketkeeper').sort((a, b) => impact(b) - impact(a))[0];
  add(keeper);
  const bowlers = pool.filter(p => canBowl(p) && !chosen.includes(p))
    .sort((a, b) => (b.sim ? b.sim.bowlBalls : 0) - (a.sim ? a.sim.bowlBalls : 0));
  bowlers.slice(0, 5).forEach(add);
  pool.filter(p => !chosen.includes(p)).sort((a, b) => impact(b) - impact(a)).forEach(add);
  let n = 1;
  while (chosen.length < 11) chosen.push({ id: 'stand' + n, name: 'Stand-in ' + n++, role: 'Batsman', sim: null, standIn: true });
  return chosen;
}
function battingOrder(xi) {
  return [...xi].sort((a, b) => (a.batPosition || (canBowl(a) && a.role === 'Bowler' ? 9 : 7)) - (b.batPosition || (canBowl(b) && b.role === 'Bowler' ? 9 : 7)));
}

/* ---- shot / description vocabulary (stored in events so replay is deterministic) ---- */
const SHOTS = {
  '4': ['cover drive', 'square drive', 'pull', 'cut', 'flick', 'straight drive', 'sweep', 'late cut', 'ramp'],
  '6': ['lofted straight', 'slog sweep', 'pull', 'lofted over cover', 'flick over midwicket', 'reverse sweep', 'swept over deep square'],
  '0': ['beaten', 'defended', 'left alone', 'blocked', 'missed the edge', 'played to the fielder'],
  '1': ['worked', 'nudged', 'pushed', 'tapped', 'dabbed'],
  '2': ['driven', 'pulled', 'placed'], '3': ['driven', 'cut']
};
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

/* ========================================================================== */
/*  simulateMatch                                                              */
/* ========================================================================== */
/**
 * @param {object} cfg { home:{id,name,xi:[player]}, away:{...}, conditions:{pitch,weather,venue},
 *                       toss:{winner, decision:'bat'|'bowl'}, seed, strategy:{[teamId]:{bat,bowl}} }
 */
/** Who won on runs? The side batting second wins only by passing the target; equal totals are a tie. */
function compareInnings(firstRuns, secondRuns) {
  return secondRuns > firstRuns ? 'chaser' : secondRuns < firstRuns ? 'setter' : 'tie';
}

function simulateMatch(cfg) {
  const seed = cfg.seed >>> 0;
  const rng = mulberry32(seed);
  const cond = { pitch: 'balanced', weather: 'clear', venue: null, ...(cfg.conditions || {}) };
  const pitch = PITCHES[cond.pitch] || PITCHES.balanced;
  const vf = venueFactors(cond.venue);
  const teams = { [cfg.home.id]: cfg.home, [cfg.away.id]: cfg.away };
  const strat = id => ({ bat: 'balanced', bowl: 'balanced', ...((cfg.strategy || {})[id] || {}) });

  // toss
  const toss = cfg.toss || { winner: rng() < 0.5 ? cfg.home.id : cfg.away.id, decision: rng() < 0.5 ? 'bat' : 'bowl' };
  const otherId = id => (id === cfg.home.id ? cfg.away.id : cfg.home.id);
  const firstBat = toss.decision === 'bat' ? toss.winner : otherId(toss.winner);
  const order = [firstBat, otherId(firstBat)];

  // match-day form per player (0.92..1.08), seeded
  const form = {};
  [cfg.home, cfg.away].forEach(t => t.xi.forEach(p => { form[p.id] = clamp(1 + (rng() + rng() + rng() - 1.5) * 0.12, 0.9, 1.1); }));
  const formLabel = f => (f >= 1.05 ? 'Hot' : f >= 1.015 ? 'Good' : f > 0.985 ? 'Average' : f > 0.95 ? 'Patchy' : 'Poor');

  const events = [];
  const push = e => { e.i = events.length; events.push(e); return e; };

  push({
    type: 'setup', conditions: { ...cond, pitchLabel: pitch.label, weatherLabel: (WEATHERS[cond.weather] || WEATHERS.clear).label, venueInfo: vf.venue && { name: vf.venue.name, firstInnAvg: vf.venue.firstInnAvg, runRate: vf.venue.runRate, matches: vf.venue.matches } },
    toss, order, seed,
    form: Object.fromEntries(Object.entries(form).map(([id, f]) => [id, formLabel(f)]))
  });

  const innTotals = [];

  function playInnings(no, batId, bowlId, { target = null, superOver = false } = {}) {
    const bat = battingOrder(teams[batId].xi);
    const field = teams[bowlId].xi;
    const maxBalls = superOver ? 6 : 120;
    const maxWkts = superOver ? 2 : 10;
    const batters = superOver ? bat.slice(0, 3) : bat;
    const bowlersAll = field.filter(canBowl);
    if (bowlersAll.length < 6) field.filter(p => !canBowl(p)).slice(0, 6 - bowlersAll.length).forEach(p => bowlersAll.push(p));
    const bowlerQuota = superOver ? 1 : 4;
    const bst = {}; bowlersAll.forEach(b => { bst[b.id] = { balls: 0, overs: 0, runs: 0 }; });

    let striker = batters[0], non = batters[1], next = 2;
    let runs = 0, wkts = 0, legal = 0, lastBowler = null, freeHit = false;
    const faced = {}, runsBy = {};
    const sB = strat(batId), sW = strat(bowlId);
    const oversToPlay = superOver ? 1 : 20;
    let done = false;
    const ballsLeft = () => maxBalls - legal;

    for (let ov = 0; ov < oversToPlay && !done; ov++) {
      const phase = superOver ? 'death' : phaseOf(ov);
      // choose bowler
      let cands = bowlersAll.filter(b => bst[b.id].overs < bowlerQuota && b.id !== lastBowler);
      if (!cands.length) cands = bowlersAll.filter(b => bst[b.id].overs < bowlerQuota);
      if (!cands.length) cands = bowlersAll.filter(b => bst[b.id].overs < bowlerQuota + 1);
      const scoreB = b => {
        let s = -expectedBowlRuns(b, phase) * 1.0 + (bowlProbs(b, phase)[6] - LEAGUE[phase][6]) * 120;
        if (phase === 'pp' && (b.bowlingStyle === 'swing')) s += 1.2;
        if (phase === 'death' && b.bowlingStyle === 'fast') s += 1.0;
        if (phase === 'death' && b.bowlingStyle === 'spin') s -= 1.2;
        if (phase === 'mid' && b.bowlingStyle === 'spin') s += 1.0;
        if (phase === 'pp' && b.bowlingStyle === 'spin') s -= 0.6;
        s -= bst[b.id].overs * 0.15;
        return s * (superOver ? 1 : 1) + rng() * 0.6;
      };
      const bowler = cands.sort((a, b) => scoreB(b) - scoreB(a))[0];
      lastBowler = bowler.id;
      bst[bowler.id].overs++;
      let legalInOver = 0, overRuns = 0, overWkts = 0;
      const recent = [];

      while (legalInOver < 6 && !done) {
        const chasing = target !== null;
        const crr = legal ? runs / (legal / 6) : 0;
        const rrr = chasing ? (ballsLeft() ? (target + 1 - runs) / (ballsLeft() / 6) : 99) : null;
        // pressure 0..1
        let pressure;
        if (chasing) pressure = clamp((rrr - 8.5) / 8, 0, 1) * 0.75 + (wkts / 10) * 0.25 + (ballsLeft() <= 12 && rrr > 9 ? 0.15 : 0);
        else pressure = clamp((wkts >= 4 && legal < 72 ? 0.35 : 0) + (wkts / 10) * 0.3 + (phase === 'death' ? 0.1 : 0), 0, 1);
        pressure = clamp(pressure, 0, 1);
        // batting intent -1..1
        let intent = { cautious: -0.35, balanced: 0, aggressive: 0.4 }[sB.bat];
        if (chasing) intent += clamp((rrr - 9.5) / 6, -0.4, 0.8) - (wkts >= 6 && rrr < 11 ? 0.3 : 0);
        else {
          if (phase === 'pp') intent += 0.15;
          if (phase === 'death' && wkts < 8) intent += 0.35;
          if (wkts >= 5 && legal < 84) intent -= 0.3;
        }
        intent = clamp(intent, -0.8, 1);
        const field_ = (phase === 'pp') ? 'ring in (powerplay)' : phase === 'death' ? 'boundary riders out' : (sW.bowl === 'attacking' ? 'catching positions' : 'sweepers out');

        const batter = striker;
        const bKind = bowlerKind(bowler);
        const fb = form[batter.id] || 1, fw = form[bowler.id] || 1;
        const bf_ = faced[batter.id] || 0;

        // ---------- extras that happen before the bat ----------
        let extraType = null, extraRuns = 0, runsBat = 0, isLegal = true, wicket = null, boundary = false;
        const swingBonus = (cond.weather === 'overcast' && bowler.bowlingStyle === 'swing' && ov < 8) ? 1.2 : 1;
        const pWide = wideRate(bowler) * (1 + 0.25 * (bst[bowler.id].overs - 1) * 0.3);
        if (!freeHit && rng() < pWide) { extraType = 'wide'; extraRuns = 1; isLegal = false; if (rng() < 0.03) extraRuns = 5; }
        else {
          const noBall = rng() < nbRate(bowler);
          // outcome distribution
          const pb = batProbs(batter, phase), pw = bowlProbs(bowler, phase), L = LEAGUE[phase];
          const w = OUT.map((o, i) => Math.max(1e-6, pb[i] * pw[i] / L[i]));
          // context multipliers
          let bf = 0.965 * pitch.bf * vf.bf * (cond.weather === 'dew' && no === 2 && ov >= 10 ? 1.08 : 1);
          let wf = (pitch.wf[bKind] || 1) * vf.wf * swingBonus;
          if (cond.weather === 'dew' && no === 2 && ov >= 10 && bKind === 'spin') wf *= 0.9;
          if (cond.weather === 'hot') { bf *= 1.02; }
          let dotf = pitch.dot;
          bf *= fb / fw; wf *= fw / fb;
          const bStat = bst[bowler.id];
          const fatigue = (bStat.overs - 1) * (cond.weather === 'hot' ? 0.03 : 0.018);
          bf *= 1 + fatigue; wf *= 1 - fatigue;
          const batFatigue = bf_ > 40 ? Math.min(0.12, (bf_ - 40) * 0.003) : 0;
          // pressure & intent
          bf *= 1 + 0.18 * Math.max(0, intent); wf *= 1 + 0.30 * Math.max(0, intent) + 0.18 * pressure;
          bf *= 1 + 0.25 * Math.min(0, intent); wf *= 1 + 0.35 * Math.min(0, intent);
          dotf *= 1 - 0.14 * intent;
          // bowling strategy + field
          if (sW.bowl === 'attacking') { wf *= 1.1; bf *= 1.06; } else if (sW.bowl === 'defensive') { wf *= 0.92; bf *= 0.9; }
          if (phase === 'pp') bf *= 1.06; else if (phase === 'death') bf *= 1.0;
          // settling in
          if (bf_ < 6) { wf *= 1 + (6 - bf_) * 0.05; bf *= 0.9 + bf_ * 0.015; }
          else if (bf_ > 25) wf *= 0.92;
          const wt = w.slice();
          wt[0] *= dotf * (1 + batFatigue);
          wt[1] *= 1 + batFatigue * 0.5;
          wt[4] *= bf; wt[5] *= bf; wt[6] *= wf;
          wt[2] *= 1 - batFatigue; wt[3] *= 1 - batFatigue;
          const tot = wt.reduce((a, b) => a + b, 0);
          let r = rng() * tot, oi = 0;
          for (; oi < wt.length; oi++) { r -= wt[oi]; if (r <= 0) break; }
          oi = Math.min(oi, 6);
          if (noBall) { extraType = 'noball'; extraRuns = 1; isLegal = false; }
          if (oi === 6) {
            // dismissal
            if (freeHit || noBall) {
              if (rng() < 0.06) { wicket = { kind: 'run out', out: rng() < 0.7 ? batter.id : non.id, fielder: pick(rng, field).id, bowlerCredit: false }; }
              else runsBat = 0;
            } else {
              const kw = { caught: 70, bowled: 15, lbw: bKind === 'spin' ? 9 : 6, 'run out': 5.5, stumped: bKind === 'spin' ? 5 : 0.4 };
              if (!field.some(p => p.role === 'Wicketkeeper')) kw.stumped = 0.1;
              const ktot = Object.values(kw).reduce((a, b) => a + b, 0);
              let kr = rng() * ktot, kind = 'caught';
              for (const [k, v] of Object.entries(kw)) { kr -= v; if (kr <= 0) { kind = k; break; } }
              const keeper = field.find(p => p.role === 'Wicketkeeper') || field[0];
              let fielder = null, outId = batter.id;
              if (kind === 'caught') {
                const r2 = rng();
                fielder = r2 < 0.04 ? bowler.id : r2 < 0.2 ? keeper.id : pick(rng, field.filter(p => p.id !== bowler.id && p.id !== keeper.id)).id;
              } else if (kind === 'stumped') fielder = keeper.id;
              else if (kind === 'run out') { fielder = pick(rng, field).id; if (rng() < 0.4) outId = non.id; }
              wicket = { kind, out: outId, fielder, bowlerCredit: kind !== 'run out', keeper: kind === 'stumped' || (kind === 'caught' && fielder === keeper.id) };
            }
          } else {
            runsBat = [0, 1, 2, 3, 4, 6][oi];
            if (runsBat === 4 || runsBat === 6) boundary = true;
            if (!extraType && runsBat === 0 && rng() < P_BYE) { extraType = rng() < 0.28 ? 'bye' : 'legbye'; extraRuns = rng() < 0.03 ? 4 : 1; }
          }
        }
        // note: free hit applies only to the ball after a no-ball
        const wasFreeHit = freeHit;
        freeHit = extraType === 'noball';

        const total = runsBat + (extraType ? extraRuns : 0);
        runs += total; runsBy[batter.id] = (runsBy[batter.id] || 0) + runsBat;
        if (isLegal) { legal++; legalInOver++; }
        if (extraType !== 'wide') faced[batter.id] = (faced[batter.id] || 0) + 1;
        bst[bowler.id].runs += runsBat + (extraType === 'wide' || extraType === 'noball' ? extraRuns : 0);
        if (isLegal) bst[bowler.id].balls++;
        if (wicket) { wkts++; overWkts++; }
        overRuns += runsBat + (extraType === 'wide' || extraType === 'noball' ? extraRuns : 0);

        const label = `${Math.floor(legal / 6)}.${legal % 6}`;
        const shotKey = wicket ? null : String(runsBat);
        const ball = push({
          type: 'ball', inn: no, superOver, battingTeam: batId, bowlingTeam: bowlId, over: ov, phase,
          striker: batter.id, nonStriker: non.id, bowler: bowler.id,
          runsBat, extraType, extraRuns, legal: isLegal, boundary, total, freeHit: wasFreeHit,
          wicket, label, ballInOver: legalInOver, shot: shotKey && SHOTS[shotKey] ? pick(rng, SHOTS[shotKey]) : null,
          field: field_, intent: +intent.toFixed(2), pressure: +pressure.toFixed(2),
          score: { runs, wkts }, legalBalls: legal, crr: legal ? +(runs / (legal / 6)).toFixed(2) : 0,
          rrr: chasing ? +clamp(rrr, 0, 99).toFixed(2) : null, target: chasing ? target + 1 : null
        });
        recent.push(ball);

        // strike rotation
        const swapRuns = (runsBat + ((extraType === 'bye' || extraType === 'legbye') ? extraRuns : 0)) % 2 === 1 || (extraType === 'wide' && extraRuns > 1 && (extraRuns - 1) % 2 === 1) || (extraType === 'noball' && runsBat % 2 === 1);
        if (wicket) {
          const outIsStriker = wicket.out === batter.id;
          const incoming = next < batters.length ? batters[next++] : null;
          if (swapRuns && wicket.kind === 'run out') { /* simplified: completed run before run-out */ }
          if (outIsStriker) { striker = incoming; } else { non = incoming; }
          if (wkts >= maxWkts || !incoming) done = true;
          // if the non-striker was run out the striker stays; if incoming exists they take the vacated end
        } else if (swapRuns) { const t = striker; striker = non; non = t; }
        if (chasing && runs > target) done = true;
        if (legal >= maxBalls) done = true;
        if (!striker || !non) done = true;
      }
      // end of over
      if (!done || legalInOver === 6) {
        push({ type: 'over_end', inn: no, over: ov, bowler: bowler.id, runs: overRuns, wkts: overWkts, score: { runs, wkts }, legalBalls: legal, maiden: legalInOver === 6 && overRuns === 0, battingTeam: batId, superOver });
        if (legalInOver === 6) { const t = striker; striker = non; non = t; }
        if (!superOver && ov === 8 && !done) push({ type: 'timeout', inn: no, over: ov + 1, battingTeam: batId, score: { runs, wkts } });
      }
    }
    push({ type: 'innings_end', inn: no, battingTeam: batId, superOver, score: { runs, wkts }, legalBalls: legal, reason: wkts >= maxWkts ? 'all out' : (target !== null && runs > target ? 'target chased' : 'overs complete') });
    innTotals.push({ team: batId, runs, wkts, balls: legal, superOver });
    return { runs, wkts, balls: legal };
  }

  const i1 = playInnings(1, order[0], order[1]);
  const i2 = playInnings(2, order[1], order[0], { target: i1.runs });
  let winner, margin, summary, superOverUsed = false;
  const name = id => teams[id].name;
  if (i2.runs > i1.runs) {
    winner = order[1]; margin = { type: 'wickets', value: 10 - i2.wkts, ballsLeft: 120 - i2.balls };
    summary = `${name(winner)} won by ${margin.value} wicket${margin.value === 1 ? '' : 's'} (${margin.ballsLeft} balls left)`;
  } else if (i2.runs < i1.runs) {
    winner = order[0]; margin = { type: 'runs', value: i1.runs - i2.runs };
    summary = `${name(winner)} won by ${margin.value} run${margin.value === 1 ? '' : 's'}`;
  } else {
    // Super over(s): the team that batted second bats first. Repeat while tied (max 3, then boundary-count style coin by strength).
    superOverUsed = true;
    let first = order[1], second = order[0], round = 0;
    push({ type: 'super_over_start', round: 1, battingFirst: first });
    for (;;) {
      round++;
      const a = playInnings(2 + round * 2 - 1, first, second, { superOver: true });
      const b = playInnings(2 + round * 2, second, first, { superOver: true, target: a.runs });
      if (b.runs > a.runs) { winner = second; break; }
      if (b.runs < a.runs) { winner = first; break; }
      if (round >= 3) { winner = rng() < 0.5 ? first : second; break; }
      push({ type: 'super_over_start', round: round + 1, battingFirst: second });
      [first, second] = [second, first];
    }
    margin = { type: 'super over' };
    summary = `Scores tied - ${name(winner)} won the Super Over`;
  }
  push({ type: 'match_end', winner, loser: otherId(winner), summary, margin, superOver: superOverUsed });

  return {
    events, seed, toss, order, conditions: cond,
    result: { winner, loser: otherId(winner), summary, margin, superOver: superOverUsed, innings: innTotals.filter(i => !i.superOver) }
  };
}

module.exports = { simulateMatch, compareInnings, autoXI, battingOrder, PITCHES, WEATHERS, STRATS, canBowl, mulberry32 };

'use strict';
/**
 * Builds data/ipl-players.json from the Cricsheet IPL ball-by-ball JSON files.
 * Usage: node tools/build-ipl-data.js <folder-with-cricsheet-json> [minSeason=2019]
 *
 * EVERY number is computed from real deliveries. Nothing is estimated.
 * Things Cricsheet does not contain (nationality, bowling style, auction prices)
 * are NOT invented here - see data/curated.json for the clearly-labelled extras.
 * Data: Cricsheet.org, licensed under ODC-By 1.0 (attribution required).
 */
const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
const MIN_SEASON = parseInt(process.argv[3] || '2019', 10);
if (!dir) { console.error('usage: node tools/build-ipl-data.js <dir> [minSeason]'); process.exit(1); }

const phaseOf = o => (o < 6 ? 'pp' : o < 15 ? 'mid' : 'death');
const seasonKey = s => String(s).split('/')[0]; // "2007/08" -> "2007"
const hh = () => ({ 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 6: 0, W: 0 });
const hist = () => ({ pp: hh(), mid: hh(), death: hh() });
const league = { pp: hh(), mid: hh(), death: hh(), extras: { wides: 0, noballs: 0, byes: 0, legbyes: 0, legal: 0 }, kinds: {} };
const rk = r => (r >= 6 ? '6' : r === 5 ? '3' : String(r));
const ph = () => ({ pp: { b: 0, r: 0, o: 0 }, mid: { b: 0, r: 0, o: 0 }, death: { b: 0, r: 0, o: 0 } });
const venues = {};
const players = {}; // id -> {id,name,seasons:{}}

function P(id, name) {
  if (!players[id]) players[id] = { id, name, seasons: {}, stumpings: 0 };
  return players[id];
}
function S(p, season) {
  if (!p.seasons[season]) {
    p.seasons[season] = {
      teams: {}, matches: 0, motm: 0,
      bat: { inns: 0, runs: 0, balls: 0, fours: 0, sixes: 0, outs: 0, dots: 0, hs: 0, fifties: 0, hundreds: 0, pos: {}, phase: ph(), hist: hist() },
      bowl: { balls: 0, runs: 0, wkts: 0, dots: 0, wides: 0, noballs: 0, maidens: 0, inns: 0, best: '0/0', overDist: Array(20).fill(0), phase: ph(), hist: hist() }
    };
  }
  return p.seasons[season];
}

const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
let used = 0;
for (const f of files) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const info = m.info;
  const season = seasonKey(info.season);
  if (parseInt(season, 10) < MIN_SEASON) continue;
  used++;
  const V = venues[info.venue] = venues[info.venue] || { city: info.city || '', matches: 0, runs: 0, balls: 0, fours: 0, sixes: 0, wkts: 0, firstRuns: 0, firstInns: 0 };
  V.matches++;
  const reg = info.registry.people;
  const idOf = n => reg[n] || n;

  // squads / matches
  for (const [team, names] of Object.entries(info.players)) {
    names.forEach(n => { const s = S(P(idOf(n), n), season); s.matches++; s.teams[team] = (s.teams[team] || 0) + 1; });
  }
  (info.player_of_match || []).forEach(n => { S(P(idOf(n), n), season).motm++; });

  for (const inn of m.innings) {
    if (inn.super_over) continue;
    const order = [];
    const batInn = {}; // id -> {runs,balls,out}
    const bowlInn = {}; // id -> {runs,wkts,balls}
    const touch = n => { const id = idOf(n); if (!order.includes(id)) order.push(id); return id; };
    for (const ov of inn.overs) {
      const ph1 = phaseOf(ov.over);
      const overRuns = {}; // bowler -> conceded this over (for maidens)
      let overBowler = null, overLegal = 0;
      for (const d of ov.deliveries) {
        const bId = touch(d.batter); touch(d.non_striker);
        const boId = idOf(d.bowler);
        P(bId, d.batter); P(boId, d.bowler);
        const ex = d.extras || {};
        V.runs += d.runs.total; if (!ex.wides && !ex.noballs) V.balls++;
        if (d.runs.batter === 4 && !d.runs.non_boundary) V.fours++; if (d.runs.batter === 6) V.sixes++;
        V.wkts += (d.wickets || []).filter(w => w.kind !== 'retired hurt').length;
        const wide = ex.wides || 0, nb = ex.noballs || 0;
        const batS = S(players[bId], season).bat, bowS = S(players[boId], season).bowl;
        // batting
        if (!batInn[bId]) { batInn[bId] = { runs: 0, balls: 0, out: false }; }
        const bi = batInn[bId];
        if (!wide) { batS.balls++; bi.balls++; batS.phase[ph1].b++; }
        batS.runs += d.runs.batter; bi.runs += d.runs.batter; batS.phase[ph1].r += d.runs.batter;
        if (d.runs.batter === 4 && !(d.runs.non_boundary)) batS.fours++;
        if (d.runs.batter === 6) batS.sixes++;
        if (!wide && d.runs.batter === 0 && !(ex.byes || ex.legbyes)) batS.dots++;
        // bowling
        const conceded = d.runs.batter + wide + nb;
        bowS.runs += conceded; bowS.phase[ph1].r += conceded;
        if (wide) bowS.wides += wide;
        if (nb) bowS.noballs += nb;
        if (!wide && !nb) {
          bowS.balls++; bowS.phase[ph1].b++; bowS.overDist[ov.over]++;
          if (conceded === 0) bowS.dots++;
        }
        overRuns[boId] = (overRuns[boId] || 0) + conceded;
        overBowler = boId; if (!wide && !nb) overLegal++;
        bowlInn[boId] = bowlInn[boId] || { runs: 0, wkts: 0 };
        bowlInn[boId].runs += conceded;
        const strikerOut = (d.wickets || []).some(w => idOf(w.player_out) === bId && w.kind !== 'retired hurt');
        const bowlerWkt = (d.wickets || []).some(w => !['run out', 'retired hurt', 'retired out', 'obstructing the field'].includes(w.kind));
        if (!wide) {
          const k = strikerOut ? 'W' : rk(d.runs.batter);
          batS.hist[ph1][k]++;
          if (!nb) { bowS.hist[ph1][bowlerWkt ? 'W' : rk(d.runs.batter)]++; league[ph1][strikerOut ? 'W' : rk(d.runs.batter)]++; league.extras.legal++; }
        }
        league.extras.wides += wide; league.extras.noballs += nb;
        league.extras.byes += ex.byes || 0; league.extras.legbyes += ex.legbyes || 0;
        for (const w of d.wickets || []) league.kinds[w.kind] = (league.kinds[w.kind] || 0) + 1;
        for (const w of d.wickets || []) {
          const outId = idOf(w.player_out);
          P(outId, w.player_out);
          if (w.kind !== 'retired hurt') {
            S(players[outId], season).bat.outs++; batInn[outId] = batInn[outId] || { runs: 0, balls: 0, out: false };
            batInn[outId].out = true; batS.phase[ph1].o += (outId === bId ? 1 : 0);
          }
          if (!['run out', 'retired hurt', 'retired out', 'obstructing the field'].includes(w.kind)) {
            bowS.wkts++; bowS.phase[ph1].o++; bowlInn[boId].wkts++;
          }
          if (w.kind === 'stumped') (w.fielders || []).forEach(fl => { const k = idOf(fl.name); P(k, fl.name).stumpings++; });
        }
      }
      if (overBowler && overLegal === 6 && overRuns[overBowler] === 0 && Object.keys(overRuns).length === 1) {
        S(players[overBowler], season).bowl.maidens++;
      }
    }
    if (m.innings.indexOf(inn) === 0) { V.firstInns++; V.firstRuns += inn.overs.reduce((a, o) => a + o.deliveries.reduce((b, d) => b + d.runs.total, 0), 0); }
    order.forEach((id, i) => {
      const s = S(players[id], season).bat; const bi = batInn[id];
      if (!bi) return;
      s.inns++; s.pos[i + 1] = (s.pos[i + 1] || 0) + 1;
      if (bi.runs > s.hs) s.hs = bi.runs;
      if (bi.runs >= 100) s.hundreds++; else if (bi.runs >= 50) s.fifties++;
    });
    for (const [id, bi] of Object.entries(bowlInn)) {
      const s = S(players[id], season).bowl; s.inns++;
      const [bw, br] = s.best.split('/').map(Number);
      if (bi.wkts > bw || (bi.wkts === bw && bi.runs < br)) s.best = bi.wkts + '/' + bi.runs;
    }
  }
}

// Output: keep players who appeared in a season >= MIN_SEASON; drop zero-activity entries.
const out = { league, venues, source: 'Cricsheet.org (ODC-By 1.0) - computed from ball-by-ball data', matchesUsed: used, minSeason: MIN_SEASON, generated: new Date().toISOString().slice(0, 10), players: {} };
for (const p of Object.values(players)) {
  const seasons = Object.keys(p.seasons);
  if (!seasons.length) continue;
  out.players[p.id] = p;
}
fs.writeFileSync(path.join(__dirname, '..', 'data', 'ipl-players.json'), JSON.stringify(out));
const mb = fs.statSync(path.join(__dirname, '..', 'data', 'ipl-players.json')).size / 1e6;
console.log(`matches used: ${used}, players: ${Object.keys(out.players).length}, file: ${mb.toFixed(2)} MB`);

'use strict';
/**
 * Real IPL player pool built from data/ipl-players.json (computed from Cricsheet ball-by-ball data).
 * - Stats shown to users are exact aggregates of real deliveries.
 * - Role/category labels are DERIVED from those deliveries (batting position, stumpings, overs bowled),
 *   except bowling style and nationality, which come from data/curated.json (hand-curated, flagged).
 * - Base prices are SIMULATION tiers derived from recent performance. They are NOT real auction prices.
 */
const fs = require('fs');
const path = require('path');

const RAW = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'ipl-players.json'), 'utf8'));
const CUR = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'curated.json'), 'utf8'));
const COUNTRY_NAMES = {
  IND: 'India', AUS: 'Australia', ENG: 'England', RSA: 'South Africa', NZL: 'New Zealand',
  WIN: 'West Indies', AFG: 'Afghanistan', PAK: 'Pakistan', SRI: 'Sri Lanka', BAN: 'Bangladesh'
};
const STYLE = {};
Object.entries(CUR.bowlingStyle).forEach(([k, names]) => names.forEach(n => { STYLE[n] = k; }));
const STYLE_LABEL = { spin: 'Spinner', swing: 'Swing bowler', fast: 'Fast bowler' };

const OUT = ['0', '1', '2', '3', '4', '6', 'W'];
const seasons = Object.keys(RAW.players ? Object.values(RAW.players).reduce((a, p) => { Object.keys(p.seasons).forEach(s => { a[s] = 1; }); return a; }, {}) : {}).sort();
const LATEST = seasons[seasons.length - 1];

function sumHist(list, phase) {
  const h = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 6: 0, W: 0 };
  list.forEach(([hist, w]) => { if (!hist) return; (phase ? [phase] : ['pp', 'mid', 'death']).forEach(ph => OUT.forEach(k => { h[k] += hist[ph][k] * w; })); });
  return h;
}

/** Season-specific + career-to-date stats for display (exact aggregates). */
function summarize(p, season) {
  const upTo = Object.keys(p.seasons).filter(s => s <= season);
  const agg = ss => {
    const b = { inns: 0, runs: 0, balls: 0, fours: 0, sixes: 0, outs: 0, hs: 0, fifties: 0, hundreds: 0 };
    const w = { balls: 0, runs: 0, wkts: 0, dots: 0, best: '0/0' };
    let matches = 0, motm = 0;
    ss.forEach(s => {
      const x = p.seasons[s]; matches += x.matches; motm += x.motm;
      ['inns', 'runs', 'balls', 'fours', 'sixes', 'outs', 'fifties', 'hundreds'].forEach(k => { b[k] += x.bat[k]; });
      b.hs = Math.max(b.hs, x.bat.hs);
      ['balls', 'runs', 'wkts', 'dots'].forEach(k => { w[k] += x.bowl[k]; });
      const [bw, br] = w.best.split('/').map(Number), [xw, xr] = x.bowl.best.split('/').map(Number);
      if (xw > bw || (xw === bw && xr < br && xw > 0)) w.best = x.bowl.best;
    });
    return {
      matches, motm,
      bat: { ...b, avg: b.outs ? +(b.runs / b.outs).toFixed(2) : null, sr: b.balls ? +(b.runs / b.balls * 100).toFixed(2) : null },
      bowl: { ...w, overs: `${Math.floor(w.balls / 6)}.${w.balls % 6}`, econ: w.balls ? +(w.runs / (w.balls / 6)).toFixed(2) : null, avg: w.wkts ? +(w.runs / w.wkts).toFixed(2) : null }
    };
  };
  return { season: agg(p.seasons[season] ? [season] : []), career: agg(upTo) };
}

function sample(a, k) { return a + k; }

/** Engine profile: outcome histograms by phase (season x2 + earlier career x1). Pure counts of real balls. */
function simProfile(p, season) {
  const earlier = Object.keys(p.seasons).filter(s => s < season);
  const cur = p.seasons[season];
  const mix = key => {
    const out = {};
    ['pp', 'mid', 'death'].forEach(ph => {
      out[ph] = sumHist([
        ...(cur ? [[cur[key].hist, 2]] : []),
        ...earlier.map(s => [p.seasons[s][key].hist, 1])
      ], ph);
    });
    return out;
  };
  const bowlAll = [...(cur ? [cur] : []), ...earlier.map(s => p.seasons[s])];
  let balls = 0, wides = 0, nbs = 0;
  bowlAll.forEach(x => { balls += x.bowl.balls; wides += x.bowl.wides; nbs += x.bowl.noballs; });
  return { bat: mix('bat'), bowl: mix('bowl'), bowlBalls: balls, wides, noballs: nbs };
}

const LEGENDS = 'legends';

function buildPool(season = LATEST) {
  if (season === LEGENDS) return buildLegends();
  const list = buildSeason(season);
  // household names who did not play that season (e.g. MS Dhoni) are always auctionable at their peak season
  const have = new Set(list.map(p => p.name));
  let nextId = list.reduce((m, p) => Math.max(m, p.id), 0);
  buildLegends().filter(p => ICONS.has(p.name) && !have.has(p.name)).forEach(p => { p.id = ++nextId; list.push(p); });
  return list;
}

function buildSeason(season, only) {
  const prev = String(Number(season) - 1);
  const list = [];
  for (const p of (only || Object.values(RAW.players))) {
    const cur = p.seasons[season];
    if (!cur || cur.matches < 3) continue;
    const win = [cur, p.seasons[prev]].filter(Boolean);
    const batBalls = win.reduce((a, x) => a + x.bat.balls, 0);
    const bowlBalls = win.reduce((a, x) => a + x.bowl.balls, 0);
    const inns = win.reduce((a, x) => a + x.bat.inns, 0);
    const keeper = p.stumpings >= 2 && batBalls >= 60;
    const style = STYLE[p.name] || null;
    let role;
    if (keeper) role = 'Wicketkeeper';
    else if (bowlBalls >= 72 && batBalls >= 120) role = 'All-rounder';
    else if (bowlBalls >= 72 || (style && batBalls < 60)) role = 'Bowler';
    else role = 'Batsman';

    // mean batting position and death share
    let posSum = 0, posN = 0, deathBalls = 0;
    win.forEach(x => {
      Object.entries(x.bat.pos).forEach(([pos, n]) => { posSum += (+pos) * n; posN += n; });
      deathBalls += x.bat.phase.death.b;
    });
    const meanPos = posN ? posSum / posN : null;
    const cats = [];
    if (role === 'Wicketkeeper') cats.push('Wicketkeeper');
    if (role === 'All-rounder') cats.push('All-rounder');
    if (role !== 'Bowler' && meanPos !== null && inns >= 3) {
      if (meanPos <= 2.4) cats.push('Opener');
      else if (meanPos >= 4.5 && batBalls && deathBalls / batBalls >= 0.28) cats.push('Finisher');
      else cats.push('Middle-order');
    }
    if (role === 'Batsman') cats.unshift('Batsman');
    if (bowlBalls >= 72 && style) cats.push(STYLE_LABEL[style]);
    else if (role === 'Bowler') cats.push('Bowler');
    const firstSeason = Object.keys(p.seasons).sort()[0];
    if (firstSeason >= String(Number(season) - 2) ) cats.push('Emerging');

    const code = CUR.overseas[p.name] || 'IND';
    const totals = summarize(p, season);
    const impact = win.reduce((a, x) => a + x.bat.runs + x.bat.sixes * 2 + x.bowl.wkts * 22, 0);
    list.push({
      cricsheetId: p.id, name: p.name, countryCode: code, country: COUNTRY_NAMES[code] || code,
      nationalitySource: 'curated', role, categories: [...new Set(cats)], bowlingStyle: style,
      batPosition: meanPos ? +meanPos.toFixed(1) : null, impact, firstSeason, statSeason: season,
      teams: cur.teams, stats: totals, sim: simProfile(p, season)
    });
  }
  // simulation base-price tiers from recent impact (NOT real auction prices)
  list.sort((a, b) => b.impact - a.impact);
  list.forEach((p, i) => {
    const r = i / list.length;
    p.basePrice = r < 0.08 ? 200 : r < 0.2 ? 150 : r < 0.4 ? 100 : r < 0.7 ? 75 : 50;
    p.priceSource = 'simulation-tier';
  });
  list.sort((a, b) => a.name.localeCompare(b.name));
  list.forEach((p, i) => { p.id = i + 1; });
  return list;
}

// "Legends": every player is shown at his peak IPL season (2019+), so retired/famous names
// (Dhoni, Gayle, de Villiers, Raina, Russell, Warner...) can be auctioned. Stats are still exact.
// Household names kept even when their best season sits just under the quality bar.
const ICONS = new Set(["MS Dhoni", "CH Gayle", "SK Raina", "RR Pant", "MA Starc", "PJ Cummins", "Kuldeep Yadav", "KD Karthik", "AB de Villiers", "DA Warner", "KA Pollard", "DJ Bravo", "SL Malinga"]);
function buildLegends() {
  const lists = new Map();
  for (const p of Object.values(RAW.players)) {
    let best = null, bi = 0;
    for (const [s, x] of Object.entries(p.seasons)) {
      if (x.matches < 6) continue;
      const imp = x.bat.runs + x.bat.sixes * 2 + x.bowl.wkts * 22;
      if (imp > bi) { bi = imp; best = s; }
    }
    if (best) { if (!lists.has(best)) lists.set(best, []); lists.get(best).push(p); }
  }
  let all = [];
  for (const [s, ps] of lists) all = all.concat(buildSeason(s, ps));
  all.sort((a, b) => b.impact - a.impact);
  all = all.filter(p => p.impact >= 600 || ICONS.has(p.name));
  all.sort((a, b) => b.impact - a.impact);
  all.forEach((p, i) => { const r = i / all.length; p.basePrice = r < 0.08 ? 200 : r < 0.2 ? 150 : r < 0.4 ? 100 : r < 0.7 ? 75 : 50; p.priceSource = 'simulation-tier'; });
  all.sort((a, b) => a.name.localeCompare(b.name));
  all.forEach((p, i) => { p.id = i + 1; });
  return all;
}

const venues = Object.entries(RAW.venues)
  .filter(([, v]) => v.matches >= 10)
  .map(([name, v]) => ({
    name, city: v.city, matches: v.matches,
    firstInnAvg: Math.round(v.firstRuns / v.firstInns),
    runRate: +(v.runs / v.balls * 6).toFixed(2),
    sixRate: v.sixes / v.balls, fourRate: v.fours / v.balls, wicketRate: v.wkts / v.balls
  })).sort((a, b) => b.matches - a.matches);

const leagueVenue = (() => {
  let runs = 0, balls = 0, sixes = 0, fours = 0, wkts = 0;
  Object.values(RAW.venues).forEach(v => { runs += v.runs; balls += v.balls; sixes += v.sixes; fours += v.fours; wkts += v.wkts; });
  return { runRate: runs / balls * 6, sixRate: sixes / balls, fourRate: fours / balls, wicketRate: wkts / balls };
})();

module.exports = {
  ICONS,
  buildPool, LEGENDS, seasons, LATEST, venues, leagueVenue, league: RAW.league, source: RAW.source, matchesUsed: RAW.matchesUsed,
  attribution: 'Ball-by-ball data: Cricsheet.org, ODC-By 1.0 licence.', COUNTRY_NAMES
};

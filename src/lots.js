'use strict';

/**
 * Auction lot planning: how many players go under the hammer, which ones, and in what order.
 *
 * Categories (each player belongs to exactly one, first match wins):
 *   top      - elite: highest real-impact players (top ~22% of the pool, at least 3)
 *   uncapped - PROXY: Indian players with a short IPL career (<= 30 matches). The Cricsheet data has no
 *              international-cap information, so this is an approximation, not an official cap record.
 *   emerging - young / recent IPL debut (data category "Emerging"), not already above
 *   indian   - every other Indian player
 *   regular  - everyone else (overseas)
 */

const crypto = require('crypto');

const CATEGORIES = ['top', 'emerging', 'uncapped', 'indian', 'regular'];
const LABELS = { top: 'Top Player', emerging: 'Emerging', uncapped: 'Uncapped', indian: 'Indian', regular: 'Regular' };
// share of the lot each category aims for (re-balanced when a category has too few players)
const SHARE = { top: 0.25, emerging: 0.2, uncapped: 0.15, indian: 0.25, regular: 0.15 };
const UNCAPPED_MAX_MATCHES = 30;

const { ICONS } = require('./iplData');
const defaultRand = n => crypto.randomInt(n);
function shuffle(arr, rand = defaultRand) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const score = p => (p.impact != null ? p.impact : (p.basePrice || 0));
const isIndian = p => p.countryCode === 'IND' || p.country === 'India';

/** Auction size for the number of participating teams: 4 -> 70, 5 -> 78, 8 -> 100, 10 -> 115. */
function lotSizeFor(teams, { minSquad = 11, poolSize = Infinity, stars = 0 } = {}) {
  // every mandatory star must fit in the lot (plus room for others), so the lot grows when there are more stars than slots
  const wanted = Math.max(Math.round(40 + 7.5 * teams), teams * minSquad + 10, stars ? stars + 12 : 0);
  return Math.max(1, Math.min(wanted, poolSize));
}

function categorize(pool) {
  const ranked = [...pool].sort((a, b) => score(b) - score(a) || a.id - b.id);
  const nTop = Math.max(Math.min(3, pool.length), Math.round(pool.length * 0.22));
  const top = new Set(ranked.slice(0, nTop).map(p => p.id));
  const cat = {};
  pool.forEach(p => {
    const career = p.stats && p.stats.career ? p.stats.career.matches : null;
    if (top.has(p.id) || ICONS.has(p.name)) cat[p.id] = 'top';        // icons (Dhoni, Gayle...) are always elite
    else if (isIndian(p) && career !== null && career <= UNCAPPED_MAX_MATCHES) cat[p.id] = 'uncapped';
    else if ((p.categories || []).includes('Emerging')) cat[p.id] = 'emerging';
    else if (isIndian(p)) cat[p.id] = 'indian';
    else cat[p.id] = 'regular';
  });
  return cat;
}

/**
 * Pick `size` players with fair coverage of every category. The best players of a category are
 * always taken first for `top` (so elite players are never dropped); other categories are random.
 */
function selectLot(pool, size, rand = defaultRand, cat = categorize(pool)) {
  if (size >= pool.length) return [...pool];
  // mandatory stars (p.star) always make the lot; the rest of the lot is drawn from everyone else
  const must = pool.filter(p => p.star);
  if (must.length) {
    const rest = pool.filter(p => !p.star);
    return [...must, ...selectLot(rest, Math.max(0, size - must.length), rand, cat)];
  }
  const groups = Object.fromEntries(CATEGORIES.map(c => [c, []]));
  pool.forEach(p => groups[cat[p.id]].push(p));
  groups.top.sort((a, b) => (ICONS.has(b.name) - ICONS.has(a.name)) || score(b) - score(a));   // icons are never cut
  CATEGORIES.filter(c => c !== 'top').forEach(c => { groups[c] = shuffle(groups[c], rand); });

  const take = Object.fromEntries(CATEGORIES.map(c => [c, Math.min(groups[c].length, Math.round(size * SHARE[c]))]));
  let have = CATEGORIES.reduce((a, c) => a + take[c], 0);
  // fill any shortfall (or trim any excess) one player at a time, favouring the largest leftovers
  while (have < size) {
    const c = CATEGORIES.filter(k => take[k] < groups[k].length).sort((a, b) => (groups[b].length - take[b]) - (groups[a].length - take[a]))[0];
    if (!c) break;
    take[c]++; have++;
  }
  while (have > size) {
    const c = CATEGORIES.filter(k => take[k] > 0).sort((a, b) => take[b] - take[a])[0];
    take[c]--; have--;
  }
  return CATEGORIES.flatMap(c => groups[c].slice(0, take[c]));
}

/**
 * Order the lot: the marquee set (best players) first, then categories rotate at random. The next
 * category is drawn weighted by how many players it still has, and never repeats the previous one
 * while another category has players left - unpredictable but balanced.
 */
function buildQueue(players, nMarquee = 0, rand = defaultRand, cat = categorize(players)) {
  const ranked = [...players].sort((a, b) => score(b) - score(a));
  const marquee = ranked.slice(0, nMarquee).map(p => p.id);
  const mset = new Set(marquee);
  const buckets = Object.fromEntries(CATEGORIES.map(c => [c, []]));
  shuffle(players.filter(p => !mset.has(p.id)), rand).forEach(p => buckets[cat[p.id]].push(p.id));
  const order = shuffle(marquee, rand);
  let last = null;
  for (;;) {
    let avail = CATEGORIES.filter(c => buckets[c].length);
    if (!avail.length) break;
    if (avail.length > 1 && last) avail = avail.filter(c => c !== last);
    const total = avail.reduce((a, c) => a + buckets[c].length, 0);
    let r = rand(total), pick = avail[0];
    for (const c of avail) { r -= buckets[c].length; if (r < 0) { pick = c; break; } }
    order.push(buckets[pick].shift());
    last = pick;
  }
  return { order, marquee: mset, categories: cat };
}

module.exports = { CATEGORIES, LABELS, lotSizeFor, categorize, selectLot, buildQueue };

'use strict';
/**
 * Player photo resolution. Order:
 *   1. your own file in public/players/<slug>.(jpg|jpeg|png|webp)   (host supplied, always wins)
 *   2. a VERIFIED image from the image research system (player_images, status 'approved', stored on our side)
 *   3. none -> the client shows the generated avatar / placeholder
 * Unverified or uncertain images are never returned. Optional credits for local files: public/players/credits.json
 */
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, '..', 'public', 'players');
const slug = name => String(name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function scan() {
  const files = {};
  try { fs.readdirSync(DIR).forEach(f => { const m = /^(.+)\.(jpe?g|png|webp)$/i.exec(f); if (m) files[m[1].toLowerCase()] = f; }); } catch (e) { /* folder missing */ }
  let credits = {}; try { credits = JSON.parse(fs.readFileSync(path.join(DIR, 'credits.json'), 'utf8')); } catch (e) { /* optional */ }
  return { files, credits };
}
let cache = scan();
let verified = {};        // player name -> { u, a, l, f }   set by the image research system

function photoFor(name) {
  const s = slug(name), f = cache.files[s];
  if (f) return { u: '/players/' + encodeURIComponent(f), a: cache.credits[s] || 'Provided by the game host', l: '', f: null, local: true };
  return verified[name] || null;
}
/** photos the client may show for these names (host-supplied local files win over verified ones) */
function index(names) {
  const out = {};
  (names || Object.keys(verified)).forEach(n => { const p = photoFor(n); if (p) out[n] = p; });
  return out;
}
module.exports = { photoFor, slug, index, setIndex: m => { verified = m || {}; }, rescan: () => { cache = scan(); } };

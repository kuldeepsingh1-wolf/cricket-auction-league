'use strict';
/**
 * Player photo resolution. Order: your own file in public/players/<slug>.(jpg|jpeg|png|webp)  ->  free Wikimedia photo
 * (data/photos.json)  ->  none (the client shows the generated avatar).
 * Only add photos you have the rights to use. Optional credits: public/players/credits.json  { "<slug>": "Photographer / licence" }.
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

function photoFor(name, wiki = {}) {
  const s = slug(name), f = cache.files[s];
  if (f) return { u: '/players/' + encodeURIComponent(f), a: cache.credits[s] || 'Provided by the game host', l: '', f: null, local: true };
  const w = wiki[name];
  return w ? { u: w.thumb, a: String(w.author).slice(0, 60), l: w.license, f: w.file } : null;
}
module.exports = { photoFor, slug, rescan: () => { cache = scan(); } };

'use strict';
// Builds PLAYERS.html: every auctionable player (Legends pool + latest season) with photo, role, country and credit.
const fs = require('fs'), path = require('path');
const ipl = require('../src/iplData');
let photos = {}; try { photos = require('../data/photos.json'); } catch (e) { /* none yet */ }
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const seen = new Map();
[ipl.LEGENDS, ipl.LATEST].forEach(s => ipl.buildPool(s).forEach(p => { if (!seen.has(p.name)) seen.set(p.name, p); }));
const list = [...seen.values()].sort((a, b) => (!!photos[b.name] - !!photos[a.name]) || a.name.localeCompare(b.name));
const withPhoto = list.filter(p => photos[p.name]).length;
const card = p => { const ph = photos[p.name]; const ini = p.name.split(' ').map(x => x[0]).slice(0, 2).join('');
  return `<div class="c"><div class="im">${ph ? `<img src="${esc(ph.thumb)}" alt="${esc(p.name)}" loading="lazy" referrerpolicy="no-referrer">` : `<span>${esc(ini)}</span>`}</div><b>${esc(p.name)}</b><small>${esc(p.role)} · ${esc(p.country)}</small>${ph ? `<a href="${esc(ph.file)}" target="_blank" rel="noopener">${esc(String(ph.author).slice(0, 40))}, ${esc(ph.license)}</a>` : '<em>no free photo</em>'}</div>`; };
fs.writeFileSync(path.join(__dirname, '..', 'PLAYERS.html'), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Players</title>
<style>body{font-family:system-ui,sans-serif;background:#07140d;color:#eaf5ee;margin:0;padding:18px}h1{margin:0 0 4px}p{opacity:.7;margin:0 0 16px}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}.c{background:#0e2418;border:1px solid #1d4430;border-radius:12px;padding:10px;text-align:center;display:flex;flex-direction:column;gap:3px}.im{width:96px;height:96px;margin:0 auto 4px;border-radius:50%;overflow:hidden;background:#17382a;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:700;color:#d4a017}.im img{width:100%;height:100%;object-fit:cover;object-position:top}small{opacity:.7}a{color:#8fb;font-size:10px;opacity:.7;word-break:break-word}em{font-size:10px;opacity:.4}</style>
<h1>Cricket Auction League - players</h1><p>${list.length} players · ${withPhoto} with a free-licence photo (Wikimedia Commons; credits under each photo)</p><div class="g">${list.map(card).join('')}</div>`);
console.log(list.length, 'players,', withPhoto, 'with photos');

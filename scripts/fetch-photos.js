'use strict';
/**
 * One-off lookup of FREELY LICENSED player photos on Wikipedia / Wikimedia Commons.
 * Writes data/photos.json: { "<player name>": { thumb, page, author, license, licenseUrl, file } }.
 * Only images whose licence is free (pilicense=free) are accepted, and the Wikipedia article must be about a cricketer.
 * Run: node scripts/fetch-photos.js        (resumes; existing entries are kept, use --retry-missing to retry misses)
 */
const fs = require('fs');
const path = require('path');
const ipl = require('../src/iplData');
const OUT = path.join(__dirname, '..', 'data', 'photos.json');
const UA = 'CricketAuctionLeague/1.0 (hobby project; photo lookup script)';
const API = 'https://en.wikipedia.org/w/api.php';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const strip = h => String(h || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const norm = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ');

async function api(params) {
  const url = API + '?' + new URLSearchParams({ format: 'json', origin: '*', ...params });
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    if (r.ok) return r.json();
    const wait = (+r.headers.get('retry-after') || 0) * 1000 || 8000 * (i + 1);   // be polite on 429
    await sleep(Math.min(wait, 60000));
  }
  throw new Error('API failed');
}

async function lookup(name) {
  // names are Cricsheet-style ("AD Russell", "Kuldeep Yadav"): match on surname + the first initial of the first name
  const parts = norm(name).trim().split(/\s+/), last = parts[parts.length - 1], first = parts[0], initial = first[0];
  for (const q of [`${name} cricketer`, `${parts.slice(-2).join(' ')} Indian Premier League cricketer`]) {
    const j = await api({ action: 'query', generator: 'search', gsrsearch: q, gsrlimit: '6', prop: 'pageimages|extracts|info', piprop: 'thumbnail|name', pithumbsize: '480', pilicense: 'free', exintro: '1', explaintext: '1', exlimit: 'max', inprop: 'url' });
    const pages = Object.values((j.query && j.query.pages) || {}).sort((x, y) => x.index - y.index);
    for (const p of pages) {
      const tw = norm(p.title).trim().split(/\s+/);
      if (!tw.includes(last) || !/cricket/i.test(p.extract || '')) continue;
      if (first.length > 2 ? !tw.includes(first) && !tw[0].startsWith(first) : tw[0][0] !== initial) continue;
      if (!p.thumbnail || !p.pageimage) continue;
      const file = 'File:' + p.pageimage;
      const m = await api({ action: 'query', titles: file, prop: 'imageinfo', iiprop: 'extmetadata' });
      const info = Object.values(m.query.pages)[0].imageinfo, md = info && info[0].extmetadata;
      if (!md) continue;
      return { thumb: p.thumbnail.source, page: p.fullurl, file: 'https://commons.wikimedia.org/wiki/' + encodeURI(file.replace(/ /g, '_')),
        author: strip(md.Artist && md.Artist.value) || 'Unknown', license: strip(md.LicenseShortName && md.LicenseShortName.value) || 'Free licence', licenseUrl: md.LicenseUrl ? md.LicenseUrl.value : null, title: p.title };
    }
  }
  return null;
}

(async () => {
  const names = new Set();
  [ipl.LEGENDS, ipl.LATEST, ...ipl.seasons].forEach(s => ipl.buildPool(s).forEach(p => names.add(p.name)));   // Legends + latest season first
  const out = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
  const retry = process.argv.includes('--retry-missing');
  let n = 0;
  for (const name of [...names]) {
    if (name in out && (out[name] || !retry)) continue;
    try { out[name] = await lookup(name); } catch (e) { console.log('error', name, e.message); continue; }
    if (++n % 25 === 0) { fs.writeFileSync(OUT, JSON.stringify(out, null, 1)); console.log(n, 'looked up'); }
    await sleep(1200);
  }
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  const have = Object.values(out).filter(Boolean).length;
  console.log(`done: ${have} photos for ${Object.keys(out).length} players`);
})();

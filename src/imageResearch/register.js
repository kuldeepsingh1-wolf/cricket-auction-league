'use strict';
/** Cricsheet people register: Cricsheet player id -> ESPNcricinfo id(s). https://cricsheet.org/register/ (ODC-By). Cached on disk, refreshed weekly. */
const fs = require('fs');
const path = require('path');
const URL_ = 'https://cricsheet.org/register/people.csv';
const TTL = 7 * 24 * 3600 * 1000;

function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

function createRegister({ http, file }) {
  let map = null, loadedAt = 0;
  async function load() {
    if (map && Date.now() - loadedAt < TTL) return map;
    let text = null;
    const fresh = fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < TTL;
    if (!fresh) {
      try {
        const { buf } = await http.request(URL_, { maxBytes: 30 * 1024 * 1024 });
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, buf); text = buf.toString('utf8');
      } catch (e) { if (!fs.existsSync(file)) throw e; }   // stale copy is better than none
    }
    if (text === null) text = fs.readFileSync(file, 'utf8');
    const rows = parseCsv(text), head = rows[0], idCol = head.indexOf('identifier');
    const cols = head.map((h, i) => /^key_cricinfo(_\d+)?$/.test(h) ? i : -1).filter(i => i >= 0);
    map = new Map();
    for (const r of rows.slice(1)) { const ids = cols.map(i => (r[i] || '').trim()).filter(x => /^\d+$/.test(x)); if (r[idCol] && ids.length) map.set(r[idCol], ids); }
    loadedAt = Date.now();
    return map;
  }
  return { cricinfoIds: async key => (await load()).get(key) || [], parseCsv };
}
module.exports = { createRegister, parseCsv };

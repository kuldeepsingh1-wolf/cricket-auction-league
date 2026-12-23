'use strict';
// Writes public/players/FILENAMES.txt: the exact file name to use for every auctionable player (and whether one exists).
const fs = require('fs'), path = require('path');
const ipl = require('../src/iplData'); const { photoFor, slug } = require('../src/photos');
const seen = new Map();
[ipl.LEGENDS, ipl.LATEST].forEach(s => ipl.buildPool(s).forEach(p => { if (!seen.has(p.name)) seen.set(p.name, p); }));
const rows = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)).map(p => { const ph = photoFor(p.name, {}); return (ph && ph.local ? '[have] ' : '[need] ') + slug(p.name) + '.jpg   <- ' + p.name + ' (' + p.role + ', ' + p.country + ')'; });
fs.writeFileSync(path.join(__dirname, '..', 'public', 'players', 'FILENAMES.txt'), 'Put photos here named exactly like this (.jpg, .jpeg, .png or .webp). Square-ish, face near the top, ~400px.\n\n' + rows.join('\n') + '\n');
console.log(rows.length, 'players listed;', rows.filter(r => r.startsWith('[have]')).length, 'have a local photo');

'use strict';
/* Image research system: identity rules, licence rules, dedupe, retries, admin API, serving. All network is faked. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');
const { createHttp } = require('../src/imageResearch/http');
const { nameCompatible, licenceAllowed } = require('../src/imageResearch/wikimedia');
const { parseCsv } = require('../src/imageResearch/register');
const photos = require('../src/photos');
const ok = m => console.log('  ok -', m);

/* ---------- pure rules ---------- */
{
  assert(nameCompatible('V Kohli', 'Virat Kohli'));
  assert(nameCompatible('MS Dhoni', 'Mahendra Singh Dhoni'));
  assert(nameCompatible('AB de Villiers', 'AB de Villiers'));
  assert(nameCompatible('Q de Kock', 'Quinton de Kock'));
  assert(nameCompatible('Rashid Khan', 'Rashid Khan'));
  assert(!nameCompatible('V Kohli', 'Anushka Sharma'), 'different surname');
  assert(!nameCompatible('R Sharma', 'Rohit Kumar'), 'surname mismatch');
  assert(!nameCompatible('S Kohli', 'Virat Kohli'), 'initial mismatch');
  ['CC BY-SA 4.0', 'CC BY 2.0', 'CC0', 'Public domain', 'PD-US', 'CC BY-SA 3.0'].forEach(l => assert(licenceAllowed(l), l));
  ['CC BY-NC 4.0', 'CC BY-ND 2.0', 'Fair use', 'All rights reserved', '', 'Copyrighted free use', 'CC BY-NC-SA 3.0'].forEach(l => assert(!licenceAllowed(l), l));
  assert(!licenceAllowed('GODL-India'), 'not accepted unless the operator opts in');
  process.env.IMAGE_EXTRA_LICENSES = 'GODL-India'; assert(licenceAllowed('GODL-India')); assert(!licenceAllowed('CC BY-NC 4.0')); delete process.env.IMAGE_EXTRA_LICENSES;
  assert.deepStrictEqual(parseCsv('a,b\n1,"x,y"\n2,"q""r"\n'), [['a', 'b'], ['1', 'x,y'], ['2', 'q"r']]);
  ok('name matching, licence allow-list, csv parsing');
}

/* ---------- http client: backoff, Retry-After, cache, redirects ---------- */
(async () => {
  {
    let n = 0; const waits = [];
    const f = async () => { n++; return n < 3 ? new Response('slow down', { status: 429, headers: { 'retry-after': '2' } }) : new Response('{"a":1}', { status: 200 }); };
    const http = createHttp({ fetchImpl: f, gaps: {}, defaultGap: 0, wait: async ms => { waits.push(ms); } });
    assert.deepStrictEqual(await http.getJson('https://example.org/x'), { a: 1 });
    assert.strictEqual(n, 3, 'retried twice on 429');
    const f404 = async () => new Response('no', { status: 404 });
    await assert.rejects(createHttp({ fetchImpl: f404, gaps: {}, defaultGap: 0 }).getJson('https://example.org/y'), /404/);
    ok('http client retries on 429 and honours Retry-After, fails fast on 404');
  }

  /* ---------- fake world ---------- */
  const players = [
    ['k1', 'V Kohli', 'c1'], ['k2', 'MS Dhoni', 'c2'], ['k3', 'A Mishra', 'c3'], ['k4', 'X NoId', null], ['k5', 'N Licence', 'c5'], ['k6', 'T Twin', 'c6'],
    ['k7', 'D Dupe', 'c7'], ['k8', 'F Flaky', 'c8'], ['k9', 'H Human', 'c9'], ['k10', 'S Small', 'c10']
  ].map(([key, name, c]) => ({ key, name, country: 'India', c }));
  const jpeg = tag => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF-' + tag + '-'.repeat(40))]);
  const world = {
    items: {            // cricinfo id -> Wikidata items
      c1: [{ q: 'Q1', label: 'Virat Kohli', files: ['Virat Kohli.jpg'] }],
      c2: [{ q: 'Q2', label: 'Mahendra Singh Dhoni', files: ['MS Dhoni.jpg'] }],
      c3: [{ q: 'Q3', label: 'Totally Different', files: ['Mishra.jpg'] }],          // name mismatch -> review only
      c5: [{ q: 'Q5', label: 'N Licence', files: ['Nc.jpg'] }],
      c6: [{ q: 'Q6a', label: 'T Twin', files: ['Twin.jpg'] }, { q: 'Q6b', label: 'T Twin', files: ['Twin2.jpg'] }],
      c7: [{ q: 'Q7', label: 'D Dupe', files: ['Dupe.jpg'] }],                       // same bytes as Kohli
      c8: [{ q: 'Q8', label: 'F Flaky', files: ['Flaky.jpg'] }],
      c9: [{ q: 'Q9', label: 'H Human', files: ['H.jpg'], cricketer: false }],
      c10: [{ q: 'Q10', label: 'S Small', files: ['Small.jpg'] }]
    },
    files: {
      'Virat Kohli.jpg': { lic: 'CC BY-SA 4.0', w: 800, h: 1000, tag: 'kohli' }, 'MS Dhoni.jpg': { lic: 'CC BY 2.0', w: 640, h: 900, tag: 'dhoni' },
      'Mishra.jpg': { lic: 'CC BY-SA 4.0', w: 800, h: 1000, tag: 'mishra' }, 'Nc.jpg': { lic: 'CC BY-NC 4.0', w: 800, h: 1000, tag: 'nc' },
      'Twin.jpg': { lic: 'CC0', w: 800, h: 1000, tag: 't1' }, 'Twin2.jpg': { lic: 'CC0', w: 800, h: 1000, tag: 't2' },
      'Dupe.jpg': { lic: 'CC0', w: 800, h: 1000, tag: 'kohli' }, 'Flaky.jpg': { lic: 'CC0', w: 800, h: 1000, tag: 'flaky' },
      'H.jpg': { lic: 'CC0', w: 800, h: 1000, tag: 'h' }, 'Small.jpg': { lic: 'CC0', w: 90, h: 120, tag: 'small' },
      'New Kohli.jpg': { lic: 'CC BY 4.0', w: 900, h: 1100, tag: 'newkohli' }
    },
    flakyDown: true, calls: { sparql: 0, commons: 0, img: 0 }
  };
  const fileOf = u => decodeURIComponent(u.split('/').pop().replace(/^\d+px-/, ''));
  const fake = async (url, init) => {
    const u = new URL(url);
    if (u.host === 'query.wikidata.org') {
      world.calls.sparql++;
      const q = u.searchParams.get('query'), ids = [...q.matchAll(/"(\d+)"/g)].map(m => 'c' + m[1]);
      const bindings = [];
      ids.forEach(cid => (world.items[cid] || []).forEach(it => (it.files.length ? it.files : [null]).forEach(f => bindings.push({
        cid: { value: cid.slice(1) }, item: { value: 'http://www.wikidata.org/entity/' + it.q }, itemLabel: { value: it.label },
        ...(f ? { image: { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(f.replace(/ /g, '_')) } } : {}),
        human: { value: 'true' }, cricketer: { value: it.cricketer === false ? 'false' : 'true' } }))));
      return new Response(JSON.stringify({ results: { bindings } }), { status: 200 });
    }
    if (u.host === 'commons.wikimedia.org') {
      world.calls.commons++;
      const pages = {};
      u.searchParams.get('titles').split('|').forEach((t, i) => {
        const f = world.files[t.replace(/^File:/, '')];
        pages[i] = f ? { title: t, imageinfo: [{ url: 'https://upload.wikimedia.org/orig/' + encodeURIComponent(t.slice(5)), thumburl: 'https://upload.wikimedia.org/thumb/600px-' + encodeURIComponent(t.slice(5)), mime: 'image/jpeg', width: f.w, height: f.h,
          descriptionurl: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(t.replace(/ /g, '_')), extmetadata: { LicenseShortName: { value: f.lic }, LicenseUrl: { value: 'https://creativecommons.org/' }, Artist: { value: '<a href="x">Jane Photographer</a>' } } }] } : { title: t, missing: '' };
      });
      return new Response(JSON.stringify({ query: { pages } }), { status: 200 });
    }
    if (u.host === 'upload.wikimedia.org') {
      world.calls.img++;
      const f = fileOf(u.pathname), meta = world.files[f];
      if (f === 'Flaky.jpg' && world.flakyDown) return new Response('boom', { status: 500 });
      if (!meta) return new Response('no', { status: 404 });
      return new Response(jpeg(meta.tag), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }
    if (u.host === 'img.example.com') return new Response(jpeg('manual'), { status: 200 });
    return new Response('?', { status: 404 });
  };

  const imageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-img-'));
  const regMap = Object.fromEntries(players.filter(p => p.c).map(p => [p.key, [p.c.slice(1)]]));
  const srv = createServer({ dbPath: ':memory:', images: {
    imageDir, getPlayers: () => players, register: { cricinfoIds: async k => regMap[k] || [] }, adminToken: 'sekret',
    httpOptions: { fetchImpl: fake, gaps: {}, defaultGap: 0, retries: 0, wait: async () => {} }
  } });
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const adm = (p, method = 'GET', body, tok = 'sekret') => fetch(base + '/api/admin/images' + p, { method, headers: { 'x-admin-token': tok, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async r => ({ status: r.status, body: await r.json() }));
  const row = async k => (await adm('/?q=' + k)).body.rows.find(r => r.player_key === k);
  const waitIdle = async () => { for (let i = 0; i < 200; i++) { const s = (await adm('/summary')).body; if (!s.job.running) return s; await new Promise(r => setTimeout(r, 10)); } throw new Error('job did not finish'); };

  try {
    /* ---------- auth ---------- */
    assert.strictEqual((await adm('/summary', 'GET', null, 'nope')).status, 401);
    assert.strictEqual((await adm('/summary', 'GET', null, '')).status, 401);
    ok('admin API rejects a missing/wrong token');

    /* ---------- registry reuse: one row per existing player, no duplicates ---------- */
    let s = (await adm('/summary')).body;
    assert.strictEqual(s.total, players.length);
    srv.images.researcher.syncRegistry(); srv.images.researcher.syncRegistry();
    assert.strictEqual((await adm('/summary')).body.total, players.length, 'syncing twice never duplicates a player');
    ok('registry mirrors the existing player list without duplicates');

    /* ---------- search missing ---------- */
    assert.strictEqual((await adm('/search-missing', 'POST', {})).body.started, true);
    s = await waitIdle();
    const st = async k => (await row(k));
    assert.strictEqual((await st('k1')).status, 'approved', 'id + name + licence match -> auto approved');
    assert.strictEqual((await st('k2')).status, 'approved', 'initials resolved: MS Dhoni');
    const k3 = await st('k3');
    assert.strictEqual(k3.status, 'review'); assert(k3.confidence < 0.9, 'name mismatch is never high confidence');
    assert.strictEqual((await st('k4')).status, 'not_found'); assert(/no Cricinfo id/.test((await st('k4')).last_error));
    assert.strictEqual((await st('k5')).status, 'not_found'); assert(/no freely licensed/.test((await st('k5')).last_error));
    assert.strictEqual((await st('k6')).status, 'not_found'); assert(/ambiguous/.test((await st('k6')).last_error));
    const k7 = await st('k7');
    assert.strictEqual(k7.status, 'review'); assert(/duplicate/.test(k7.last_error), 'same image as another player is never auto-assigned');
    assert.strictEqual((await st('k8')).status, 'failed');
    assert.strictEqual((await st('k9')).status, 'not_found'); assert(/not a human cricketer/.test((await st('k9')).last_error));
    assert.strictEqual((await st('k10')).status, 'not_found'); assert(/too small/.test((await st('k10')).last_error));
    assert.strictEqual(s.withPhoto, 2); assert.strictEqual(s.pendingVerification, 2); assert.strictEqual(s.failed, 6);
    assert(s.licenses.find(l => l.k === 'CC BY-SA 4.0') && s.sources.find(l => l.k === 'Wikimedia Commons'));
    assert(s.logs.some(l => l.level === 'error'), 'errors are logged');
    ok('identity, licence, size, duplicate, ambiguity and failure rules all enforced');
    assert(world.calls.sparql <= 1 && world.calls.commons <= 1, 'lookups are batched');
    ok(`batched: ${world.calls.sparql} SPARQL + ${world.calls.commons} Commons request for ${players.length} players`);

    /* ---------- stored permanently, served by us ---------- */
    const k1 = await st('k1');
    assert(/^\/player-images\/k1-[0-9a-f]{10}\.jpg$/.test(k1.image_url));
    assert(fs.existsSync(path.join(imageDir, k1.file)));
    assert.strictEqual(k1.license, 'CC BY-SA 4.0'); assert.strictEqual(k1.author, 'Jane Photographer'); assert(k1.sha256 && k1.last_verified);
    const img = await fetch(base + k1.image_url); assert.strictEqual(img.status, 200); assert.strictEqual((await img.arrayBuffer()).byteLength, jpeg('kohli').length);
    assert(/immutable/.test(img.headers.get('cache-control')));
    ok('image stored on our side with licence/author/hash and served with immutable caching');

    /* ---------- integration: only verified photos reach the app ---------- */
    const pub = await (await fetch(base + '/api/photos')).json();
    assert(pub.photos['V Kohli'] && pub.photos['MS Dhoni']);
    assert(!pub.photos['A Mishra'] && !pub.photos['D Dupe'], 'review candidates are not shown');
    assert.strictEqual(photos.photoFor('V Kohli').l, 'CC BY-SA 4.0');
    assert.strictEqual(photos.photoFor('A Mishra'), null, 'uncertain -> placeholder');
    ok('/api/photos and photoFor() expose approved images only');

    /* ---------- no repeat requests when nothing is eligible ---------- */
    const before = JSON.stringify(world.calls);
    await adm('/search-missing', 'POST', {}); await waitIdle();
    assert.strictEqual(JSON.stringify(world.calls), before, 'finished/failed-with-backoff players are not re-requested');
    ok('repeat run makes no provider requests (backoff + not_found cool-down)');

    /* ---------- retry failed ---------- */
    world.flakyDown = false;
    await adm('/retry-failed', 'POST', {}); await waitIdle();
    assert.strictEqual((await st('k8')).status, 'approved', 'recovered after provider came back');
    ok('Retry Failed Searches recovers transient failures');

    /* ---------- approve / reject / bulk ---------- */
    assert.strictEqual((await adm('/k3/approve', 'POST', {})).status, 200);
    assert.strictEqual((await st('k3')).status, 'approved');
    assert.strictEqual((await adm('/k4/approve', 'POST', {})).status, 400, 'cannot approve a player with no image');
    await adm('/k7/reject', 'POST', {}); assert.strictEqual((await st('k7')).status, 'rejected');
    await adm('/k7/research', 'POST', {});
    assert.strictEqual((await st('k7')).status, 'review', 'explicit re-search is allowed');
    assert.strictEqual((await adm('/approve-high', 'POST', {})).body.approved, 0, 'duplicates are never bulk-approved');
    ok('manual approve/reject, bulk approve skips duplicates');

    /* ---------- replace ---------- */
    let r = await adm('/k1/replace', 'POST', { url: 'https://commons.wikimedia.org/wiki/File:New_Kohli.jpg' });
    assert.strictEqual(r.status, 200);
    const k1b = await st('k1'); assert.notStrictEqual(k1b.file, k1.file); assert.strictEqual(k1b.license, 'CC BY 4.0'); assert.strictEqual(k1b.match_method, 'manual');
    await new Promise(r => setTimeout(r, 50)); assert(!fs.existsSync(path.join(imageDir, k1.file)), 'old file removed');
    assert.strictEqual((await adm('/k1/replace', 'POST', { url: 'http://commons.wikimedia.org/wiki/File:x.jpg' })).status, 400, 'http rejected');
    assert.strictEqual((await adm('/k1/replace', 'POST', { url: 'https://127.0.0.1/a.jpg', license: 'x1' })).status, 400, 'private host rejected');
    assert.strictEqual((await adm('/k1/replace', 'POST', { url: 'https://img.example.com/a.jpg' })).status, 400, 'non-Commons needs attested licence');
    assert.strictEqual((await adm('/k4/replace', 'POST', { url: 'https://img.example.com/a.jpg', license: 'Licensed from Agency', author: 'Agency', source: 'Agency' })).status, 200);
    assert.strictEqual((await st('k4')).license, 'Licensed from Agency');
    assert.strictEqual((await adm('/k2/replace', 'POST', { url: 'https://img.example.com/a.jpg', license: 'Licensed' })).status, 409, 'same image on two players refused');
    ok('Replace Image: licence-checked, https only, no private hosts, no duplicates');

    /* ---------- verify images ---------- */
    fs.rmSync(path.join(imageDir, (await st('k2')).file));
    world.files['MS Dhoni.jpg'].lic = 'CC BY-NC 2.0';        // licence changed upstream
    world.files['Virat Kohli.jpg'].lic = 'CC BY 4.0';
    await adm('/verify', 'POST', {}); await waitIdle();
    assert.strictEqual((await st('k2')).status, 'rejected', 'licence revoked -> image pulled');
    assert((await st('k2')).last_error.includes('licence no longer allowed'));
    assert.strictEqual((await fetch(base + '/api/photos').then(r => r.json())).photos['MS Dhoni'], undefined);
    ok('Verify Images pulls images whose licence changed');
    world.files['New Kohli.jpg'].lic = 'CC BY 4.0';
    fs.rmSync(path.join(imageDir, (await st('k1')).file));
    await adm('/verify', 'POST', {}); await waitIdle();
    assert(fs.existsSync(path.join(imageDir, (await st('k1')).file)), 'missing cached file is re-downloaded');
    ok('Verify Images repairs a missing cached file');

    /* ---------- background job ---------- */
    srv.images.store.update('k10', { status: 'pending' });
    srv.images.startJob({ firstDelayMs: 10, everyMs: 3600000 });
    await new Promise(r => setTimeout(r, 300)); await waitIdle();
    assert.strictEqual((await st('k10')).status, 'not_found');
    ok('background job picks up pending players on its own');
  } finally { await srv.close(); fs.rmSync(imageDir, { recursive: true, force: true }); }
  console.log('images.test.js passed');
})().catch(e => { console.error(e); process.exit(1); });

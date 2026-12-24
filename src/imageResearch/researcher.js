'use strict';
/**
 * The research pipeline. Identity is established ONLY through ids:
 *   Cricsheet id -> Cricinfo id (register) -> Wikidata item (P2697) -> human + cricketer + name check -> Commons image (P18).
 * Anything ambiguous or unverifiable is never auto-assigned.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { nameCompatible } = require('./wikimedia');

const HIGH = 0.9, MIN_WIDTH = 200, RETRY_FAILED_MS = [1, 6, 24].map(h => h * 3600e3), RETRY_MISSING_MS = 14 * 24 * 3600e3, BATCH = 40;
const sniff = b => b.length > 12 && (b[0] === 0xff && b[1] === 0xd8 ? 'jpg' : b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png' : b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' ? 'webp' : null);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function createResearcher({ store, http, register, wiki, imageDir, getPlayers, now = Date.now, autoApprove = process.env.AUTO_APPROVE !== '0' }) {
  fs.mkdirSync(imageDir, { recursive: true });
  const job = { running: false, task: null, startedAt: null, processed: 0, lastRun: null, lastError: null };
  let onChange = () => {};

  const syncRegistry = () => store.syncPlayers(getPlayers());
  const failBackoff = n => RETRY_FAILED_MS[Math.min(n, RETRY_FAILED_MS.length) - 1] || RETRY_FAILED_MS[0];

  function quality(info) {
    const portrait = info.height >= info.width * 0.9;
    return (info.width >= 400 ? 0.02 : 0.01) + (portrait ? 0.02 : 0);
  }

  /** Decide for one player given the Wikidata entities and Commons info. Returns {kind,...}. */
  function evaluate(row, entities, infoMap) {
    if (!entities || !entities.length) return { kind: 'not_found', reason: 'no Wikidata item for this Cricinfo id' };
    if (entities.length > 1) return { kind: 'not_found', reason: 'ambiguous: several Wikidata items share the Cricinfo id' };
    const e = entities[0];
    if (!e.human || !e.cricketer) return { kind: 'not_found', reason: `Wikidata ${e.item} is not a human cricketer` };
    if (!e.files.length) return { kind: 'not_found', reason: `Wikidata ${e.item} has no image`, wikidata: e.item };
    const infos = e.files.map(f => infoMap.get(f)).filter(i => i && !i.missing);
    if (!infos.length) return { kind: 'not_found', reason: 'image file missing on Commons', wikidata: e.item };
    const free = infos.filter(i => i.allowed && /^image\/(jpeg|png|webp)$/.test(i.mime));
    if (!free.length) return { kind: 'not_found', reason: `no freely licensed image (${infos.map(i => i.license || 'no licence').join(', ')})`, wikidata: e.item };
    const big = free.filter(i => i.width >= MIN_WIDTH);
    if (!big.length) return { kind: 'not_found', reason: 'image too small (<' + MIN_WIDTH + 'px)', wikidata: e.item };
    big.sort((a, b) => quality(b) - quality(a) || b.width - a.width);
    const info = big[0], nameOk = nameCompatible(row.name, e.label);
    const confidence = +(0.70 + 0.15 + (nameOk ? 0.10 : 0) + quality(info)).toFixed(3);
    return { kind: 'match', info, wikidata: e.item, confidence, method: 'cricinfo-id>wikidata' + (nameOk ? '+name' : ''), label: e.label, nameOk };
  }

  async function download(row, info) {
    const { buf } = await http.getBuffer(info.thumb);
    const ext = sniff(buf);
    if (!ext) throw new Error('downloaded file is not a JPEG/PNG/WebP image');
    return { buf, ext, hash: sha(buf) };
  }

  function saveFile(key, buf, ext, hash, oldFile) {
    const file = `${key}-${hash.slice(0, 10)}.${ext}`;
    fs.writeFileSync(path.join(imageDir, file), buf);
    if (oldFile && oldFile !== file) fs.rm(path.join(imageDir, oldFile), { force: true }, () => {});
    return file;
  }

  async function apply(row, ev, t) {
    const key = row.player_key, info = ev.info;
    const dupFile = store.byWikidata(ev.wikidata, key);          // same person recorded under two Cricsheet ids
    const dl = await download(row, info);
    const dup = store.byHash(dl.hash, key) || dupFile;
    const file = saveFile(key, dl.buf, dl.ext, dl.hash, row.file);
    let confidence = ev.confidence, status = autoApprove && confidence >= HIGH ? 'approved' : 'review', note = null;
    if (dup) { status = 'review'; confidence = Math.min(confidence, 0.5); note = `duplicate: same image/person as ${dup.player_key}`; }
    store.update(key, { status, confidence, match_method: ev.method, wikidata_id: ev.wikidata, source: 'Wikimedia Commons', source_page: info.page, source_file: info.name, original_url: info.url,
      file, image_url: '/player-images/' + file, sha256: dl.hash, width: info.width, height: info.height, author: info.author, license: info.license, license_url: info.licenseUrl,
      last_error: note, last_checked: t, last_verified: t, attempts: 0, approved_by: status === 'approved' ? 'auto' : null });
    store.log(key, note ? 'warn' : 'info', status, `${row.name}: ${info.name} (${info.license}) conf ${confidence}${note ? ' - ' + note : ''}`);
    return status;
  }

  /** Research up to `limit` eligible players (or explicit `keys`). Returns counts. */
  async function runBatch({ limit = BATCH, keys } = {}) {
    syncRegistry();
    const t = now();
    const rows = keys ? keys.map(store.get).filter(Boolean) : store.candidates(limit, t);
    const res = { processed: rows.length, approved: 0, review: 0, not_found: 0, failed: 0 };
    if (!rows.length) return res;
    const fail = (row, err, level = 'error') => {
      const attempts = (row.attempts || 0) + 1;
      store.update(row.player_key, { status: 'failed', attempts, last_error: String(err.message || err).slice(0, 300), last_checked: t, next_retry: t + failBackoff(attempts) });
      store.log(row.player_key, level, 'failed', `${row.name}: ${err.message || err}`); res.failed++;
    };
    const miss = (row, reason, wikidata) => {
      store.update(row.player_key, { status: 'not_found', last_error: reason, last_checked: t, next_retry: t + RETRY_MISSING_MS, attempts: 0, ...(wikidata ? { wikidata_id: wikidata } : {}) });
      store.log(row.player_key, 'info', 'not_found', `${row.name}: ${reason}`); res.not_found++;
    };
    // 1. ids
    const withId = [];
    try {
      for (const r of rows) {
        const ids = await register.cricinfoIds(r.player_key);
        if (!ids.length) miss(r, 'no Cricinfo id in the Cricsheet register (identity cannot be proven)');
        else if (ids.length > 1) miss(r, 'several Cricinfo ids in the register (ambiguous)');
        else { store.update(r.player_key, { cricinfo_id: ids[0] }); withId.push({ ...r, cricinfo_id: ids[0] }); }
      }
    } catch (e) { rows.filter(r => !withId.includes(r)).forEach(r => { if (store.get(r.player_key).status !== 'not_found') fail(r, e); }); return res; }
    if (!withId.length) return res;
    // 2. Wikidata + 3. Commons (batched)
    let ents, infos;
    try {
      ents = await wiki.entitiesByCricinfo([...new Set(withId.map(r => r.cricinfo_id))]);
      infos = await wiki.fileInfo([...new Set([...ents.values()].flat().flatMap(e => e.files))]);
    } catch (e) { withId.forEach(r => fail(r, e)); return res; }
    // 4. per player
    for (const row of withId) {
      try {
        const ev = evaluate(row, ents.get(row.cricinfo_id), infos);
        if (ev.kind !== 'match') { miss(row, ev.reason, ev.wikidata); continue; }
        const s = await apply(row, ev, t); res[s]++;
      } catch (e) { fail(row, e); }
    }
    store.pruneLogs();
    onChange();
    return res;
  }

  /** Run batches until nothing is eligible (the background job and the dashboard buttons use this). */
  async function runAll(task, opt = {}) {
    if (job.running) return { already: true, task: job.task };
    Object.assign(job, { running: true, task, startedAt: now(), processed: 0, lastError: null });
    try {
      for (let guard = 0; guard < 500; guard++) {
        if (!store.eligibleCount(now())) break;
        const r = await runBatch({ limit: opt.batch || BATCH });
        job.processed += r.processed;
        if (!r.processed) break;
      }
    } catch (e) { job.lastError = e.message; store.log(null, 'error', 'job', e.message); }
    finally { job.running = false; job.lastRun = now(); onChange(); }
    return { ok: true, processed: job.processed };
  }

  /** Re-check approved/review images: file present + hash intact + licence still valid on Commons. */
  async function verifyAll() {
    if (job.running) return { already: true };
    Object.assign(job, { running: true, task: 'verify', startedAt: now(), processed: 0, lastError: null });
    const out = { checked: 0, ok: 0, repaired: 0, revoked: 0, errors: 0 };
    try {
      const rows = store.verifiable(), t = now();
      const infos = await wiki.fileInfo([...new Set(rows.map(r => r.source_file))]);
      for (const r of rows) {
        out.checked++; job.processed++;
        const info = infos.get(r.source_file);
        try {
          if (!info || info.missing || !info.allowed) {
            store.update(r.player_key, { status: 'rejected', last_error: !info || info.missing ? 'source file removed from Commons' : `licence no longer allowed: ${info.license}`, last_verified: t });
            store.log(r.player_key, 'warn', 'revoked', r.name); out.revoked++; continue;
          }
          const p = r.file && path.join(imageDir, r.file);
          const intact = p && fs.existsSync(p) && sha(fs.readFileSync(p)) === r.sha256;
          if (!intact) {
            const dl = await download(r, info), file = saveFile(r.player_key, dl.buf, dl.ext, dl.hash, r.file);
            store.update(r.player_key, { file, image_url: '/player-images/' + file, sha256: dl.hash }); out.repaired++;
            store.log(r.player_key, 'info', 'repaired', r.name);
          }
          store.update(r.player_key, { last_verified: t, license: info.license, author: info.author }); out.ok++;
        } catch (e) { out.errors++; store.log(r.player_key, 'error', 'verify', `${r.name}: ${e.message}`); }
      }
    } catch (e) { job.lastError = e.message; store.log(null, 'error', 'verify', e.message); out.errors++; }
    finally { job.running = false; job.lastRun = now(); onChange(); }
    return out;
  }

  function approve(key, by = 'admin') {
    const r = store.get(key);
    if (!r || !r.image_url) throw Object.assign(new Error('no image candidate for this player'), { status: 400 });
    store.update(key, { status: 'approved', approved_by: by, last_verified: now() });
    store.log(key, 'info', 'approved', `${r.name} by ${by}`); onChange();
  }
  function reject(key, by = 'admin') {
    const r = store.get(key); if (!r) throw Object.assign(new Error('unknown player'), { status: 404 });
    store.update(key, { status: 'rejected', approved_by: by, last_error: 'rejected by admin' });
    store.log(key, 'info', 'rejected', `${r.name} by ${by}`); onChange();
  }
  function approveHigh(min = HIGH) {
    const rows = store.highConfidence(min); rows.forEach(r => { store.update(r.player_key, { status: 'approved', approved_by: 'admin:bulk', last_verified: now() }); store.log(r.player_key, 'info', 'approved', `${r.name} (bulk)`); });
    onChange(); return rows.length;
  }

  const PRIVATE = /^(localhost|.*\.(local|localhost|internal|lan))$|^\d{1,3}(\.\d{1,3}){3}$|^\[|:/i;
  /** Admin supplied replacement. Commons file pages get the licence checked automatically; any other https image needs an attested licence. */
  async function replace(key, { url, license, author, source }, by = 'admin') {
    const row = store.get(key); if (!row) throw Object.assign(new Error('unknown player'), { status: 404 });
    let u; try { u = new URL(url); } catch (e) { throw Object.assign(new Error('invalid URL'), { status: 400 }); }
    if (u.protocol !== 'https:' || PRIVATE.test(u.hostname)) throw Object.assign(new Error('only public https image URLs are accepted'), { status: 400 });
    const fname = wiki.fileNameFromUrl(url);
    let meta;
    if (fname) {
      const info = (await wiki.fileInfo([fname])).get(fname);
      if (!info || info.missing) throw Object.assign(new Error('file not found on Commons'), { status: 400 });
      if (!info.allowed) throw Object.assign(new Error(`licence not allowed: ${info.license || 'none'}`), { status: 400 });
      const dl = await download(row, info);
      meta = { dl, source: 'Wikimedia Commons', page: info.page, file: info.name, orig: info.url, author: info.author, license: info.license, licenseUrl: info.licenseUrl, w: info.width, h: info.height };
    } else {
      if (!license || String(license).length < 3) throw Object.assign(new Error('licence text is required for images outside Wikimedia Commons (you attest you have the rights)'), { status: 400 });
      const dl = await download(row, { thumb: url });
      meta = { dl, source: String(source || u.hostname).slice(0, 120), page: url, file: null, orig: url, author: String(author || 'Provided by admin').slice(0, 120), license: String(license).slice(0, 120), licenseUrl: null, w: null, h: null };
    }
    const other = store.byHash(meta.dl.hash, key);
    if (other) throw Object.assign(new Error(`this exact image is already used by ${other.player_key}`), { status: 409 });
    const file = saveFile(key, meta.dl.buf, meta.dl.ext, meta.dl.hash, row.file), t = now();
    store.update(key, { status: 'approved', confidence: 1, match_method: 'manual', source: meta.source, source_page: meta.page, source_file: meta.file, original_url: meta.orig, file, image_url: '/player-images/' + file,
      sha256: meta.dl.hash, width: meta.w, height: meta.h, author: meta.author, license: meta.license, license_url: meta.licenseUrl, last_error: null, last_checked: t, last_verified: t, approved_by: 'admin:' + by, attempts: 0 });
    store.log(key, 'info', 'replaced', `${row.name} <- ${meta.source}`); onChange();
  }

  return { job, runBatch, runAll, verifyAll, approve, reject, approveHigh, replace, syncRegistry, evaluate, setOnChange: f => { onChange = f; }, HIGH };
}
module.exports = { createResearcher, HIGH };

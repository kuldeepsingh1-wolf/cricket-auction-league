'use strict';
/** Wires the image research system: store, providers, researcher, background job, admin API, public photo map. */
const path = require('path');
const express = require('express');
const crypto = require('crypto');
const { createImageStore } = require('./store');
const { createHttp } = require('./http');
const { createRegister } = require('./register');
const { createWikimedia } = require('./wikimedia');
const { createResearcher } = require('./researcher');
const photos = require('../photos');

/** Every distinct player of the existing pools, keyed by Cricsheet id (no second player list is kept). */
let POOL = null;
function poolPlayers() {
  if (POOL) return POOL;
  const ipl = require('../iplData');
  const seen = new Map();
  [ipl.LEGENDS, ipl.LATEST, ...ipl.seasons].forEach(s => ipl.buildPool(s).forEach(p => { if (p.cricsheetId && !seen.has(p.cricsheetId)) seen.set(p.cricsheetId, { key: p.cricsheetId, name: p.name, country: p.country }); }));
  return (POOL = [...seen.values()]);
}

function setup({ app, db, opts = {} }) {
  const imageDir = opts.imageDir || process.env.IMAGE_DIR || path.join(__dirname, '..', '..', 'data', 'player-images');
  const store = createImageStore(db);
  const http = opts.http || createHttp({ store, ...(opts.httpOptions || {}) });
  const register = opts.register || createRegister({ http, file: path.join(path.dirname(imageDir), 'cricsheet-people.csv') });
  const wiki = opts.wiki || createWikimedia({ http });
  const getPlayers = opts.getPlayers || poolPlayers;
  const researcher = createResearcher({ store, http, register, wiki, imageDir, getPlayers, now: opts.now, autoApprove: opts.autoApprove });

  /* ---- public photo index (approved only; names that map to two players are dropped) ---- */
  let version = 0, serveNames = [];
  const refresh = () => {
    const rows = store.approvedRows(), names = {}, dup = new Set(), byKey = {};
    getPlayers().forEach(p => { if (names[p.name]) dup.add(p.name); names[p.name] = p.key; });
    const all = {};
    rows.forEach(r => { byKey[r.player_key] = { u: r.image_url, a: String(r.author || '').slice(0, 80), l: r.license || '', f: r.source_page || null }; });
    getPlayers().forEach(p => { if (!dup.has(p.name) && byKey[p.key]) all[p.name] = byKey[p.key]; });
    photos.setIndex(all); serveNames = getPlayers().filter(p => !dup.has(p.name)).map(p => p.name); version++;
  };
  researcher.setOnChange(refresh);
  try { researcher.syncRegistry(); refresh(); } catch (e) { console.error('image registry sync failed', e.message); }

  app.use('/player-images', express.static(imageDir, { maxAge: '365d', immutable: true, fallthrough: false, setHeaders: r => r.setHeader('X-Content-Type-Options', 'nosniff') }));
  app.get('/api/photos', (req, res) => { res.set('Cache-Control', 'no-cache'); res.json({ v: version, photos: photos.index(serveNames) }); });

  /* ---- admin API ---- */
  const admin = express.Router();
  const token = () => process.env.ADMIN_TOKEN || opts.adminToken || '';
  admin.use((req, res, next) => {
    const t = token();
    if (t) {
      const got = Buffer.from(String(req.get('x-admin-token') || '')), want = Buffer.from(t);
      if (got.length === want.length && crypto.timingSafeEqual(got, want)) return next();
      return res.status(401).json({ error: 'Admin token required' });
    }
    const ip = req.socket.remoteAddress || '';          // no token configured: loopback only
    if (/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ip) && !req.get('x-forwarded-for')) return next();
    res.status(403).json({ error: 'Set ADMIN_TOKEN to use the admin dashboard remotely' });
  });
  admin.use(express.json({ limit: '20kb' }));
  const bg = (task, fn) => { if (researcher.job.running) return false; setImmediate(() => fn().catch(e => store.log(null, 'error', task, e.message))); return true; };
  const wrap = fn => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
  admin.get('/summary', (req, res) => res.json({ ...store.counts(), eligible: store.eligibleCount(), job: researcher.job, logs: store.recentLogs(30), requests: http.stats }));
  admin.get('/', (req, res) => res.json(store.list(req.query)));
  admin.post('/search-missing', (req, res) => res.json({ started: bg('search', () => { researcher.syncRegistry(); return researcher.runAll('search-missing'); }) }));
  admin.post('/retry-failed', (req, res) => { store.resetFailed(); res.json({ started: bg('retry', () => researcher.runAll('retry-failed')) }); });
  admin.post('/verify', (req, res) => res.json({ started: bg('verify', () => researcher.verifyAll()) }));
  admin.post('/approve-high', wrap(req => ({ approved: researcher.approveHigh(Math.max(0.8, Math.min(1, +(req.body && req.body.min) || researcher.HIGH))) })));
  admin.post('/:key/approve', wrap(req => { researcher.approve(req.params.key); return { ok: true }; }));
  admin.post('/:key/reject', wrap(req => { researcher.reject(req.params.key); return { ok: true }; }));
  admin.post('/:key/research', wrap(async req => { store.update(req.params.key, { status: 'pending', next_retry: 0 }); return researcher.runBatch({ keys: [req.params.key] }); }));
  admin.post('/:key/replace', wrap(async req => { await researcher.replace(req.params.key, req.body || {}); return { ok: true }; }));
  app.use('/api/admin/images', admin);

  /* ---- background job ---- */
  let timer = null, first = null;
  function startJob({ firstDelayMs = 30000, everyMs = 6 * 3600e3 } = {}) {
    const tick = () => { researcher.syncRegistry(); if (store.eligibleCount()) researcher.runAll('background').catch(() => {}); };
    first = setTimeout(tick, firstDelayMs); timer = setInterval(tick, everyMs);
    first.unref && first.unref(); timer.unref && timer.unref();
  }
  const stopJob = () => { clearTimeout(first); clearInterval(timer); };
  return { store, researcher, http, startJob, stopJob, refresh, imageDir };
}
module.exports = { setup, poolPlayers };

'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { MemoryStore } = require('./src/store');
const { register } = require('./src/handlers');
const { createStore } = require('./src/db');
const imageResearch = require('./src/imageResearch');
const adminPlayers = require('./src/adminPlayers');

/**
 * Build the app. Exported so tests can start isolated servers with fast timers.
 * opts.config overrides game rules (see src/config.js).
 */
function createServer(opts = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    // WebSocket first, long-polling fallback (works behind Render's proxy).
    transports: ['websocket', 'polling'],
    pingInterval: 20000,
    pingTimeout: 30000,
    cors: process.env.CORS_ORIGIN ? { origin: process.env.CORS_ORIGIN } : undefined
  });
  const store = new MemoryStore();
  const persist = createStore(opts.dbPath);
  const stopSweep = register(io, store, opts.config || {}, persist);

  app.disable('x-powered-by');
  const images = imageResearch.setup({ app, db: persist.db, opts: opts.images || {} });
  adminPlayers.setup(app, opts);
  app.get('/healthz', (req, res) => res.json({ ok: true, rooms: store.size, uptime: process.uptime() }));
  const room = req => store.get(String(req.params.code || '').toUpperCase());
  // static per-player data (stats, categories) - sent once per auction instead of on every state push
  app.get('/api/pool/:code', (req, res) => {
    const r = room(req);
    if (!r) return res.status(404).json({ error: 'Room not found' });
    res.set('Cache-Control', 'no-store');
    res.json({ version: r.poolVersion, players: r.poolStatic });
  });
  app.get('/api/logo/:code/:id', (req, res) => {
    const r = room(req), p = r && r.getPlayer(req.params.id);
    if (!p || !p.logo) return res.status(404).end();
    res.set({ 'Content-Type': p.logo.mime, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    res.send(p.logo.buf);
  });
  const E = require('./src/engine/match');
  const ipl = require('./src/iplData');
  app.get('/api/meta', (req, res) => res.json({ venues: ipl.venues.map(v => ({ name: v.name, city: v.city, matches: v.matches, firstInnAvg: v.firstInnAvg, runRate: v.runRate })), pitches: Object.fromEntries(Object.entries(E.PITCHES).map(([k, v]) => [k, v.label])), seasons: ipl.seasons, attribution: ipl.attribution }));
  app.get('/api/matches/:code', (req, res) => res.json(persist.listMatches(String(req.params.code).toUpperCase())));
  app.get('/api/match/:id', (req, res) => {
    const m = persist.getMatch(String(req.params.id).replace(/[^a-f0-9]/g, ''));
    if (!m) return res.status(404).json({ error: 'Match not found' });
    res.json(m);
  });
  const tid = req => String(req.params.id || '').replace(/[^a-f0-9]/g, '');
  app.get('/api/tournaments', (req, res) => res.json(persist.listTournaments()));
  app.get('/api/tournament/:id', (req, res) => { const t = persist.getTournament(tid(req)); if (!t) return res.status(404).json({ error: 'Tournament not found' }); res.json(t); });
  app.get('/api/tournament/:id/awards', (req, res) => res.json(persist.awards(tid(req))));
  app.get('/api/leaderboards/:code', (req, res) => res.json(persist.leaderboards(String(req.params.code).toUpperCase())));
  app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
  app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, etag: true }));
  app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  const close = () => new Promise(resolve => {
    stopSweep();
    images.stopJob();
    store.values().forEach(r => r.destroy());
    io.close(() => { try { persist.close(); } catch (e) { /* ignore */ } resolve(); });
  });
  return { app, server, io, store, persist, images, close };
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const { server, images } = createServer();
  if (process.env.IMAGE_JOB !== '0') images.startJob();
  server.listen(PORT, '0.0.0.0', () => console.log(`Cricket Auction League listening on 0.0.0.0:${PORT}`));
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { createServer };

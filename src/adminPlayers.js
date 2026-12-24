'use strict';
/**
 * Admin API to add / edit / remove players that are missing from the Cricsheet-derived data.
 * Stored in data/custom-players.json and included in the "combined 2024-2026" pool. No statistics are ever generated for them.
 * Auth is the same as the image dashboard: x-admin-token = ADMIN_TOKEN, or loopback only when no token is configured.
 */
const crypto = require('crypto');
const express = require('express');
const ipl = require('./iplData');

function setup(app, opts = {}) {
  const r = express.Router();
  const token = () => process.env.ADMIN_TOKEN || opts.adminToken || '';
  r.use((req, res, next) => {
    const t = token();
    if (t) {
      const got = Buffer.from(String(req.get('x-admin-token') || '')), want = Buffer.from(t);
      if (got.length === want.length && crypto.timingSafeEqual(got, want)) return next();
      return res.status(401).json({ error: 'Admin token required' });
    }
    const ip = req.socket.remoteAddress || '';
    if (/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ip) && !req.get('x-forwarded-for')) return next();
    res.status(403).json({ error: 'Set ADMIN_TOKEN to manage players remotely' });
  });
  r.use(express.json({ limit: '10kb' }));
  r.get('/', (req, res) => res.json({ players: ipl.readCustom() }));
  r.put('/', (req, res) => {          // add or edit (matched by name)
    try {
      const p = ipl.cleanCustom(req.body || {});
      const list = ipl.readCustom();
      const i = list.findIndex(x => x.name.toLowerCase() === p.name.toLowerCase());
      if (i >= 0) list[i] = p; else list.push(p);
      ipl.writeCustom(list);
      res.json({ ok: true, player: p, total: list.length, note: 'Applies to auctions started from now on.' });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  r.delete('/', (req, res) => {
    const name = String((req.body && req.body.name) || req.query.name || '').toLowerCase();
    const list = ipl.readCustom(), next = list.filter(x => x.name.toLowerCase() !== name);
    if (next.length === list.length) return res.status(404).json({ error: 'No such custom player.' });
    ipl.writeCustom(next);
    res.json({ ok: true, total: next.length });
  });
  app.use('/api/admin/players', r);
}
module.exports = { setup };

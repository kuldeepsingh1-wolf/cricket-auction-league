'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { MemoryStore } = require('./src/store');
const { register } = require('./src/handlers');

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
  const stopSweep = register(io, store, opts.config || {});

  app.disable('x-powered-by');
  app.get('/healthz', (req, res) => res.json({ ok: true, rooms: store.size, uptime: process.uptime() }));
  app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));
  app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  const close = () => new Promise(resolve => {
    stopSweep();
    store.values().forEach(r => r.destroy());
    io.close(() => resolve());
  });
  return { app, server, io, store, close };
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const { server } = createServer();
  server.listen(PORT, '0.0.0.0', () => console.log(`Cricket Auction League listening on 0.0.0.0:${PORT}`));
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { createServer };

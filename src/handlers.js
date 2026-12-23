'use strict';

const crypto = require('crypto');
const { Room } = require('./room');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion

function makeCode(store) {
  for (let i = 0; i < 50; i++) {
    let code = '';
    for (let j = 0; j < 5; j++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!store.has(code)) return code;
  }
  throw new Error('Could not allocate a room code');
}

const normCode = c => String(c == null ? '' : c).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Simple sliding-window limiter, per socket. */
function limiter(max, windowMs) {
  let stamps = [];
  return () => {
    const now = Date.now();
    stamps = stamps.filter(t => now - t < windowMs);
    if (stamps.length >= max) return false;
    stamps.push(now);
    return true;
  };
}

function register(io, store, roomConfig = {}) {
  function wire(room) {
    room.notify = () => {
      room.players.forEach(p => {
        if (p.socketId) io.to(p.socketId).emit('room:state', room.stateFor(p.id));
      });
    };
    room.emit = evt => io.to(room.code).emit('room:event', evt);
  }

  function bind(socket, room, player) {
    // A newer connection for the same player replaces the old one.
    if (player.socketId && player.socketId !== socket.id) {
      const old = io.sockets.sockets.get(player.socketId);
      if (old) {
        old.data = {};
        old.emit('session:replaced');
        old.leave(room.code);
      }
    }
    socket.data = { code: room.code, playerId: player.id };
    socket.join(room.code);
    room.setConnection(player.id, socket.id, true);
  }

  io.on('connection', socket => {
    socket.data = {};
    const allow = limiter(40, 2000);

    const on = (event, fn) => socket.on(event, (payload, ack) => {
      if (typeof ack !== 'function') ack = () => {};
      if (!allow()) return ack({ ok: false, error: 'Too many requests - slow down a little.' });
      try {
        const res = fn(payload && typeof payload === 'object' ? payload : {});
        ack(res || { ok: true });
      } catch (e) {
        console.error(`[${event}]`, e);
        ack({ ok: false, error: 'Something went wrong on the server.' });
      }
    });

    const ctx = () => {
      const room = store.get(socket.data.code);
      const player = room && room.getPlayer(socket.data.playerId);
      return room && player ? { room, player } : null;
    };
    // Run a room action as the calling player.
    const act = fn => () => {
      const c = ctx();
      if (!c) return { ok: false, error: 'You are not in a room.' };
      return fn(c.room, c.player);
    };

    on('room:create', ({ team }) => {
      if (ctx()) return { ok: false, error: 'You are already in a room.' };
      const room = new Room(makeCode(store), roomConfig);
      wire(room);
      const res = room.addPlayer(team);
      if (!res.ok) { room.destroy(); return res; }
      store.set(room.code, room);
      bind(socket, room, res.player);
      room.notify();
      return { ok: true, code: room.code, token: res.player.token, playerId: res.player.id };
    });

    on('room:join', ({ code, team }) => {
      if (ctx()) return { ok: false, error: 'You are already in a room.' };
      const room = store.get(normCode(code));
      if (!room) return { ok: false, error: 'Room not found. Check the code and try again.' };
      const res = room.addPlayer(team);
      if (!res.ok) return res;
      bind(socket, room, res.player);
      room.notify();
      return { ok: true, code: room.code, token: res.player.token, playerId: res.player.id };
    });

    on('room:rejoin', ({ code, token }) => {
      const room = store.get(normCode(code));
      if (!room) return { ok: false, error: 'That room no longer exists.', gone: true };
      const player = room.players.find(p => safeEqual(p.token, token || ''));
      if (!player) return { ok: false, error: 'Could not restore your seat.', gone: true };
      bind(socket, room, player);
      room.notify();
      return { ok: true, code: room.code, playerId: player.id };
    });

    on('room:leave', act((room, player) => {
      const res = room.removePlayer(player.id, 'left the room');
      if (!res.ok) return res;
      socket.leave(room.code);
      socket.data = {};
      if (!room.players.length) { room.destroy(); store.delete(room.code); }
      return { ok: true };
    }));

    on('room:kick', ({ playerId }) => {
      const c = ctx();
      if (!c) return { ok: false, error: 'You are not in a room.' };
      const target = c.room.getPlayer(String(playerId));
      const res = c.room.kick(c.player.id, String(playerId));
      if (res.ok && target && target.socketId) {
        const s = io.sockets.sockets.get(target.socketId);
        if (s) { s.leave(c.room.code); s.data = {}; s.emit('room:kicked'); }
      }
      return res;
    });

    on('player:ready', ({ ready }) => act((room, p) => room.setReady(p.id, !!ready))());
    on('auction:start', act((room, p) => room.startAuction(p.id)));
    on('auction:next', act((room, p) => room.nextLot(p.id)));
    on('auction:bid', ({ amount }) => act((room, p) => room.placeBid(p.id, amount))());
    on('auction:reauction', act((room, p) => room.reauction(p.id)));
    on('auction:finish', act((room, p) => room.finishAuction(p.id)));
    on('tournament:start', act((room, p) => room.startTournament(p.id)));
    on('tournament:next', act((room, p) => room.playNext(p.id)));
    on('tournament:all', act((room, p) => room.playAll(p.id)));
    on('room:rematch', act((room, p) => room.rematch(p.id)));

    socket.on('disconnect', () => {
      const c = ctx();
      if (c) c.room.setConnection(c.player.id, socket.id, false);
    });
  });

  // Housekeeping: drop rooms nobody has touched for a long time.
  const sweep = setInterval(() => {
    const now = Date.now();
    store.values().forEach(room => {
      const anyone = room.players.some(p => p.connected);
      if (!anyone && now - room.lastActive > (room.config.ROOM_TTL_MS)) {
        room.destroy();
        store.delete(room.code);
      }
    });
  }, 10 * 60 * 1000);
  if (sweep.unref) sweep.unref();
  return () => clearInterval(sweep);
}

module.exports = { register };

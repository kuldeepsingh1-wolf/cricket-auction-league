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

function iceServers(playerId) {
  const list = [{ urls: (process.env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302').split(',') }];
  const turn = (process.env.TURN_URLS || '').split(',').filter(Boolean);
  if (turn.length) {
    if (process.env.TURN_SECRET) {
      // time-limited credentials (coturn "use-auth-secret"): secret never leaves the server
      const username = `${Math.floor(Date.now() / 1000) + 6 * 3600}:${playerId}`;
      const credential = crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
      list.push({ urls: turn, username, credential });
    } else if (process.env.TURN_USERNAME) {
      list.push({ urls: turn, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
    }
  }
  return list;
}

function register(io, store, roomConfig = {}, persist = null) {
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

    on('room:create', payload => {
      const { team } = payload;
      if (ctx()) return { ok: false, error: 'You are already in a room.' };
      const room = new Room(makeCode(store), roomConfig);
      room.persist = persist;
      wire(room);
      const res = room.addPlayer(team, payload);
      if (!res.ok) { room.destroy(); return res; }
      store.set(room.code, room);
      bind(socket, room, res.player);
      room.notify();
      return { ok: true, code: room.code, token: res.player.token, playerId: res.player.id };
    });

    on('room:join', payload => {
      const { code, team } = payload;
      if (ctx()) return { ok: false, error: 'You are already in a room.' };
      const room = store.get(normCode(code));
      if (!room) return { ok: false, error: 'Room not found. Check the code and try again.' };
      const res = room.addPlayer(team, payload);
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
    on('auction:auto', ({ max }) => act((room, p) => room.setAuto(p.id, max))());
    on('auction:watch', ({ playerId, max }) => act((room, p) => room.setWatch(p.id, playerId, max))());
    on('auction:skip', ({ playerId, on }) => act((room, p) => room.voteSkip(p.id, +playerId, on !== false))());
    on('auction:restore', ({ playerId }) => act((room, p) => room.restoreSkipped(p.id, +playerId))());
    on('auction:fast',act((room, p) => room.startFast(p.id)));
    on('auction:fastStop', act((room, p) => room.stopFast(p.id)));
    on('auction:reauction', act((room, p) => room.reauction(p.id)));
    on('auction:finish', act((room, p) => room.finishAuction(p.id)));
    on('tournament:start', act((room, p) => room.startTournament(p.id)));
    on('tournament:next', act((room, p) => room.playNext(p.id)));
    on('tournament:all', act((room, p) => room.playAll(p.id)));
    on('room:rematch', act((room, p) => room.rematch(p.id)));

    on('room:profile', payload => act((room, p) => room.setProfile(p.id, payload))());
    on('room:settings', payload => act((room, p) => room.setSettings(p.id, payload))());

    // ---- match invitations ----
    on('match:invite', payload => act((room, p) => room.hub.invite(p.id, payload))());
    on('match:respond', ({ id, accept }) => act((room, p) => room.hub.respond(p.id, String(id), !!accept))());
    on('match:cancel', ({ id }) => act((room, p) => room.hub.cancel(p.id, String(id)))());
    on('match:xi', payload => act((room, p) => room.hub.setXI(p.id, String(payload.id), payload))());
    on('match:toss', ({ id, decision }) => act((room, p) => room.hub.chooseToss(p.id, String(id), decision))());
    on('match:suggest', () => act((room, p) => ({ ok: true, xi: room.hub.suggestedXI(p.id) }))());

    // ---- voice chat (WebRTC mesh; this server only relays signalling) ----
    const voiceRoster = room => [...(room.voice || new Map()).entries()].map(([id, v]) => ({ id, muted: v.muted }));
    const pushRoster = room => io.to(room.code).emit('voice:roster', voiceRoster(room));
    const leaveVoice = (room, pid) => {
      if (room.voice && room.voice.delete(pid)) {
        io.to(room.code).emit('voice:left', { id: pid });
        pushRoster(room);
      }
    };
    socket.voiceLeave = leaveVoice;
    on('voice:join', () => act((room, p) => {
      room.voice = room.voice || new Map();
      const peers = voiceRoster(room).filter(x => x.id !== p.id);
      room.voice.set(p.id, { muted: false, socketId: socket.id });
      pushRoster(room);
      return { ok: true, iceServers: iceServers(p.id), peers };
    })());
    on('voice:leave', () => act((room, p) => { leaveVoice(room, p.id); return { ok: true }; })());
    on('voice:mute', ({ muted }) => act((room, p) => {
      const v = room.voice && room.voice.get(p.id);
      if (!v) return { ok: false, error: 'Join voice chat first.' };
      v.muted = !!muted; pushRoster(room); return { ok: true };
    })());
    on('voice:speaking', ({ speaking }) => act((room, p) => {
      if (room.voice && room.voice.has(p.id)) socket.to(room.code).emit('voice:speaking', { id: p.id, speaking: !!speaking });
      return { ok: true };
    })());
    on('voice:signal', ({ to, data }) => act((room, p) => {
      const target = room.voice && room.voice.get(String(to));
      if (!target || !room.voice.has(p.id)) return { ok: false, error: 'Peer is not in voice chat.' };
      if (!data || typeof data !== 'object' || JSON.stringify(data).length > 20000) return { ok: false, error: 'Bad signal.' };
      io.to(target.socketId).emit('voice:signal', { from: p.id, data: { description: data.description, candidate: data.candidate } });
      return { ok: true };
    })());

    socket.on('disconnect', () => {
      const c0 = ctx();
      if (c0 && c0.room.voice && c0.room.voice.get(c0.player.id) && c0.room.voice.get(c0.player.id).socketId === socket.id) leaveVoice(c0.room, c0.player.id);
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

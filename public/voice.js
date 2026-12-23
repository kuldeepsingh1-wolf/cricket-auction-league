/* Optional voice chat: WebRTC audio mesh. The existing Socket.IO connection carries signalling only;
 * ICE/TURN servers (with time-limited credentials) come from the server, no secrets live in this file. */
window.Voice = (() => {
  'use strict';
  const V = {
    socket: null, onChange: () => {}, joined: false, wanted: false, muted: false, noMic: false,
    status: 'idle', error: '', roster: [], speaking: {}, peers: {}, local: null, ice: [], ctx: null, myId: null, analysers: {}
  };

  const setStatus = (s, err) => { V.status = s; V.error = err || ''; V.onChange(); };

  function init(socket, onChange) {
    V.socket = socket; V.onChange = onChange || (() => {});
    socket.on('voice:roster', r => { V.roster = r; V.onChange(); });
    socket.on('voice:left', ({ id }) => { closePeer(id); delete V.speaking[id]; V.onChange(); });
    socket.on('voice:speaking', ({ id, speaking }) => { V.speaking[id] = speaking; V.onChange(); });
    socket.on('voice:signal', onSignal);
    socket.on('disconnect', () => { if (V.joined) { teardownPeers(); V.joined = false; setStatus('reconnecting'); } });
  }
  function setMe(id) { V.myId = id; }

  function ctxAudio() {
    if (!V.ctx) { try { V.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* none */ } }
    if (V.ctx && V.ctx.state === 'suspended') V.ctx.resume();
    return V.ctx;
  }

  async function join() {
    if (V.joined || V.status === 'connecting') return;
    V.wanted = true; V.noMic = false; setStatus('connecting');
    ctxAudio();
    if (!V.local) {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('unsupported'), { name: 'NotSupportedError' });
        V.local = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      } catch (e) {
        V.noMic = true; V.local = null;
        V.error = e.name === 'NotAllowedError' ? 'Microphone blocked. You joined as a listener; allow the mic in your browser settings to talk.'
          : e.name === 'NotFoundError' ? 'No microphone found. You joined as a listener.'
          : (window.isSecureContext ? 'Microphone unavailable. You joined as a listener.' : 'Voice needs HTTPS (or localhost). You joined as a listener.');
      }
    }
    if (V.local) { V.local.getAudioTracks().forEach(t => { t.enabled = !V.muted; }); watch('me', V.local); }
    const res = await new Promise(r => V.socket.emit('voice:join', {}, r));
    if (!res || !res.ok) { setStatus('error', (res && res.error) || 'Could not join voice.'); return; }
    V.ice = res.iceServers || [];
    V.joined = true;
    if (V.muted) V.socket.emit('voice:mute', { muted: true }, () => {});
    // the joiner offers to everyone already present
    for (const p of res.peers) await connectTo(p.id, true);
    setStatus(V.noMic ? 'listening' : 'connected', V.error);
  }

  function leave(keepWanted) {
    if (!keepWanted) V.wanted = false;
    if (V.socket && V.joined) V.socket.emit('voice:leave', {}, () => {});
    teardownPeers();
    if (V.local) { V.local.getTracks().forEach(t => t.stop()); V.local = null; }
    unwatch('me');
    V.joined = false; V.speaking = {};
    setStatus('idle');
  }

  function setMuted(m) {
    V.muted = m;
    if (V.local) V.local.getAudioTracks().forEach(t => { t.enabled = !m; });
    if (V.joined) V.socket.emit('voice:mute', { muted: m }, () => {});
    V.onChange();
  }

  /* ----------------------------- peers ----------------------------- */
  function makePeer(id) {
    closePeer(id);
    const pc = new RTCPeerConnection({ iceServers: V.ice });
    const peer = { id, pc, pending: [], audio: null, state: 'connecting', timer: null };
    V.peers[id] = peer;
    if (V.local) V.local.getAudioTracks().forEach(t => pc.addTrack(t, V.local));
    else pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.onicecandidate = e => { if (e.candidate) V.socket.emit('voice:signal', { to: id, data: { candidate: e.candidate } }, () => {}); };
    pc.ontrack = e => {
      if (!peer.audio) { peer.audio = document.createElement('audio'); peer.audio.autoplay = true; peer.audio.playsInline = true; document.body.appendChild(peer.audio); peer.audio.style.display = 'none'; }
      peer.audio.srcObject = e.streams[0];
      const p = peer.audio.play(); if (p && p.catch) p.catch(() => {});
      watch(id, e.streams[0]);
    };
    pc.onconnectionstatechange = () => {
      peer.state = pc.connectionState; V.onChange();
      clearTimeout(peer.timer);
      if (['failed', 'disconnected'].includes(pc.connectionState)) {
        // recover: the side with the larger id re-offers after a short grace period
        peer.timer = setTimeout(() => {
          if (V.joined && V.peers[id] === peer && pc.connectionState !== 'connected' && V.myId > id) connectTo(id, true);
        }, 4000);
      }
    };
    return peer;
  }

  async function connectTo(id, initiator) {
    const peer = makePeer(id);
    if (!initiator) return peer;
    try {
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      V.socket.emit('voice:signal', { to: id, data: { description: peer.pc.localDescription } }, () => {});
    } catch (e) { peer.state = 'failed'; V.onChange(); }
    return peer;
  }

  async function onSignal({ from, data }) {
    if (!V.joined) return;
    try {
      if (data.description) {
        if (data.description.type === 'offer') {
          const peer = makePeer(from); // a fresh offer always replaces any stale connection
          await peer.pc.setRemoteDescription(data.description);
          flush(peer);
          const ans = await peer.pc.createAnswer();
          await peer.pc.setLocalDescription(ans);
          V.socket.emit('voice:signal', { to: from, data: { description: peer.pc.localDescription } }, () => {});
        } else if (V.peers[from]) {
          await V.peers[from].pc.setRemoteDescription(data.description);
          flush(V.peers[from]);
        }
      } else if (data.candidate) {
        const peer = V.peers[from]; if (!peer) return;
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate).catch(() => {});
        else peer.pending.push(data.candidate);
      }
    } catch (e) { /* ignore a bad signal */ }
  }
  function flush(peer) { peer.pending.splice(0).forEach(c => peer.pc.addIceCandidate(c).catch(() => {})); }

  function closePeer(id) {
    const p = V.peers[id]; if (!p) return;
    clearTimeout(p.timer);
    try { p.pc.close(); } catch (e) { /* ignore */ }
    if (p.audio) { p.audio.srcObject = null; p.audio.remove(); }
    unwatch(id);
    delete V.peers[id];
  }
  function teardownPeers() { Object.keys(V.peers).forEach(closePeer); }

  /* ----------------------- speaking detection ----------------------- */
  function watch(id, stream) {
    unwatch(id);
    const ctx = ctxAudio(); if (!ctx || !stream.getAudioTracks().length) return;
    try {
      const src = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser(); an.fftSize = 512;
      src.connect(an);
      const buf = new Uint8Array(an.fftSize);
      const rec = { src, an, on: false, hold: 0 };
      rec.timer = setInterval(() => {
        an.getByteTimeDomainData(buf);
        let sum = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / buf.length);
        const talking = rms > 0.04 && !(id === 'me' && V.muted);
        if (talking) rec.hold = 6; else if (rec.hold > 0) rec.hold--;
        const now = rec.hold > 0;
        if (now !== rec.on) {
          rec.on = now;
          const key = id === 'me' ? V.myId : id;
          V.speaking[key] = now; V.onChange();
          if (id === 'me' && V.joined) V.socket.emit('voice:speaking', { speaking: now }, () => {});
        }
      }, 120);
      V.analysers[id] = rec;
    } catch (e) { /* analyser unsupported */ }
  }
  function unwatch(id) {
    const r = V.analysers[id]; if (!r) return;
    clearInterval(r.timer); try { r.src.disconnect(); } catch (e) { /* ignore */ }
    delete V.analysers[id];
  }

  return { V, init, setMe, join, leave, setMuted };
})();

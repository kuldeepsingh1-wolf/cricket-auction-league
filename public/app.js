/* Cricket Auction League - browser client.
 * The server owns all game state; this file only renders it and sends intentions. */
(() => {
  'use strict';

  /* ------------------------------ utilities ------------------------------ */
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dn = p => (p && (p.fullName || p.name)) || '';
  const safeLS = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };

  function fmt(lakh) {
    if (lakh >= 100) {
      const cr = lakh / 100;
      return '₹' + (Number.isInteger(cr) ? cr : cr.toFixed(2).replace(/0$/, '')) + ' Cr';
    }
    return '₹' + lakh + ' L';
  }
  const overs = b => `${Math.floor(b / 6)}.${b % 6}`;
  const timeStr = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  /* ------------------------------- avatars ------------------------------- */
  const COUNTRY = {
    IND: ['#1c56c9', '#ff9933'], AUS: ['#f2c400', '#0a6b46'], ENG: ['#14307a', '#e0262d'],
    RSA: ['#0b7a4b', '#f3b61f'], NZL: ['#1b1b1b', '#d9d9d9'], WIN: ['#7b1e3a', '#ffc72c'],
    AFG: ['#0b5fa5', '#d32011'], PAK: ['#0a4a22', '#b7f0c9'], SRI: ['#1d3f9e', '#f5a800'], BAN: ['#0a6a4e', '#f42a41']
  };
  const SKIN = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#b9794a', '#f5d0a9'];
  // Verified real photo (stored by the image research system) on top of the generated avatar; if the image fails to load the avatar shows.
  function avatar(p) {
    const svg = avatarSvg(p);
    const ph = p.photo || CALPhoto.get(p.name);
    if (!ph) return svg;
    return `<div class="ph">${svg}<img src="${esc(ph.u)}" alt="${esc(p.name)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"></div>`;
  }
  function avatarSvg(p) {
    const [c1, c2] = COUNTRY[p.countryCode] || ['#2a7', '#fa0'];
    const skin = SKIN[p.id % SKIN.length];
    const parts = p.name.split(' ');
    const ini = (parts[0][0] + (parts[parts.length - 1][0] || '')).toUpperCase();
    const hair = ['#1a1209', '#2b1b10', '#0d0d0d', '#3b2a1a'][p.id % 4];
    const gid = 'g' + p.id;
    const keeper = p.role === 'Wicketkeeper', bowler = p.role === 'Bowler';
    return `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(p.name)}">
      <defs>
        <radialGradient id="${gid}" cx="50%" cy="30%" r="80%"><stop offset="0" stop-color="${c2}" stop-opacity=".55"/><stop offset="1" stop-color="${c1}"/></radialGradient>
        <clipPath id="c${gid}"><circle cx="60" cy="60" r="60"/></clipPath>
      </defs>
      <g clip-path="url(#c${gid})">
        <rect width="120" height="120" fill="url(#${gid})"/>
        <path d="M-10 130 C0 92 30 84 60 84 C90 84 120 92 130 130Z" fill="${c1}"/>
        <path d="M44 85 L60 104 L76 85 L70 82 L60 94 L50 82Z" fill="${c2}"/>
        <rect x="52" y="66" width="16" height="20" rx="6" fill="${skin}"/>
        <ellipse cx="60" cy="50" rx="19" ry="22" fill="${skin}"/>
        <path d="M40 46 C40 26 80 26 80 46 C74 38 46 38 40 46Z" fill="${keeper || bowler ? hair : c1}"/>
        ${keeper || bowler ? '' : `<path d="M38 46 L84 46 L90 50 L38 50Z" fill="${c1}"/><path d="M38 46 L84 46 L90 50 L38 50Z" fill="#000" opacity=".15"/>`}
        <circle cx="52" cy="53" r="2" fill="#2b1b10"/><circle cx="68" cy="53" r="2" fill="#2b1b10"/>
        <path d="M53 62 Q60 67 67 62" stroke="#6b3b22" stroke-width="2" fill="none" stroke-linecap="round"/>
        <text x="60" y="113" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="900" font-size="15" fill="#fff" stroke="rgba(0,0,0,.35)" stroke-width=".6">${esc(ini)}</text>
      </g></svg>`;
  }
  const ballSVG = `<svg class="ball" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#c0392b"/><circle cx="32" cy="32" r="30" fill="url(#bs)" opacity=".25"/><path d="M11 17c11 9 11 21 0 30M53 17c-11 9-11 21 0 30" stroke="#fff" stroke-width="2.5" fill="none" stroke-dasharray="3 3"/><defs><radialGradient id="bs" cx="35%" cy="30%"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></radialGradient></defs></svg>`;

  /* -------------------------------- sound -------------------------------- */
  const Sound = {
    ctx: null,
    muted: safeLS.get('cal.muted') === '1',
    unlock() {
      try {
        if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (this.ctx.state === 'suspended') this.ctx.resume();
      } catch (e) { /* no audio */ }
    },
    tone(freq, dur, type = 'sine', vol = .12, delay = 0, slideTo) {
      if (this.muted || !this.ctx) return;
      const t = this.ctx.currentTime + delay;
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = type; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + .01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(this.ctx.destination);
      o.start(t); o.stop(t + dur + .02);
    },
    bid() { this.tone(620, .09, 'square', .07); this.tone(930, .12, 'square', .07, .07); },
    lot() { this.tone(392, .12, 'triangle', .13); this.tone(523, .18, 'triangle', .13, .12); },
    tick() { this.tone(1000, .05, 'square', .05); },
    sold() {
      this.tone(160, .12, 'sine', .35, 0, 60); // gavel knock
      this.tone(160, .12, 'sine', .35, .2, 60);
      [523, 659, 784, 1046].forEach((f, i) => this.tone(f, .3, 'triangle', .14, .45 + i * .1));
    },
    war(level) { const f = 420 + Math.min(level, 14) * 38; this.tone(f, .08, 'sawtooth', .08); this.tone(f * 1.5, .1, 'square', .06, .06); },
    milestone() { [659, 784, 988, 1318].forEach((f, i) => this.tone(f, .22, 'triangle', .17, i * .09)); },
    unsold() { this.tone(300, .35, 'sawtooth', .08, 0, 140); },
    done() { [523, 523, 523, 698, 659, 698, 784].forEach((f, i) => this.tone(f, .28, 'triangle', .15, i * .17)); },
    win() { [392, 523, 659, 784, 1046, 784, 1046, 1318].forEach((f, i) => this.tone(f, .3, 'triangle', .16, i * .15)); },
    setMuted(m) { this.muted = m; safeLS.set('cal.muted', m ? '1' : '0'); }
  };

  /* -------------------------------- state -------------------------------- */
  const urlRoom = (new URLSearchParams(location.search).get('room') || '').toUpperCase().slice(0, 8);
  const S = {
    room: null, connected: false, offset: 0, ready: false,
    form: { createTeam: safeLS.get('cal.team') || '', joinTeam: safeLS.get('cal.team') || '', code: urlRoom },
    tab: null, tabPhase: null,
    pf: { q: '', role: 'All', status: 'All', star: false, season: 'All', team: 'All', country: 'All' }, wf: 'All',
    ch: { to: null, venue: null, pitch: 'balanced', weather: 'clear', minutes: 0 }, xi: null, fr: null, meta: null, history: null, lb: null, voiceOpen: false, lastLotN: null, prevBid: null, prevPlayed: null, champSeen: false, showChamp: false, busy: new Set()
  };

  const root = $('#app');
  const loaderEl = $('#loader');
  function setLoader(on, text) {
    if (text) $('#loader-text').textContent = text;
    loaderEl.classList.toggle('off', !on);
  }

  /** Compact toast (never full-screen, never clickable, so it can't block the BID button). Same `key` = update in place. */
  const toastTimers = new Map();
  function toast(msg, kind = '', ms = 3000, key = null) {
    const host = $('#toasts');
    let el = key ? host.querySelector('[data-key="' + key + '"]') : null;
    if (!el) {
      el = document.createElement('div');
      if (key) el.dataset.key = key;
      host.appendChild(el);
      while (host.children.length > 3) host.firstChild.remove();
    }
    el.className = 'toast ' + kind;
    el.innerHTML = String(msg).replace(/<(?!\/?(b|small|i)>)[^>]*>/g, '');
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    clearTimeout(toastTimers.get(el));
    toastTimers.set(el, setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 260); }, ms));
  }
  // drama moments are small toasts too (kept as fx() so existing call sites stay simple)
  function fx(text, cls = '', ms = 2200) { toast(text, cls === 'red' ? 'error' : 'gold', ms, 'fx'); }

  function confirmBox({ title, text, ok = 'Confirm', danger = false }) {
    return new Promise(resolve => {
      const back = document.createElement('div');
      back.className = 'modal-back';
      back.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><h3>${esc(title)}</h3><p>${esc(text)}</p>
        <div class="actions"><button class="btn ghost" data-x="0">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-x="1">${esc(ok)}</button></div></div>`;
      back.addEventListener('click', e => {
        const x = e.target.closest('[data-x]');
        if (x || e.target === back) { back.remove(); resolve(!!x && x.dataset.x === '1'); }
      });
      $('#modal-root').appendChild(back);
    });
  }

  /* ------------------------------- network ------------------------------- */
  const socket = io({ transports: ['websocket', 'polling'], reconnection: true, reconnectionDelay: 700, reconnectionDelayMax: 4000 });

  const getSession = () => { try { return JSON.parse(safeLS.get('cal.session') || 'null'); } catch (e) { return null; } };
  const setSession = s => safeLS.set('cal.session', JSON.stringify(s));
  const clearSession = () => safeLS.del('cal.session');
  CALPhoto.onLoad = () => { if (typeof render === 'function') render(); };   // photos arrive after first paint

  function call(event, payload = {}) {
    return new Promise(resolve => {
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; resolve({ ok: false, error: 'The server did not respond. Check your connection.' }); } }, 9000);
      socket.emit(event, payload, res => { if (done) return; done = true; clearTimeout(timer); resolve(res || { ok: false, error: 'No response' }); });
    });
  }

  function tryRejoin() {
    const s = getSession();
    if (!s) { setLoader(false); render(); return; }
    setLoader(true, 'Restoring your seat…');
    call('room:rejoin', { code: s.code, token: s.token }).then(res => {
      if (!res.ok) {
        if (res.gone) clearSession();
        toast(res.error, 'error');
        setLoader(false); S.room = null; render();
      }
      // On success the server pushes room:state.
    });
  }

  socket.on('connect', () => { S.connected = true; if (Voice.V.wanted) S.voiceRejoin = true; tryRejoin(); });
  socket.on('disconnect', () => { S.connected = false; render(); });
  socket.on('connect_error', () => { S.connected = false; setLoader(false); render(); });
  socket.on('session:replaced', () => {
    clearSession(); S.room = null; toast('You opened this room somewhere else, so this tab was disconnected.', 'error', 6000); render();
  });
  socket.on('room:kicked', () => { clearSession(); S.room = null; toast('The host removed you from the room.', 'error'); render(); });

  let applying = false;
  socket.on('room:state', st => { S.pending = st; if (!applying) drain(); });
  async function drain() {
    applying = true;
    while (S.pending) { const st = S.pending; S.pending = null; await applyState(st); }
    applying = false;
  }
  async function applyState(st) {
    const prev = S.room;
    // heavy per-player data (stats, categories) is fetched once per auction, then merged with the light status list
    const ver = st.code + ':' + st.poolVersion;
    if (st.poolVersion && S.poolVer !== ver) {
      try {
        const j = await (await fetch(`/api/pool/${st.code}`)).json();
        S.poolStatic = {}; j.players.forEach(p => { S.poolStatic[p.id] = p; });
        S.poolVer = ver;
      } catch (e) { /* retried on the next state push */ }
    }
    st.pool = st.pool.map(([id, status, price, teamId, skipVotes, stars]) => ({
      ...(S.poolStatic[id] || { name: '...', country: '', countryCode: 'IND', role: 'Batsman', basePrice: 0, categories: [] }), id, status, price, teamId, skipVotes: skipVotes || 0, stars: stars || 0
    }));
    S.offset = st.serverNow - Date.now();
    S.room = st;
    if (S.maxSold === undefined) S.maxSold = (st.recordPrice && st.recordPrice.price) || 0;
    Voice.setMe(st.you);
    setLoader(false);
    if (st.phase !== (prev && prev.phase)) {
      if (st.phase === 'finished') { Sound.win(); toast('🏆 Champions crowned - see the Table and Awards tabs', 'gold', 4500, 'fx'); }
    }
    if (S.voiceRejoin && Voice.V.wanted && !Voice.V.joined) { S.voiceRejoin = false; Voice.join(); }
    render();
    loadSideData();
    if (st.tournament) loadAwards();
  }

  socket.on('room:event', e => {
    const r = S.room;
    if (!r) return;
    const me = r.you;
    const team = id => (r.teams.find(t => t.id === id) || {}).team || 'A team';
    const pl = id => (r.pool.find(p => p.id === id) || {}).name || 'the player';
    switch (e.type) {
      case 'lot':
        Sound.lot(); S.lotLastBid = 0; S.warShown = false;
        if ((e.watchers || []).includes(me)) toast(`★ <b>${esc(pl(e.playerId))}</b> is on your wishlist`, 'gold', 4200, 'lot');
        else if (e.marquee) toast('⭐ Marquee player', 'gold', 2200, 'lot');
        break;
      case 'fast_start': Sound.done(); toast('⚡ Accelerated round', 'error', 2600, 'fx'); break;
      case 'fast_end': toast('Accelerated round is over.', ''); break;
      case 'recall': Sound.lot(); toast('↻ Unsold recall · base prices cut 20%', 'gold', 3000, 'fx'); break;
      case 'bid':
        if (e.bids >= 5) Sound.war(e.bids); else Sound.bid();
        {
          const prev = S.lotLastBid || 0; S.lotLastBid = e.amount;
          if (Math.floor(e.amount / 500) > Math.floor(prev / 500)) { Sound.milestone(); toast(`${fmt(Math.floor(e.amount / 500) * 500)} crossed!`, 'gold', 2200, 'fx'); }
          if (e.bids === 6 && !S.warShown) { S.warShown = true; toast('🔥 Bidding war', 'error', 2200, 'fx'); }
          toast(`💰 <b>${fmt(e.amount)}</b> · ${esc(e.bidderId === me ? 'You' : team(e.bidderId))}`, '', 1800, 'bid');
          const pn = $('.bid-panel'); if (pn) { pn.classList.remove('shake'); void pn.offsetWidth; pn.classList.add('shake'); }
        }
        if (e.bidderId !== me && r.lot && S.prevBidder === me) toast(`⚠ Outbid by ${esc(team(e.bidderId))} at ${fmt(e.amount)}`, 'gold', 2600, 'outbid');
        S.prevBidder = e.bidderId;
        break;
      case 'sold':
        Sound.sold(); S.prevBidder = null;
        {
          const rec = S.maxSold !== undefined && e.price > S.maxSold;
          if (e.price > (S.maxSold || 0)) S.maxSold = e.price;
          if (e.teamId === me) toast(`✅ You won <b>${esc(pl(e.playerId))}</b> · ${fmt(e.price)} <small>purse -${fmt(e.price)}</small>`, 'success', 4500, 'result');
          else toast(`${rec ? '🏆 Record · ' : '🔨 Sold · '}<b>${esc(pl(e.playerId))}</b> → ${esc(team(e.teamId))} ${fmt(e.price)}`, rec ? 'gold' : '', 3200, 'result');
        }
        break;
      case 'skipped': toast(`⏭ <b>${esc(pl(e.playerId))}</b> skipped by all teams`, '', 2800, 'skip'); break;
      case 'restored': toast(`↩ <b>${esc(pl(e.playerId))}</b> is back`, '', 2800, 'skip'); break;
      case 'unsold': Sound.unsold(); S.prevBidder = null; toast(`No bids · <b>${esc(pl(e.playerId))}</b> unsold`, '', 2800, 'result'); break;
      case 'auction_done': Sound.done(); toast('🏁 Auction complete', 'success', 3000, 'fx'); break;
      case 'auction_start': Sound.lot(); toast('🔨 The auction has begun', 'success', 2600, 'fx'); break;
      case 'tournament_start': Sound.lot(); break;
      case 'invite': if (e.to === me) { Sound.lot(); toast(`${team(e.from)} challenged you to a match! Open the Matches tab.`, 'gold', 6000); } break;
      case 'invite_reply': if (e.from !== me) toast(`${team(e.from)} ${e.accepted ? 'accepted' : 'declined'} the challenge.`, e.accepted ? 'success' : 'error'); break;
      case 'toss': Sound.bid(); break;
      case 'match_ready': Sound.done(); toast('Match ready! Open it from the Matches tab to watch.', 'success', 6000); break;
      case 'match': Sound.bid(); break;
      case 'champion': Sound.win(); break;
      default: break;
    }
  });

  /* ------------------------------- helpers ------------------------------- */
  const me = () => S.room && S.room.teams.find(t => t.id === S.room.you);
  const isHost = () => S.room && S.room.hostId === S.room.you;
  const teamById = id => S.room.teams.find(t => t.id === id);
  const poolById = id => S.room.pool.find(p => p.id === id);
  const teamName = id => (teamById(id) || {}).team || '?';
  const TEAM_COLORS = ['#19d46f', '#f6c744', '#4aa8ff', '#ff7a59'];
  const teamColor = id => { const t = S.room.teams.find(x => x.id === id); return t ? t.primary : '#19d46f'; };
  const teamDot = id => `<span class="dot on" style="background:${teamColor(id)};box-shadow:0 0 8px ${teamColor(id)}"></span>`;

  function tabsFor(phase) {
    if (phase === 'auction') {
      return [['auction', 'Auction', '🔨'], ['teams', 'Teams', '🏏'], ['players', 'Players', '👥'], ['wishlist', 'Wishlist', '★'], ['feed', 'History', '📜']];
    }
    if (phase === 'auction_done') {
      return [['auction', 'Auction', '🔨'], ['matches', 'Matches', '⚔'], ['teams', 'Teams', '🏏'], ['players', 'Players', '👥'], ['wishlist', 'Wishlist', '★'], ['feed', 'History', '📜']];
    }
    if (phase === 'tournament' || phase === 'finished') {
      return [['fixtures', 'Fixtures', '📅'], ['table', 'Table', '🏆'], ['matches', 'Matches', '⚔'], ['awards', 'Awards', '🏅'], ['stats', 'Stats', '📊'], ['teams', 'Squads', '🏏'], ['feed', 'Feed', '📜']];
    }
    return [];
  }
  function defaultTab(phase) {
    if (phase === 'auction') return 'auction';
    if (phase === 'auction_done') return 'auction';
    if (phase === 'tournament') return 'fixtures';
    if (phase === 'finished') return 'table';
    return null;
  }
  function ensureTab() {
    const ph = S.room.phase;
    if (S.tabPhase !== ph) { S.tabPhase = ph; S.tab = defaultTab(ph); }
    if (!tabsFor(ph).some(t => t[0] === S.tab)) S.tab = defaultTab(ph);
  }

  /* -------------------------------- render ------------------------------- */
  function topbar() {
    const r = S.room;
    return `<header class="topbar">
      <div class="brand">${ballSVG}<span>CRICKET AUCTION LEAGUE</span></div>
      <div class="grow"></div>
      ${r ? `<button class="pill code" data-act="copycode" title="Copy room code">${esc(r.code)} ⧉</button>` : ''}
      <span class="pill hide-sm"><span class="dot ${S.connected ? 'on' : ''}"></span>${S.connected ? 'Live' : 'Offline'}</span>
      ${r ? `<button id="voiceBtn" class="icon-btn" data-act="voice" aria-label="Voice chat">🎙</button>` : ''}
      <button class="icon-btn" data-act="mute" aria-label="${Sound.muted ? 'Unmute' : 'Mute'}">${Sound.muted ? '🔇' : '🔊'}</button>
    </header><div id="voiceSlot">${S.voiceOpen && r ? voicePanel() : ''}</div>${S.connected ? '' : '<div class="banner">Connection lost - reconnecting… your seat is saved.</div>'}`;
  }

  function render() {
    const r = S.room;
    let body = '', nav = '';
    if (S.hv) { body = viewTourHistory(); }
    else if (!r) body = viewHome();
    else if (r.phase === 'lobby') body = viewLobby();
    else {
      ensureTab();
      const tabs = tabsFor(r.phase);
      const tabBtns = tabs.map(t => `<button class="tab ${S.tab === t[0] ? 'active' : ''}" data-act="tab" data-tab="${t[0]}">${t[2]} ${t[1]}</button>`).join('');
      if (!S.hv) nav = `<nav class="bottomnav">${tabs.map(t => `<button class="${S.tab === t[0] ? 'active' : ''}" data-act="tab" data-tab="${t[0]}"><span class="ic">${t[2]}</span>${t[1]}</button>`).join('')}</nav>`;
      if (!S.hv) body = `<div class="tabs desk">${tabBtns}</div>` + viewTab();
    }
    const keep = document.activeElement && document.activeElement.id;
    root.innerHTML = topbar() + `<main class="shell">${body}</main>` + nav;
    if (keep) { const el = document.getElementById(keep); if (el) { el.focus(); try { const n = el.value.length; el.setSelectionRange(n, n); } catch (err) { /* not a text input */ } } }
    tickTimer(true);
    if (r && r.phase !== 'lobby' && S.tab === 'players' && !S.hv) renderPoolGrid();
  }

  /* ---- home ---- */
  function viewHome() {
    const f = S.form;
    return `<section class="hero">
        <div class="logo">${ballSVG}</div>
        <h1>Cricket <span>Auction League</span></h1>
        <p>Build your dream XI from real IPL players, outbid your friends in a live auction, then watch ball-by-ball T20 matches and a full tournament.</p>
      </section>
      <div class="home-grid">
        <div class="card">
          <h3>Create a room</h3>
          <div class="field"><label for="createTeam">Your team name</label>
            <input class="input" id="createTeam" maxlength="20" placeholder="e.g. Mumbai Mavericks" autocomplete="off" value="${esc(f.createTeam)}"></div>
          <button class="btn primary block" data-act="create">Create room</button>
          <p class="muted" style="font-size:13px;margin:10px 0 0">You become the host and get a code to share.</p>
        </div>
        <div class="card">
          <h3>Join a room</h3>
          <div class="field"><label for="joinCode">Room code</label>
            <input class="input code" id="joinCode" maxlength="8" placeholder="ABCDE" autocomplete="off" autocapitalize="characters" value="${esc(f.code)}"></div>
          <div class="field"><label for="joinTeam">Your team name</label>
            <input class="input" id="joinTeam" maxlength="20" placeholder="e.g. Delhi Dynamos" autocomplete="off" value="${esc(f.joinTeam)}"></div>
          <button class="btn gold block" data-act="join">Join room</button>
        </div>
      </div>
      <button class="btn ghost block hist-btn" data-act="histOpen">📚 Tournament History</button>
      <div class="card how"><h3>How it works</h3><ol>
        <li>2 to 8 friends join one private room with a 5-letter code, each with a custom franchise.</li>
        <li>The host brings players up one at a time. Everyone bids in real time; each bid adds ₹25 lakh and resets the clock.</li>
        <li>When the timer runs out the highest bidder wins the player. Keep an eye on your purse!</li>
        <li>After the auction the host starts a tournament - every team plays every other team, then the top 4 play IPL-style playoffs (Qualifier 1, Eliminator, Qualifier 2, Final).</li>
      </ol></div>`;
  }

  /* ---- lobby ---- */
  function viewLobby() {
    const r = S.room, host = isHost(), mine = me();
    const slots = [];
    for (let i = 0; i < r.rules.maxPlayers; i++) {
      const t = r.teams[i];
      if (!t) { slots.push(`<div class="slot empty">Waiting for player ${i + 1}…</div>`); continue; }
      const isH = t.id === r.hostId;
      slots.push(`<div class="slot">
        ${teamBadge(t, 46)}
        <div class="grow"><div class="name">${esc(t.team)} ${t.id === r.you ? '<span class="muted">(you)</span>' : ''}</div>
          ${t.owner ? `<div class="muted" style="font-size:12px">Owner: ${esc(t.owner)}</div>` : ''}
          <div class="row wrap" style="margin-top:4px;gap:6px">
            ${isH ? '<span class="tag host">Host</span>' : ''}
            ${t.connected ? (t.ready ? '<span class="tag ready">Ready</span>' : '<span class="tag wait">Not ready</span>') : '<span class="tag off">Offline</span>'}
          </div></div>
        ${host && t.id !== r.you ? `<button class="btn small danger" data-act="kick" data-id="${t.id}">Remove</button>` : ''}
        <span class="dot ${t.connected ? 'on' : ''}"></span></div>`);
    }
    const notReady = r.teams.filter(t => !t.ready).map(t => t.team);
    const offline = r.teams.filter(t => !t.connected).map(t => t.team);
    let hint = '';
    if (r.teams.length < r.rules.minPlayers) hint = `Need at least ${r.rules.minPlayers} teams (${r.teams.length}/${r.rules.minPlayers}).`;
    else if (notReady.length) hint = `Waiting for ${notReady.join(', ')} to get ready.`;
    else if (offline.length) hint = `${offline.join(', ')} offline.`;
    const canStart = host && !hint;
    return `<div class="spacer"></div>
      <div class="grid two">
        <div class="card codebox">
          <div class="bid-label">Room code - share this with your friends</div>
          <div class="big">${esc(r.code)}</div>
          <div class="row wrap" style="justify-content:center;margin-top:12px">
            <button class="btn ghost small" data-act="copycode">⧉ Copy code</button>
            <button class="btn ghost small" data-act="share">🔗 Share invite link</button>
          </div>
        </div>
        <div class="card">
          <h3>Teams (${r.teams.length}/${r.rules.maxPlayers})</h3>
          ${slots.join('')}
          <div class="row wrap" style="margin-top:6px">
            ${host
              ? `<button class="btn primary grow" data-act="startAuction" ${canStart ? '' : 'disabled'}>Start auction</button>`
              : `<button class="btn ${mine.ready ? 'ghost' : 'primary'} grow" data-act="ready">${mine.ready ? 'Not ready' : "I'm ready!"}</button>`}
            <button class="btn danger" data-act="leave">Leave</button>
          </div>
          <p class="muted center" style="margin:10px 0 0;font-size:14px">${host ? (hint || 'Everyone is ready - start whenever you like!') : (mine.ready ? 'Waiting for the host to start…' : 'Press ready when you are set.')}</p>
        </div>
      </div>
      <div class="spacer"></div>
      ${franchiseCard()}
      <div class="spacer"></div>
      <div class="card"><h3>Rules</h3><div class="rules">
        <div class="rule"><b>${fmt(r.rules.budget)}</b><span>Purse per team</span></div>
        <div class="rule"><b>+${fmt(r.rules.increment)}</b><span>Fixed bid step</span></div>
        <div class="rule"><b>${r.rules.firstTimer / 1000}s / ${r.rules.bidTimer / 1000}s</b><span>First / after-bid timer</span></div>
        <div class="rule"><b>${r.rules.minSquad}-${r.rules.maxSquad}</b><span>Squad size</span></div>
        <div class="rule"><b>2 pts</b><span>Per match win</span></div>
      </div>
      <p class="muted" style="font-size:13px;margin:12px 0 0">You must always keep enough purse to still fill a squad of ${r.rules.minSquad}, so the server may refuse a bid even if you have the cash.</p></div>`;
  }

  /* ---- tab router ---- */
  function viewTab() {
    switch (S.tab) {
      case 'auction': return viewAuction();
      case 'teams': return viewTeams();
      case 'players': return viewPlayers();
      case 'wishlist': return viewWishlist();
      case 'awards': return viewAwards();
      case 'feed': return viewHistory();
      case 'fixtures': return viewFixtures();
      case 'table': return viewTable();
      case 'matches': return viewMatches();
      case 'stats': return viewStats();
      default: return '';
    }
  }

  /* ---- auction ---- */
  function bidState() {
    const r = S.room, lot = r.lot, mine = me();
    if (!lot) return { can: false };
    if (lot.bidderId === r.you) return { can: false, label: `You're the highest bidder`, hint: 'Wait for someone to outbid you.' };
    if (mine.squad.length >= r.rules.maxSquad) return { can: false, label: 'Squad full', hint: `Max ${r.rules.maxSquad} players.` };
    const reserve = Math.max(0, r.rules.minSquad - mine.squad.length - 1) * 50;
    if (lot.nextBid > mine.purse) return { can: false, label: 'Not enough purse', hint: `You have ${fmt(mine.purse)} left.` };
    if (lot.nextBid + reserve > mine.purse) return { can: false, label: 'Reserve limit reached', hint: `Keep ${fmt(reserve)} spare to fill your minimum squad.` };
    return { can: true, label: `BID ${fmt(lot.nextBid)}`, hint: `Your purse: ${fmt(mine.purse)}` };
  }

  function purseList() {
    const r = S.room;
    const leader = r.lot && r.lot.bidderId;
    return `<div class="purse">${r.teams.map(t => `
      <div class="purse-row ${t.id === r.you ? 'me' : ''} ${t.id === leader ? 'leader' : ''}">
        <div class="row">${teamBadge(t, 26)}<span class="dot ${t.connected ? 'on' : ''}"></span><b class="grow">${esc(t.team)}${t.id === r.you ? ' <span class="muted">(you)</span>' : ''}</b>
          <b class="gold">${fmt(t.purse)}</b></div>
        <div class="bar"><i style="width:${Math.max(0, t.purse / r.rules.budget * 100)}%"></i></div>
        <div class="muted" style="font-size:12px">${t.squad.length}/${r.rules.maxSquad} players · spent ${fmt(t.spent)}${t.id === leader ? ' · <b class="gold">HIGH BIDDER</b>' : ''}</div>
      </div>`).join('')}</div>`;
  }

  function feedList(n, tall) {
    const items = S.room.feed.slice(-n).reverse();
    return `<div class="feed ${tall ? 'tall' : ''}">${items.map(f => `<div class="feed-item ${esc(f.type)}"><time>${timeStr(f.t)}</time>${esc(f.text)}</div>`).join('') || '<div class="muted">Nothing yet.</div>'}</div>`;
  }

  /* ---- bid strategy ---- */
  const crToLakh = v => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN; };
  function autoBox(lot, p) {
    const r = S.room, mine = me();
    if (!mine || r.phase !== 'auction') return '';
    const watched = r.watch && r.watch[p.id] !== undefined;
    if (lot.myAuto > 0) {
      return `<div class="autobox on"><div><b>🤖 Auto-bid ON</b> up to <b class="gold">${fmt(lot.myAuto)}</b><div class="muted" style="font-size:12px">I'll answer every outbid for you.</div></div>
        <button class="btn ghost small" data-act="autoClear">Cancel</button></div>`;
    }
    return `<div class="autobox collapsible ${S.autoOpen ? 'open' : ''}"><button class="autohead" data-act="autoOpen">🤖 Auto-bid &amp; star <span>${S.autoOpen ? '▴' : '▾'}</span></button><label for="autoCr">🤖 Auto-bid ceiling (₹ Cr)</label>
      <div class="row" style="gap:8px"><input class="input" id="autoCr" type="text" inputmode="decimal" placeholder="e.g. ${Math.max(1, Math.ceil(lot.nextBid / 100) + 2)}" value="${esc(S.autoCr || '')}" autocomplete="off">
      <button class="btn primary small" data-act="autoSet">Set</button>
      <button class="btn ghost small" data-act="watchToggle" data-id="${p.id}" title="Star this player">${watched ? '★' : '☆'}</button></div></div>`;
  }
  function squadGaps(mine) {
    const r = S.room;
    const ps = mine.squad.map(id => poolById(id)).filter(Boolean);
    const has = f => ps.filter(f).length;
    const checks = [
      ['Keeper', has(p => p.role === 'Wicketkeeper' || (p.categories || []).includes('Wicketkeeper')), 1],
      ['Openers', has(p => (p.categories || []).includes('Opener')), 2],
      ['Bowling options', has(p => p.role === 'Bowler' || p.role === 'All-rounder'), 5],
      ['Fast bowlers', has(p => (p.categories || []).some(c => /fast|swing/i.test(c))), 2],
      ['Spinners', has(p => (p.categories || []).some(c => /spin/i.test(c))), 1]
    ];
    return checks;
  }
  function strategyCard() {
    const r = S.room, mine = me();
    if (!mine || r.phase !== 'auction') return '';
    const left = Math.max(0, r.rules.minSquad - mine.squad.length);
    const reserve = Math.max(0, left - 1) * (r.rules.minBase || 50);
    const safe = Math.max(0, mine.purse - reserve);
    const gaps = squadGaps(mine);
    const watch = Object.entries(r.watch || {}).map(([id, max]) => ({ p: poolById(+id), max })).filter(x => x.p);
    const slots = r.rules.maxSquad - mine.squad.length;
    return `<div class="card strat"><h3>🧠 Strategy</h3>
      <div class="mini-stats"><div><b class="gold">${fmt(safe)}</b><span>Max safe bid</span></div><div><b>${left}</b><span>Min slots left</span></div><div><b>${slots}</b><span>Room in squad</span></div></div>
      ${safe < (r.lot ? r.lot.nextBid : 0) ? '<div class="warnline">⚠ You can no longer afford the next bid without breaking your minimum squad.</div>' : ''}
      <div class="chips gaps">${gaps.map(([n, have, need]) => `<span class="chip ${have >= need ? 'ok' : 'gap'}" title="${have} of ${need} wanted">${have >= need ? '✓' : '✗'} ${esc(n)} ${have}/${need}</span>`).join('')}</div>
      <div class="bid-label" style="margin-top:12px">Watchlist ${watch.length ? '(' + watch.length + ')' : ''}</div>
      ${watch.length ? watch.slice(0, 8).map(w => `<div class="wl-row"><span>${w.p.status === 'sold' ? '✓ ' : ''}${esc(w.p.name)} <span class="muted">${w.max ? '· auto ' + fmt(w.max) : ''}</span></span><button class="btn ghost small" data-act="wlRemove" data-id="${w.p.id}">✕</button></div>`).join('') + (watch.length > 8 ? `<div class="muted" style="font-size:12px">+${watch.length - 8} more</div>` : '') : '<div class="muted" style="font-size:13px">Open a player in the Players tab and press ☆ to track them. Add a ceiling to auto-bid when they come up.</div>'}
    </div>`;
  }

  /** Star round + skipped list shown next to the auction so no favourite is lost and nothing is skipped silently. */
  function starQueueCard() {
    const r = S.room;
    if (r.phase !== 'auction' || !r.starsLeft) return '';
    return `<div class="card starq"><h3>⭐ Star round <span class="muted" style="font-weight:400">${r.starsLeft} left</span></h3>
      <div class="chips">${r.starQueue.map(id => poolById(id)).filter(Boolean).map(p => `<span class="chip starchip">★ ${esc(dn(p))}</span>`).join('')}</div>
      <div class="muted" style="font-size:12px;margin-top:6px">Players any team starred come up first and can't be skipped by vote.</div></div>`;
  }
  function skippedCard() {
    const r = S.room;
    const list = r.pool.filter(p => p.status === 'skipped');
    const pending = r.pool.filter(p => p.status === 'available' && p.skipVotes > 0 && !(r.lot && r.lot.playerId === p.id));
    if (!list.length && !pending.length) return '';
    return `<div class="card skipc"><h3>⏭ Skipped players <span class="muted" style="font-weight:400">${list.length}</span></h3>
      ${list.map(p => `<div class="wl-row"><span>${esc(dn(p))} <span class="muted">${esc(p.role)}</span></span>${r.phase === 'auction' && isHost() ? `<button class="btn ghost small" data-act="restore" data-id="${p.id}">↩ Bring back</button>` : ''}</div>`).join('') || '<div class="muted" style="font-size:13px">None yet.</div>'}
      ${pending.length ? `<div class="bid-label" style="margin-top:10px">Skip votes in progress</div>${pending.slice(0, 6).map(p => `<div class="wl-row"><span>${esc(dn(p))}</span><b>${p.skipVotes}/${r.skip.need}</b></div>`).join('')}` : ''}
      ${!isHost() && list.length ? '<div class="muted" style="font-size:12px">The host can bring a skipped player back.</div>' : ''}</div>`;
  }

  /** Phone-only strip: every team's remaining purse at a glance, mine first, high bidder highlighted. */
  function purseStrip() {
    const r = S.room, leader = r.lot && r.lot.bidderId;
    const teams = [...r.teams].sort((a, b) => (b.id === r.you) - (a.id === r.you));
    return `<div class="pstrip">${teams.map(t => `<div class="ps ${t.id === r.you ? 'me' : ''} ${t.id === leader ? 'lead' : ''}"><span class="n">${esc(t.team)}${t.id === r.you ? ' (you)' : ''}</span><b>${fmt(t.purse)}</b><small>${t.squad.length}/${r.rules.maxSquad}</small></div>`).join('')}</div>`;
  }

  function viewAuction() {
    const r = S.room, host = isHost(), lot = r.lot;
    let stage = '';
    if (r.phase === 'auction_done') {
      const total = r.teams.reduce((a, t) => a + t.squad.length, 0);
      const short = r.teams.filter(t => t.squad.length < r.rules.minSquad);
      stage = `<div class="card center"><div class="big-emoji" style="font-size:60px">🎉</div><h2>Auction complete!</h2>
        <p class="muted">${total} player${total === 1 ? "" : "s"} sold · ${r.pool.filter(p => p.status === 'unsold').length} unsold.${short.length ? ` ${short.map(t => esc(t.team)).join(', ')} ${short.length > 1 ? 'have' : 'has'} fewer than ${r.rules.minSquad} players, which weakens ${short.length > 1 ? 'their' : 'its'} team.` : ''}</p>
        ${host ? '<button class="btn gold block" data-act="startTournament">🏆 Start tournament</button>' : '<p class="muted">Waiting for the host to start the tournament…</p>'}
        ${host ? '<div style="height:10px"></div><button class="btn ghost block" data-act="rematch">New game (back to lobby)</button>' : ''}</div>`;
    } else if (lot) {
      const p = poolById(lot.playerId);
      const bs = bidState();
      const enter = S.lastLotN !== lot.n; S.lastLotN = lot.n;
      const bidder = lot.bidderId ? teamById(lot.bidderId) : null;
      const [c1] = COUNTRY[p.countryCode] || ['#19d46f'];
      stage = `<div class="stage-main">
        <div class="card player-card ${enter ? 'enter' : ''}" style="--glow:${c1}66">
          <div class="bid-label">Lot #${lot.n} of ${r.pool.length} · ${esc(({ top: 'Top Players', emerging: 'Emerging Players', uncapped: 'Uncapped Players', indian: 'Indian Players', regular: 'Regular Players' })[p.lotCategory] || 'on the block')}</div>
          <div class="pc-head"><div class="avatar-wrap"><div class="ring"></div>${avatar(p)}</div>
          <div class="pc-info"><div class="pname">${r.watch && r.watch[p.id] !== undefined ? '<span class="gold">★</span> ' : ''}${esc(dn(p))}</div>
          <div class="chips"><span class="chip">${esc(p.country)}</span><span class="chip role-${esc(p.role)}">${esc(p.role)}</span>${r.watch && r.watch[p.id] !== undefined ? '<span class="chip wlchip">★ Wishlist</span>' : ''}${(p.categories || []).filter(c => c !== p.role).map(c => `<span class="chip hide-xs">${esc(c)}</span>`).join('')}</div>
          <div class="pc-base">Base price <b>${fmt(p.basePrice)}</b></div></div></div>
          ${statLine(p)}<button class="btn ghost small pc-full" data-act="pinfo" data-id="${p.id}" style="margin-top:8px">Full stats</button>
          <div class="mini-stats" style="margin-top:14px"><div><b>${fmt(p.basePrice)}</b><span>Base</span></div><div><b>${r.queueLeft}</b><span>Still to come</span></div><div><b>${r.pool.filter(x => x.status === 'sold').length}</b><span>Sold so far</span></div></div>
        </div>
        <div class="card bid-panel ${lot.bids >= 6 && lot.bidders >= 2 ? 'war' : ''}">
          ${lot.marquee || lot.stars || r.fast || (lot.bids >= 6 && lot.bidders >= 2) ? `<div class="badges">${lot.marquee ? '<span class="badge gold">⭐ MARQUEE</span>' : ''}${lot.stars ? `<span class="badge gold">★ STAR PLAYER · ${lot.stars} team${lot.stars > 1 ? 's' : ''}</span>` : ''}${r.fast ? '<span class="badge red">⚡ ACCELERATED</span>' : ''}${lot.bids >= 6 && lot.bidders >= 2 ? `<span class="badge fire">🔥 BIDDING WAR · ${lot.bids} bids</span>` : ''}</div>` : ''}
          <div class="bid-top">
            <div><div class="bid-label">${lot.bidderId ? 'Current bid' : 'Starting price'}</div>
              <div class="bid-amount" id="bidAmt">${fmt(lot.bidderId ? lot.bid : p.basePrice)}</div></div>
            <div class="timer" id="timer"><svg viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="42" fill="none" stroke-width="9"/><circle class="prog" id="timerProg" cx="50" cy="50" r="42" fill="none" stroke-width="9" stroke-linecap="round" stroke-dasharray="263.9" stroke-dashoffset="0"/></svg><b id="timerNum">--</b></div>
          </div>
          <div class="going" id="going"></div>
          <div><div class="bid-label">Highest bidder</div>
            <div class="bidder">${bidder ? `${teamDot(bidder.id)} ${esc(bidder.team)}${bidder.id === r.you ? ' <span class="gold">(you)</span>' : ''}` : '<span class="muted">No bids yet</span>'}</div></div>
          <button class="btn gold bid-btn block" data-act="bid" ${bs.can ? '' : 'disabled'}>${esc(bs.label)}</button>
          <div class="bid-hint">${esc(bs.hint || '')}</div>
          ${autoBox(lot, p)}
        </div>
      </div>`;
    } else {
      const lr = r.lastResult;
      let banner = '';
      if (lr) {
        const p = poolById(lr.playerId);
        banner = lr.result === 'sold'
          ? `<div class="result-banner sold"><div class="bid-label">Hammer down</div><h2 class="green">SOLD!</h2>
              <div class="avatar-wrap" style="width:130px;margin:10px auto">${avatar(p)}</div>
              <div class="pname">${esc(dn(p))}</div>
              <p style="font-size:18px;margin:6px 0 0">to <b>${esc(teamName(lr.teamId))}</b> for <b class="gold">${fmt(lr.price)}</b></p></div>`
          : `<div class="result-banner unsold"><div class="bid-label">No takers</div><h2 class="red">UNSOLD</h2>
              <div class="avatar-wrap" style="width:130px;margin:10px auto;filter:grayscale(.8)">${avatar(p)}</div>
              <div class="pname">${esc(dn(p))}</div></div>`;
      }
      const controls = host
        ? `<div class="host-controls">
            ${r.queueLeft && !r.fast ? '<button class="btn primary" data-act="next">▶ Next player</button>' : ''}
            ${r.queueLeft && !r.fast ? `<button class="btn ghost" data-act="fast" title="Short timers, players roll on automatically">⚡ Accelerated round</button>` : ''}
            ${r.fast ? '<button class="btn ghost" data-act="fastStop">⏹ End accelerated round</button>' : ''}
            ${!r.queueLeft && r.unsoldCount ? `<button class="btn gold" data-act="reauction">↻ Re-auction ${r.unsoldCount} unsold</button>` : ''}
            <button class="btn ghost" data-act="finish">Finish auction</button></div>`
        : '<p class="muted center">Waiting for the host to bring up the next player…</p>';
      stage = `${banner}<div class="card waiting"><div class="big-emoji">🔨</div>
        <h3 style="margin:8px 0">${r.history.length ? 'Ready for the next player' : 'The auction house is open'}</h3>
        <p class="muted" style="margin:0 0 16px">${r.queueLeft} player${r.queueLeft === 1 ? '' : 's'} left in the queue${r.unsoldCount ? ` · ${r.unsoldCount} unsold` : ''}${r.skippedCount ? ` · ${r.skippedCount} skipped` : ''}</p>${r.starsLeft && r.starQueue[0] ? `<p class="gold" style="margin:-8px 0 14px">★ Up next: ${esc((poolById(r.starQueue[0]) || {}).name || '')}</p>` : ''}${controls}</div>`;
    }
    return `<div class="auction-layout ${lot ? 'has-lot' : ''}">
      <div class="stage">${r.phase === 'auction' ? purseStrip() : ''}${stage}
        ${lot && host ? `<div class="muted center" style="font-size:13px">${r.fast ? '<button class="btn ghost small" data-act="fastStop">⏹ End accelerated round</button>' : 'Host: you can bring up the next player once this lot is resolved.'}</div>` : ''}</div>
      <aside class="grid">
        ${starQueueCard()}
        ${strategyCard()}
        <div class="card"><h3>Team purses</h3>${purseList()}</div>
        ${skippedCard()}
        <div class="card"><h3>Live activity</h3>${feedList(12)}</div>
      </aside></div>`;
  }

  /* ---- teams ---- */
  function viewTeams() {
    const r = S.room;
    const leader = r.tournament && r.tournament.standings[0] && r.tournament.standings[0].teamId;
    return `<div class="grid teams">${r.teams.map(t => {
      const squad = t.squad.map(poolById).filter(Boolean);
      return `<div class="card team-card">
        <h4>${teamBadge(t, 34)} ${esc(t.team)} ${t.id === r.you ? '<span class="tag ready">You</span>' : ''} ${t.id === r.hostId ? '<span class="tag host">Host</span>' : ''}${r.phase === 'finished' && t.id === (r.tournament || {}).champion ? ' 🏆' : ''}</h4>
        <div class="stats"><div><b class="gold">${fmt(t.purse)}</b><span>Remaining</span></div><div><b>${fmt(t.spent)}</b><span>Spent</span></div><div><b>${t.squad.length}/${r.rules.maxSquad}</b><span>Squad</span></div></div>
        <div class="bar" style="margin-bottom:12px"><i style="width:${t.purse / r.rules.budget * 100}%"></i></div>
        <div class="role-row">${['Batsman', 'Bowler', 'All-rounder', 'Wicketkeeper'].map(role => `<span class="chip role-${role}">${role === 'Wicketkeeper' ? 'WK' : role === 'All-rounder' ? 'AR' : role === 'Batsman' ? 'BAT' : 'BOWL'} ${t.roles[role] || 0}</span>`).join('')}</div>
        <div class="squad-list">${squad.map(p => `<div class="squad-item"><div class="av">${avatar(p)}</div><div><div class="nm">${esc(dn(p))}</div><small>${esc(p.role)} · ${esc(p.countryCode)}</small></div><div class="pr">${fmt(p.price)}</div></div>`).join('') || '<div class="muted">No players yet.</div>'}</div>
      </div>`;
    }).join('')}</div>${leader ? '' : ''}`;
  }

  /* ---- players ---- */
  function viewPlayers() {
    const r = S.room;
    const roles = ['All', 'Batsman', 'Bowler', 'All-rounder', 'Wicketkeeper'];
    const stats = ['All', 'available', 'sold', 'unsold', 'skipped'];
    const multi = r.pool.some(p => p.seasonsPlayed);
    const teamsOf = p => [...new Set(Object.values(p.teamHistory || p.teams && { x: Object.keys(p.teams) } || {}).flat())];
    const teams = [...new Set(r.pool.flatMap(teamsOf))].sort();
    const countries = [...new Set(r.pool.map(p => p.country).filter(Boolean))].sort();
    const sel = (id, cur, opts, all) => `<select class="input fsel" id="${id}"><option value="All">${all}</option>${opts.map(o => `<option value="${esc(o)}" ${cur === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    const sold = r.pool.filter(p => p.status === 'sold').length;
    const mineStars = r.pool.filter(p => r.watch && r.watch[p.id] !== undefined).length;
    return `<div class="muted" style="margin-bottom:10px">${r.pool.length} players · ${sold} sold · ${r.pool.filter(p => p.status === 'unsold').length} unsold · ${r.skippedCount} skipped · <span class="gold">★ ${mineStars} starred</span></div>
      ${r.starsLeft ? `<div class="starbar">⭐ <b>Star round:</b> ${r.starsLeft} starred player${r.starsLeft === 1 ? '' : 's'} will be brought up first.</div>` : ''}
      <div class="filters">
        <input class="input" id="poolSearch" placeholder="Search player or country" value="${esc(S.pf.q)}">
        ${roles.map(x => `<button class="fchip ${S.pf.role === x ? 'active' : ''}" data-act="frole" data-v="${x}">${x}</button>`).join('')}
      </div>
      <div class="filters fsels">${multi ? sel('pfSeason', S.pf.season, ['2024', '2025', '2026'], 'Any season') : ''}${sel('pfTeam', S.pf.team, teams, 'Any IPL team')}${sel('pfCountry', S.pf.country, countries, 'Any country')}</div>
      <div class="filters"><button class="fchip star ${S.pf.star ? 'active' : ''}" data-act="fstar">★ Starred only</button>${stats.map(x => `<button class="fchip ${S.pf.status === x ? 'active' : ''}" data-act="fstatus" data-v="${x}">${x === 'All' ? 'All statuses' : x[0].toUpperCase() + x.slice(1)}</button>`).join('')}</div>
      <div class="pool-grid" id="poolGrid"></div>`;
  }
  /** IPL teams a player appeared for: one season (if given) or all seasons we hold. */
  function playerTeams(p, season) {
    if (p.teamHistory) return season && season !== 'All' ? (p.teamHistory[season] || []) : [...new Set(Object.values(p.teamHistory).flat())];
    return p.teams ? Object.keys(p.teams) : [];
  }
  const lastTeam = p => { const h = p.teamHistory; if (h) { const k = Object.keys(h).sort().pop(); return (h[k] || [])[0] || ''; } return p.teams ? Object.keys(p.teams)[0] || '' : ''; };

  /* ---- wishlist (team-specific, private; only the star count is shared) ---- */
  function viewWishlist() {
    const r = S.room, w = r.watch || {};
    const mine = r.pool.filter(p => w[p.id] !== undefined);
    const roles = ['All', 'Batsman', 'Bowler', 'All-rounder', 'Wicketkeeper'];
    const list = mine.filter(p => S.wf === 'All' || p.role === S.wf);
    const waiting = mine.filter(p => p.status === 'available').length;
    const card = p => {
      const live = r.lot && r.lot.playerId === p.id;
      const st = live ? '<span class="gold">ON THE BLOCK NOW</span>' : p.status === 'sold' ? `<span class="green">SOLD ${fmt(p.price)}</span> <span class="muted">to ${esc(teamName(p.teamId))}</span>` : p.status === 'unsold' ? '<span class="red">UNSOLD</span>' : p.status === 'skipped' ? '<span class="muted">SKIPPED</span>' : '<span class="muted">AVAILABLE</span>';
      const mineBuy = p.teamId === r.you && p.status === 'sold' ? ' <span class="tag ready">Yours</span>' : '';
      return `<div class="wcard ${live ? 'live' : ''} ${p.status}"><div class="av" data-act="pinfo" data-id="${p.id}">${avatar(p)}</div>
        <div class="wbody"><div class="nm" data-act="pinfo" data-id="${p.id}">★ ${esc(dn(p))}${mineBuy}</div>
          <div class="chips" style="justify-content:flex-start;margin:4px 0"><span class="chip role-${esc(p.role)}">${esc(p.role)}</span><span class="chip">${esc(p.country)}</span></div>
          <div class="muted" style="font-size:12.5px">Base <b class="gold">${fmt(p.basePrice)}</b>${w[p.id] > 0 ? ` · auto-bid to <b>${fmt(w[p.id])}</b>` : ''}</div>
          ${statLine(p)}
          <div class="wst">${st}</div></div>
        <button class="starbtn on wl-x" data-act="starToggle" data-id="${p.id}" aria-label="Remove from wishlist">★</button></div>`;
    };
    return `<div class="wl-head"><h3 style="margin:0">★ My wishlist <span class="gold">${mine.length}</span></h3><span class="muted">${waiting} still to be auctioned · private to your team</span></div>
      <div class="muted" style="font-size:13px;margin:4px 0 10px">Shortlist players you want. Wishlisting never reserves or buys anyone - every team can still bid on them, and you'll get a small alert when one comes up.</div>
      <div class="filters">${roles.map(x => `<button class="fchip ${S.wf === x ? 'active' : ''}" data-act="wfrole" data-v="${x}">${x}</button>`).join('')}</div>
      <div class="wl-grid">${list.map(card).join('') || `<div class="card center muted">${mine.length ? 'No wishlist players with that role.' : 'Your wishlist is empty. Open the Players tab and tap ☆ next to anyone you want to buy.'}</div>`}</div>`;
  }

  function renderPoolGrid() {
    const g = $('#poolGrid'); if (!g) return;
    const r = S.room, q = S.pf.q.trim().toLowerCase();
    const list = r.pool.filter(p =>
      (S.pf.role === 'All' || p.role === S.pf.role) &&
      (S.pf.status === 'All' || p.status === S.pf.status) &&
      (!S.pf.star || (r.watch && r.watch[p.id] !== undefined)) &&
      (S.pf.season === 'All' || (p.seasonsPlayed || []).includes(S.pf.season) || (!p.seasonsPlayed && p.statSeason === S.pf.season)) &&
      (S.pf.team === 'All' || playerTeams(p, S.pf.season).includes(S.pf.team)) &&
      (S.pf.country === 'All' || p.country === S.pf.country) &&
      (!q || p.name.toLowerCase().includes(q) || (p.fullName || '').toLowerCase().includes(q) || p.country.toLowerCase().includes(q)));
    g.innerHTML = list.map(p => {
      const live = r.lot && r.lot.playerId === p.id;
      const st = live ? '<span class="gold">ON THE BLOCK</span>'
        : p.status === 'sold' ? `<span class="green">SOLD ${fmt(p.price)}</span><div class="meta">${esc(teamName(p.teamId))}</div>`
        : p.status === 'unsold' ? '<span class="red">UNSOLD</span>' : '<span class="muted">AVAILABLE</span>';
      const starred = r.watch && r.watch[p.id] !== undefined;
      const voted = r.skip.mine.includes(p.id);
      const canAct = r.phase === 'auction';
      const act = !canAct ? '' : p.status === 'skipped'
        ? (isHost() ? `<button class="btn small gold" data-act="restore" data-id="${p.id}">↩ Bring back</button>` : '<span class="tag">Skipped</span>')
        : p.status === 'available' && !live
          ? `<button class="skipbtn ${voted ? 'on' : ''}" data-act="skip" data-id="${p.id}" title="${voted ? 'Withdraw your skip vote' : 'Vote to skip - every team must agree'}">${voted ? '✓ ' : '⏭ '}Skip <b>${p.skipVotes}/${r.skip.need}</b></button>`
          : '';
      const starBtn = canAct && p.status !== 'sold' ? `<button class="starbtn ${starred ? 'on' : ''}" data-act="starToggle" data-id="${p.id}" aria-label="${starred ? 'Remove star' : 'Star player'}">${starred ? '★' : '☆'}</button>` : '';
      return `<div class="pcard ${live ? 'live' : p.status} ${starred ? 'starred' : ''}" data-act="pinfo" data-id="${p.id}" style="cursor:pointer">${starBtn}${p.stars ? `<span class="starn" title="${p.stars} team(s) starred this player">★${p.stars}</span>` : ''}<div class="av">${avatar(p)}</div><div class="nm">${esc(dn(p))}</div>
        <div class="meta">${esc((p.categories && p.categories.length ? p.categories.slice(0, 2).join(' · ') : p.role))}</div><div class="meta">${esc(p.country)}${lastTeam(p) ? ' · ' + esc(lastTeam(p).replace(/^(Royal Challengers|Chennai Super|Mumbai|Kolkata Knight|Delhi|Punjab|Rajasthan|Sunrisers|Gujarat|Lucknow Super)\s*/, '').slice(0, 14)) : ''}</div><div class="meta">Base ${fmt(p.basePrice)}</div><div class="st">${st}</div>${act ? `<div class="pact">${act}</div>` : ''}</div>`;
    }).join('') || '<div class="muted">No players match.</div>';
  }

  /* ---- tournament awards (orange cap, purple cap, sixes, fours) ---- */
  const AWARDS = [
    { k: 'orange', title: 'Orange Cap', sub: 'Most runs', icon: '🧢', cls: 'orange', big: r => r.runs, unit: 'runs', line: r => `${r.matches} M · avg ${r.avg == null ? '-' : r.avg} · SR ${r.sr} · HS ${r.hs}`, row: r => `${r.runs} runs <small>SR ${r.sr}</small>` },
    { k: 'purple', title: 'Purple Cap', sub: 'Most wickets', icon: '🎓', cls: 'purple', big: r => r.wkts, unit: 'wkts', line: r => `${r.matches} M · econ ${r.econ == null ? '-' : r.econ} · avg ${r.avg == null ? '-' : r.avg} · ${r.overs} ov`, row: r => `${r.wkts} wkts <small>econ ${r.econ}</small>` },
    { k: 'sixes', title: 'Most Sixes', sub: 'Biggest hitter', icon: '💥', cls: 'sixes', big: r => r.sixes, unit: 'sixes', line: r => `${r.runs} runs · ${r.matches} M · SR ${r.sr}`, row: r => `${r.sixes} sixes <small>${r.runs} runs</small>` },
    { k: 'fours', title: 'Most Fours', sub: 'Boundary king', icon: '🏏', cls: 'fours', big: r => r.fours, unit: 'fours', line: r => `${r.runs} runs · ${r.matches} M · SR ${r.sr}`, row: r => `${r.fours} fours <small>${r.runs} runs</small>` }
  ];
  function awardCards(aw, final) {
    if (!aw) return '<div class="card muted center">Loading awards…</div>';
    if (!aw.matches) return '<div class="card muted center">No matches have been played yet. Awards appear after the first match and update after every match.</div>';
    return `<div class="awards">${AWARDS.map(d => {
      const rows = aw[d.k] || [], lead = rows.filter(r => r.rank === 1);
      const rest = rows.filter(r => r.rank !== 1).slice(0, 4);
      return `<div class="card award ${d.cls}">
        <div class="aw-head"><span class="aw-ic">${d.icon}</span><div><b>${d.title}</b><div class="muted">${d.sub}${final ? ' · <span class="gold">FINAL WINNER' + (lead.length > 1 ? 'S' : '') + '</span>' : ' · current leader' + (lead.length > 1 ? 's' : '')}</div></div></div>
        ${lead.length ? lead.map(r => `<div class="aw-lead"><div class="aw-big">${d.big(r)}<small>${d.unit}</small></div><div><div class="aw-name">${r.joint ? '🤝 ' : '🏆 '}${esc(r.name)}</div><div class="muted">${esc(r.team)}</div><div class="aw-line">${d.line(r)}</div></div></div>`).join('') + (lead.length > 1 ? '<div class="muted" style="font-size:12px">Joint leaders - level on every tie-break.</div>' : '') : '<div class="muted">Nobody yet.</div>'}
        <div class="aw-list">${rest.map(r => `<div class="aw-row"><span class="rk">${r.rank}</span><span class="nm">${r.joint ? '🤝 ' : ''}${esc(r.name)} <span class="muted">${esc(r.team)}</span></span><b>${d.row(r)}</b></div>`).join('')}</div>
      </div>`;
    }).join('')}</div>`;
  }
  async function loadAwards() {
    const r = S.room, t = r && r.tournament;
    if (!t || !t.id) return;
    const key = t.id + ':' + t.played;
    if (S.awKey === key || S.awBusy) return;
    S.awBusy = true;
    try { S.awards = await (await fetch(`/api/tournament/${t.id}/awards`)).json(); S.awKey = key; if (S.tab === 'awards') render(); } catch (e) { /* offline */ }
    S.awBusy = false;
  }
  function viewAwards() {
    const t = S.room.tournament; if (!t) return '';
    const done = t.status === 'complete';
    return `<div class="wl-head"><h3 style="margin:0">🏅 Tournament awards</h3><button class="btn ghost small" data-act="histOpen">📚 Past tournaments</button></div>
      <div class="muted" style="font-size:13px;margin:4px 0 12px">Calculated from the real simulated scorecards, ${(S.awards && S.awards.matches) || 0} match${S.awards && S.awards.matches === 1 ? '' : 'es'} so far. Updated after every match. Ties go to strike rate / economy / runs; level players share the lead.</div>
      ${done ? '<div class="champ-banner" style="margin-bottom:12px"><div style="font-size:34px">🏆</div><h3>Final award winners</h3></div>' : ''}
      ${awardCards(S.awards, done)}`;
  }

  /* ---- permanent tournament history ---- */
  const dateStr = ms => ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '-';
  async function loadTourList() {
    try { S.tours = await (await fetch('/api/tournaments')).json(); } catch (e) { S.tours = []; toast('Could not load tournament history.', 'error'); }
    render();
  }
  async function loadTour(id) {
    S.hd = { id, tab: 'overview', t: null };
    render();
    try { const res = await fetch('/api/tournament/' + id); if (!res.ok) throw new Error(); S.hd.t = await res.json(); } catch (e) { S.hd = null; toast('Could not load that tournament.', 'error'); }
    render();
  }
  function viewTourHistory() {
    const back = `<button class="btn ghost small" data-act="${S.hd ? 'histList' : 'histClose'}">← ${S.hd ? 'All tournaments' : 'Back'}</button>`;
    if (!S.hd) {
      const list = S.tours;
      return `<div class="wl-head" style="margin-top:14px">${back}<h3 style="margin:0">📚 Tournament history</h3></div>
        <div class="muted" style="font-size:13px;margin:6px 0 12px">Every finished tournament is saved permanently - newest first. Tap one for standings, awards, scorecards and ball-by-ball replays.</div>
        ${!list ? '<div class="card center muted">Loading…</div>' : !list.length ? '<div class="card center muted">No tournaments yet. Finish one and it will appear here.</div>' : list.map(t => `
        <div class="card tour" data-act="histOpenOne" data-id="${esc(t.id)}"><div class="row wrap"><b class="grow">${esc(t.name)}</b><span class="tag ${t.status === 'complete' ? 'ready' : 'host'}">${t.status === 'complete' ? 'Complete' : 'In progress'}</span></div>
          <div class="muted" style="font-size:13px">${dateStr(t.startedAt)}${t.endedAt ? ' → ' + dateStr(t.endedAt) : ''} · ${t.teams.length} teams: ${esc(t.teams.map(x => x.team).join(', '))}</div>
          ${t.championName ? `<div style="margin-top:6px">🏆 <b>${esc(t.championName)}</b> <span class="muted">· runner-up ${esc(t.runnerUp || '-')}</span></div><div class="muted" style="font-size:13px">${esc(t.finalSummary || '')}</div>` : ''}</div>`).join('')}`;
    }
    const h = S.hd, t = h.t;
    if (!t) return `<div class="wl-head" style="margin-top:14px">${back}</div><div class="card center muted">Loading…</div>`;
    const tabs = [['overview', 'Overview'], ['standings', 'Standings'], ['awards', 'Awards'], ['players', 'Players'], ['matches', 'Matches']];
    let body = '';
    if (h.tab === 'overview') {
      body = `<div class="card"><h3>${esc(t.name)}</h3>
        <div class="mini-stats"><div><b>${dateStr(t.startedAt)}</b><span>Started</span></div><div><b>${dateStr(t.endedAt)}</b><span>Ended</span></div><div><b>${t.teams.length}</b><span>Teams</span></div></div>
        ${t.championName ? `<p style="margin:12px 0 0">🏆 Champion: <b class="gold">${esc(t.championName)}</b><br>🥈 Runner-up: <b>${esc(t.runnerUp || '-')}</b><br><span class="muted">Final: ${esc(t.finalSummary || '-')}</span></p>` : '<p class="muted">This tournament was not finished.</p>'}</div>
        <div class="grid teams">${t.teams.map(x => `<div class="card"><h4>${esc(x.team)}${x.owner ? ' <span class="muted">· ' + esc(x.owner) + '</span>' : ''}</h4><div class="muted" style="font-size:12.5px">${esc((x.squad || []).join(', ') || 'No squad')}</div></div>`).join('')}</div>`;
    } else if (h.tab === 'standings') {
      body = `<div class="card"><h3>Points table</h3><div style="overflow-x:auto"><table class="table"><thead><tr><th>#</th><th>Team</th><th>P</th><th>W</th><th>L</th><th>NRR</th><th>Pts</th></tr></thead><tbody>${t.standings.map((s, i) => `<tr class="${s.teamId === t.championId ? 'champ' : ''}"><td>${i + 1}</td><td>${esc(s.team)}${s.teamId === t.championId ? ' 🏆' : ''}</td><td>${s.played}</td><td>${s.won}</td><td>${s.lost != null ? s.lost : s.played - s.won - (s.tied || 0) - (s.nr || 0)}</td><td>${s.nrr > 0 ? '+' : ''}${Number(s.nrr).toFixed(3)}</td><td><b>${s.points}</b></td></tr>`).join('')}</tbody></table></div><div class="muted" style="font-size:12px">League stage only. Playoffs decided the champion.</div></div>`;
    } else if (h.tab === 'awards') {
      body = awardCards(t.finalAwards || t.awards, t.status === 'complete');
    } else if (h.tab === 'players') {
      const bat = [...t.players.bat].sort((a, b) => b.runs - a.runs), bowl = [...t.players.bowl].sort((a, b) => b.wkts - a.wkts || a.runs - b.runs);
      body = awardCards(t.finalAwards || t.awards, false) + `<div class="card"><h3>Batting - all players</h3><div style="overflow-x:auto"><table class="table sc"><thead><tr><th>Player</th><th>Team</th><th>M</th><th>Runs</th><th>Avg</th><th>SR</th><th>4s</th><th>6s</th></tr></thead><tbody>${bat.map(b => `<tr><td>${esc(b.name)}</td><td>${esc(b.team)}</td><td>${b.matches}</td><td><b>${b.runs}</b></td><td>${b.avg == null ? '-' : b.avg}</td><td>${b.sr}</td><td>${b.fours}</td><td>${b.sixes}</td></tr>`).join('')}</tbody></table></div></div>
        <div class="card"><h3>Bowling - all players</h3><div style="overflow-x:auto"><table class="table sc"><thead><tr><th>Player</th><th>Team</th><th>M</th><th>O</th><th>R</th><th>W</th><th>Econ</th><th>Avg</th></tr></thead><tbody>${bowl.map(b => `<tr><td>${esc(b.name)}</td><td>${esc(b.team)}</td><td>${b.matches}</td><td>${b.overs}</td><td>${b.runs}</td><td><b>${b.wkts}</b></td><td>${b.econ == null ? '-' : b.econ}</td><td>${b.avg == null ? '-' : b.avg}</td></tr>`).join('')}</tbody></table></div></div>`;
    } else {
      const lab = Object.fromEntries((t.fixtures || []).filter(f => f.matchId).map(f => [f.matchId, f.label]));
      body = t.matches.map((m, i) => `<div class="card"><div class="muted" style="font-size:12px">${esc(lab[m.id] || (m.kind === 'playoff' ? 'Playoff' : 'Match ' + (i + 1)))} · ${dateStr(m.played_at)}</div>
        <b>${esc(m.home_name)} vs ${esc(m.away_name)}</b><div class="gold" style="font-size:14px">${esc(m.summary)}</div>${m.potm_name ? `<div class="muted" style="font-size:12px">🏅 ${esc(m.potm_name)}</div>` : ''}
        <div class="row wrap" style="margin-top:8px"><button class="btn small ghost" data-act="watch" data-id="${m.id}" data-v="card">📋 Scorecard</button><button class="btn small primary" data-act="watch" data-id="${m.id}" data-v="live">▶ Ball by ball</button></div></div>`).join('') || '<div class="card muted center">No matches saved.</div>';
    }
    return `<div class="wl-head" style="margin-top:14px">${back}<h3 style="margin:0">${esc(t.name)}</h3></div>
      <div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${h.tab === k ? 'active' : ''}" data-act="histTab" data-v="${k}">${l}</button>`).join('')}</div>${body}`;
  }

  /* ---- history ---- */
  function viewHistory() {
    const r = S.room;
    const rows = [...r.history].reverse().map(h => {
      const p = poolById(h.playerId);
      return `<div class="feed-item ${h.result}"><time>#${h.n}</time><b>${esc(dn(p))}</b> - ${h.result === 'sold' ? `<span class="green">sold to ${esc(teamName(h.teamId))}</span> for <b class="gold">${fmt(h.price)}</b>` : '<span class="red">unsold</span>'}</div>`;
    }).join('') || '<div class="muted">No players have been auctioned yet.</div>';
    return `<div class="grid two"><div class="card"><h3>Auction history</h3><div class="feed tall">${rows}</div></div>
      <div class="card"><h3>Live activity feed</h3>${feedList(80, true)}</div></div>`;
  }

  /* ---- tournament ---- */
  function viewFixtures() {
    const r = S.room, t = r.tournament, host = isHost();
    const played = t.fixtures.filter(f => f.result).length;
    const newest = S.prevPlayed !== null && played > S.prevPlayed ? t.fixtures.filter(f => f.result).slice(-1)[0] : null;
    S.prevPlayed = played;
    const champ = t.champion ? `<div class="champ-banner"><div style="font-size:44px">🏆</div><h2>${esc(teamName(t.champion))} are the champions!</h2><button class="btn gold small" data-act="showChamp" style="margin-top:10px">🎉 Celebrate</button></div>` : '';
    const controls = host && r.phase === 'tournament'
      ? `<div class="host-controls" style="margin-bottom:14px"><button class="btn primary" data-act="playNext">▶ Play next match</button><button class="btn gold" data-act="playAll">⏩ Simulate all remaining</button></div>`
      : (r.phase === 'tournament' ? '<p class="muted center">The host plays the matches - sit back and watch!</p>' : (host ? '<div class="host-controls" style="margin-bottom:14px"><button class="btn ghost" data-act="rematch">New game (back to lobby)</button></div>' : ''));
    const rounds = [...new Set(t.fixtures.map(f => f.round))];
    const po = t.playoffs;
    const poHtml = po ? `<h3 class="po-title">🏆 Playoffs</h3><div class="po-seeds">${po.seeds.map((id, i) => `<span class="chip">#${i + 1} ${esc(teamName(id))}</span>`).join('')}</div>
      <div class="grid teams">${po.matches.map(m => fixtureCard(m, false)).join('')}</div>` : '';
    return champ + controls + `<div class="muted" style="margin-bottom:10px">${played}/${t.fixtures.length} league matches played${po ? ' · playoffs ' + po.matches.filter(m => m.result).length + '/' + po.matches.length : (t.fixtures.length === played ? '' : ' · top ' + Math.min(4, r.teams.length) + ' go through to the playoffs')}</div>` + poHtml +
      rounds.map(rd => `<h3 class="muted" style="margin:14px 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.1em">Round ${rd}</h3><div class="grid teams">${t.fixtures.filter(f => f.round === rd).map(f => fixtureCard(f, newest && newest.id === f.id)).join('')}</div>`).join('');
  }
  function fixtureCard(f, isNew) {
    const res = f.result;
    const line = (teamId, inn) => {
      if (!teamId) return '<div class="fx-team"><span class="muted">To be decided</span><span class="muted">-</span></div>';
      const win = res && res.winner === teamId;
      return `<div class="fx-team ${win ? 'win' : ''}"><span>${teamDot(teamId)} ${esc(teamName(teamId))} ${win ? '🏅' : ''}</span>
        ${inn ? `<span class="score">${inn.runs}/${inn.wkts}<small>(${overs(inn.balls)})</small></span>` : '<span class="muted">-</span>'}</div>`;
    };
    return `<div class="card fixture ${isNew ? 'fx-new' : ''}"><div class="head"><span>${f.label ? '<b class="gold">' + esc(f.label) + '</b>' : 'Match ' + esc(f.id.slice(1))}</span><span>${res ? 'Result' : (f.home && f.away ? 'Up next' : 'Waiting')}</span></div>
      ${line(f.home, res && res.innings.find(i => i.teamId === f.home))}${line(f.away, res && res.innings.find(i => i.teamId === f.away))}
      ${res ? `<div class="fx-summary">${esc(res.summary)}</div>
        ${res.potm ? `<div class="fx-perf">🏅 Player of the Match: ${CALPhoto.img(res.potm.name, 24)} <b>${esc(res.potm.name)}</b></div>` : ''}
        ${f.matchId ? `<div class="row" style="margin-top:6px"><button class="btn small gold" data-act="watch" data-id="${f.matchId}">▶ Watch</button><button class="btn small ghost" data-act="watch" data-id="${f.matchId}" data-v="card">📋 Scorecard</button></div>` : ''}
        <div class="fx-perf">${res.topScorer ? `⭐ ${CALPhoto.img(res.topScorer.name, 22)} ${esc(res.topScorer.name)} ${res.topScorer.runs} runs` : ''}${res.topBowler ? ` · 🎯 ${CALPhoto.img(res.topBowler.name, 22)} ${esc(res.topBowler.name)} ${res.topBowler.wkts} wkts` : ''}</div>`
        : '<div class="fx-upcoming">vs</div>'}</div>`;
  }
  function viewTable() {
    const r = S.room, t = r.tournament;
    const champ = t.champion ? `<div class="champ-banner"><div style="font-size:44px">🏆</div><h2>${esc(teamName(t.champion))} are the champions!</h2><button class="btn gold small" data-act="showChamp" style="margin-top:10px">🎉 Celebrate</button></div>` : '';
    return champ + `<div class="card"><h3>Points table</h3><div style="overflow-x:auto"><table class="table"><thead><tr><th>#</th><th>Team</th><th>P</th><th>W</th><th>L</th><th>NRR</th><th>Pts</th></tr></thead><tbody>
      ${t.standings.map((s, i) => `<tr class="${i === 0 ? 'top' : ''}"><td>${i + 1}${r.teams.length >= 3 && i < 4 ? ' <span class="gold" title="Qualifies for the playoffs">●</span>' : ''}</td><td>${teamDot(s.teamId)} ${esc(teamName(s.teamId))}</td><td>${s.played}</td><td>${s.won}</td><td>${s.lost}</td><td>${s.nrr > 0 ? '+' : ''}${s.nrr.toFixed(3)}</td><td class="pts">${s.points}</td></tr>`).join('')}
      </tbody></table></div><p class="muted" style="font-size:12px;margin:10px 0 0">2 points for a win. Ties on points are split by net run rate. ● = qualifies for the playoffs (top 4; top 3 in a 3-team league).</p></div>`;
  }
  function championScreen() {
    const r = S.room, t = r.tournament, id = t.champion, row = t.standings.find(s => s.teamId === id);
    const colors = ['#f6c744', '#19d46f', '#ffffff', '#ff5a5f', '#4aa8ff'];
    let conf = '';
    for (let i = 0; i < 70; i++) {
      conf += `<i style="left:${Math.random() * 100}%;background:${colors[i % colors.length]};animation-duration:${3 + Math.random() * 4}s;animation-delay:${-Math.random() * 6}s;transform:rotate(${Math.random() * 360}deg)"></i>`;
    }
    const squad = teamById(id).squad.map(poolById).filter(Boolean).slice(0, 3).map(p => p.name);
    return `<div class="champion-screen"><div class="confetti">${conf}</div><div class="inner">
      <div class="trophy">🏆</div><div class="bid-label">Cricket Auction League champions</div>
      <h1>${esc(teamName(id))}</h1>
      <p style="font-size:18px">${row.won} wins from ${row.played} · NRR ${row.nrr > 0 ? '+' : ''}${row.nrr.toFixed(3)} · ${row.points} pts</p>
      ${id === r.you ? '<p class="gold" style="font-size:20px;font-weight:800">That\'s YOU! Congratulations! 🎉</p>' : ''}
      <p class="muted">${squad.length ? 'Led by ' + esc(squad.join(', ')) : ''}</p>
      <div class="row wrap" style="justify-content:center;margin-top:16px"><button class="btn primary" data-act="closeChamp">View table</button>${isHost() ? '<button class="btn gold" data-act="rematch">Play again</button>' : ''}</div>
    </div></div>`;
  }

  /* ===================== franchise, matches, stats, voice (upgrade) ===================== */
  const PITCH_LBL = { flat: 'Flat batting track', balanced: 'Balanced', green: 'Green seamer', turning: 'Dry turner', slow: 'Slow & low' };
  const WEATHER_LBL = { clear: 'Clear', overcast: 'Overcast (swing)', dew: 'Heavy dew', hot: 'Hot & humid' };

  function jersey(t, size) {
    const a = t.primary || '#19d46f', b = t.secondary || '#f6c744';
    return `<svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true"><path d="M20 8 L8 16 L14 28 L20 25 L20 56 L44 56 L44 25 L50 28 L56 16 L44 8 Q32 18 20 8Z" fill="${a}" stroke="rgba(0,0,0,.35)" stroke-width="2"/><path d="M20 8 Q32 18 44 8 L44 13 Q32 23 20 13Z" fill="${b}"/><rect x="20" y="36" width="24" height="5" fill="${b}" opacity=".9"/></svg>`;
  }
  function teamBadge(t, size = 44) {
    if (!t) return '';
    if (t.logoV) return `<img class="tlogo" style="width:${size}px;height:${size}px;border-color:${esc(t.primary)}" src="/api/logo/${esc(S.room.code)}/${esc(t.id)}?v=${t.logoV}" alt="${esc(t.team)} logo">`;
    return `<span class="tlogo" style="width:${size}px;height:${size}px;border-color:${esc(t.primary)};background:${esc(t.primary)}22">${jersey(t, Math.round(size * .8))}</span>`;
  }

  /* ---- player detail ---- */
  function statLine(p) {
    const st = p.stats; if (!st) return '';
    const season = p.statSeason || S.room.settings.season;
    const f = (b, w) => {
      const bat = b.bat.balls ? `${b.bat.runs} runs · avg ${b.bat.avg == null ? '-' : b.bat.avg} · SR ${b.bat.sr}` : '';
      const bowl = b.bowl.balls ? `${b.bowl.wkts} wkts · econ ${b.bowl.econ}` : '';
      return [bat, bowl].filter(Boolean).join(' | ') || 'did not bat or bowl';
    };
    return `<div class="statline"><div><b>IPL ${esc(season)}</b> ${esc(f(st.season))}</div><div class="muted"><b>Career ${'2019'}-${esc(season)}</b> ${esc(f(st.career))}</div></div>`;
  }
  /** Season-by-season team and stats for combined-pool players (kept separate, never merged). */
  function seasonBlock(p) {
    if (!p.teamHistory && !p.playerStatus) return '';
    const rows = Object.keys(p.teamHistory || {}).sort().map(s => {
      const x = (p.statsBySeason || {})[s];
      const bat = x && x.bat.balls ? `${x.bat.runs} runs · SR ${x.bat.sr}` : '';
      const bowl = x && x.bowl.balls ? `${x.bowl.wkts} wkts · econ ${x.bowl.econ}` : '';
      return `<tr><td><b>IPL ${s}</b></td><td>${esc((p.teamHistory[s] || []).join(' / ') || '-')}</td><td>${x ? x.matches : '-'}</td><td>${esc([bat, bowl].filter(Boolean).join(' | ') || '-')}</td></tr>`;
    }).join('');
    return `<h4 style="margin:12px 0 4px">Seasons &amp; teams</h4>${rows ? `<div style="overflow-x:auto"><table class="table sc"><thead><tr><th>Season</th><th>Team</th><th>M</th><th>Stats</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
      <div class="muted" style="font-size:12px">${p.playerStatus ? 'Status: ' + esc(p.playerStatus) + '. ' : ''}Batting style: ${esc(p.battingStyle || 'not in the dataset')}${p.bowlingStyle ? ' · Bowling: ' + esc(p.bowlingStyle) : ''}${p.custom ? ' · added by an administrator (no stats)' : ''}</div>`;
  }
  function playerModal(id) {
    const p = poolById(+id); if (!p) return;
    const st = p.stats, S2 = p.statSeason || S.room.settings.season;
    const row = (label, b) => !b ? '' : `<tr><td>${label}</td><td>${b.matches}</td><td>${b.bat.runs}</td><td>${b.bat.avg == null ? '-' : b.bat.avg}</td><td>${b.bat.sr == null ? '-' : b.bat.sr}</td><td>${b.bat.hs}</td><td>${b.bat.fours}/${b.bat.sixes}</td><td>${b.bowl.wkts}</td><td>${b.bowl.econ == null ? '-' : b.bowl.econ}</td><td>${b.bowl.best}</td></tr>`;
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" style="width:min(640px,100%)"><div class="row" style="gap:14px"><div style="width:84px;flex:none">${avatar(p)}${CALPhoto.credit(p.photo || CALPhoto.get(p.name))}</div><div><h3 style="margin:0">${esc(dn(p))}</h3>
      <div class="chips" style="justify-content:flex-start">${(p.categories || []).map(c => `<span class="chip">${esc(c)}</span>`).join('')}</div>
      <div class="muted" style="font-size:13px;margin-top:6px">${esc(p.country)} · base ${fmt(p.basePrice)} <span title="Simulation tier derived from recent performance - not a real auction price">(sim tier)</span></div></div></div>
      ${st ? `<div style="overflow-x:auto;margin-top:12px"><table class="table sc"><thead><tr><th></th><th>M</th><th>Runs</th><th>Avg</th><th>SR</th><th>HS</th><th>4s/6s</th><th>Wkts</th><th>Econ</th><th>Best</th></tr></thead><tbody>${row('IPL ' + esc(S2), st.season)}${row('Career', st.career)}</tbody></table></div>` : ''}
      ${seasonBlock(p)}
      <p class="muted" style="font-size:12px">Stats are computed from real IPL ball-by-ball data (Cricsheet.org, ODC-By). Categories are derived from batting position, stumpings and overs bowled; bowling style and nationality are curated.</p>
      ${S.room.phase === 'auction' && p.status !== 'sold' ? `<div class="autobox" style="margin-top:10px"><label for="wlCr">Watchlist ceiling (₹ Cr, optional - auto-bids when he comes up)</label><div class="row" style="gap:8px"><input class="input" id="wlCr" type="text" inputmode="decimal" placeholder="e.g. 6" value="${S.room.watch && S.room.watch[p.id] ? esc(S.room.watch[p.id] / 100) : ''}"><button class="btn gold small" data-w="add">${S.room.watch && S.room.watch[p.id] !== undefined ? '★ Update' : '☆ Watch'}</button>${S.room.watch && S.room.watch[p.id] !== undefined ? '<button class="btn ghost small" data-w="del">Remove</button>' : ''}</div></div>` : ''}
      <div class="actions"><button class="btn primary" data-x="1">Close</button></div></div>`;
    back.addEventListener('click', async e => {
      const w = e.target.closest('[data-w]');
      if (w) {
        const max = w.dataset.w === 'del' ? null : (crToLakh((back.querySelector('#wlCr') || {}).value) || 0);
        const res = await call('auction:watch', { playerId: p.id, max: Number.isNaN(max) ? 0 : max });
        if (!res.ok) toast(res.error, 'error'); else { toast(max === null ? 'Removed from watchlist.' : 'On your watchlist.', 'success'); back.remove(); }
        return;
      }
      if (e.target === back || e.target.closest('[data-x]')) back.remove();
    });
    $('#modal-root').appendChild(back);
  }

  /* ---- franchise (lobby) ---- */
  function ensureDraft() {
    const m = me();
    if (!S.fr || S.fr.id !== m.id) S.fr = { id: m.id, team: m.team, owner: m.owner || '', primary: m.primary, secondary: m.secondary, logo: undefined };
    return S.fr;
  }
  function franchiseCard() {
    const r = S.room, host = isHost();
    const d = ensureDraft(), m = me();
    const prev = { ...m, team: d.team, primary: d.primary, secondary: d.secondary, logoV: d.logo === undefined ? m.logoV : (d.logo ? 1 : 0) };
    const logoHtml = d.logo ? `<img class="tlogo" style="width:64px;height:64px;border-color:${esc(d.primary)}" src="${d.logo}" alt="">` : (d.logo === null ? `<span class="tlogo" style="width:64px;height:64px;border-color:${esc(d.primary)}">${jersey(prev, 50)}</span>` : teamBadge(prev, 64));
    const budgets = []; for (let c = 50; c <= 200; c += 25) budgets.push(c * 100);
    return `<div class="grid two"><div class="card"><h3>Your franchise</h3>
      <div class="row" style="gap:14px;margin-bottom:12px"><div id="frPreview">${logoHtml}</div><div class="muted" style="font-size:13px">Pick your logo and jersey colours. Everyone in the room sees them.</div></div>
      <div class="field"><label for="frTeam">Team name</label><input class="input" id="frTeam" maxlength="20" value="${esc(d.team)}"></div>
      <div class="field"><label for="frOwner">Owner name</label><input class="input" id="frOwner" maxlength="24" placeholder="e.g. Kuldeep" value="${esc(d.owner)}"></div>
      <div class="row wrap" style="margin-bottom:12px"><div class="field grow" style="margin:0"><label>Jersey colour</label><input type="color" class="colorin" id="frPrimary" value="${esc(d.primary)}"></div>
        <div class="field grow" style="margin:0"><label>Trim colour</label><input type="color" class="colorin" id="frSecondary" value="${esc(d.secondary)}"></div></div>
      <div class="row wrap"><label class="btn ghost small" for="frLogo" style="cursor:pointer">🖼 Upload logo</label><input type="file" id="frLogo" accept="image/png,image/jpeg,image/webp" hidden>
        <button class="btn ghost small" data-act="removeLogo">Remove logo</button><div class="grow"></div><button class="btn primary small" data-act="saveProfile">Save franchise</button></div></div>
      <div class="card"><h3>Auction settings ${host ? '' : '<span class="tag wait">host only</span>'}</h3>
        <div class="field"><label for="setBudget">Budget per team</label><select class="input" id="setBudget" ${host ? '' : 'disabled'}>${budgets.map(b => `<option value="${b}" ${b === r.settings.budget ? 'selected' : ''}>${fmt(b)}</option>`).join('')}</select></div>
        <div class="field"><label for="setSeason">Player data season</label><select class="input" id="setSeason" ${host ? '' : 'disabled'}>${r.settings.seasons.filter(s => +s >= 2020).map(s => `<option value="${s}" ${s === r.settings.season ? 'selected' : ''}>IPL ${s} (stats up to ${s})</option>`).join('')}<option value="combined" ${r.settings.season === 'combined' ? 'selected' : ''}>🏏 Combined IPL 2024 + 2025 + 2026 (every player once)</option><option value="legends" ${r.settings.season === 'legends' ? 'selected' : ''}>⭐ IPL Legends (each star at his peak season)</option></select></div>
        <p class="muted" style="font-size:13px;margin:0">Players come from real IPL ball-by-ball data (Cricsheet, ODC-By). Base prices are <b>simulation tiers</b>, not real auction prices. Your game is stored separately from historical auctions.</p></div></div>`;
  }
  function resizeLogo(file) {
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const c = document.createElement('canvas'); c.width = c.height = 128;
        const x = c.getContext('2d'); const s = Math.min(img.width, img.height);
        x.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 128, 128);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/png'));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }

  /* ---- matches tab ---- */
  function squadOf(teamId) { return teamById(teamId).squad.map(poolById).filter(Boolean); }
  function viewMatches() {
    const r = S.room, myId = r.you, meta = S.meta;
    const mine = r.matches.filter(m => m.home === myId || m.away === myId);
    const active = mine.filter(m => ['pending', 'setup', 'toss'].includes(m.status));
    const others = r.teams.filter(t => t.id !== myId);
    const busyIds = new Set(r.matches.filter(m => ['pending', 'setup', 'toss'].includes(m.status)).flatMap(m => [m.home, m.away]));
    const canChallenge = !active.length && others.length;
    const ven = meta ? meta.venues.map(v => `<option value="${esc(v.name)}" ${S.ch.venue === v.name ? 'selected' : ''}>${esc(v.name)} (avg 1st inns ${v.firstInnAvg})</option>`).join('') : '';
    const challenge = `<div class="card"><h3>Challenge a team</h3>
      ${canChallenge ? `
      <div class="field"><label for="chOpp">Opponent</label><select class="input" id="chOpp">${others.map(t => `<option value="${t.id}" ${S.ch.to === t.id ? 'selected' : ''} ${busyIds.has(t.id) ? 'disabled' : ''}>${esc(t.team)}${busyIds.has(t.id) ? ' (busy)' : ''}</option>`).join('')}</select></div>
      <div class="field"><label for="chVenue">Stadium</label><select class="input" id="chVenue">${ven}</select></div>
      <div class="row wrap"><div class="field grow"><label for="chPitch">Pitch</label><select class="input" id="chPitch">${Object.entries(PITCH_LBL).map(([k, v]) => `<option value="${k}" ${S.ch.pitch === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="field grow"><label for="chWeather">Weather</label><select class="input" id="chWeather">${Object.entries(WEATHER_LBL).map(([k, v]) => `<option value="${k}" ${S.ch.weather === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
      <div class="field"><label for="chWhen">Schedule</label><select class="input" id="chWhen">${[[0, 'As soon as both teams are ready'], [2, 'In 2 minutes'], [10, 'In 10 minutes'], [30, 'In 30 minutes'], [60, 'In 1 hour']].map(([v, l]) => `<option value="${v}" ${+S.ch.minutes === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <button class="btn primary block" data-act="invite">⚔ Send challenge</button>
      <p class="muted" style="font-size:12px;margin:10px 0 0">Stadium effects come from real IPL data (average scores, six and wicket rates at each ground). Pitch and weather are simulation modifiers.</p>`
        : `<p class="muted">${active.length ? 'Finish your current match before challenging someone else.' : 'No other teams in the room.'}</p>`}</div>`;
    const cards = active.map(matchCard).join('');
    const done = r.matches.filter(m => m.status === 'done').reverse();
    return `<div class="grid two"><div class="grid">${challenge}${cards}</div>
      <div class="card"><h3>Match history</h3>${historyList(done)}</div></div>`;
  }
  function matchCard(m) {
    const r = S.room, myId = r.you, H = teamById(m.home), A = teamById(m.away);
    const c = m.conditions, imHome = m.home === myId;
    const head = `<div class="row" style="gap:10px;justify-content:center;margin-bottom:8px">${teamBadge(H, 40)}<b>${esc(H.team)}</b><span class="muted">vs</span><b>${esc(A.team)}</b>${teamBadge(A, 40)}</div>
      <div class="muted center" style="font-size:13px">${esc(c.venue)} · ${esc(PITCH_LBL[c.pitch])} · ${esc(WEATHER_LBL[c.weather])}${m.scheduledAt > Date.now() + 1500 ? ' · starts ' + new Date(m.scheduledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</div>`;
    if (m.status === 'pending') {
      return `<div class="card"><h3>Challenge</h3>${head}<div style="height:12px"></div>${imHome
        ? `<p class="center muted">Waiting for ${esc(A.team)} to respond…</p><button class="btn danger block" data-act="cancelInvite" data-id="${m.id}">Cancel challenge</button>`
        : `<div class="row"><button class="btn primary grow" data-act="respond" data-id="${m.id}" data-v="1">Accept</button><button class="btn danger grow" data-act="respond" data-id="${m.id}" data-v="0">Decline</button></div>`}</div>`;
    }
    if (m.status === 'setup') {
      const sq = squadOf(myId);
      const need = Math.min(11, sq.length);
      if (!S.xi || S.xi.id !== m.id) S.xi = { id: m.id, sel: null, bat: 'balanced', bowl: 'balanced' };
      const iReady = m.ready[myId], oppReady = m.ready[imHome ? m.away : m.home];
      const sel = S.xi.sel || new Set(sq.slice(0, need).map(p => p.id));
      if (!S.xi.sel) { S.xi.sel = sel; call('match:suggest').then(res => { if (res.ok && S.xi && S.xi.id === m.id && !S.xi.touched) { S.xi.sel = new Set(res.xi); render(); } }); }
      return `<div class="card"><h3>Select your XI</h3>${head}
        <p class="center" style="margin:10px 0 4px">${iReady ? '<span class="tag ready">You are locked in</span>' : ''} ${oppReady ? '<span class="tag ready">Opponent ready</span>' : '<span class="tag wait">Opponent picking</span>'}</p>
        <div class="xi-list">${sq.map(p => `<label class="xi-item ${sel.has(p.id) ? 'on' : ''}"><input type="checkbox" data-act="xiToggle" data-id="${p.id}" ${sel.has(p.id) ? 'checked' : ''} ${iReady ? 'disabled' : ''}>${CALPhoto.img(p.name, 30)}<span class="nm">${esc(p.name)}</span><small>${esc((p.categories || [p.role]).slice(0, 2).join(' · '))}</small></label>`).join('')}</div>
        <div class="row wrap" style="margin-top:10px"><div class="field grow" style="margin:0"><label>Batting approach</label><select class="input" id="xiBat" ${iReady ? 'disabled' : ''}>${['cautious', 'balanced', 'aggressive'].map(v => `<option ${S.xi.bat === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
          <div class="field grow" style="margin:0"><label>Bowling plan</label><select class="input" id="xiBowl" ${iReady ? 'disabled' : ''}>${['defensive', 'balanced', 'attacking'].map(v => `<option ${S.xi.bowl === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
        <div class="row" style="margin-top:12px"><span class="muted grow">${sel.size}/${need} selected</span><button class="btn ghost small" data-act="xiSuggest" ${iReady ? 'disabled' : ''}>Suggest XI</button><button class="btn primary" data-act="xiLock" ${iReady || sel.size !== need ? 'disabled' : ''}>Lock in XI</button></div>
        <div style="height:8px"></div><button class="btn danger small block" data-act="cancelInvite" data-id="${m.id}">Cancel match</button></div>`;
    }
    if (m.status === 'toss') {
      const winner = teamById(m.toss.winner), iWin = m.toss.winner === myId;
      const secs = Math.max(0, Math.ceil((m.toss.deadline - (Date.now() + S.offset)) / 1000));
      return `<div class="card center"><h3>Toss</h3>${head}<div style="font-size:48px;margin:10px 0">🪙</div><h2><span style="color:${esc(winner.primary)}">${esc(winner.team)}</span> won the toss!</h2>
        ${iWin ? `<p class="muted">Choose within <b id="tossSecs">${secs}</b>s (it auto-selects batting).</p><div class="row"><button class="btn primary grow" data-act="toss" data-id="${m.id}" data-v="bat">🏏 Bat first</button><button class="btn gold grow" data-act="toss" data-id="${m.id}" data-v="bowl">🎯 Bowl first</button></div>`
          : `<p class="muted">${esc(winner.team)} are deciding…</p>`}</div>`;
    }
    return '';
  }
  function historyList(done) {
    const league = (S.history || []).filter(h => h.kind === 'league');
    const rows = (S.history || []).filter(h => !done.length || true).map(h => ({ id: h.id, kind: h.kind, a: h.home_name, b: h.away_name, summary: h.summary, potm: h.potm_name, at: h.played_at }));
    void league;
    if (!rows.length) return '<p class="muted">No matches played yet. Challenge someone, or run the tournament.</p>';
    return `<div class="feed tall">${rows.map(h => `<div class="feed-item match"><div><b>${esc(h.a)}</b> vs <b>${esc(h.b)}</b> <span class="tag wait">${h.kind === 'league' ? 'League' : 'Friendly'}</span></div>
      <div class="gold" style="font-size:13px">${esc(h.summary)}</div>${h.potm ? `<div class="muted" style="font-size:12px">🏅 ${esc(h.potm)}</div>` : ''}
      <div class="row" style="margin-top:6px"><button class="btn small gold" data-act="watch" data-id="${h.id}">▶ Watch replay</button><button class="btn small ghost" data-act="watch" data-id="${h.id}" data-v="card">📋 Scorecard</button></div></div>`).join('')}</div>`;
  }

  /* ---- stats tab ---- */
  function viewStats() {
    const lb = S.lb;
    if (!lb) return '<div class="card center"><div class="spinner" style="margin:10px auto"></div><p class="muted">Loading statistics…</p></div>';
    const board = (title, rows, cols) => `<div class="card"><h3>${title}</h3>${rows.length ? `<table class="table sc"><tbody>${rows.map((r, i) => `<tr><td>${i + 1}</td><td class="lb-name">${CALPhoto.img(r.name, 30)}<span>${esc(r.name)}<br><small class="muted">${esc(r.team || '')}</small></span></td>${cols(r)}</tr>`).join('')}</tbody></table>` : '<p class="muted">Play some matches first.</p>'}</div>`;
    return `<div class="grid teams">
      ${board('Most runs', lb.runs, r => `<td class="pts">${r.runs}</td><td class="muted">${r.inns} inns</td>`)}
      ${board('Most wickets', lb.wickets, r => `<td class="pts">${r.wkts}</td><td class="muted">${r.overs} ov</td>`)}
      ${board('Best batting average', lb.average, r => `<td class="pts">${r.avg}</td><td class="muted">${r.runs} runs</td>`)}
      ${board('Best strike rate', lb.strikeRate, r => `<td class="pts">${r.sr}</td><td class="muted">${r.balls} balls</td>`)}
      ${board('Best bowling economy', lb.economy, r => `<td class="pts">${r.econ}</td><td class="muted">${r.overs} ov</td>`)}
      ${board('Most sixes', lb.sixes, r => `<td class="pts">${r.sixes}</td>`)}
      ${board('Most fours', lb.fours, r => `<td class="pts">${r.fours}</td>`)}
      ${board('Player of the Match awards', lb.potm, r => `<td class="pts">${r.awards}</td>`)}
    </div>`;
  }
  async function loadSideData(force) {
    const r = S.room; if (!r || r.phase === 'lobby') return;
    const key = r.code + ':' + r.matches.filter(m => m.status === 'done').length + ':' + (r.tournament ? r.tournament.fixtures.filter(f => f.result).length : 0);
    if (!force && S.sideKey === key) return;
    S.sideKey = key;
    try {
      const [h, l] = await Promise.all([fetch(`/api/matches/${r.code}`).then(x => x.json()), fetch(`/api/leaderboards/${r.code}`).then(x => x.json())]);
      S.history = h; S.lb = l; render();
    } catch (e) { /* offline */ }
  }

  /* ---- voice panel ---- */
  function voicePanel() {
    const v = Voice.V, r = S.room;
    if (!r) return '';
    const names = id => (teamById(id) || {}).team || 'Player';
    const statusTxt = { idle: 'Not connected', connecting: 'Connecting…', connected: 'Connected', listening: 'Listening only (no mic)', reconnecting: 'Reconnecting…', error: 'Error' }[v.status] || v.status;
    const rows = v.roster.map(p => {
      const peer = v.peers[p.id];
      const st = p.id === r.you ? (v.joined ? 'you' : '') : (peer ? peer.state : 'waiting');
      const speaking = v.speaking[p.id] && !p.muted;
      return `<div class="vrow ${speaking ? 'speak' : ''}"><span class="vdot"></span><span class="grow">${esc(names(p.id))}${p.id === r.you ? ' (you)' : ''}</span><small class="muted">${esc(st)}</small><span>${p.muted ? '🔇' : '🎙'}</span></div>`;
    }).join('') || '<p class="muted" style="margin:6px 0">Nobody is in voice chat yet.</p>';
    return `<div class="vpanel"><div class="row"><b class="grow">🎙 Voice chat</b><span class="tag ${v.status === 'connected' || v.status === 'listening' ? 'ready' : 'wait'}">${esc(statusTxt)}</span><button class="icon-btn" data-act="voiceClose" style="width:32px;height:32px">✕</button></div>
      ${v.error ? `<p class="red" style="font-size:13px;margin:8px 0">${esc(v.error)}</p>` : ''}
      <div class="vlist">${rows}</div>
      <div class="row wrap">${v.joined
        ? `<button class="btn ${v.muted ? 'gold' : 'ghost'} small grow" data-act="voiceMute" ${v.noMic ? 'disabled' : ''}>${v.muted ? '🔇 Unmute' : '🎙 Mute'}</button><button class="btn danger small grow" data-act="voiceLeave">Leave voice</button>`
        : `<button class="btn primary small grow" data-act="voiceJoin">Join voice chat</button>`}</div>
      <p class="muted" style="font-size:11px;margin:8px 0 0">Voice is optional. The game works fine without it or without a microphone.</p></div>`;
  }
  function updateVoiceUI() {
    const el = $('#voiceSlot'); if (el) el.innerHTML = S.voiceOpen ? voicePanel() : '';
    const b = $('#voiceBtn'); if (b) b.className = 'icon-btn' + (Voice.V.joined ? ' on' : '') + (Object.values(Voice.V.speaking).some(Boolean) ? ' talk' : '');
  }

  /* ------------------------------- timer -------------------------------- */
  let lastSec = null;
  function tickTimer(force) {
    const r = S.room;
    const ts = $('#tossSecs');
    if (ts && r) { const m = r.matches.find(x => x.status === 'toss'); if (m) ts.textContent = Math.max(0, Math.ceil((m.toss.deadline - (Date.now() + S.offset)) / 1000)); }
    const num = $('#timerNum'), prog = $('#timerProg'), box = $('#timer');
    if (!r || !r.lot || !num) { lastSec = null; return; }
    const now = Date.now() + S.offset;
    const msLeft = Math.max(0, r.lot.endsAt - now);
    const sec = Math.ceil(msLeft / 1000);
    num.textContent = sec;
    prog.style.strokeDashoffset = String(263.9 * (1 - Math.min(1, msLeft / r.lot.window)));
    box.classList.toggle('low', sec <= 3 && msLeft > 0);
    const going = $('#going');
    if (going) going.textContent = r.lot.bidderId && msLeft > 0 ? (sec === 3 ? 'Going once…' : sec === 2 ? 'Going twice…' : sec <= 1 ? 'Final call!' : '') : '';
    if (sec !== lastSec) {
      if (!force && sec <= 3 && sec > 0) Sound.tick();
      lastSec = sec;
    }
    const amt = $('#bidAmt');
    if (amt && S.prevBid !== r.lot.bid) {
      if (S.prevBid !== null && S.lastTimerLot === r.lot.n) { amt.classList.remove('flash'); void amt.offsetWidth; amt.classList.add('flash'); }
      S.prevBid = r.lot.bid; S.lastTimerLot = r.lot.n;
    }
  }
  setInterval(() => tickTimer(false), 100);

  /* ------------------------------- actions ------------------------------- */
  async function withBusy(btn, fn) {
    if (btn) btn.classList.add('busy');
    try { return await fn(); } finally { if (btn && btn.isConnected) btn.classList.remove('busy'); }
  }
  async function run(btn, event, payload, okMsg) {
    return withBusy(btn, async () => {
      const res = await call(event, payload);
      if (!res.ok) toast(res.error || 'Something went wrong.', 'error');
      else if (okMsg) toast(okMsg, 'success');
      return res;
    });
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise((resolve, reject) => {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy') ? resolve() : reject(); } catch (e) { reject(e); } finally { ta.remove(); }
    });
  }

  const actions = {
    async create(btn) {
      const team = S.form.createTeam.trim();
      if (team.length < 2) return toast('Enter a team name (2-20 characters).', 'error');
      safeLS.set('cal.team', team);
      const res = await run(btn, 'room:create', { team });
      if (res.ok) { setSession({ code: res.code, token: res.token }); toast(`Room ${res.code} created!`, 'success'); }
    },
    async join(btn) {
      const code = S.form.code.trim().toUpperCase(), team = S.form.joinTeam.trim();
      if (code.length < 4) return toast('Enter the room code from your host.', 'error');
      if (team.length < 2) return toast('Enter a team name (2-20 characters).', 'error');
      safeLS.set('cal.team', team);
      const res = await run(btn, 'room:join', { code, team });
      if (res.ok) { setSession({ code: res.code, token: res.token }); toast('Joined the room!', 'success'); }
    },
    async leave(btn) {
      if (!await confirmBox({ title: 'Leave this room?', text: 'You will give up your seat.', ok: 'Leave', danger: true })) return;
      const res = await run(btn, 'room:leave');
      if (res.ok) { clearSession(); S.room = null; render(); }
    },
    async kick(btn) {
      const t = teamById(btn.dataset.id);
      if (!await confirmBox({ title: `Remove ${t ? t.team : 'player'}?`, text: 'They will be removed from the lobby.', ok: 'Remove', danger: true })) return;
      run(btn, 'room:kick', { playerId: btn.dataset.id });
    },
    ready(btn) { run(btn, 'player:ready', { ready: !me().ready }); },
    async startAuction(btn) {
      run(btn, 'auction:start');
    },
    next(btn) { run(btn, 'auction:next'); },
    bid(btn) {
      const lot = S.room.lot; if (!lot) return;
      Sound.unlock();
      run(btn, 'auction:bid', { amount: lot.nextBid });
    },
    reauction(btn) { run(btn, 'auction:reauction'); },
    fast(btn) { run(btn, 'auction:fast'); },
    fastStop(btn) { run(btn, 'auction:fastStop'); },
    autoSet(btn) {
      const max = crToLakh(S.autoCr);
      if (!(max > 0)) return toast('Type a ceiling in crore, e.g. 8 or 7.5', 'error');
      run(btn, 'auction:auto', { max }).then(res => { if (res && res.ok) { S.autoCr = ''; toast(`Auto-bid set up to ${fmt(max)}.`, 'success'); } });
    },
    autoOpen() { S.autoOpen = !S.autoOpen; render(); },
    autoClear(btn) { run(btn, 'auction:auto', { max: 0 }); },
    watchToggle(btn) {
      const id = +btn.dataset.id, on = S.room.watch && S.room.watch[id] !== undefined;
      const max = crToLakh(S.autoCr);
      run(btn, 'auction:watch', { playerId: id, max: on ? null : (max > 0 ? max : 0) });
    },
    starToggle(btn) {
      const id = +btn.dataset.id, on = S.room.watch && S.room.watch[id] !== undefined;
      run(btn, 'auction:watch', { playerId: id, max: on ? null : 0 });
    },
    skip(btn) {
      const id = +btn.dataset.id, on = !S.room.skip.mine.includes(id);
      const p = poolById(id);
      run(btn, 'auction:skip', { playerId: id, on }).then(res => { if (res && res.ok && on) toast(`You voted to skip ${p ? p.name : 'the player'}.`, ''); });
    },
    restore(btn) { run(btn, 'auction:restore', { playerId: +btn.dataset.id }, 'Player is back in the auction.'); },
    wfrole(btn) { S.wf = btn.dataset.v; render(); },
    histOpen() { S.hv = true; S.hd = null; S.tours = null; render(); window.scrollTo({ top: 0 }); loadTourList(); },
    histClose() { S.hv = false; S.hd = null; render(); },
    histList() { S.hd = null; render(); },
    histOpenOne(btn) { loadTour(btn.dataset.id); window.scrollTo({ top: 0 }); },
    histTab(btn) { S.hd.tab = btn.dataset.v; render(); },
    fstar() { S.pf.star = !S.pf.star; render(); },
    wlRemove(btn) { run(btn, 'auction:watch', { playerId: +btn.dataset.id, max: null }); },
    async finish(btn) {
      if (!await confirmBox({ title: 'Finish the auction?', text: 'Any players still in the queue or unsold stay unsold. This cannot be undone.', ok: 'Finish auction', danger: true })) return;
      run(btn, 'auction:finish');
    },
    async startTournament(btn) {
      const short = S.room.teams.filter(t => t.squad.length < S.room.rules.minSquad).map(t => t.team);
      const text = short.length ? `${short.join(', ')} ${short.length > 1 ? 'have' : 'has'} fewer than ${S.room.rules.minSquad} players. They can still play, but will be weaker.` : 'Every team plays every other team once.';
      run(btn, 'tournament:start');
    },
    playNext(btn) { run(btn, 'tournament:next'); },
    async playAll(btn) {
      run(btn, 'tournament:all');
    },
    async rematch(btn) {
      if (!await confirmBox({ title: 'Start a new game?', text: 'Everyone goes back to the lobby; squads and results are cleared.', ok: 'New game', danger: true })) return;
      S.showChamp = false; S.tabPhase = null;
      run(btn, 'room:rematch');
    },
    tab(btn) { S.tab = btn.dataset.tab; render(); window.scrollTo({ top: 0 }); },
    mute() { Sound.unlock(); Sound.setMuted(!Sound.muted); render(); if (!Sound.muted) Sound.bid(); },
    copycode() {
      copyText(S.room.code).then(() => toast('Room code copied: ' + S.room.code, 'success'), () => toast('Could not copy - the code is ' + S.room.code, 'error'));
    },
    async share() {
      const url = `${location.origin}/?room=${S.room.code}`;
      const text = `Join my Cricket Auction League room! Code: ${S.room.code}`;
      if (navigator.share) { try { await navigator.share({ title: 'Cricket Auction League', text, url }); return; } catch (e) { return; } }
      copyText(`${text}\n${url}`).then(() => toast('Invite link copied!', 'success'), () => toast(url, ''));
    },
    pinfo(btn) { playerModal(btn.dataset.id); },
    watch(btn) {
      Theatre.open(btn.dataset.id, {
        tab: btn.dataset.v === 'card' ? 'card' : 'live',
        sound: k => { if (k === 'six') Sound.sold(); else if (k === 'four') Sound.bid(); else if (k === 'wicket') Sound.unsold(); else if (k === 'done') Sound.done(); }
      });
    },
    async saveProfile(btn) {
      const d = ensureDraft();
      const payload = { team: d.team, owner: d.owner, primary: d.primary, secondary: d.secondary };
      if (d.logo !== undefined) payload.logo = d.logo;
      const res = await run(btn, 'room:profile', payload, 'Franchise saved!');
      if (res.ok) { S.fr = null; }
    },
    removeLogo() { ensureDraft().logo = null; render(); },
    async invite(btn) {
      const c = S.ch;
      const to = c.to || ($('#chOpp') && $('#chOpp').value);
      const res = await run(btn, 'match:invite', { to, venue: c.venue || ($('#chVenue') && $('#chVenue').value), pitch: c.pitch, weather: c.weather, minutes: c.minutes });
      if (res.ok) toast('Challenge sent!', 'success');
    },
    respond(btn) { run(btn, 'match:respond', { id: btn.dataset.id, accept: btn.dataset.v === '1' }); },
    async cancelInvite(btn) {
      run(btn, 'match:cancel', { id: btn.dataset.id });
    },
    xiToggle(btn) {
      if (!S.xi || !S.xi.sel) return;
      const id = +btn.dataset.id; S.xi.touched = true;
      if (S.xi.sel.has(id)) S.xi.sel.delete(id); else S.xi.sel.add(id);
      render();
    },
    async xiSuggest(btn) { const res = await run(btn, 'match:suggest'); if (res.ok) { S.xi.sel = new Set(res.xi); S.xi.touched = true; render(); } },
    xiLock(btn) { run(btn, 'match:xi', { id: S.xi.id, xi: [...S.xi.sel], bat: S.xi.bat, bowl: S.xi.bowl }, 'XI locked in!'); },
    toss(btn) { run(btn, 'match:toss', { id: btn.dataset.id, decision: btn.dataset.v }); },
    voice() { S.voiceOpen = !S.voiceOpen; updateVoiceUI(); },
    voiceClose() { S.voiceOpen = false; updateVoiceUI(); },
    voiceJoin() { Sound.unlock(); Voice.join(); },
    voiceLeave() { Voice.leave(); },
    voiceMute() { Voice.setMuted(!Voice.V.muted); },
    frole(btn) { S.pf.role = btn.dataset.v; render(); },
    fstatus(btn) { S.pf.status = btn.dataset.v; render(); },
    closeChamp() { render(); },
    showChamp() { Sound.win(); toast('🏆 ' + teamName(S.room.tournament.champion) + ' are the champions!', 'gold', 3500, 'fx'); }
  };

  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    Sound.unlock();
    const fn = actions[btn.dataset.act];
    if (fn) fn(btn);
  });
  document.addEventListener('input', e => {
    const id = e.target.id;
    if (id === 'createTeam') S.form.createTeam = e.target.value;
    else if (id === 'joinTeam') S.form.joinTeam = e.target.value;
    else if (id === 'joinCode') { S.form.code = e.target.value.toUpperCase(); e.target.value = S.form.code; }
    else if (id === 'autoCr') S.autoCr = e.target.value;
    else if (id === 'wlCr') S.wlCr = e.target.value;
    else if (id === 'poolSearch') { S.pf.q = e.target.value; renderPoolGrid(); }
    else if (id === 'frTeam') ensureDraft().team = e.target.value;
    else if (id === 'frOwner') ensureDraft().owner = e.target.value;
    else if (id === 'frPrimary') { ensureDraft().primary = e.target.value; const pv = $('#frPreview'); if (pv) { const m = me(); pv.innerHTML = S.fr.logo ? `<img class="tlogo" style="width:64px;height:64px" src="${S.fr.logo}">` : teamBadge({ ...m, primary: S.fr.primary, secondary: S.fr.secondary, logoV: S.fr.logo === null ? 0 : m.logoV }, 64); } }
    else if (id === 'frSecondary') { ensureDraft().secondary = e.target.value; const pv = $('#frPreview'); if (pv && !S.fr.logo) { const m = me(); pv.innerHTML = teamBadge({ ...m, primary: S.fr.primary, secondary: S.fr.secondary, logoV: S.fr.logo === null ? 0 : m.logoV }, 64); } }
  });
  document.addEventListener('change', async e => {
    const id = e.target.id;
    if (id === 'setBudget') { const res = await call('room:settings', { budget: +e.target.value }); if (!res.ok) toast(res.error, 'error'); }
    else if (id === 'setSeason') { const res = await call('room:settings', { season: e.target.value }); if (!res.ok) toast(res.error, 'error'); }
    else if (id === 'pfSeason') { S.pf.season = e.target.value; renderPoolGrid(); }
    else if (id === 'pfTeam') { S.pf.team = e.target.value; renderPoolGrid(); }
    else if (id === 'pfCountry') { S.pf.country = e.target.value; renderPoolGrid(); }
    else if (id === 'chOpp') S.ch.to = e.target.value;
    else if (id === 'chVenue') S.ch.venue = e.target.value;
    else if (id === 'chPitch') S.ch.pitch = e.target.value;
    else if (id === 'chWeather') S.ch.weather = e.target.value;
    else if (id === 'chWhen') S.ch.minutes = +e.target.value;
    else if (id === 'xiBat' && S.xi) S.xi.bat = e.target.value;
    else if (id === 'xiBowl' && S.xi) S.xi.bowl = e.target.value;
    else if (id === 'frLogo' && e.target.files[0]) {
      try { ensureDraft().logo = await resizeLogo(e.target.files[0]); render(); } catch (err) { toast('Could not read that image.', 'error'); }
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const id = e.target.id;
    if (id === 'createTeam') actions.create($('[data-act="create"]'));
    else if (id === 'joinTeam' || id === 'joinCode') actions.join($('[data-act="join"]'));
  });

  Voice.init(socket, updateVoiceUI);
  fetch('/api/meta').then(r => r.json()).then(m => { S.meta = m; if (!S.ch.venue && m.venues[0]) S.ch.venue = m.venues[0].name; if (S.room) render(); }).catch(() => {});
  render();
  // If the socket never connects (e.g. server cold-starting), keep the loader but say so.
  setTimeout(() => { if (!S.connected) setLoader(true, 'Waking up the server… free hosting can take up to a minute.'); }, 3500);
})();

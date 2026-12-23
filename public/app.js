/* Cricket Auction League - browser client.
 * The server owns all game state; this file only renders it and sends intentions. */
(() => {
  'use strict';

  /* ------------------------------ utilities ------------------------------ */
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
  function avatar(p) {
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
    pf: { q: '', role: 'All', status: 'All' },
    lastLotN: null, prevBid: null, prevPlayed: null, champSeen: false, showChamp: false, busy: new Set()
  };

  const root = $('#app');
  const loaderEl = $('#loader');
  function setLoader(on, text) {
    if (text) $('#loader-text').textContent = text;
    loaderEl.classList.toggle('off', !on);
  }

  function toast(msg, kind = '', ms = 3600) {
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 320); }, ms);
  }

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

  socket.on('connect', () => { S.connected = true; tryRejoin(); });
  socket.on('disconnect', () => { S.connected = false; render(); });
  socket.on('connect_error', () => { S.connected = false; setLoader(false); render(); });
  socket.on('session:replaced', () => {
    clearSession(); S.room = null; toast('You opened this room somewhere else, so this tab was disconnected.', 'error', 6000); render();
  });
  socket.on('room:kicked', () => { clearSession(); S.room = null; toast('The host removed you from the room.', 'error'); render(); });

  socket.on('room:state', st => {
    const prev = S.room;
    S.offset = st.serverNow - Date.now();
    S.room = st;
    setLoader(false);
    if (st.phase !== (prev && prev.phase)) {
      if (st.phase === 'finished') S.showChamp = true;
    }
    render();
  });

  socket.on('room:event', e => {
    const r = S.room;
    if (!r) return;
    const me = r.you;
    const team = id => (r.teams.find(t => t.id === id) || {}).team || 'A team';
    const pl = id => (r.pool.find(p => p.id === id) || {}).name || 'the player';
    switch (e.type) {
      case 'lot': Sound.lot(); break;
      case 'bid':
        Sound.bid();
        if (e.bidderId !== me && r.lot && S.prevBidder === me) toast(`You were outbid by ${team(e.bidderId)} at ${fmt(e.amount)}!`, 'gold');
        S.prevBidder = e.bidderId;
        break;
      case 'sold':
        Sound.sold(); S.prevBidder = null;
        if (e.teamId === me) toast(`You won ${pl(e.playerId)} for ${fmt(e.price)}!`, 'success', 5000);
        break;
      case 'unsold': Sound.unsold(); S.prevBidder = null; break;
      case 'auction_done': Sound.done(); toast('The auction is complete!', 'success'); break;
      case 'auction_start': Sound.lot(); toast('The auction has begun!', 'success'); break;
      case 'tournament_start': Sound.lot(); break;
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
  const teamColor = id => TEAM_COLORS[Math.max(0, S.room.teams.findIndex(t => t.id === id)) % TEAM_COLORS.length];
  const teamDot = id => `<span class="dot on" style="background:${teamColor(id)};box-shadow:0 0 8px ${teamColor(id)}"></span>`;

  function tabsFor(phase) {
    if (phase === 'auction' || phase === 'auction_done') {
      return [['auction', 'Auction', '🔨'], ['teams', 'Teams', '🏏'], ['players', 'Players', '👥'], ['feed', 'History', '📜']];
    }
    if (phase === 'tournament' || phase === 'finished') {
      return [['fixtures', 'Fixtures', '📅'], ['table', 'Table', '🏆'], ['teams', 'Squads', '🏏'], ['feed', 'Feed', '📜']];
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
      <button class="icon-btn" data-act="mute" aria-label="${Sound.muted ? 'Unmute' : 'Mute'}">${Sound.muted ? '🔇' : '🔊'}</button>
    </header>${S.connected ? '' : '<div class="banner">Connection lost - reconnecting… your seat is saved.</div>'}`;
  }

  function render() {
    const r = S.room;
    let body = '', nav = '';
    if (!r) body = viewHome();
    else if (r.phase === 'lobby') body = viewLobby();
    else {
      ensureTab();
      const tabs = tabsFor(r.phase);
      const tabBtns = tabs.map(t => `<button class="tab ${S.tab === t[0] ? 'active' : ''}" data-act="tab" data-tab="${t[0]}">${t[2]} ${t[1]}</button>`).join('');
      nav = `<nav class="bottomnav">${tabs.map(t => `<button class="${S.tab === t[0] ? 'active' : ''}" data-act="tab" data-tab="${t[0]}"><span class="ic">${t[2]}</span>${t[1]}</button>`).join('')}</nav>`;
      body = `<div class="tabs desk">${tabBtns}</div>` + viewTab();
    }
    const keep = document.activeElement && document.activeElement.id;
    root.innerHTML = topbar() + `<main class="shell">${body}</main>` + nav;
    if (r && r.phase === 'finished' && S.showChamp) root.insertAdjacentHTML('beforeend', championScreen());
    if (keep) { const el = document.getElementById(keep); if (el) el.focus(); }
    tickTimer(true);
    if (r && r.phase !== 'lobby' && S.tab === 'players') renderPoolGrid();
  }

  /* ---- home ---- */
  function viewHome() {
    const f = S.form;
    return `<section class="hero">
        <div class="logo">${ballSVG}</div>
        <h1>Cricket <span>Auction League</span></h1>
        <p>Build your dream XI with ₹100 crore, outbid your friends in a live auction, then battle it out in a round-robin T20 tournament.</p>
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
      <div class="card how"><h3>How it works</h3><ol>
        <li>3 or 4 friends join one private room with a 5-letter code.</li>
        <li>The host brings players up one at a time. Everyone bids in real time; each bid adds ₹25 lakh and resets the clock.</li>
        <li>When the timer runs out the highest bidder wins the player. Keep an eye on your purse!</li>
        <li>After the auction the host starts a tournament - every team plays every other team. The points table crowns the champion.</li>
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
        <div class="badge-av" style="background:${TEAM_COLORS[i % 4]}">${esc(t.team.slice(0, 1).toUpperCase())}</div>
        <div class="grow"><div class="name">${esc(t.team)} ${t.id === r.you ? '<span class="muted">(you)</span>' : ''}</div>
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
      case 'feed': return viewHistory();
      case 'fixtures': return viewFixtures();
      case 'table': return viewTable();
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
        <div class="row"><span class="dot ${t.connected ? 'on' : ''}"></span><b class="grow">${esc(t.team)}${t.id === r.you ? ' <span class="muted">(you)</span>' : ''}</b>
          <b class="gold">${fmt(t.purse)}</b></div>
        <div class="bar"><i style="width:${Math.max(0, t.purse / r.rules.budget * 100)}%"></i></div>
        <div class="muted" style="font-size:12px">${t.squad.length}/${r.rules.maxSquad} players · spent ${fmt(t.spent)}${t.id === leader ? ' · <b class="gold">HIGH BIDDER</b>' : ''}</div>
      </div>`).join('')}</div>`;
  }

  function feedList(n, tall) {
    const items = S.room.feed.slice(-n).reverse();
    return `<div class="feed ${tall ? 'tall' : ''}">${items.map(f => `<div class="feed-item ${esc(f.type)}"><time>${timeStr(f.t)}</time>${esc(f.text)}</div>`).join('') || '<div class="muted">Nothing yet.</div>'}</div>`;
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
          <div class="bid-label">Lot #${lot.n} · on the block</div>
          <div class="avatar-wrap"><div class="ring"></div>${avatar(p)}</div>
          <div class="pname">${esc(p.name)}</div>
          <div class="chips"><span class="chip">${esc(p.country)}</span><span class="chip role-${esc(p.role)}">${esc(p.role)}</span></div>
          <div class="mini-stats" style="margin-top:14px"><div><b>${fmt(p.basePrice)}</b><span>Base</span></div><div><b>${r.queueLeft}</b><span>Still to come</span></div><div><b>${r.pool.filter(x => x.status === 'sold').length}</b><span>Sold so far</span></div></div>
        </div>
        <div class="card bid-panel">
          <div class="bid-top">
            <div><div class="bid-label">${lot.bidderId ? 'Current bid' : 'Starting price'}</div>
              <div class="bid-amount" id="bidAmt">${fmt(lot.bidderId ? lot.bid : p.basePrice)}</div></div>
            <div class="timer" id="timer"><svg viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="42" fill="none" stroke-width="9"/><circle class="prog" id="timerProg" cx="50" cy="50" r="42" fill="none" stroke-width="9" stroke-linecap="round" stroke-dasharray="263.9" stroke-dashoffset="0"/></svg><b id="timerNum">--</b></div>
          </div>
          <div><div class="bid-label">Highest bidder</div>
            <div class="bidder">${bidder ? `${teamDot(bidder.id)} ${esc(bidder.team)}${bidder.id === r.you ? ' <span class="gold">(you)</span>' : ''}` : '<span class="muted">No bids yet</span>'}</div></div>
          <button class="btn gold bid-btn block" data-act="bid" ${bs.can ? '' : 'disabled'}>${esc(bs.label)}</button>
          <div class="bid-hint">${esc(bs.hint || '')}</div>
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
              <div class="pname">${esc(p.name)}</div>
              <p style="font-size:18px;margin:6px 0 0">to <b>${esc(teamName(lr.teamId))}</b> for <b class="gold">${fmt(lr.price)}</b></p></div>`
          : `<div class="result-banner unsold"><div class="bid-label">No takers</div><h2 class="red">UNSOLD</h2>
              <div class="avatar-wrap" style="width:130px;margin:10px auto;filter:grayscale(.8)">${avatar(p)}</div>
              <div class="pname">${esc(p.name)}</div></div>`;
      }
      const controls = host
        ? `<div class="host-controls">
            ${r.queueLeft ? '<button class="btn primary" data-act="next">▶ Next player</button>' : ''}
            ${!r.queueLeft && r.unsoldCount ? `<button class="btn gold" data-act="reauction">↻ Re-auction ${r.unsoldCount} unsold</button>` : ''}
            <button class="btn ghost" data-act="finish">Finish auction</button></div>`
        : '<p class="muted center">Waiting for the host to bring up the next player…</p>';
      stage = `${banner}<div class="card waiting"><div class="big-emoji">🔨</div>
        <h3 style="margin:8px 0">${r.history.length ? 'Ready for the next player' : 'The auction house is open'}</h3>
        <p class="muted" style="margin:0 0 16px">${r.queueLeft} player${r.queueLeft === 1 ? '' : 's'} left in the queue${r.unsoldCount ? ` · ${r.unsoldCount} unsold` : ''}</p>${controls}</div>`;
    }
    return `<div class="auction-layout">
      <div class="stage">${stage}
        ${lot && host ? '<div class="muted center" style="font-size:13px">Host: you can bring up the next player once this lot is resolved.</div>' : ''}</div>
      <aside class="grid">
        <div class="card"><h3>Team purses</h3>${purseList()}</div>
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
        <h4>${teamDot(t.id)} ${esc(t.team)} ${t.id === r.you ? '<span class="tag ready">You</span>' : ''} ${t.id === r.hostId ? '<span class="tag host">Host</span>' : ''}${r.phase === 'finished' && t.id === (r.tournament || {}).champion ? ' 🏆' : ''}</h4>
        <div class="stats"><div><b class="gold">${fmt(t.purse)}</b><span>Remaining</span></div><div><b>${fmt(t.spent)}</b><span>Spent</span></div><div><b>${t.squad.length}/${r.rules.maxSquad}</b><span>Squad</span></div></div>
        <div class="bar" style="margin-bottom:12px"><i style="width:${t.purse / r.rules.budget * 100}%"></i></div>
        <div class="role-row">${['Batsman', 'Bowler', 'All-rounder', 'Wicketkeeper'].map(role => `<span class="chip role-${role}">${role === 'Wicketkeeper' ? 'WK' : role === 'All-rounder' ? 'AR' : role === 'Batsman' ? 'BAT' : 'BOWL'} ${t.roles[role] || 0}</span>`).join('')}</div>
        <div class="squad-list">${squad.map(p => `<div class="squad-item"><div class="av">${avatar(p)}</div><div><div class="nm">${esc(p.name)}</div><small>${esc(p.role)} · ${esc(p.countryCode)}</small></div><div class="pr">${fmt(p.price)}</div></div>`).join('') || '<div class="muted">No players yet.</div>'}</div>
      </div>`;
    }).join('')}</div>${leader ? '' : ''}`;
  }

  /* ---- players ---- */
  function viewPlayers() {
    const r = S.room;
    const roles = ['All', 'Batsman', 'Bowler', 'All-rounder', 'Wicketkeeper'];
    const stats = ['All', 'available', 'sold', 'unsold'];
    const sold = r.pool.filter(p => p.status === 'sold').length;
    return `<div class="muted" style="margin-bottom:10px">${r.pool.length} players · ${sold} sold · ${r.pool.filter(p => p.status === 'unsold').length} unsold</div>
      <div class="filters">
        <input class="input" id="poolSearch" placeholder="Search player or country" value="${esc(S.pf.q)}">
        ${roles.map(x => `<button class="fchip ${S.pf.role === x ? 'active' : ''}" data-act="frole" data-v="${x}">${x}</button>`).join('')}
      </div>
      <div class="filters">${stats.map(x => `<button class="fchip ${S.pf.status === x ? 'active' : ''}" data-act="fstatus" data-v="${x}">${x === 'All' ? 'All statuses' : x[0].toUpperCase() + x.slice(1)}</button>`).join('')}</div>
      <div class="pool-grid" id="poolGrid"></div>`;
  }
  function renderPoolGrid() {
    const g = $('#poolGrid'); if (!g) return;
    const r = S.room, q = S.pf.q.trim().toLowerCase();
    const list = r.pool.filter(p =>
      (S.pf.role === 'All' || p.role === S.pf.role) &&
      (S.pf.status === 'All' || p.status === S.pf.status) &&
      (!q || p.name.toLowerCase().includes(q) || p.country.toLowerCase().includes(q)));
    g.innerHTML = list.map(p => {
      const live = r.lot && r.lot.playerId === p.id;
      const st = live ? '<span class="gold">ON THE BLOCK</span>'
        : p.status === 'sold' ? `<span class="green">SOLD ${fmt(p.price)}</span><div class="meta">${esc(teamName(p.teamId))}</div>`
        : p.status === 'unsold' ? '<span class="red">UNSOLD</span>' : '<span class="muted">AVAILABLE</span>';
      return `<div class="pcard ${live ? 'live' : p.status}"><div class="av">${avatar(p)}</div><div class="nm">${esc(p.name)}</div>
        <div class="meta">${esc(p.country)} · ${esc(p.role)}</div><div class="meta">Base ${fmt(p.basePrice)}</div><div class="st">${st}</div></div>`;
    }).join('') || '<div class="muted">No players match.</div>';
  }

  /* ---- history ---- */
  function viewHistory() {
    const r = S.room;
    const rows = [...r.history].reverse().map(h => {
      const p = poolById(h.playerId);
      return `<div class="feed-item ${h.result}"><time>#${h.n}</time><b>${esc(p.name)}</b> - ${h.result === 'sold' ? `<span class="green">sold to ${esc(teamName(h.teamId))}</span> for <b class="gold">${fmt(h.price)}</b>` : '<span class="red">unsold</span>'}</div>`;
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
    const champ = t.champion ? `<div class="champ-banner"><div style="font-size:44px">🏆</div><h2>${esc(teamName(t.champion))} are the champions!</h2><button class="btn gold small" data-act="showChamp" style="margin-top:10px">Replay celebration</button></div>` : '';
    const controls = host && r.phase === 'tournament'
      ? `<div class="host-controls" style="margin-bottom:14px"><button class="btn primary" data-act="playNext">▶ Play next match</button><button class="btn gold" data-act="playAll">⏩ Simulate all remaining</button></div>`
      : (r.phase === 'tournament' ? '<p class="muted center">The host plays the matches - sit back and watch!</p>' : (host ? '<div class="host-controls" style="margin-bottom:14px"><button class="btn ghost" data-act="rematch">New game (back to lobby)</button></div>' : ''));
    const rounds = [...new Set(t.fixtures.map(f => f.round))];
    return champ + controls + `<div class="muted" style="margin-bottom:10px">${played}/${t.fixtures.length} matches played</div>` +
      rounds.map(rd => `<h3 class="muted" style="margin:14px 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.1em">Round ${rd}</h3><div class="grid teams">${t.fixtures.filter(f => f.round === rd).map(f => fixtureCard(f, newest && newest.id === f.id)).join('')}</div>`).join('');
  }
  function fixtureCard(f, isNew) {
    const res = f.result;
    const line = (teamId, inn) => {
      const win = res && res.winner === teamId;
      return `<div class="fx-team ${win ? 'win' : ''}"><span>${teamDot(teamId)} ${esc(teamName(teamId))} ${win ? '🏅' : ''}</span>
        ${inn ? `<span class="score">${inn.runs}/${inn.wkts}<small>(${overs(inn.balls)})</small></span>` : '<span class="muted">-</span>'}</div>`;
    };
    return `<div class="card fixture ${isNew ? 'fx-new' : ''}"><div class="head"><span>Match ${esc(f.id.slice(1))}</span><span>${res ? 'Result' : 'Upcoming'}</span></div>
      ${line(f.home, res && res.innings[0])}${line(f.away, res && res.innings[1])}
      ${res ? `<div class="fx-summary">${esc(res.summary)}</div>
        <div class="fx-perf">${res.topScorer ? `⭐ ${esc(res.topScorer.name)} ${res.topScorer.runs} runs` : ''}${res.topBowler ? ` · 🎯 ${esc(res.topBowler.name)} ${res.topBowler.wkts} wkts` : ''}</div>`
        : '<div class="fx-upcoming">vs</div>'}</div>`;
  }
  function viewTable() {
    const r = S.room, t = r.tournament;
    const champ = t.champion ? `<div class="champ-banner"><div style="font-size:44px">🏆</div><h2>${esc(teamName(t.champion))} are the champions!</h2><button class="btn gold small" data-act="showChamp" style="margin-top:10px">Replay celebration</button></div>` : '';
    return champ + `<div class="card"><h3>Points table</h3><div style="overflow-x:auto"><table class="table"><thead><tr><th>#</th><th>Team</th><th>P</th><th>W</th><th>L</th><th>NRR</th><th>Pts</th></tr></thead><tbody>
      ${t.standings.map((s, i) => `<tr class="${i === 0 ? 'top' : ''}"><td>${i + 1}</td><td>${teamDot(s.teamId)} ${esc(teamName(s.teamId))}</td><td>${s.played}</td><td>${s.won}</td><td>${s.lost}</td><td>${s.nrr > 0 ? '+' : ''}${s.nrr.toFixed(3)}</td><td class="pts">${s.points}</td></tr>`).join('')}
      </tbody></table></div><p class="muted" style="font-size:12px;margin:10px 0 0">2 points for a win. Ties on points are split by net run rate.</p></div>`;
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

  /* ------------------------------- timer -------------------------------- */
  let lastSec = null;
  function tickTimer(force) {
    const r = S.room;
    const num = $('#timerNum'), prog = $('#timerProg'), box = $('#timer');
    if (!r || !r.lot || !num) { lastSec = null; return; }
    const now = Date.now() + S.offset;
    const msLeft = Math.max(0, r.lot.endsAt - now);
    const sec = Math.ceil(msLeft / 1000);
    num.textContent = sec;
    prog.style.strokeDashoffset = String(263.9 * (1 - Math.min(1, msLeft / r.lot.window)));
    box.classList.toggle('low', sec <= 3 && msLeft > 0);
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
      if (!await confirmBox({ title: 'Start the auction?', text: 'No more teams can join once it starts.', ok: 'Start auction' })) return;
      run(btn, 'auction:start');
    },
    next(btn) { run(btn, 'auction:next'); },
    bid(btn) {
      const lot = S.room.lot; if (!lot) return;
      Sound.unlock();
      run(btn, 'auction:bid', { amount: lot.nextBid });
    },
    reauction(btn) { run(btn, 'auction:reauction'); },
    async finish(btn) {
      if (!await confirmBox({ title: 'Finish the auction?', text: 'Any players still in the queue or unsold stay unsold. This cannot be undone.', ok: 'Finish auction', danger: true })) return;
      run(btn, 'auction:finish');
    },
    async startTournament(btn) {
      const short = S.room.teams.filter(t => t.squad.length < S.room.rules.minSquad).map(t => t.team);
      const text = short.length ? `${short.join(', ')} ${short.length > 1 ? 'have' : 'has'} fewer than ${S.room.rules.minSquad} players. They can still play, but will be weaker.` : 'Every team plays every other team once.';
      if (!await confirmBox({ title: 'Start the tournament?', text, ok: 'Start' })) return;
      run(btn, 'tournament:start');
    },
    playNext(btn) { run(btn, 'tournament:next'); },
    async playAll(btn) {
      if (!await confirmBox({ title: 'Simulate all remaining matches?', text: 'The champion will be decided straight away.', ok: 'Simulate all' })) return;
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
    frole(btn) { S.pf.role = btn.dataset.v; render(); },
    fstatus(btn) { S.pf.status = btn.dataset.v; render(); },
    closeChamp() { S.showChamp = false; render(); },
    showChamp() { S.showChamp = true; Sound.win(); render(); }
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
    else if (id === 'poolSearch') { S.pf.q = e.target.value; renderPoolGrid(); }
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const id = e.target.id;
    if (id === 'createTeam') actions.create($('[data-act="create"]'));
    else if (id === 'joinTeam' || id === 'joinCode') actions.join($('[data-act="join"]'));
  });

  render();
  // If the socket never connects (e.g. server cold-starting), keep the loader but say so.
  setTimeout(() => { if (!S.connected) setLoader(true, 'Waking up the server… free hosting can take up to a minute.'); }, 3500);
})();

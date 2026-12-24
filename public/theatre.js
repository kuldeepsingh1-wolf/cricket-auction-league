/* Match theatre: replays a stored, server-generated event log as an over-by-over simulation with a live
 * scorecard, ball-by-ball commentary and a light 2D ground animation (field2d.js).
 * Start / Play Ball / Auto Over / Auto Match / Pause / speed / skip only change WHEN events are shown,
 * never WHAT they are, so they cannot change the result. */
window.Theatre = (() => {
  'use strict';
  const SC = window.Scorecard;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (s, r = document) => r.querySelector(s);
  const T = { el: null, m: null, i: -1, playing: false, speed: 1, timer: null, tab: 'live', cardInn: 0, sound: null, mine: null, fx: null, revealT: null,
    started: false, mode: 'match', paused: false };

  const DELAY = { dot: 850, one: 1050, two: 1200, three: 1300, four: 1900, six: 2300, wicket: 2600, extra: 1100, over: 2300, innings: 3800, timeout: 2600, info: 1800, result: 0 };

  async function open(matchId, opts = {}) {
    T.sound = opts.sound || null; T.mine = opts.mine || null;
    close();
    const el = document.createElement('div');
    el.className = 'th'; el.innerHTML = '<div class="th-load"><div class="spinner"></div><p>Loading match…</p></div>';
    document.body.appendChild(el); T.el = el;
    document.body.style.overflow = 'hidden';
    try {
      const res = await fetch('/api/match/' + encodeURIComponent(matchId));
      if (!res.ok) throw new Error('Match not found');
      T.m = await res.json();
    } catch (e) { el.innerHTML = `<div class="th-load"><p>Could not load the match.</p><button class="btn ghost" data-th="close">Close</button></div>`; bind(); return; }
    T.i = -1; T.playing = false; T.speed = 1; T.tab = 'live'; T.cardInn = 0; T.started = false; T.mode = 'match'; T.paused = false;
    if (opts.tab === 'card') { T.tab = 'card'; T.started = true; T.i = T.m.events.length - 1; }
    makeFx();
    bind(); paint();
  }
  function makeFx() {
    if (T.fx) { T.fx.dispose(); T.fx = null; }
    if (!window.Field2D || !window.Field2D.supported()) return;
    try { T.fx = window.Field2D.create({ meta: T.m.meta }); }
    catch (e) { console.warn('Ground animation unavailable', e); T.fx = null; }
  }
  function close() {
    clearTimeout(T.timer); clearTimeout(T.revealT); T.playing = false;
    if (T.fx) { T.fx.dispose(); T.fx = null; }
    if (T.el) T.el.remove();
    T.el = null; T.m = null; document.body.style.overflow = '';
  }

  /* ----------------------------- playback ----------------------------- */
  function kindOf(ev) {
    if (!ev) return 'info';
    if (ev.type === 'ball') {
      if (ev.wicket) return 'wicket';
      if (ev.extraType === 'wide' || ev.extraType === 'noball') return 'extra';
      return ev.runsBat === 6 ? 'six' : ev.runsBat === 4 ? 'four' : ev.runsBat === 3 ? 'three' : ev.runsBat === 2 ? 'two' : ev.runsBat === 1 ? 'one' : 'dot';
    }
    if (ev.type === 'over_end') return 'over';
    if (ev.type === 'innings_end') return 'innings';
    if (ev.type === 'timeout') return 'timeout';
    if (ev.type === 'match_end') return 'result';
    return 'info';
  }
  const busy = () => !!(T.revealT || T.timer);
  /** Should the simulation pause after this event has been shown? (Play Ball: after one delivery; Auto Over: at the end of the over.) */
  function stopAfter(ev) {
    if (T.mode === 'ball') return ev.type === 'ball';
    if (T.mode === 'over') return ev.type === 'over_end' || ev.type === 'innings_end' || ev.type === 'match_end';
    return false;
  }
  function step() {
    if (!T.m || !T.started) return;
    const last = T.m.events.length - 1, idx = T.i + 1;
    if (idx > last) { T.playing = false; paint(); return; }
    const ev = T.m.events[idx];
    clearTimeout(T.timer); T.timer = null;
    const apply = () => {
      T.revealT = null;
      if (!T.m || T.i >= idx) return;
      T.i = idx; paint(true); flash(ev); celebrate(ev);
      if (T.i >= last || stopAfter(ev)) { T.playing = false; paint(); }
    };
    // the ball is played out first; scoreboard, commentary and the SIX!/WICKET! flash appear at the moment of the result
    const animated = T.fx && T.tab === 'live' && T.fx.play(ev, T.speed);
    if (animated) { clearTimeout(T.revealT); T.revealT = setTimeout(apply, T.fx.revealMs(ev) / T.speed); } else apply();
    const dur = animated ? T.fx.durationMs(ev) : (DELAY[kindOf(ev)] || 1000);
    T.timer = setTimeout(() => {
      T.timer = null;
      if (T.playing && T.i < last) step(); else if (T.m && !T.revealT) paint();   // re-enable the controls
    }, Math.max(60, dur / T.speed));
  }
  /** run the chosen mode: 'ball' | 'over' | 'match' */
  function go(mode) {
    if (!T.m || !T.started || busy()) return;
    if (T.i >= T.m.events.length - 1) return;
    T.mode = mode; T.playing = true; T.paused = false; step();
  }
  function celebrate(ev) {
    if (!T.el) return;
    const big = $('.th-big', T.el), sc = $('.th-score', T.el);
    if (ev.type === 'ball' && ev.total > 0 && big) { big.classList.add('pop'); }
    if (ev.type === 'ball' && ev.wicket && sc) sc.classList.add('shake');
    const lastChip = $('.th-ball:last-child', T.el); if (lastChip && ev.type === 'ball') lastChip.classList.add('pop');
  }
  function flash(ev) {
    const k = kindOf(ev), c = T.m.commentary[T.i];
    const f = $('#thFlash', T.el); if (!f) return;
    let txt = null, cls = '';
    if (k === 'six') { txt = 'SIX!'; cls = 'six'; if (T.sound) T.sound('six'); }
    else if (k === 'four') { txt = 'FOUR!'; cls = 'four'; if (T.sound) T.sound('four'); }
    else if (k === 'wicket') { txt = 'WICKET!'; cls = 'wicket'; if (T.sound) T.sound('wicket'); }
    else if (c && c.kind === 'milestone') { txt = /HUNDRED/.test(c.text) ? '100!' : '50!'; cls = 'mile'; if (T.sound) T.sound('four'); }
    else if (k === 'over') {
      const runs = T.m.events.slice(0, T.i + 1).filter(e => e.type === 'ball' && e.inn === ev.inn && e.over === ev.over).reduce((a, e) => a + (e.total || 0), 0);
      txt = 'END OF OVER ' + (ev.over + 1) + '<small>' + runs + ' run' + (runs === 1 ? '' : 's') + '</small>'; cls = 'over';
    }
    else if (k === 'innings') { txt = ev.superOver ? 'SUPER OVER INNINGS OVER' : 'INNINGS BREAK'; cls = 'over'; }
    else if (k === 'timeout') { txt = 'STRATEGIC TIMEOUT'; cls = 'over'; }
    else if (k === 'dot') { const b = $('.th-ball:last-child', T.el); if (b) b.classList.add('th-dot'); }
    else if (k === 'result') { txt = 'MATCH OVER'; cls = 'mile'; if (T.sound) T.sound('done'); }
    if (txt) { f.className = 'th-flash show ' + cls; f.innerHTML = txt; void f.offsetWidth; f.className = 'th-flash show ' + cls + ' go'; }
  }
  function skipOver() {
    if (!T.m) return;
    let j = T.i + 1;
    while (j < T.m.events.length - 1 && !['over_end', 'innings_end', 'match_end'].includes(T.m.events[j].type)) j++;
    clearTimeout(T.revealT); T.revealT = null; clearTimeout(T.timer); T.timer = null; if (T.fx) T.fx.settle();
    T.i = Math.min(j, T.m.events.length - 1); T.started = true;
    paint(); if (T.playing && T.i < T.m.events.length - 1) { T.timer = setTimeout(() => { T.timer = null; step(); }, 500 / T.speed); }
  }
  function skipEnd() { clearTimeout(T.revealT); clearTimeout(T.timer); T.revealT = null; T.timer = null; if (T.fx) T.fx.settle(); T.started = true; T.i = T.m.events.length - 1; T.playing = false; paint(); }

  /* ------------------------------ rendering ------------------------------ */
  const nameT = id => (T.m.meta.teams[id] || {}).name || '?';
  const col = id => (T.m.meta.teams[id] || {}).primary || '#19d46f';

  function liveState() {
    const evs = T.m.events.slice(0, T.i + 1);
    const innings = SC.decorate(SC.build(evs, T.m.meta), T.m.meta);
    const lastBall = [...evs].reverse().find(e => e.type === 'ball');
    return { evs, innings, lastBall };
  }

  function paint(animate) {
    if (!T.m || !T.el) return;
    const finished = T.i >= T.m.events.length - 1;
    const { evs, innings, lastBall } = liveState();
    const setup = T.m.events[0];
    let body;
    if (T.tab === 'card') body = cardView(finished ? innings : innings);
    else body = liveView(evs, innings, lastBall, finished);
    const head = `<div class="th-top"><div class="th-title">${esc(nameT(T.m.homeId))} <span class="muted">vs</span> ${esc(nameT(T.m.awayId))}<small>${esc(setup.conditions.venue || '')} · ${esc(setup.conditions.pitchLabel)} · ${esc(setup.conditions.weatherLabel)}</small></div><button class="icon-btn" data-th="close" aria-label="Close">✕</button></div>`;
    const lock = busy() ? 'disabled' : '';
    const speeds = [1, 2, 4].map(s => `<button class="btn small ${T.speed === s ? 'gold' : 'ghost'}" data-th="speed" data-v="${s}">${s}x</button>`).join('');
    const tabBtn = `<button class="btn small ${T.tab === 'card' ? 'gold' : 'ghost'}" data-th="tab" data-v="${T.tab === 'card' ? 'live' : 'card'}">${T.tab === 'card' ? '📺 Live' : '📋 Scorecard'}</button>`;
    let ctr;
    if (!T.started) ctr = `<div class="th-controls"><button class="btn primary" data-th="start">▶ Start Match</button>${speeds}${tabBtn}<button class="btn small ghost" data-th="end">⏩ Skip to result</button></div>`;
    else ctr = `<div class="th-controls">
      ${finished ? '<button class="btn small primary" data-th="replay">↻ Replay</button>' : `
      <button class="btn small primary" data-th="ball" ${lock}>🏏 Play Ball</button>
      <button class="btn small gold" data-th="autoover" ${lock}>⏩ Auto Over</button>
      <button class="btn small ${T.playing && T.mode === 'match' ? 'ghost' : 'green'}" data-th="automatch" ${T.playing && T.mode === 'match' ? 'disabled' : lock}>▶▶ Auto Match</button>
      <button class="btn small ghost" data-th="pause" ${T.playing || T.paused ? '' : 'disabled'}>${T.playing ? '⏸ Pause' : '▶ Resume'}</button>`}
      ${speeds}<button class="btn small ghost" data-th="end" ${finished ? 'disabled' : ''}>⏭ Result</button>${tabBtn}</div>`;
    const keepScroll = $('.th-body', T.el) ? $('.th-body', T.el).scrollTop : 0;
    T.el.innerHTML = `<div class="th-wrap">${head}${ctr}<div class="th-body">${body}</div><div id="thFlash" class="th-flash"></div></div>`;
    const slot = $('#thFxSlot', T.el); if (slot && T.fx) slot.appendChild(T.fx.el);
    if (T.tab === 'card') $('.th-body', T.el).scrollTop = keepScroll;
    void animate;
  }

  function liveView(evs, innings, lastBall, finished) {
    const slot3d = '<div id="thFxSlot"></div>';
    if (!lastBall) {
      const ev0 = T.m.events[0]; const tw = nameT(ev0.toss.winner);
      return `${slot3d}<div class="th-card center"><div style="font-size:54px">🏏</div><h2>${esc(nameT(T.m.homeId))} vs ${esc(nameT(T.m.awayId))}</h2>
        <p class="muted">${esc(tw)} won the toss and chose to ${ev0.toss.decision === 'bat' ? 'bat' : 'bowl'}.</p><p>Press <b>Start Match</b>, then play it ball by ball, over by over, or all the way through.</p></div>${lineups()}${commentaryList()}`;
    }
    const inn = innings.find(i => i.no === lastBall.inn) || innings[innings.length - 1];
    const lastEv = T.m.events[T.i];
    const nextBall = T.m.events.slice(T.i + 1).find(e => e.type === 'ball' && e.inn === inn.no);
    const nsId = nextBall ? nextBall.striker : lastBall.striker, nnId = nextBall ? nextBall.nonStriker : lastBall.nonStriker;
    const b1 = inn.batters.find(b => b.id === nsId), b2 = inn.batters.find(b => b.id === nnId);
    const bw = inn.bowlers.find(b => b.id === lastBall.bowler);
    const batName = nameT(inn.battingTeam);
    const regular = !inn.superOver;
    const maxBalls = regular ? 120 : 6;
    const target = lastBall.target;
    const need = target ? target - lastBall.score.runs : null;
    const ballsLeft = maxBalls - inn.legalBalls;
    const first = innings.find(i => i.no === 1);
    const overBalls = evs.filter(e => e.type === 'ball' && e.inn === lastBall.inn && e.over === lastBall.over);
    const overEnded = lastEv.type === 'over_end' || lastEv.type === 'innings_end';
    const shownOver = overEnded ? [] : overBalls;
    const chip = e => {
      const lbl = e.wicket ? 'W' : e.extraType === 'wide' ? 'Wd' + (e.extraRuns > 1 ? e.extraRuns : '') : e.extraType === 'noball' ? 'Nb' + (e.runsBat || '') : e.extraType === 'bye' ? 'B' + e.extraRuns : e.extraType === 'legbye' ? 'Lb' + e.extraRuns : String(e.runsBat);
      const c = e.wicket ? 'w' : e.runsBat === 6 ? 's6' : e.runsBat === 4 ? 's4' : e.extraType ? 'ex' : e.total === 0 ? 'd0' : '';
      return `<span class="th-ball ${c}">${lbl}</span>`;
    };
    const part = inn.currentPartnership;
    const phaseLbl = lastBall.phase === 'pp' ? 'Powerplay' : lastBall.phase === 'death' ? 'Death overs' : 'Middle overs';
    const resultBox = finished
      ? `<div class="th-result"><div class="bid-label">Result</div><h2>${esc(lastResult())}</h2>${T.m.potm ? `<p>🏅 Player of the Match: ${CALPhoto.img(T.m.potm.name, 28)} <b>${esc(T.m.potm.name)}</b></p>` : ''}</div>` : '';
    return `${slot3d}<div class="th-score">
        <div><div class="th-team" style="border-color:${col(inn.battingTeam)}">${esc(batName)}</div>
          <div class="th-big">${inn.runs}<span>/${inn.wkts}</span></div>
          <div class="muted">${inn.overs} ov ${regular ? '/ 20' : '(Super Over)'} · ${esc(phaseLbl)}${lastBall.freeHit ? ' · <b class="gold">FREE HIT</b>' : ''}</div></div>
        <div class="th-meta">
          <div><span>CRR</span><b>${lastBall.crr.toFixed(2)}</b></div>
          ${target ? `<div><span>RRR</span><b>${lastBall.rrr >= 99 ? '-' : lastBall.rrr.toFixed(2)}</b></div><div><span>Target</span><b>${target}</b></div>` : (first && inn.no > 1 ? '' : '<div><span>Proj.</span><b>' + Math.round(inn.runs / Math.max(1, inn.legalBalls) * 120) + '</b></div>')}
          <div><span>Wkts left</span><b>${inn.wicketsLeft}</b></div><div><span>Balls left</span><b>${ballsLeft}</b></div></div>
      </div>
      ${target && !finished ? `<div class="th-need">${esc(batName)} need <b>${Math.max(0, need)}</b> from <b>${ballsLeft}</b> balls</div>` : ''}
      <div class="th-grid">
        <div class="th-card"><h3>At the crease</h3>
          ${[b1, b2].map((b, k) => b ? `<div class="th-row ${k === 0 ? 'str' : ''}"><span>${CALPhoto.img(b.name, 24)} ${esc(b.name)}${k === 0 ? ' *' : ''}</span><b>${b.runs}</b><small>(${b.balls}) · ${b.fours}x4 ${b.sixes}x6 · SR ${b.sr.toFixed(1)}</small></div>` : '').join('')}
          ${part ? `<div class="muted" style="font-size:13px;margin-top:6px">Partnership: <b>${part.runs}</b> (${part.balls})</div>` : ''}
          <h3 style="margin-top:12px">Bowler</h3>
          ${bw ? `<div class="th-row"><span>${CALPhoto.img(bw.name, 24)} ${esc(bw.name)}</span><b>${bw.wkts}-${bw.runs}</b><small>(${bw.overs} ov) · econ ${bw.econ.toFixed(2)} · dots ${bw.dots}</small></div>` : ''}
        </div>
        <div class="th-card"><h3>This over <small class="muted">(over ${lastBall.over + 1}${lastBall.field ? ' · ' + esc(lastBall.field) : ''})</small></h3>
          <div class="th-balls">${shownOver.map(chip).join('') || '<span class="muted">Over complete</span>'}</div>
          <div class="muted" style="font-size:12px;margin-top:8px">${esc(ballTitle(lastEv, lastBall))}</div></div>
      </div>${resultBox}${commentaryList()}`;
  }
  function ballTitle(ev, lb) {
    if (ev.type !== 'ball') return '';
    const n = id => { for (const t of Object.values(T.m.meta.teams)) { const p = t.players.find(x => x.id === id); if (p) return p.name; } return '?'; };
    return `Last ball ${lb.label}: ${n(lb.bowler)} to ${n(lb.striker)}`;
  }
  /** match lineups: both XIs in batting order with verified portraits (placeholders otherwise) */
  function lineups() {
    const teams = Object.entries(T.m.meta.teams);
    return `<div class="th-card"><h3>Lineups</h3><div class="th-lineups">${teams.map(([id, tm]) => `<div><div class="bid-label">${esc(tm.name)}</div>${tm.players.map(p => `<div class="lb-name">${CALPhoto.img(p.name, 28)}<span>${esc(p.name)}</span></div>`).join('')}</div>`).join('')}</div></div>`;
  }
  function lastResult() {
    const e = T.m.events[T.m.events.length - 1]; return e.type === 'match_end' ? e.summary : '';
  }
  function commentaryList() {
    const items = T.m.commentary.slice(0, T.i + 1).filter(c => c.text).reverse().slice(0, 40);
    return `<div class="th-card"><h3>Commentary</h3><div class="th-comm">${items.map(c => `<div class="cm ${esc(c.kind)}">${esc(c.text)}</div>`).join('')}</div></div>`;
  }

  /* ----------------------------- full scorecard ---------------------------- */
  function cardView(innings) {
    const inns = innings.filter(i => i.complete || true);
    if (!inns.length) return '<div class="th-card center">The match has not started yet.</div>';
    const sel = Math.min(T.cardInn, inns.length - 1);
    const tabs = inns.map((i, k) => `<button class="tab ${k === sel ? 'active' : ''}" data-th="inn" data-v="${k}">${esc(nameT(i.battingTeam))}${i.superOver ? ' (SO)' : ''} ${i.runs}/${i.wkts}</button>`).join('');
    return `<div class="tabs">${tabs}</div>${inningsCard(inns[sel])}${potmBlock()}${lineups()}`;
  }
  function potmBlock() {
    const finished = T.i >= T.m.events.length - 1;
    return finished ? `<div class="th-result"><div class="bid-label">Match result</div><h2>${esc(lastResult())}</h2>${T.m.potm ? `<p>🏅 Player of the Match: ${CALPhoto.img(T.m.potm.name, 28)} <b>${esc(T.m.potm.name)}</b></p>` : ''}</div>` : '';
  }
  function inningsCard(inn) {
    const regular = !inn.superOver;
    return `<div class="th-card"><h3>${esc(nameT(inn.battingTeam))} innings</h3>
      <div style="overflow-x:auto"><table class="table sc"><thead><tr><th>Batter</th><th></th><th>R</th><th>B</th><th>4s</th><th>6s</th><th>SR</th></tr></thead><tbody>
      ${inn.batters.map(b => `<tr><td class="lb-name">${CALPhoto.img(b.name, 26)}<span>${esc(b.name)}</span></td><td class="how">${b.out ? esc(b.how) : '<span class="green">not out</span>'}</td><td><b>${b.runs}</b></td><td>${b.balls}</td><td>${b.fours}</td><td>${b.sixes}</td><td>${b.sr.toFixed(2)}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="muted" style="font-size:13px">Extras: <b>${inn.extras.total}</b> (b ${inn.extras.b}, lb ${inn.extras.lb}, w ${inn.extras.w}, nb ${inn.extras.nb}) · Total: <b class="gold">${inn.runs}/${inn.wkts}</b> (${inn.overs} ov, RR ${inn.runRate.toFixed(2)}) · Wickets left: ${inn.wicketsLeft}${regular ? ' · Balls left: ' + inn.ballsLeft : ''}</p>
      ${inn.didNotBat.length ? `<p class="muted" style="font-size:13px">Did not bat: ${inn.didNotBat.map(esc).join(', ')}</p>` : ''}
      ${inn.fow.length ? `<h3>Fall of wickets</h3><p class="muted" style="font-size:13px">${inn.fow.map(f => `${f.runs}-${f.wkt} (${esc(f.player)}, ${f.over} ov)`).join(', ')}</p>` : ''}
      <h3>Bowling</h3><div style="overflow-x:auto"><table class="table sc"><thead><tr><th>Bowler</th><th>O</th><th>M</th><th>R</th><th>W</th><th>Econ</th><th>Dots</th><th>Wd</th><th>Nb</th></tr></thead><tbody>
      ${inn.bowlers.map(w => `<tr><td class="lb-name">${CALPhoto.img(w.name, 26)}<span>${esc(w.name)}</span></td><td>${w.overs}</td><td>${w.maidens}</td><td>${w.runs}</td><td><b>${w.wkts}</b></td><td>${w.econ.toFixed(2)}</td><td>${w.dots}</td><td>${w.wides}</td><td>${w.noballs}</td></tr>`).join('')}
      </tbody></table></div>
      ${inn.partnerships.length ? `<h3>Partnerships</h3><div class="th-pairs">${inn.partnerships.map(p => `<div class="th-pair"><span>${esc(p.aName)} <small>${p.ca}</small> &amp; ${esc(p.bName)} <small>${p.cb}</small></span><b>${p.runs}</b><small>(${p.balls})</small></div>`).join('')}</div>` : ''}
    </div>`;
  }

  /* ------------------------------- events ------------------------------- */
  function bind() {
    T.el.addEventListener('click', e => {
      const b = e.target.closest('[data-th]'); if (!b) return;
      const a = b.dataset.th, v = b.dataset.v;
      if (a === 'close') close();
      else if (a === 'start') { T.started = true; T.mode = 'match'; paint(); }
      else if (a === 'replay') { clearTimeout(T.timer); clearTimeout(T.revealT); T.timer = T.revealT = null; if (T.fx) T.fx.settle(); T.i = -1; T.started = false; T.playing = false; T.paused = false; paint(); }
      else if (a === 'ball') go('ball');
      else if (a === 'autoover') go('over');
      else if (a === 'automatch') go('match');
      else if (a === 'pause') {
        if (T.playing) { T.playing = false; T.paused = true; clearTimeout(T.timer); T.timer = null; paint(); }
        else if (T.paused && !busy()) { T.paused = false; T.playing = true; step(); }
        else if (T.paused) { T.paused = false; T.playing = true; paint(); T.timer = setTimeout(() => { T.timer = null; if (T.playing) step(); }, 400); }
      }
      else if (a === 'speed') { T.speed = +v; paint(); }
      else if (a === 'end') skipEnd();
      else if (a === 'tab') { T.tab = v; paint(); }
      else if (a === 'inn') { T.cardInn = +v; paint(); }
    });
    document.addEventListener('keydown', onKey);
  }
  function onKey(e) { if (!T.el) { document.removeEventListener('keydown', onKey); return; } if (e.key === 'Escape') close(); }

  return { open, close };
})();

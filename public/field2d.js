/* Lightweight 2D top-down ground for the match theatre (SVG + one requestAnimationFrame loop, no assets).
 * Purely cosmetic: the result of every ball (runs, boundary, wicket kind) always comes from the stored event;
 * only the in-between motion is invented, deterministically from the event itself.
 * API: create({meta}) -> { el, play(ev, speed), durationMs(ev), revealMs(ev), settle(), dispose() } */
window.Field2D = (() => {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const C = { x: 200, y: 150 }, RX = 190, RY = 140;
  const BAT = { x: 200, y: 188 }, BOWL_END = { x: 200, y: 108 }, KEEP = { x: 200, y: 216 };
  const STUMPS_BAT = { x: 200, y: 194 }, STUMPS_BOWL = { x: 200, y: 104 };
  const FIELD = [[224, 214], [244, 198], [268, 168], [262, 112], [232, 62], [168, 62], [136, 116], [128, 168], [172, 244]]; // slip, gully, point, cover, mid-off, mid-on, midwicket, sq leg, fine leg
  const ANGLES = [[/ramp|scoop/, 172], [/reverse/, 125], [/late cut/, 138], [/cut/, 92], [/pull|hook/, -72], [/sweep/, -95], [/flick|glance|clip/, -125], [/slog|midwicket|mow/, -52], [/on drive|on-drive/, -22], [/cover|off drive|off-drive/, 38], [/straight|lofted|down the ground|inside-out/, 4], [/drive/, 20], [/square/, 90]];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ease = t => 1 - Math.pow(1 - clamp(t, 0, 1), 2.2);
  const lerp = (a, b, t) => a + (b - a) * t;

  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; }; }
  function supported() { return !!(document.createElementNS && document.createElementNS(NS, 'svg').createSVGRect); }

  /** point where a ray from p along angle a (deg from straight, + = off side) meets the boundary */
  function boundaryAt(p, a) {
    const dx = Math.sin(a * Math.PI / 180), dy = -Math.cos(a * Math.PI / 180);
    const ox = (p.x - C.x) / RX, oy = (p.y - C.y) / RY, ex = dx / RX, ey = dy / RY;
    const A = ex * ex + ey * ey, B = 2 * (ox * ex + oy * ey), Cc = ox * ox + oy * oy - 1;
    const t = (-B + Math.sqrt(Math.max(0, B * B - 4 * A * Cc))) / (2 * A);
    return { x: p.x + dx * t, y: p.y + dy * t, t, dx, dy };
  }
  const along = (p, a, frac) => { const b = boundaryAt(p, a); return { x: p.x + b.dx * b.t * frac, y: p.y + b.dy * b.t * frac, b }; };

  /** One ball -> a list of ball segments {t0,t1,from,to,arc} (ms), the moment the result shows, and total length. */
  function plan(ev) {
    const r = hash([ev.inn, ev.over, ev.ballInOver, ev.label, ev.striker, ev.bowler, ev.total].join('|'));
    const kind = ev.wicket ? 'wicket' : (ev.extraType === 'wide' || ev.extraType === 'noball') ? 'extra' : String(ev.runsBat || 0);
    const P = { segs: [], kind, a: 0, reveal: 0, dur: 0, fielder: null, stumps: false, tag: '', celebrate: null, throwTo: null };
    const T_HIT = 460;
    const rel = { x: BOWL_END.x + (r() - .5) * 3, y: BOWL_END.y };
    const pitch = { x: 200 + (r() - .5) * 6, y: 168 };
    const deliver = (to, arcH) => { P.segs.push({ t0: 0, t1: T_HIT * 0.62, from: rel, to: pitch, arc: 0 }); P.segs.push({ t0: T_HIT * 0.62, t1: T_HIT, from: pitch, to, arc: arcH || 5 }); };
    let a = 0;
    const sh = (ev.shot || '').toLowerCase();
    for (const [re, ang] of ANGLES) if (re.test(sh)) { a = ang; break; }
    if (a === 0 && !/straight|lofted/.test(sh)) a = Math.round((r() * 2 - 1) * 110);
    a += (r() - .5) * 16;
    P.a = a;
    if (ev.extraType === 'wide') {
      const side = r() < .5 ? -1 : 1;
      deliver({ x: 200 + side * 26, y: 205 }, 4); P.segs.push({ t0: T_HIT, t1: T_HIT + 360, from: { x: 200 + side * 26, y: 205 }, to: KEEP, arc: 0 });
      P.reveal = T_HIT + 120; P.dur = 1100; P.tag = ev.extraRuns > 1 ? 'WD+' + (ev.extraRuns - 1) : 'WD'; return P;
    }
    if (ev.extraType === 'noball') { P.tag = 'NB'; }
    const w = ev.wicket;
    if (w) {
      const k = w.kind;
      P.tag = 'W';
      if (k === 'bowled') { deliver(STUMPS_BAT, 6); P.stumps = true; P.reveal = T_HIT + 80; P.dur = 2300; P.segs.push({ t0: T_HIT, t1: T_HIT + 420, from: STUMPS_BAT, to: { x: 205 + (r() - .5) * 30, y: 232 }, arc: 14 }); }
      else if (k === 'lbw') { deliver({ x: BAT.x + 3, y: BAT.y + 3 }, 3); P.reveal = T_HIT + 220; P.dur = 2300; P.segs.push({ t0: T_HIT, t1: T_HIT + 220, from: { x: BAT.x + 3, y: BAT.y + 3 }, to: { x: 206, y: 200 }, arc: 3 }); }
      else if (k === 'stumped') { deliver(KEEP, 4); P.stumps = true; P.reveal = T_HIT + 330; P.dur = 2300; P.segs.push({ t0: T_HIT, t1: T_HIT + 300, from: KEEP, to: STUMPS_BAT, arc: 0 }); }
      else if (k === 'run out') {
        const sp = along(BAT, a, 0.3 + r() * .15); deliver(BAT, 3);
        P.segs.push({ t0: T_HIT, t1: T_HIT + 420, from: BAT, to: sp, arc: 4 });
        P.segs.push({ t0: T_HIT + 520, t1: T_HIT + 900, from: sp, to: STUMPS_BOWL, arc: 8 }); P.stumps = true; P.reveal = T_HIT + 900; P.dur = 2500; P.fielder = { from: nearest(sp), to: sp, t0: T_HIT, t1: T_HIT + 480 };
      } else {   // caught (incl. caught & bowled / behind)
        const keeper = w.keeper;
        if (keeper) { deliver(KEEP, 4); P.reveal = T_HIT + 330; P.dur = 2300; P.segs.push({ t0: T_HIT, t1: T_HIT + 300, from: BAT, to: KEEP, arc: 6 }); P.fielder = { idx: -1 }; }
        else { const tgt = along(BAT, a, 0.42 + r() * .25); deliver(BAT, 3); P.segs.push({ t0: T_HIT, t1: T_HIT + 1000, from: BAT, to: tgt, arc: 70 }); P.reveal = T_HIT + 1000; P.dur = 2700; P.fielder = { from: nearest(tgt), to: tgt, t0: T_HIT + 120, t1: T_HIT + 980 }; }
      }
      P.celebrate = 'wicket'; return P;
    }
    const R = ev.runsBat || 0;
    if (/beaten|left alone|missed|leave/.test(sh) && R === 0) { deliver(KEEP, 6); P.reveal = T_HIT + 250; P.dur = 900; return P; }
    if (R === 0) { const d = along(BAT, a, 0.07 + r() * .06); deliver(BAT, 3); P.segs.push({ t0: T_HIT, t1: T_HIT + 330, from: BAT, to: d, arc: 3 }); P.reveal = T_HIT + 330; P.dur = 900; P.tag = P.tag || '•'; return P; }
    if (R >= 6) {
      deliver(BAT, 3); const b = along(BAT, a, 1.14); P.segs.push({ t0: T_HIT, t1: T_HIT + 1250, from: BAT, to: b, arc: 130 });
      P.reveal = T_HIT + 1050; P.dur = 2500; P.tag = '6'; P.celebrate = 'six'; return P;
    }
    if (R >= 4) {
      deliver(BAT, 3); const b = along(BAT, a, 1.0); P.segs.push({ t0: T_HIT, t1: T_HIT + 900, from: BAT, to: b, arc: 6 });
      P.reveal = T_HIT + 760; P.dur = 2000; P.tag = '4'; P.celebrate = 'four'; P.fielder = { from: nearest(b), to: b, t0: T_HIT + 100, t1: T_HIT + 900 }; return P;
    }
    const frac = R === 1 ? 0.3 : R === 2 ? 0.5 : 0.65, d = along(BAT, a, frac * (0.8 + r() * .3));
    deliver(BAT, 3); P.segs.push({ t0: T_HIT, t1: T_HIT + 500 + R * 120, from: BAT, to: d, arc: 4 });
    P.reveal = T_HIT + 520 + R * 100; P.dur = 1000 + R * 150; P.tag = (ev.extraType === 'noball' ? 'NB+' : '') + String(R); P.fielder = { from: nearest(d), to: d, t0: T_HIT + 80, t1: T_HIT + 480 + R * 120 }; P.runs = R;
    return P;
  }
  function nearest(p) { let bi = 0, bd = 1e9; FIELD.forEach(([x, y], i) => { const d = (x - p.x) ** 2 + (y - p.y) ** 2; if (d < bd) { bd = d; bi = i; } }); return bi; }

  function el(tag, attrs, parent) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; }

  function create({ meta } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'f2d';
    wrap.innerHTML = '<svg viewBox="0 0 400 290" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Cricket ground animation"></svg><div class="f2d-tag"></div><div class="f2d-names"><span class="bn"></span><span class="sn"></span></div>';
    const svg = wrap.querySelector('svg'), tagEl = wrap.querySelector('.f2d-tag');
    const defs = el('defs', {}, svg);
    const g = el('radialGradient', { id: 'f2dg', cx: '50%', cy: '45%', r: '65%' }, defs);
    el('stop', { offset: '0', 'stop-color': '#2f9a54' }, g); el('stop', { offset: '1', 'stop-color': '#17653a' }, g);
    el('rect', { x: 0, y: 0, width: 400, height: 290, fill: '#07140d' }, svg);
    const field = el('ellipse', { cx: C.x, cy: C.y + 2, rx: RX, ry: RY, fill: 'url(#f2dg)', stroke: '#e8f5ec', 'stroke-width': 3 }, svg);
    el('ellipse', { cx: C.x, cy: C.y + 2, rx: RX - 6, ry: RY - 6, fill: 'none', stroke: 'rgba(255,255,255,.12)', 'stroke-width': 1, 'stroke-dasharray': '3 5' }, svg);
    for (let i = 0; i < 6; i++) el('ellipse', { cx: C.x, cy: C.y + 2, rx: RX * (1 - i * .17), ry: RY * (1 - i * .17), fill: 'none', stroke: i % 2 ? 'rgba(255,255,255,.035)' : 'rgba(0,0,0,.06)', 'stroke-width': 14 }, svg);
    el('ellipse', { cx: C.x, cy: C.y + 2, rx: 92, ry: 68, fill: 'none', stroke: 'rgba(255,255,255,.28)', 'stroke-width': 1.2, 'stroke-dasharray': '5 4' }, svg);
    el('rect', { x: 192, y: 100, width: 16, height: 100, rx: 2, fill: '#c9a46a', opacity: .92 }, svg);
    [[104, 106], [196, 194]].forEach(([y0]) => { [-5, 0, 5].forEach(dx => el('rect', { x: 200 + dx - .8, y: y0 - 4, width: 1.6, height: 8, fill: '#fff' }, svg)); });
    const crease = y => el('line', { x1: 190, x2: 210, y1: y, y2: y, stroke: '#fff', 'stroke-width': 1 }, svg); crease(116); crease(186);
    const boundaryGlow = el('ellipse', { cx: C.x, cy: C.y + 2, rx: RX, ry: RY, fill: 'none', stroke: 'transparent', 'stroke-width': 7, class: 'f2d-glow' }, svg);
    // stumps + bails that fly off
    const bails = [-3, 3].map(dx => el('rect', { x: 200 + dx - 3, y: 192, width: 6, height: 1.6, fill: '#ffe08a' }, svg));
    const stumpEls = [-5, 0, 5].map(dx => el('rect', { x: 200 + dx - .9, y: 193, width: 1.8, height: 9, fill: '#f4e7c1' }, svg));
    // players
    const fielders = FIELD.map(([x, y]) => el('circle', { cx: x, cy: y, r: 5.2, fill: '#5fb4ff', stroke: '#06202f', 'stroke-width': 1.3 }, svg));
    const keeper = el('circle', { cx: KEEP.x, cy: KEEP.y, r: 5.2, fill: '#ff9ecf', stroke: '#3a0f22', 'stroke-width': 1.3 }, svg);
    const batter = el('circle', { cx: BAT.x + 7, cy: BAT.y, r: 6, fill: '#f6c744', stroke: '#3a2a00', 'stroke-width': 1.5 }, svg);
    const bat = el('line', { x1: BAT.x + 7, y1: BAT.y, x2: BAT.x + 14, y2: BAT.y - 8, stroke: '#e8d4a0', 'stroke-width': 3, 'stroke-linecap': 'round' }, svg);
    const nonStr = el('circle', { cx: 212, cy: 106, r: 5, fill: '#d9b53c', stroke: '#3a2a00', 'stroke-width': 1.2 }, svg);
    const bowler = el('circle', { cx: 200, cy: 72, r: 5.5, fill: '#ff7a59', stroke: '#3a1204', 'stroke-width': 1.3 }, svg);
    const umpire = el('circle', { cx: 218, cy: 98, r: 4.2, fill: '#f2f2f2', stroke: '#222', 'stroke-width': 1 }, svg);
    const trail = el('polyline', { fill: 'none', stroke: 'rgba(255,255,255,.55)', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, svg);
    const shadow = el('ellipse', { cx: -20, cy: -20, rx: 3.5, ry: 1.6, fill: 'rgba(0,0,0,.4)' }, svg);
    const ball = el('circle', { cx: -20, cy: -20, r: 3.4, fill: '#d6262c', stroke: '#fff', 'stroke-width': .8 }, svg);

    let raf = 0, cur = null, t0 = 0, spd = 1, tagT = 0, dead = false;
    const names = id => { for (const t of Object.values((meta && meta.teams) || {})) { const p = (t.players || []).find(x => x.id === id); if (p) return p.name; } return ''; };

    function placeStatic() {
      const set = (e, x, y) => { e.setAttribute('cx', x); e.setAttribute('cy', y); };
      FIELD.forEach(([x, y], i) => set(fielders[i], x, y));
      set(keeper, KEEP.x, KEEP.y); set(batter, BAT.x + 7, BAT.y); set(bowler, 200, 72);
      bat.setAttribute('x1', BAT.x + 7); bat.setAttribute('y1', BAT.y); bat.setAttribute('x2', BAT.x + 14); bat.setAttribute('y2', BAT.y - 8);
      stumpEls.forEach((s, i) => { s.removeAttribute('transform'); s.setAttribute('y', 193); s.setAttribute('opacity', 1); });
      bails.forEach((b, i) => { b.removeAttribute('transform'); b.setAttribute('y', 192); b.setAttribute('opacity', 1); });
      field.classList.remove('hit4', 'hit6');
      boundaryGlow.setAttribute('stroke', 'transparent');
    }
    placeStatic();

    function posAt(P, t) {
      let s = null;
      for (const q of P.segs) if (t >= q.t0 && t <= q.t1) s = q;
      if (!s) { const last = P.segs[P.segs.length - 1]; if (t > last.t1) return { x: last.to.x, y: last.to.y, h: 0, live: P.kind !== '6' }; return null; }
      const u = (t - s.t0) / Math.max(1, s.t1 - s.t0), e = s.arc > 30 ? u : ease(u);
      return { x: lerp(s.from.x, s.to.x, e), y: lerp(s.from.y, s.to.y, e), h: s.arc * 4 * u * (1 - u), live: true };
    }

    function frame(now) {
      if (dead || !cur) return;
      const el_ = (now - t0) * spd, P = cur;
      const b = posAt(P, Math.min(el_, P.segs[P.segs.length - 1].t1 + 1));
      if (b) {
        const y = b.y - b.h * .55;
        ball.setAttribute('cx', b.x); ball.setAttribute('cy', y); ball.setAttribute('r', 3.4 + b.h * .035);
        shadow.setAttribute('cx', b.x); shadow.setAttribute('cy', b.y + 1.5); shadow.setAttribute('rx', 3.5 * (1 - Math.min(.6, b.h / 260)));
        if (el_ < P.segs[P.segs.length - 1].t1) { pts.push(b.x.toFixed(1) + ',' + y.toFixed(1)); if (pts.length > 18) pts.shift(); trail.setAttribute('points', pts.join(' ')); }
      }
      // bowler run-up and delivery stride
      const ru = clamp(el_ / 380, 0, 1); bowler.setAttribute('cy', lerp(72, 112, ease(ru))); bowler.setAttribute('cx', 200 + (1 - ru) * -2);
      // bat swing
      if (el_ > 400 && el_ < 700 && !/beaten|left|missed/.test(P.shot || '')) { const k = ease((el_ - 400) / 220); const ang = (P.a || 0) * Math.PI / 180; bat.setAttribute('x2', BAT.x + 7 + Math.cos(k * 3.2 + 1) * 10); bat.setAttribute('y2', BAT.y - Math.sin(k * 3.2 + 1) * 8); void ang; }
      if (P.fielder && P.fielder.to) {
        const f = P.fielder, k = ease((el_ - f.t0) / Math.max(1, f.t1 - f.t0)), fe = fielders[f.from];
        fe.setAttribute('cx', lerp(FIELD[f.from][0], f.to.x, k)); fe.setAttribute('cy', lerp(FIELD[f.from][1], f.to.y, k));
      }
      if (P.stumps && el_ > P.segs[0].t1 * 0.99) {
        const k = clamp((el_ - P.hitT) / 500, 0, 1);
        stumpEls.forEach((s, i) => { s.setAttribute('transform', `rotate(${(i - 1) * 55 * k} ${200 + (i - 1) * 5} 202)`); });
        bails.forEach((bl, i) => { bl.setAttribute('transform', `translate(${(i ? 1 : -1) * 22 * k} ${-14 * Math.sin(k * 3) * 1.4}) rotate(${(i ? 1 : -1) * 240 * k} ${200 + (i ? 3 : -3)} 192)`); bl.setAttribute('opacity', 1 - k * .4); });
      }
      if (el_ < P.dur) raf = requestAnimationFrame(frame); else raf = 0;
    }
    let pts = [];

    function showTag(txt, cls) {
      if (!txt) return;
      tagEl.className = 'f2d-tag ' + (cls || ''); tagEl.textContent = txt; void tagEl.offsetWidth; tagEl.className = 'f2d-tag show ' + (cls || '');
      clearTimeout(tagT); tagT = setTimeout(() => { tagEl.className = 'f2d-tag'; }, 1300 / Math.max(1, spd));
    }
    function burst(emoji, n) {
      for (let i = 0; i < n; i++) {
        const s = document.createElement('span'); s.className = 'f2d-fx'; s.textContent = emoji[i % emoji.length];
        s.style.setProperty('--dx', (Math.random() * 2 - 1) * 120 + 'px'); s.style.setProperty('--dy', -40 - Math.random() * 110 + 'px'); s.style.left = 42 + Math.random() * 16 + '%'; s.style.top = 48 + Math.random() * 14 + '%';
        s.style.animationDelay = i * 40 + 'ms'; wrap.appendChild(s); setTimeout(() => s.remove(), 1700);
      }
    }
    function stop() { cancelAnimationFrame(raf); raf = 0; clearTimeout(tagT); clearTimeout(tagFxT); }
    let tagFxT = 0;

    return {
      el: wrap,
      play(ev, speed) {
        if (dead || ev.type !== 'ball') return false;
        stop(); placeStatic(); pts = []; trail.setAttribute('points', '');
        spd = speed || 1; cur = plan(ev); cur.shot = ev.shot || ''; cur.hitT = 460; t0 = performance.now();
        wrap.querySelector('.bn').textContent = names(ev.bowler); wrap.querySelector('.sn').textContent = names(ev.striker);
        const P = cur;
        tagFxT = setTimeout(() => {
          if (dead) return;
          const cls = P.kind === '6' ? 'six' : P.kind === '4' ? 'four' : P.kind === 'wicket' ? 'wicket' : P.kind === 'extra' ? 'extra' : '';
          showTag(P.tag === '•' ? '' : P.tag, cls);
          if (P.celebrate === 'six') { boundaryGlow.setAttribute('stroke', 'rgba(246,199,68,.9)'); burst(['🎆', '✨', '🔥', '🏏'], 8); }
          else if (P.celebrate === 'four') { boundaryGlow.setAttribute('stroke', 'rgba(25,212,111,.85)'); burst(['✨', '👏'], 5); }
          else if (P.celebrate === 'wicket') { burst(['🎉', '🙌', '💥'], 7); }
        }, P.reveal / spd);
        raf = requestAnimationFrame(frame);
        return true;
      },
      durationMs(ev) { return ev.type === 'ball' ? plan(ev).dur : 0; },
      revealMs(ev) { return ev.type === 'ball' ? plan(ev).reveal : 0; },
      settle() { stop(); cur = null; placeStatic(); ball.setAttribute('cx', -20); shadow.setAttribute('cx', -20); trail.setAttribute('points', ''); tagEl.className = 'f2d-tag'; wrap.querySelectorAll('.f2d-fx').forEach(n => n.remove()); },
      dispose() { dead = true; stop(); wrap.remove(); }
    };
  }
  return { create, supported, plan };
})();

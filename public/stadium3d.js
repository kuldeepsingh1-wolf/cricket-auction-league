/* 3D stadium for the match theatre (Three.js, no external assets - everything is procedural).
 *
 * The server's ball-by-ball event log is the single source of truth. This module only DRAWS each ball:
 * the result (runs, boundary, wicket kind) always comes from the event, the in-between motion (run-up, shot
 * direction, which fielder gets to the ball) is cosmetic and is derived deterministically from the event
 * index, so the same match always replays the same way. */
import * as THREE from '/vendor/three.module.min.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = t => t * t * (3 - 2 * t);
const DEG = Math.PI / 180;
const PITCH_END = 10.06;            // stumps at z = +-10.06 (20.12 m pitch)
const BAT_Z = 9.35;                 // where the striker stands (z grows towards the batter's end)
const KEEPER = new THREE.Vector3(0, 0, 13.2);

function rng(seed) { let a = (seed * 2654435761) >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hashStr = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

/* shot name -> direction in degrees from "straight down the ground" (+ = off side, - = leg side, +-180 = behind) */
const SHOT_DIR = [
  [/straight drive|lofted straight/, 0], [/cover drive|over cover/, 42], [/square drive/, 78], [/late cut/, 135], [/cut/, 98],
  [/ramp/, 172], [/reverse sweep/, 125], [/slog sweep|over midwicket|flick/, -52], [/swept over deep square|sweep/, -95], [/pull/, -72],
  [/nudged/, -32], [/worked/, -42], [/pushed/, 18], [/tapped/, 105], [/dabbed/, 118], [/driven/, 28], [/placed/, 62]
];
function shotAngle(name, r) {
  const hit = SHOT_DIR.find(([re]) => re.test(name || ''));
  const base = hit ? hit[1] : (r() * 240 - 120);
  return base + (r() - 0.5) * 22;
}

function gradientTexture(top, bottom) {
  const c = document.createElement('canvas'); c.width = 4; c.height = 256;
  const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, top); gr.addColorStop(1, bottom); g.fillStyle = gr; g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/* ------------------------------------------------------------------------------------------------ */
function makePerson(kit, { skin = 0xc68e6b, helmet = null, white = false } = {}) {
  const g = new THREE.Group();
  const body = new THREE.Group(); g.add(body);
  const mat = c => new THREE.MeshLambertMaterial({ color: c });
  const skinM = mat(skin), pants = mat(white ? 0xf2f2ee : 0x20252c);
  const add = (geo, m, x, y, z, parent = body) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };
  add(new THREE.BoxGeometry(0.46, 0.62, 0.26), kit, 0, 1.15, 0);
  add(new THREE.SphereGeometry(0.12, 12, 10), skinM, 0, 1.58, 0);
  const cap = add(new THREE.SphereGeometry(0.135, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), helmet || kit, 0, 1.6, 0);
  const limb = (x, y, len, w, m) => { const p = new THREE.Group(); p.position.set(x, y, 0); body.add(p); const o = new THREE.Mesh(new THREE.CylinderGeometry(w, w * 0.9, len, 8), m); o.position.y = -len / 2; o.castShadow = true; p.add(o); return p; };
  const legL = limb(-0.11, 0.85, 0.85, 0.075, pants), legR = limb(0.11, 0.85, 0.85, 0.075, pants);
  const armL = limb(-0.29, 1.42, 0.6, 0.055, kit), armR = limb(0.29, 1.42, 0.6, 0.055, kit);
  const hand = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), skinM); hand.position.y = -0.62; armL.add(hand); armR.add(hand.clone());
  return { g, body, legL, legR, armL, armR, cap, kit, pos: new THREE.Vector3(), vel: 0, phase: 0, yaw: 0 };
}

/* ------------------------------------------------------------------------------------------------ */
function create(opts) {
  const { meta, conditions = {}, homeId } = opts;
  const teamIds = Object.keys(meta.teams);
  const colorOf = id => new THREE.Color((meta.teams[id] || {}).primary || '#19d46f');
  const root = document.createElement('div');
  root.className = 'st3d';
  root.innerHTML = `<canvas></canvas>
    <div class="st3d-hud"><div class="st3d-score"></div><div class="st3d-tag"></div></div>
    <div class="st3d-bar">
      <button data-cam="auto" class="on">🎥 Auto</button><button data-cam="bat">🏏 Batter</button><button data-cam="top">🛰 Top</button><button data-cam="orbit">🖐 Orbit</button>
      <button data-tod="1">☀/🌙</button><button data-full="1" aria-label="Fullscreen">⛶</button></div>`;
  const canvas = root.querySelector('canvas');
  const hudScore = root.querySelector('.st3d-score'), hudTag = root.querySelector('.st3d-tag');

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const mobile = matchMedia('(pointer:coarse)').matches || innerWidth < 700;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, mobile ? 1.5 : 2));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 600);

  /* ------------------------------ environment ------------------------------ */
  const hemi = new THREE.HemisphereLight(0xbfd9ff, 0x3b5a2a, 0.9); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1.0); sun.position.set(26, 48, -18); sun.target.position.set(0, 0, 0);
  sun.castShadow = true; sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -32, right: 32, top: 32, bottom: -32, near: 1, far: 140 }); sun.shadow.bias = -0.0004;
  scene.add(sun, sun.target);

  const pitchKind = conditions.pitch || 'balanced';
  const grassTex = (() => {
    const S = 2048, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
    const px = m => (S / 2) + m * (S / 142);        // 142 m across the circle
    const n = 14, w = S / n;
    for (let i = 0; i < n; i++) { g.fillStyle = i % 2 ? '#2f8a3b' : '#37993f'; g.fillRect(i * w, 0, w + 1, S); }
    g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 5; g.setLineDash([22, 18]);
    g.beginPath(); g.arc(S / 2, S / 2, 27.4 * (S / 142), 0, Math.PI * 2); g.stroke();
    g.setLineDash([]); g.lineWidth = 9; g.strokeStyle = '#ffffff'; g.beginPath(); g.arc(S / 2, S / 2, 66 * (S / 142), 0, Math.PI * 2); g.stroke();
    void px;
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  })();
  const ground = new THREE.Mesh(new THREE.CircleGeometry(71, 96), new THREE.MeshLambertMaterial({ map: grassTex }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  const apron = new THREE.Mesh(new THREE.RingGeometry(70.8, 120, 96), new THREE.MeshLambertMaterial({ color: 0x23332a }));
  apron.rotation.x = -Math.PI / 2; apron.position.y = -0.02; scene.add(apron);

  const pitchColor = { green: '#8aa656', flat: '#d8c08c', turning: '#cdb283', slow: '#c9ae7c', balanced: '#d3b987' }[pitchKind] || '#d3b987';
  const pitchTex = (() => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 2048; const g = c.getContext('2d');
    g.fillStyle = pitchColor; g.fillRect(0, 0, 256, 2048);
    for (let i = 0; i < 700; i++) { g.fillStyle = `rgba(${90 + Math.random() * 60},${80 + Math.random() * 40},50,${Math.random() * 0.07})`; g.fillRect(Math.random() * 256, Math.random() * 2048, 3 + Math.random() * 40, 2 + Math.random() * 14); }
    const zpx = m => 1024 + m * (2048 / 22.6);
    g.strokeStyle = '#f4f4ef'; g.lineWidth = 5;
    [PITCH_END, -PITCH_END].forEach(z => { const s = Math.sign(z), pop = zpx(z - s * 1.22); g.beginPath(); g.moveTo(0, pop); g.lineTo(256, pop); g.stroke(); g.beginPath(); g.moveTo(0, zpx(z)); g.lineTo(256, zpx(z)); g.stroke(); });
    g.lineWidth = 3;
    [PITCH_END, -PITCH_END].forEach(z => { const s = Math.sign(z); [-1.32, 1.32].forEach(x => { const X = 128 + x * (256 / 3.05); g.beginPath(); g.moveTo(X, zpx(z)); g.lineTo(X, zpx(z - s * 1.22)); g.stroke(); }); });
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  })();
  const pitch = new THREE.Mesh(new THREE.PlaneGeometry(3.05, 22.6), new THREE.MeshLambertMaterial({ map: pitchTex }));
  pitch.rotation.x = -Math.PI / 2; pitch.position.y = 0.012; pitch.receiveShadow = true; scene.add(pitch);

  /* advertising boards */
  const adTex = (() => {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 64; const g = c.getContext('2d');
    const cols = ['#0b6b34', '#d4a017', '#1b2a6b', '#a31621'];
    ['CRICKET AUCTION LEAGUE', 'PLAY LIVE', 'IPL DATA · CRICSHEET', 'BID · BUILD · WIN'].forEach((t, i) => { g.fillStyle = cols[i]; g.fillRect(i * 256, 0, 256, 64); g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, i * 256 + 128, 34, 240); });
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.repeat.set(8, 1); return t;
  })();
  const ads = new THREE.Mesh(new THREE.CylinderGeometry(67.6, 67.6, 1.0, 128, 1, true), new THREE.MeshBasicMaterial({ map: adTex, side: THREE.BackSide }));
  ads.position.y = 0.5; scene.add(ads);

  /* stands + crowd */
  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(112, 73, 34, 96, 1, true), new THREE.MeshLambertMaterial({ color: 0x4a505a, side: THREE.DoubleSide }));
  bowl.position.y = 17; scene.add(bowl);
  const roof = new THREE.Mesh(new THREE.RingGeometry(112, 126, 96), new THREE.MeshLambertMaterial({ color: 0x2a2f36, side: THREE.DoubleSide }));
  roof.rotation.x = -Math.PI / 2; roof.position.y = 34; scene.add(roof);
  const seatCount = mobile ? 1600 : 3000;
  const crowd = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 0.95, 0.4), new THREE.MeshLambertMaterial({ color: 0xffffff }), seatCount);
  const seats = [], tmpO = new THREE.Object3D(), pal = [colorOf(teamIds[0]), colorOf(teamIds[1] || teamIds[0]), new THREE.Color(0xf2f2f2), new THREE.Color(0x8a93a3), new THREE.Color(0xf4c542), new THREE.Color(0x2f6fdd)];
  { const r = rng(7); for (let i = 0; i < seatCount; i++) {
    const a = r() * Math.PI * 2, tier = Math.floor(r() * 7), rad = 75 + tier * 4.8 + r() * 1.2, y = (rad - 73) * (34 / 39) + 0.7;
    seats.push({ x: Math.sin(a) * rad, z: Math.cos(a) * rad, y, a, ph: r() * 6.28 });
    crowd.setColorAt(i, pal[Math.floor(r() * pal.length)].clone().multiplyScalar(0.75 + r() * 0.4));
  } }
  scene.add(crowd);
  let crowdEnergy = 0;
  function updateCrowd(time) {
    for (let i = 0; i < seats.length; i++) {
      const s = seats[i];
      const hop = crowdEnergy > 0.02 ? Math.max(0, Math.sin(time * 9 + s.ph)) * 0.7 * crowdEnergy : 0;
      tmpO.position.set(s.x, s.y + hop, s.z); tmpO.rotation.set(0, s.a + Math.PI, 0); tmpO.updateMatrix(); crowd.setMatrixAt(i, tmpO.matrix);
    }
    crowd.instanceMatrix.needsUpdate = true;
  }
  updateCrowd(0);

  /* floodlight towers */
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xcfd6de });
  const spots = [];
  [45, 135, 225, 315].forEach(deg => {
    const a = deg * DEG, x = Math.sin(a) * 95, z = Math.cos(a) * 95;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 1.2, 52, 8), new THREE.MeshLambertMaterial({ color: 0x555b64 })); pole.position.set(x, 26, z); scene.add(pole);
    const head = new THREE.Mesh(new THREE.BoxGeometry(11, 6, 1.2), lampMat); head.position.set(x, 53, z); head.lookAt(0, 20, 0); scene.add(head);
    const sp = new THREE.SpotLight(0xfff4e0, 0, 220, 0.62, 0.6, 1.2); sp.position.set(x, 52, z); sp.target.position.set(0, 0, 0); scene.add(sp, sp.target); spots.push(sp);
  });

  /* stumps (both ends) */
  const stumpMat = new THREE.MeshLambertMaterial({ color: 0xe9dcae }), bailMat = new THREE.MeshLambertMaterial({ color: 0xd8c47a });
  function makeStumps(z) {
    const g = new THREE.Group(); g.position.z = z; scene.add(g);
    const parts = [];
    [-0.1143, 0, 0.1143].forEach(x => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.71, 8), stumpMat); m.position.set(x, 0.355, 0); m.castShadow = true; g.add(m); parts.push(m); });
    [-0.057, 0.057].forEach(x => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.11, 6), bailMat); m.rotation.z = Math.PI / 2; m.position.set(x, 0.725, 0); g.add(m); parts.push(m); });
    parts.forEach((p, i) => { p.userData.base = p.position.clone(); p.userData.baseRot = p.rotation.clone(); p.userData.v = new THREE.Vector3((i - 2) * 0.9 + 0.4, 2 + (i % 3) * 0.8, 1.5 + i * 0.5); p.userData.w = (i + 1) * 3.1; });
    return { g, parts, z };
  }
  const stumps = { bat: makeStumps(PITCH_END), bowl: makeStumps(-PITCH_END) };
  function stumpState(end, tau) {
    stumps[end].parts.forEach(p => {
      const u = p.userData;
      if (tau == null || tau < 0) { p.position.copy(u.base); p.rotation.copy(u.baseRot); return; }
      p.position.set(u.base.x + u.v.x * tau * 0.6, Math.max(0.02, u.base.y + u.v.y * tau - 4.9 * tau * tau), u.base.z + (end === 'bat' ? 1 : -1) * u.v.z * tau * 0.7);
      p.rotation.set(u.baseRot.x + u.w * tau * 0.5, u.baseRot.y, u.baseRot.z + u.w * tau * 0.3);
    });
  }

  /* ball */
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), new THREE.MeshLambertMaterial({ color: 0xb3161e, emissive: 0x330407 })); ball.castShadow = true; scene.add(ball);
  const trail = []; for (let i = 0; i < 14; i++) { const m = new THREE.Mesh(new THREE.SphereGeometry(0.07, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0 })); scene.add(m); trail.push(m); }
  const trailPts = [];

  /* people */
  const skins = [0xc68e6b, 0xa8714c, 0xe0ac86, 0x8a5a3c];
  const kitMats = { bat: new THREE.MeshLambertMaterial({ color: 0x19d46f }), field: new THREE.MeshLambertMaterial({ color: 0x19d46f }) };
  const helmetMat = new THREE.MeshLambertMaterial({ color: 0x222222 });
  const striker = makePerson(kitMats.bat, { helmet: helmetMat, white: true, skin: skins[0] });
  const nonStriker = makePerson(kitMats.bat, { helmet: helmetMat, white: true, skin: skins[1] });
  const bowler = makePerson(kitMats.field, { white: true, skin: skins[2] });
  const keeper = makePerson(kitMats.field, { white: true, skin: skins[3] });
  const fielders = Array.from({ length: 9 }, (_, i) => makePerson(kitMats.field, { white: true, skin: skins[i % 4] }));
  const umpire = makePerson(new THREE.MeshLambertMaterial({ color: 0x1b1b1b }), { white: false, skin: skins[1] });
  const everyone = [striker, nonStriker, bowler, keeper, umpire, ...fielders];
  everyone.forEach(p => scene.add(p.g));
  // bat on the striker's hands
  const batGrp = new THREE.Group(); batGrp.position.set(0.0, -0.58, 0.04); striker.armR.add(batGrp);
  { const blade = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.62, 0.035), new THREE.MeshLambertMaterial({ color: 0xe6c27a })); blade.position.y = -0.33; blade.castShadow = true; batGrp.add(blade);
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.3, 6), new THREE.MeshLambertMaterial({ color: 0x222 })); handle.position.y = 0.1; batGrp.add(handle); }
  { const blade2 = batGrp.children[0].clone(); void blade2; }

  /* field settings: [angle deg, inner radius, outer radius] measured from the striker */
  const SPOTS = [[-150, 30, 56], [135, 30, 56], [50, 28, 55], [-60, 28, 55], [20, 31, 58], [-20, 31, 58], [90, 24, 46], [-95, 24, 46], [160, 15, 15]];
  const OUTER_FIRST = [0, 1, 2, 3, 4, 5, 6, 7];            // who goes to the boundary first
  const fieldTarget = fielders.map(() => new THREE.Vector3());
  function setField(phase) {
    const out = phase === 'pp' ? 2 : phase === 'death' ? 5 : 4;
    fielders.forEach((f, i) => {
      const [a, ri, ro] = SPOTS[i], r = OUTER_FIRST.indexOf(i) >= 0 && OUTER_FIRST.indexOf(i) < out ? ro : ri;
      fieldTarget[i].set(Math.sin(a * DEG) * r, 0, PITCH_END - Math.cos(a * DEG) * r);
    });
  }
  setField('mid');
  fielders.forEach((f, i) => { f.pos.copy(fieldTarget[i]); });

  /* -------------------------------- state -------------------------------- */
  let curBat = null, anim = null, speed = 1, camMode = 'auto', night = conditions.weather === 'dew', pendingHud = null, curHud = '';
  const camPos = new THREE.Vector3(0, 8, -36), camLook = new THREE.Vector3(0, 1.3, 6), focus = new THREE.Vector3(0, 1, 0);
  let focusW = 0, orbit = { th: 0.6, ph: 0.75, r: 78 }, running = true, lastT = performance.now(), flashTag = 0;

  function applyTeams(batId) {
    if (curBat === batId) return;
    curBat = batId;
    const bowlId = teamIds.find(t => t !== batId) || batId;
    kitMats.bat.color.copy(colorOf(batId)); kitMats.field.color.copy(colorOf(bowlId));
    umpire.kit.color.set(0x1b1b1b);
  }
  function applyTime() {
    const day = !night;
    const w = conditions.weather;
    const top = day ? (w === 'overcast' ? '#9aa6b4' : '#5aa4e6') : '#04070f', bot = day ? (w === 'hot' ? '#f1dcae' : '#cfe4f6') : '#16233a';
    scene.background = gradientTexture(top, bot);
    scene.fog = new THREE.Fog(day ? (w === 'overcast' ? 0xb2bac4 : 0xcfe4f6) : 0x0a1220, w === 'dew' ? 90 : 160, w === 'overcast' ? 260 : 380);
    hemi.intensity = day ? 0.95 : 0.4; hemi.color.set(day ? 0xbfd9ff : 0x5a78b0);
    sun.intensity = day ? (w === 'overcast' ? 0.55 : 1.05) : 0.0; sun.color.set(w === 'hot' ? 0xfff0c8 : 0xffffff);
    spots.forEach(s => { s.intensity = day ? 0 : 5200; });
    lampMat.color.set(day ? 0xb9c0c9 : 0xfffbe8);
    renderer.toneMappingExposure = 1;
  }
  applyTime();

  /* ------------------------------- ball plans ------------------------------- */
  const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
  const dirOf = a => V3(Math.sin(a * DEG), 0, -Math.cos(a * DEG));
  const keyOf = ev => hashStr(String(ev.i) + ':' + ev.striker + ':' + ev.bowler);

  /** Build the timeline for one ball event. All times are in "normal speed" seconds. */
  function plan(ev) {
    const r = rng(keyOf(ev));
    const fast = (hashStr(ev.bowler) % 3) !== 0;
    const T_REL = fast ? 1.55 : 0.95, flight = fast ? 0.62 : 0.9, T_HIT = T_REL + flight;
    const P = { ev, T_REL, T_HIT, fast, segs: [], dur: 0, reveal: T_HIT + 0.6, swing: 'none', runs: 0, run0: 0, runDur: 1.0,
      break: null, signal: null, tag: null, catchBy: null, catchT: 0, chase: null, keeperTake: null, hold: null, cheer: 0, shotA: 0, cam: 'pan', throwBall: null, miss: false };
    const seg = (t0, t1, a, b, apex = 0) => P.segs.push({ t0, t1, a: a.clone(), b: b.clone(), apex });
    const wk = ev.wicket;
    const wide = ev.extraType === 'wide', nb = ev.extraType === 'noball', bye = ev.extraType === 'bye' || ev.extraType === 'legbye';
    // delivery
    const len = r();
    const zb = len < 0.18 ? 8.2 : len < 0.55 ? 5.2 : len < 0.85 ? 2.6 : -1.0;       // yorker / full / good / short
    let xb = (r() - 0.35) * 0.55; if (wide) xb = (r() < 0.5 ? -1 : 1) * (1.5 + r() * 0.6);
    const rel = V3(0.45, 2.15, -9.2), bounce = V3(xb, 0.05, zb);
    const yHit = clamp(0.35 + (zb < 3 ? 0.5 : 0) + r() * 0.35, 0.25, 1.15);
    const hit = V3(xb * 0.8, yHit, BAT_Z + 0.2);
    seg(T_REL, T_REL + flight * 0.58, rel, bounce, 0.2); seg(T_REL + flight * 0.58, T_HIT, bounce, hit, 0.12);
    P.pace = fast;
    const wicketKind = wk ? wk.kind : null;
    const R = ev.runsBat + (bye ? ev.extraRuns : 0);

    const nearest = (pt, exclude) => { let bi = 0, bd = 1e9; fielders.forEach((f, i) => { if (exclude && exclude.includes(i)) return; const d = f.pos.distanceTo(pt); if (d < bd) { bd = d; bi = i; } }); return bi; };
    const spotAt = (a, rad) => { const d = dirOf(a); return V3(d.x * rad, 0, PITCH_END - 0.7 + d.z * rad); };
    const ground = (t0, from, to, dur, hop = 0.45) => {                // decelerating ground ball with decaying bounces
      const fr = [0.0, 0.3, 0.55, 0.75, 0.9, 1.0], tt = fr.map(s => t0 + dur * (1 - Math.sqrt(1 - s * 0.999)));
      for (let i = 0; i < fr.length - 1; i++) seg(tt[i], tt[i + 1], from.clone().lerp(to, fr[i]).setY(0.1), from.clone().lerp(to, fr[i + 1]).setY(0.1), hop * (1 - i * 0.2) * (i === 0 ? 0.9 : 1));
      return tt[tt.length - 1];
    };

    if (wide) {
      P.swing = 'leave'; P.signal = 'wide'; P.tag = 'WIDE';
      const k = V3(hit.x * 0.9, 1.0, KEEPER.z - 0.4);
      seg(T_HIT, T_HIT + 0.35, hit, k, 0.08); P.keeperTake = { t: T_HIT + 0.35 }; P.hold = k.clone();
      P.reveal = T_HIT + 0.35; P.dur = T_HIT + 1.6;
      if (R > 0) { /* wide + runs: ignored visually */ }
      return P;
    }
    if (nb) { P.signal = 'noball'; P.tag = 'NO BALL'; }
    if (ev.freeHit) P.tag = (P.tag ? P.tag + ' · ' : '') + 'FREE HIT';

    /* ------- wickets ------- */
    if (wk && wicketKind === 'bowled') {
      P.swing = 'miss'; P.miss = true;
      seg(T_HIT - 0.06, T_HIT + 0.08, V3(hit.x, hit.y, BAT_Z - 0.4), V3(0, 0.38, PITCH_END), 0);
      P.break = { t: T_HIT + 0.08, end: 'bat' };
      seg(T_HIT + 0.08, T_HIT + 0.55, V3(0, 0.38, PITCH_END), V3(0.4, 0.15, PITCH_END + 3.5), 0.15);
      P.hold = V3(0.4, 0.11, PITCH_END + 3.5); P.reveal = T_HIT + 0.2; P.dur = T_HIT + 2.8; P.cheer = 0.6; P.signal = 'out'; P.signalT = T_HIT + 0.9;
      return P;
    }
    if (wk && wicketKind === 'lbw') {
      P.swing = 'miss'; P.miss = true;
      seg(T_HIT - 0.06, T_HIT + 0.05, V3(hit.x, hit.y, BAT_Z - 0.4), V3(hit.x, 0.4, BAT_Z + 0.2), 0);
      seg(T_HIT + 0.05, T_HIT + 0.35, V3(hit.x, 0.4, BAT_Z + 0.2), V3(-0.3, 0.15, BAT_Z - 2.2), 0.2);
      P.hold = V3(-0.3, 0.11, BAT_Z - 2.2); P.reveal = T_HIT + 1.1; P.signal = 'out'; P.signalT = T_HIT + 1.0; P.tag = 'APPEAL!'; P.dur = T_HIT + 3.0; P.cheer = 0.45;
      return P;
    }
    if (wk && wicketKind === 'stumped') {
      P.swing = 'miss'; P.miss = true; P.strikerOut = 0.9;
      seg(T_HIT, T_HIT + 0.3, hit, V3(0.1, 1.0, KEEPER.z - 0.3), 0.05);
      P.break = { t: T_HIT + 0.42, end: 'bat' }; P.hold = V3(0.1, 0.85, KEEPER.z - 0.3); P.keeperTake = { t: T_HIT + 0.3, whip: T_HIT + 0.42 };
      seg(T_HIT + 0.3, T_HIT + 0.45, V3(0.1, 1.0, KEEPER.z - 0.3), V3(0.0, 0.7, PITCH_END + 0.2), 0.0);
      P.reveal = T_HIT + 0.6; P.signal = 'out'; P.signalT = T_HIT + 1.2; P.dur = T_HIT + 3.0; P.cheer = 0.5;
      return P;
    }
    if (wk && wicketKind === 'caught') {
      P.swing = 'swing'; P.shotA = 0;
      if (wk.keeper === true || (wk.keeper === undefined && r() < 0.18)) {                  // edge to the keeper
        const catchPt = V3(-0.25, 1.1, KEEPER.z - 0.2);
        seg(T_HIT, T_HIT + 0.38, hit, catchPt, 0.35); P.catchBy = 'keeper'; P.catchT = T_HIT + 0.38; P.hold = catchPt; P.miss = true;
        P.reveal = T_HIT + 0.5; P.signal = 'out'; P.signalT = T_HIT + 1.0; P.dur = T_HIT + 2.8; P.cheer = 0.6;
        return P;
      }
      const a = shotAngle('lofted', r) * 0.9, wantR = 24 + r() * 26;
      const spot = spotAt(a, wantR), fi = nearest(spot);
      const fp = fieldTarget[fi].clone().setY(0);
      const caughtBowler = wk.fielder === ev.bowler;
      const tgt = caughtBowler ? V3(0.6, 1.4, -8.4) : fp.clone().setY(1.7);
      const dist = tgt.distanceTo(hit), tf = clamp(dist / 20, 1.0, 2.6);
      seg(T_HIT, T_HIT + tf, hit, tgt, clamp(dist * 0.32, 4, 22));
      P.catchBy = caughtBowler ? 'bowler' : fi; P.catchT = T_HIT + tf; P.hold = tgt; P.shotA = a;
      P.reveal = T_HIT + tf; P.signal = 'out'; P.signalT = T_HIT + tf + 0.5; P.dur = T_HIT + tf + 2.4; P.cheer = 0.6; P.cam = 'follow';
      return P;
    }
    if (wk && wicketKind === 'run out') {
      P.swing = 'swing'; const a = shotAngle('placed', r), spot = spotAt(a, 18 + r() * 8), fi = nearest(spot), fp = fieldTarget[fi].clone();
      const tHit = T_HIT, tBall = tHit + 1.1;
      seg(tHit, tBall, hit, fp.clone().setY(0.25), 0.3);
      const endBat = wk.out === ev.nonStriker;             // the non-striker runs to the batter's end
      const endZ = endBat ? PITCH_END : -PITCH_END;
      seg(tBall + 0.15, tBall + 0.85, fp.clone().setY(1.5), V3(0, 0.45, endZ), 3);
      P.break = { t: tBall + 0.85, end: endBat ? 'bat' : 'bowl' };
      P.runs = 1; P.run0 = tHit + 0.2; P.runDur = 1.5; P.runOut = { outIsStriker: wk.out === ev.striker };
      P.chase = { idx: fi, t0: tHit + 0.5, to: fp, throwT: tBall + 0.15 };
      P.hold = V3(0, 0.45, endZ); P.reveal = tBall + 1.0; P.signal = 'out'; P.signalT = tBall + 1.4; P.dur = tBall + 3.2; P.cheer = 0.5;
      return P;
    }

    /* ------- no wicket ------- */
    const a = shotAngle(ev.shot, r);
    if (bye) {
      P.swing = 'miss'; P.miss = true;
      const k = V3(0, 0.9, KEEPER.z), side = V3((r() - 0.5) * 3, 0.3, KEEPER.z + 8 + r() * 6);
      if (R >= 4) { const b = spotAt(a > 0 ? 150 : -150, 66); seg(T_HIT, T_HIT + 1.6, hit, b.setY(0.1), 0.7); P.hold = b; P.signal = 'four'; P.signalT = T_HIT + 1.7; P.cheer = 0.6; P.reveal = T_HIT + 1.0; P.dur = T_HIT + 3.4; P.cam = 'follow'; P.shotA = a > 0 ? 150 : -150; P.chase = { idx: nearest(b), t0: T_HIT + 0.3, to: b, throwT: 99 }; }
      else { seg(T_HIT, T_HIT + 0.8, hit, side, 0.2); P.hold = side; P.runs = R; P.run0 = T_HIT + 0.4; P.reveal = T_HIT + 0.9; P.dur = T_HIT + 0.6 + R * 1.0 + 1.0; }
      P.tag = (ev.extraType === 'bye' ? 'BYE' : 'LEG BYE'); void k;
      return P;
    }
    if (ev.runsBat === 6) {
      P.swing = 'swing'; P.shotA = a; const d = dirOf(a), end = V3(d.x * 74, 8, PITCH_END - 0.7 + d.z * 74);
      seg(T_HIT, T_HIT + 2.3, hit, end, 26); P.hold = end; P.signal = 'six'; P.signalT = T_HIT + 1.2; P.reveal = T_HIT + 1.1; P.cheer = 1; P.dur = T_HIT + 3.6; P.cam = 'follow'; P.runs = 0;
      return P;
    }
    if (ev.runsBat === 4) {
      P.swing = 'swing'; P.shotA = a; const d = dirOf(a), end = V3(d.x * 66.3, 0.15, PITCH_END - 0.7 + d.z * 66.3);
      const te = ground(T_HIT, hit, end, 2.1, 0.55); P.hold = end; P.signal = 'four'; P.signalT = T_HIT + 1.3; P.reveal = T_HIT + 0.9; P.cheer = 0.8; P.dur = te + 1.3; P.cam = 'follow';
      P.chase = { idx: nearest(spotAt(a, 40)), t0: T_HIT + 0.2, to: end, throwT: 99 };
      return P;
    }
    if (R >= 1) {
      P.swing = 'swing'; P.shotA = a; P.runs = R;
      const rad = 22 + r() * 14, spot = spotAt(a, rad), fi = nearest(spot), fp = fieldTarget[fi].clone();
      const te = ground(T_HIT, hit, fp, 1.1 + R * 0.12, 0.4);
      const thr = te + 0.25, to = V3(0.2, 1.0, R % 2 ? -PITCH_END + 0.8 : KEEPER.z - 0.6);
      seg(thr, thr + 0.7, fp.clone().setY(1.4), to, 2.2); P.hold = to;
      P.chase = { idx: fi, t0: T_HIT + 0.2, to: fp, throwT: thr }; P.run0 = T_HIT + 0.25; P.runDur = 0.95;
      P.reveal = T_HIT + 0.9; P.dur = Math.max(thr + 0.7, P.run0 + R * 0.95) + 1.2; P.cam = 'follow';
      return P;
    }
    // dot ball
    const shotName = ev.shot || '';
    if (/beaten|left alone|missed/.test(shotName)) {
      P.swing = /left/.test(shotName) ? 'leave' : 'miss'; P.miss = true;
      const k = V3(hit.x * 0.8, 1.0, KEEPER.z - 0.3); seg(T_HIT, T_HIT + 0.3, hit, k, 0.1); P.keeperTake = { t: T_HIT + 0.3 }; P.hold = k;
      P.reveal = T_HIT + 0.4; P.dur = T_HIT + 1.7; return P;
    }
    {
      P.swing = 'block'; const aa = (r() < 0.5 ? -1 : 1) * (8 + r() * 40), d = dirOf(aa), to = V3(d.x * 6, 0.1, PITCH_END - 0.7 + d.z * 6);
      ground(T_HIT, hit, to, 0.9, 0.3); P.hold = to; P.reveal = T_HIT + 0.6; P.dur = T_HIT + 1.9;
    }
    return P;
  }

  /* ---------------------------- per-frame animation ---------------------------- */
  function ballAt(P, t) {
    const s = P.segs; if (!s.length) return null;
    if (t < s[0].t0) return null;
    for (let i = 0; i < s.length; i++) { const g = s[i]; if (t <= g.t1) { const u = clamp((t - g.t0) / Math.max(1e-4, g.t1 - g.t0), 0, 1); return g.a.clone().lerp(g.b, u).add(V3(0, 4 * g.apex * u * (1 - u), 0)); } }
    return P.hold ? P.hold.clone() : s[s.length - 1].b.clone();
  }
  function place(p, x, z, dt, faceX, faceZ) {
    const dx = x - p.pos.x, dz = z - p.pos.z, d = Math.hypot(dx, dz);
    p.vel = dt > 0 ? d / dt : 0;
    p.pos.x = x; p.pos.z = z; p.g.position.set(x, 0, z);
    let yaw = p.yaw;
    if (faceX != null) yaw = Math.atan2(faceX, faceZ); else if (d > 0.01) yaw = Math.atan2(dx, dz);
    let dy = yaw - p.g.rotation.y; while (dy > Math.PI) dy -= Math.PI * 2; while (dy < -Math.PI) dy += Math.PI * 2;
    p.g.rotation.y += dy * Math.min(1, dt * 10); p.yaw = yaw;
    const sp = clamp(p.vel / 6, 0, 1.3); p.phase += p.vel * dt * 2.4;
    const sw = Math.sin(p.phase) * 0.9 * sp;
    p.legL.rotation.x = sw; p.legR.rotation.x = -sw; p.armL.rotation.x = -sw * 0.8; p.armR.rotation.x = sw * 0.8;
    p.body.position.y = Math.abs(Math.sin(p.phase)) * 0.05 * sp; p.body.rotation.x = sp * 0.12;
  }
  const arms = (p, l, rr, lz = 0, rz = 0) => { p.armL.rotation.set(l, 0, lz); p.armR.rotation.set(rr, 0, rz); };

  function rest(dt) {
    // idle positions between balls
    place(striker, 0.05, BAT_Z, dt, 0, -1); place(nonStriker, -1.6, -PITCH_END - 0.4, dt, 0, 1);
    place(bowler, 2.2, -PITCH_END - (anim ? 6 : 6), dt); place(keeper, 0, KEEPER.z, dt, 0, -1); place(umpire, 0.9, -PITCH_END - 2.6, dt, 0, 1);
    fielders.forEach((f, i) => { const tg = fieldTarget[i], dx = tg.x - f.pos.x, dz = tg.z - f.pos.z, d = Math.hypot(dx, dz), step = Math.min(d, 5 * dt); place(f, f.pos.x + (d ? dx / d * step : 0), f.pos.z + (d ? dz / d * step : 0), dt, d < 0.1 ? (PITCH_END - f.pos.z) * 0 + (0 - f.pos.x) : null, d < 0.1 ? (PITCH_END - 4 - f.pos.z) : null); });
  }

  function frame(t, dt, P) {
    // ---------------- people ----------------
    const rel = P.T_REL, hitT = P.T_HIT, ev = P.ev;
    // bowler run-up and follow-through
    const runLen = P.fast ? 16 : 5.5, startZ = -PITCH_END - 0.8 - runLen;
    if (t < rel) { const u = ease(clamp(t / rel, 0, 1)) * 0.4 + clamp(t / rel, 0, 1) * 0.6; place(bowler, lerp(2.4, 0.5, u), lerp(startZ, -PITCH_END - 0.55, u), dt, null); }
    else { const u = clamp((t - rel) / 0.9, 0, 1); place(bowler, lerp(0.5, 2.8, ease(u)), lerp(-PITCH_END - 0.55, -PITCH_END + 4.2, 1 - (1 - u) * (1 - u)), dt, null); }
    // bowling arm windmill
    const tw = clamp((t - (rel - 0.35)) / 0.5, 0, 1);
    if (t < rel + 0.5) { bowler.armR.rotation.x = -Math.PI * 2 * ease(tw) - 0.2; bowler.armL.rotation.x = -1.3 + tw * 1.2; if (t < rel - 0.35) { bowler.armR.rotation.x = -0.6; } }

    // batter(s)
    const sw = P.swing;
    const stance = { x: 0.05, z: BAT_Z };
    let sx = stance.x, sz = stance.z, nx = -1.6, nz = -PITCH_END - 0.4;
    let runPhaseDone = true;
    if (P.runs > 0) {
      const t0 = P.run0, per = P.runDur;
      const k = clamp((t - t0) / per, 0, P.runs), full = Math.floor(k), frac = k - full;
      const dir = full % 2 === 0 ? 1 : -1;                 // +1: striker runs towards bowler's end
      const zS = dir > 0 ? lerp(BAT_Z, -PITCH_END + 0.5, ease(frac)) : lerp(-PITCH_END + 0.5, BAT_Z, ease(frac));
      const zN = dir > 0 ? lerp(-PITCH_END - 0.4, BAT_Z, ease(frac)) : lerp(BAT_Z, -PITCH_END - 0.4, ease(frac));
      if (t >= t0) { sz = frac === 0 && full >= P.runs ? (P.runs % 2 ? -PITCH_END + 0.5 : BAT_Z) : zS; nz = frac === 0 && full >= P.runs ? (P.runs % 2 ? BAT_Z : -PITCH_END - 0.4) : zN; sx = 0.05; nx = -1.4; }
      runPhaseDone = t > t0 + P.runs * per;
      if (P.runOut && t >= t0) { // run-out: runners head to opposite ends once
        const f = clamp((t - t0) / per, 0, 1);
        sz = lerp(BAT_Z, -PITCH_END + 0.5, ease(f)); nz = lerp(-PITCH_END - 0.4, BAT_Z, ease(f));
      }
    }
    if (P.strikerOut && t > hitT) sz = BAT_Z - 1.3 * ease(clamp((t - hitT) / 0.3, 0, 1)) + 0.0;
    const running = P.runs > 0 && t >= P.run0 && !runPhaseDone;
    place(striker, sx, sz, dt, running ? null : 0, running ? null : -1);
    place(nonStriker, nx, nz, dt, running ? null : 0, running ? null : 1);
    // bat swing
    const bt = (t - (hitT - 0.28)) / 0.6;
    if (sw === 'swing' || sw === 'miss') {
      const back = -1.0, fwd = (ev.runsBat === 6 ? 2.4 : 1.7);
      const u = clamp(bt, 0, 1), ang = u < 0.38 ? lerp(back, back - 0.2, u / 0.38) : lerp(back - 0.2, fwd, ease((u - 0.38) / 0.62));
      striker.armR.rotation.set(ang - 0.5, 0, 0); striker.armL.rotation.set(ang - 0.5, 0, 0.3);
      striker.body.rotation.y = clamp(-(P.shotA || 0) * DEG * 0.45, -1.1, 1.1) * ease(clamp(bt * 1.5, 0, 1));
    } else if (sw === 'block') { const u = clamp((t - (hitT - 0.2)) / 0.3, 0, 1); striker.armR.rotation.set(-0.5 - 0.3 * u, 0, 0); striker.armL.rotation.set(-0.5 - 0.3 * u, 0, 0.3); }
    else if (sw === 'leave') { striker.armR.rotation.set(-2.1, 0, 0); striker.armL.rotation.set(-2.1, 0, 0.3); }
    else if (!running) { striker.armR.rotation.set(-0.5, 0, 0); striker.armL.rotation.set(-0.5, 0, 0.3); }
    if (!(sw === 'swing' || sw === 'miss')) striker.body.rotation.y = 0;
    if (running) { striker.armR.rotation.x = -0.6; striker.armL.rotation.x = 0.3; }

    // keeper
    let kx = 0, kz = KEEPER.z;
    if (P.hold && (P.keeperTake || P.catchBy === 'keeper') && t > hitT) { kx = clamp(P.hold.x * 0.7, -1.5, 1.5); }
    place(keeper, kx, kz, dt, 0, -1);
    if (P.keeperTake || P.catchBy === 'keeper') { const tk = (P.keeperTake ? P.keeperTake.t : P.catchT) - 0.25; const u = clamp((t - tk) / 0.25, 0, 1); keeper.body.position.y = -0.18 * Math.min(1, t / 0.4); keeper.legL.rotation.x = -0.9; keeper.legR.rotation.x = -0.9; arms(keeper, -1.5 - u * 0.4, -1.5 - u * 0.4); if (P.keeperTake && P.keeperTake.whip && t > P.keeperTake.whip - 0.1) arms(keeper, -2.4, -2.4); }
    else keeper.body.position.y = -0.12;

    // umpire & signals
    place(umpire, 0.9, -PITCH_END - 2.6, dt, 0, 1);
    const st = P.signalT != null ? P.signalT : hitT + 0.6, sg = P.signal;
    if (sg && t >= st) {
      const w = Math.sin((t - st) * 9);
      if (sg === 'out') arms(umpire, 0, -Math.PI + 0.1);
      else if (sg === 'wide') arms(umpire, 0, 0, -Math.PI / 2 + 0.1, Math.PI / 2 - 0.1);
      else if (sg === 'noball') arms(umpire, 0, 0, 0, 0), (umpire.armR.rotation.z = Math.PI / 2 - 0.1);
      else if (sg === 'six') arms(umpire, 0, 0, -Math.PI + 0.2, Math.PI - 0.2);
      else if (sg === 'four') { arms(umpire, 0, 0); umpire.armR.rotation.z = Math.PI / 2 - 0.2 + w * 0.4 * 0 ; umpire.armR.rotation.x = 0.0 + w * 0.6; }
    } else arms(umpire, 0.0, 0.0);

    // fielders
    fielders.forEach((f, i) => {
      const tg = fieldTarget[i];
      let x = f.pos.x, z = f.pos.z, fx = null, fz = null;
      const ch = P.chase && P.chase.idx === i && t >= P.chase.t0 ? P.chase : null;
      const catching = P.catchBy === i;
      if (catching) { const to = P.hold; const k = clamp((t - hitT) / Math.max(0.4, (P.catchT - hitT) * 0.8), 0, 1); x = lerp(tg.x, to.x, 0.0 + k * 0.05); z = lerp(tg.z, to.z, k * 0.05); }
      else if (ch) { const dx = ch.to.x - x, dz = ch.to.z - z, d = Math.hypot(dx, dz), step = Math.min(d, 8 * dt); x += d ? dx / d * step : 0; z += d ? dz / d * step : 0; }
      else { const dx = tg.x - x, dz = tg.z - z, d = Math.hypot(dx, dz), step = Math.min(d, 5 * dt); x += d ? dx / d * step : 0; z += d ? dz / d * step : 0;
        if (d < 0.1) { fx = -x; fz = (PITCH_END - 4) - z; } }
      place(f, x, z, dt, fx, fz);
      const standing = f.vel < 0.3;
      if (catching) { const tc = P.catchT; const u = clamp((t - (tc - 0.7)) / 0.5, 0, 1); if (t > tc - 0.7) { arms(f, -2.5 * u, -2.5 * u); f.body.rotation.x = 0; } }
      else if (ch && P.chase.throwT < 90 && t > ch.throwT - 0.3 && t < ch.throwT + 0.5) { const u = clamp((t - (ch.throwT - 0.3)) / 0.5, 0, 1); f.armR.rotation.x = -2.6 + u * 3.2; f.body.rotation.x = 0.1; }
      else if (ch && standing && t < (ch.throwT || 99)) { f.body.rotation.x = 0.55; arms(f, -0.6, -0.6); }
      else if (standing) { f.body.rotation.x = 0.18; arms(f, -0.15, -0.15); }
    });
    // bowler/catcher special: caught & bowled
    if (P.catchBy === 'bowler') { const u = clamp((t - (P.catchT - 0.5)) / 0.4, 0, 1); arms(bowler, -2.6 * u, -2.6 * u); }
    // stumps
    ['bat', 'bowl'].forEach(end => stumpState(end, P.break && P.break.end === end && t >= P.break.t ? t - P.break.t : null));

    // ball
    const bp = t < rel ? null : ballAt(P, t);
    if (bp && !(P.catchBy === 'bowler' && t > P.catchT)) { ball.visible = true; ball.position.copy(bp); }
    else if (t < rel) { ball.visible = true; ball.position.set(bowler.pos.x + 0.25, 1.45 + (t > rel - 0.4 ? 0.5 : 0), bowler.pos.z + 0.2); }
    else ball.visible = false;
    // keep it in a hand once caught
    if (P.catchBy !== null && P.catchBy !== undefined && t >= P.catchT) {
      ball.visible = true;
      if (typeof P.catchBy === 'number') ball.position.set(fielders[P.catchBy].pos.x, 1.7, fielders[P.catchBy].pos.z);
      else if (P.catchBy === 'bowler') ball.position.set(bowler.pos.x, 1.6, bowler.pos.z);
    }
    // trail for fast balls
    if (ball.visible) { trailPts.unshift(ball.position.clone()); if (trailPts.length > trail.length) trailPts.pop(); }
    trail.forEach((m, i) => { const q = trailPts[i + 1]; if (q && t > rel && t < P.T_HIT + 2.5) { m.position.copy(q); m.material.opacity = 0.5 * (1 - i / trail.length); } else m.material.opacity = 0; });
    // crowd + tag
    if (t > P.reveal && P.cheer && !P._cheered) { P._cheered = true; crowdEnergy = Math.max(crowdEnergy, P.cheer); }
    if (P.tag && !P._tagged) { P._tagged = true; hudTag.textContent = P.tag; hudTag.classList.add('show'); flashTag = 2.4; }
    if (pendingHud && t >= P.reveal) { curHud = pendingHud; hudScore.innerHTML = curHud; pendingHud = null; }
    return ball.visible ? ball.position : null;
  }

  /* -------------------------------- camera -------------------------------- */
  function updateCamera(dt, P, t, bp) {
    const desiredPos = new THREE.Vector3(), desiredLook = new THREE.Vector3(); let fov = 36;
    camera.up.set(0, 1, 0);
    if (camMode === 'top') { desiredPos.set(0, 118, 0.01); desiredLook.set(0, 0, 0); fov = 58; camera.up.set(0, 0, -1); }
    else if (camMode === 'orbit') {
      desiredPos.set(Math.sin(orbit.th) * Math.cos(orbit.ph) * orbit.r, Math.sin(orbit.ph) * orbit.r + 1, Math.cos(orbit.th) * Math.cos(orbit.ph) * orbit.r); desiredLook.set(0, 1, 0); fov = 45;
    } else {
      const bat = camMode === 'bat';
      desiredPos.set(bat ? 1.2 : 0.6, bat ? 3.6 : 8.2, bat ? 24 : -36); desiredLook.set(0, 1.0, bat ? -6 : 8);
      // follow the ball when it leaves the pitch area (boundaries, catches)
      let want = 0;
      if (P && bp && t > P.T_HIT + 0.05 && (Math.abs(bp.x) > 4 || bp.z > 16 || bp.z < -13 || bp.y > 5)) want = 1;
      focusW = lerp(focusW, want, clamp(dt * (want ? 2.2 : 1.4), 0, 1));
      if (bp) focus.lerp(bp, clamp(dt * 5, 0, 1));
      if (focusW > 0.01) {
        desiredLook.lerp(focus, focusW);
        const dist = Math.hypot(focus.x, focus.z - 6);
        if (!bat && P && P.cam === 'follow') {
          // shots towards the bowler's end are followed from the batter's end (and vice versa), so the ball never flies at the lens
          const front = Math.abs(P.shotA || 0) < 90, endZ = front ? 36 : -38;
          const fp = V3(clamp(focus.x * 0.25, -14, 14), 7 + Math.min(10, focus.y * 0.35 + dist * 0.08), endZ);
          if (!P._cut && focusW > 0.3) { P._cut = true; camPos.copy(fp); camLook.copy(focus); }
          desiredPos.copy(fp);
        }
        fov = lerp(36, clamp(36 + dist * 0.55, 36, 62), focusW);
      }
    }
    const k = clamp(dt * (camMode === 'auto' || camMode === 'bat' ? 3.2 : 6), 0, 1);
    camPos.lerp(desiredPos, k); camLook.lerp(desiredLook, k);
    camera.position.copy(camPos); camera.lookAt(camLook);
    if (Math.abs(camera.fov - fov) > 0.05) { camera.fov = lerp(camera.fov, fov, clamp(dt * 3, 0, 1)); camera.updateProjectionMatrix(); }
  }

  /* --------------------------------- loop --------------------------------- */
  const tmpBall = new THREE.Vector3();
  function tick(now) {
    if (!running) return;
    requestAnimationFrame(tick);
    if (!root.isConnected || root.offsetParent === null) { lastT = now; return; }
    const dt = clamp((now - lastT) / 1000, 0, 0.05); lastT = now;
    let bp = null, P = null, t = 0;
    if (anim) {
      anim.t += dt * speed; t = anim.t; P = anim.P;
      bp = frame(t, dt, P);
      if (t >= P.dur) { const last = anim; anim = null; idleHold = last; if (pendingHud) { curHud = pendingHud; hudScore.innerHTML = curHud; pendingHud = null; } }
    } else { rest(dt); idleBall(); }
    crowdEnergy = Math.max(0, crowdEnergy - dt * 0.35);
    if (crowdEnergy > 0.02 || !anim) updateCrowd(now / 1000);
    if (flashTag > 0) { flashTag -= dt; if (flashTag <= 0) hudTag.classList.remove('show'); }
    if (bp) tmpBall.copy(bp);
    updateCamera(dt, P, t, bp ? tmpBall : null);
    ball.scale.setScalar(clamp(camera.position.distanceTo(ball.position) / 22, 1, 4.5));
    renderer.render(scene, camera);
  }
  let idleHold = null;
  function idleBall() {
    if (idleHold && idleHold.P.hold && idleHold.P.dur) { ball.visible = true; ball.position.copy(idleHold.P.hold); if (idleHold.P.catchBy !== null && idleHold.P.catchBy !== undefined) { if (typeof idleHold.P.catchBy === 'number') ball.position.set(fielders[idleHold.P.catchBy].pos.x, 1.7, fielders[idleHold.P.catchBy].pos.z); } }
    else { ball.visible = true; ball.position.set(bowler.pos.x + 0.25, 1.4, bowler.pos.z + 0.2); }
    trail.forEach(m => { m.material.opacity = 0; });
    ['bat', 'bowl'].forEach(end => { if (!(idleHold && idleHold.P.break && idleHold.P.break.end === end)) stumpState(end, null); else stumpState(end, 3); });
  }

  /* ---------------------------------- API ---------------------------------- */
  function resize() {
    const w = root.clientWidth || 640, h = root.clientHeight || 360;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize); ro.observe(root);
  requestAnimationFrame(tick);

  function play(ev, spd) {
    if (ev.type !== 'ball') return false;
    speed = spd || 1; applyTeams(ev.battingTeam); setField(ev.phase);
    ['bat', 'bowl'].forEach(e => stumpState(e, null));
    idleHold = null; trailPts.length = 0; focusW = 0; camPos.set(0.6, 8.2, -36); camLook.set(0, 1, 8);
    // players start the ball from rest positions
    striker.pos.set(0.05, 0, BAT_Z); nonStriker.pos.set(-1.6, 0, -PITCH_END - 0.4);
    anim = { P: plan(ev), t: 0 }; hudTag.classList.remove('show');
    return true;
  }
  const durationMs = ev => ev.type === 'ball' ? Math.round(plan(ev).dur * 1000) + 350 : null;
  const revealMs = ev => ev.type === 'ball' ? Math.round(plan(ev).reveal * 1000) : 0;

  root.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.cam) { camMode = b.dataset.cam; root.querySelectorAll('[data-cam]').forEach(x => x.classList.toggle('on', x === b)); canvas.style.touchAction = camMode === 'orbit' ? 'none' : 'pan-y'; }
    else if (b.dataset.tod) { night = !night; applyTime(); }
    else if (b.dataset.full) { if (document.fullscreenElement) document.exitFullscreen(); else if (root.requestFullscreen) root.requestFullscreen(); }
  });
  let drag = null;
  canvas.addEventListener('pointerdown', e => { if (camMode !== 'orbit') return; drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', e => { if (!drag) return; orbit.th -= (e.clientX - drag.x) * 0.006; orbit.ph = clamp(orbit.ph + (e.clientY - drag.y) * 0.004, 0.08, 1.4); drag = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', () => { drag = null; });
  canvas.addEventListener('wheel', e => { if (camMode !== 'orbit') return; e.preventDefault(); orbit.r = clamp(orbit.r + e.deltaY * 0.05, 12, 140); }, { passive: false });
  canvas.style.touchAction = 'pan-y';

  rest(0.016);
  return {
    el: root, play, durationMs, revealMs,
    setSpeed(s) { speed = s || 1; },
    setHud(html) { if (anim) pendingHud = html; else { curHud = html; hudScore.innerHTML = html; pendingHud = null; } },
    settle() { anim = null; idleHold = null; pendingHud && (hudScore.innerHTML = pendingHud, pendingHud = null); ['bat', 'bowl'].forEach(e => stumpState(e, null)); },
    dispose() { running = false; ro.disconnect(); scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); }); } }); renderer.dispose(); root.remove(); }
  };
}

function supported() {
  try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl'))); } catch (e) { return false; }
}
window.Stadium3D = { create, supported };

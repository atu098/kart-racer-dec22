// Cindercone Kart Cup — an original top-down kart racer on a volcanic island.
// Eight karts, three laps, item crates, drifting, and one very smug volcano.
// Everything is drawn with canvas shapes and every sound is synthesized with
// WebAudio, so the game is a handful of static files with no network requests.

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot') || '';
const SEED = Number(params.get('seed') || 7) >>> 0;

// ---------------------------------------------------------------- utilities
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED * 2654435761 + 97);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
function angleWrap(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
const TAU = Math.PI * 2;

// ------------------------------------------------------------------- track
// Control points of the Cindercone circuit, wound clockwise around the
// volcano. A closed Catmull-Rom spline through them is the racing surface's
// centreline; everything else (kerbs, grid, laps, AI) hangs off that spline.
const CONTROL = [
  [300, 1500], [700, 1560], [1150, 1500], [1500, 1580], [1950, 1500],
  [2350, 1330], [2480, 980], [2280, 700], [2380, 380], [2050, 210],
  [1600, 300], [1280, 150], [880, 260], [560, 130], [300, 380],
  [430, 700], [240, 980], [210, 1260],
];
const ROAD_HALF = 96;          // half the asphalt width, world units
const SAMPLES = 900;           // spline samples around the whole lap

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [
    0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

const track = [];              // {x,y,tx,ty,nx,ny,s}
let TRACK_LEN = 0;
{
  const n = CONTROL.length;
  const per = Math.floor(SAMPLES / n);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const p0 = CONTROL[(i - 1 + n) % n], p1 = CONTROL[i];
    const p2 = CONTROL[(i + 1) % n], p3 = CONTROL[(i + 2) % n];
    for (let j = 0; j < per; j++) pts.push(catmull(p0, p1, p2, p3, j / per));
  }
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    const [px, py] = pts[(i - 1 + pts.length) % pts.length];
    const [qx, qy] = pts[(i + 1) % pts.length];
    s += Math.hypot(x - px, y - py);
    let tx = qx - px, ty = qy - py;
    const m = Math.hypot(tx, ty) || 1; tx /= m; ty /= m;
    track.push({ x, y, tx, ty, nx: -ty, ny: tx, s });
  }
  TRACK_LEN = s + Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
}
// The start/finish line sits on the long southern straight.
const START_S = track[Math.floor(track.length * 0.055)].s;

function sampleAt(s) {
  // Point + frame at arc length s (wraps around the lap).
  let d = ((s % TRACK_LEN) + TRACK_LEN) % TRACK_LEN;
  let lo = 0, hi = track.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid].s < d) lo = mid + 1; else hi = mid;
  }
  const b = track[lo];
  const a = track[(lo - 1 + track.length) % track.length];
  const segLen = ((b.s - a.s) + TRACK_LEN) % TRACK_LEN || 1;
  const t = clamp((((d - a.s) + TRACK_LEN) % TRACK_LEN) / segLen, 0, 1);
  return {
    x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t),
    tx: lerp(a.tx, b.tx, t), ty: lerp(a.ty, b.ty, t),
    nx: lerp(a.nx, b.nx, t), ny: lerp(a.ny, b.ny, t),
    idx: lo,
  };
}

// Nearest centreline sample near a hint index (karts move continuously, so a
// local window search is plenty and keeps eight karts cheap).
function locate(x, y, hint) {
  let best = hint, bestD = Infinity;
  for (let k = -46; k <= 46; k++) {
    const i = ((hint + k) % track.length + track.length) % track.length;
    const dx = x - track[i].x, dy = y - track[i].y;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = i; }
  }
  const p = track[best];
  return { idx: best, s: p.s, lat: (x - p.x) * p.nx + (y - p.y) * p.ny, dist: Math.sqrt(bestD) };
}

// ------------------------------------------------------------- decorations
// Seeded scenery: palms, basalt rocks, lava pools, beach umbrellas. Anything
// that would land on the asphalt is rejected against the centreline.
const decor = [];
{
  const kinds = ['palm', 'palm', 'rock', 'shrub', 'umbrella', 'lava'];
  for (let i = 0; i < 520 && decor.length < 240; i++) {
    const x = 60 + rng() * 2580, y = 40 + rng() * 1700;
    let clear = true;
    for (let j = 0; j < track.length; j += 6) {
      const dx = x - track[j].x, dy = y - track[j].y;
      if (dx * dx + dy * dy < 175 * 175) { clear = false; break; }
    }
    if (!clear) continue;
    decor.push({ kind: kinds[Math.floor(rng() * kinds.length)], x, y, r: 12 + rng() * 26, rot: rng() * TAU, hue: rng() });
  }
}
const VOLCANO = { x: 1330, y: 830, r: 300 };

// ------------------------------------------------------------------- items
const ITEMS = {
  comet:  { name: 'Comet Dash',   icon: '☄', color: '#ffb347', blurb: 'a burst of speed' },
  bubble: { name: 'Bubble Aegis', icon: '◎', color: '#7fd8ff', blurb: 'a shield that eats one mishap' },
  bramble:{ name: 'Bramble Peel', icon: '✿', color: '#c58cff', blurb: 'dropped behind you; spiny!' },
  gale:   { name: 'Gale Horn',    icon: '♪', color: '#9dff8f', blurb: 'a honk that shoves nearby rivals' },
};
const ITEM_KEYS = Object.keys(ITEMS);

// Item crates sit in rows across the road at fixed lap fractions.
const crates = [];
for (const frac of [0.035, 0.14, 0.30, 0.46, 0.62, 0.78, 0.92]) {
  for (const lat of [-52, 0, 52]) {
    const p = sampleAt(START_S + frac * TRACK_LEN);
    crates.push({ x: p.x + p.nx * lat, y: p.y + p.ny * lat, taken: 0, phase: rng() * TAU });
  }
}
const peels = [];              // dropped bramble peels {x,y,owner,age}

// ------------------------------------------------------------------- karts
const RACERS = [
  { name: 'You',      body: '#ffcf3f', trim: '#2b2b3a', helmet: '#ff5d47' },
  { name: 'Marnie',   body: '#ff5d8f', trim: '#ffffff', helmet: '#ffe9f3' },
  { name: 'Tobin',    body: '#4fc3f7', trim: '#123a5c', helmet: '#e3f6ff' },
  { name: 'Pesto',    body: '#7ed957', trim: '#1d4d1d', helmet: '#f4ffe0' },
  { name: 'Vesper',   body: '#9b7bff', trim: '#2a1a5e', helmet: '#efe8ff' },
  { name: 'Old Bex',  body: '#ff8a3d', trim: '#5c2a08', helmet: '#fff1e0' },
  { name: 'Sable',    body: '#3ddad7', trim: '#0b3d3c', helmet: '#e0fffd' },
  { name: 'Fig',      body: '#f2f2f2', trim: '#8a2be2', helmet: '#ffe9ff' },
];
const LAPS = 3;

function makeKart(i) {
  const row = Math.floor(i / 2), col = i % 2;
  const gridS = START_S - 70 - row * 62;
  const lat = col === 0 ? -42 : 42;
  const p = sampleAt(gridS);
  return {
    i, name: RACERS[i].name, colors: RACERS[i],
    x: p.x + p.nx * lat, y: p.y + p.ny * lat,
    angle: Math.atan2(p.ty, p.tx), vx: 0, vy: 0, speed: 0,
    hint: p.idx, s: gridS, lat, progress: gridS - START_S,
    lap: 1, finished: false, finishTime: 0, rank: i + 1,
    item: null, boost: 0, shield: 0, spin: 0, drift: 0, driftDir: 0,
    skill: i === 0 ? 1 : 0.90 + rng() * 0.085,
    laneBase: (rng() - 0.5) * 90, lanePhase: rng() * TAU,
    itemTimer: 2 + rng() * 4, wheelSpin: 0, steerVis: 0,
    bestLap: 0, lapStart: 0, offroad: false,
  };
}

let karts = [];
let player = null;
let state = 'title';           // title | countdown | racing | paused | finished
let countdownT = 0, raceTime = 0, goFlash = 0, message = '', messageT = 0;
let particles = [], skids = [], shake = 0, muted = false;
let camera = { x: 900, y: 1400, zoom: 0.8 };
let finalOrder = [];

function resetRace() {
  karts = RACERS.map((_, i) => makeKart(i));
  player = karts[0];
  peels.length = 0; particles = []; skids = [];
  for (const c of crates) c.taken = 0;
  raceTime = 0; goFlash = 0; message = ''; finalOrder = [];
  updateRanks();
  snapCamera();
}

// ------------------------------------------------------------------- audio
// All sound is synthesized: a two-oscillator engine, beeps, sparkles, thuds.
let AC = null, engineOsc = null, engineGain = null;
function ensureAudio() {
  if (AC || SHOT) return;
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    engineOsc = AC.createOscillator(); engineOsc.type = 'sawtooth';
    const filt = AC.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 620;
    engineGain = AC.createGain(); engineGain.gain.value = 0;
    engineOsc.connect(filt).connect(engineGain).connect(AC.destination);
    engineOsc.start();
  } catch (e) { AC = null; }
}
function tone(freq, dur, type = 'sine', vol = 0.16, slideTo = null, delay = 0) {
  if (!AC || muted) return;
  const t0 = AC.currentTime + delay;
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g).connect(AC.destination); o.start(t0); o.stop(t0 + dur + 0.02);
}
function noiseBurst(dur, vol = 0.2, freq = 900) {
  if (!AC || muted) return;
  const len = Math.floor(AC.sampleRate * dur);
  const buf = AC.createBuffer(1, len, AC.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = AC.createBufferSource(); src.buffer = buf;
  const f = AC.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq;
  const g = AC.createGain(); g.gain.value = vol;
  src.connect(f).connect(g).connect(AC.destination); src.start();
}
const sfx = {
  beep: (go) => tone(go ? 880 : 440, go ? 0.45 : 0.18, 'square', 0.12),
  pickup: () => { tone(740, 0.1, 'triangle', 0.16); tone(1108, 0.14, 'triangle', 0.16, null, 0.07); },
  boost: () => { noiseBurst(0.5, 0.22, 1400); tone(300, 0.5, 'sawtooth', 0.08, 900); },
  shield: () => tone(520, 0.35, 'sine', 0.15, 1040),
  peel: () => tone(900, 0.25, 'square', 0.07, 300),
  spin: () => tone(1200, 0.6, 'triangle', 0.14, 200),
  bump: () => { noiseBurst(0.12, 0.25, 300); tone(90, 0.15, 'sine', 0.2, 50); },
  horn: () => { tone(392, 0.3, 'square', 0.1); tone(523, 0.3, 'square', 0.1, null, 0.05); },
  lap: () => { tone(659, 0.12, 'triangle', 0.16); tone(988, 0.2, 'triangle', 0.16, null, 0.1); },
  fanfare: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.32, 'triangle', 0.17, null, i * 0.14)),
};

// ------------------------------------------------------------------- input
const keys = {};
let pointer = { down: false, x: 0, y: 0 };
const buttons = [];            // rebuilt every frame: {x,y,w,h,id,label}
addEventListener('keydown', (e) => {
  ensureAudio();
  const k = e.key.toLowerCase();
  keys[k] = true;
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  if (k === ' ' || k === 'e') useItem(player);
  if (k === 'm') muted = !muted;
  if (k === 'p' && (state === 'racing' || state === 'paused')) state = state === 'racing' ? 'paused' : 'racing';
  if (k === 'r' && state !== 'title') startCountdown();
  if (k === 'enter' && (state === 'title' || state === 'finished')) startCountdown();
});
addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });
canvas.addEventListener('pointerdown', (e) => {
  ensureAudio();
  const r = canvas.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  for (const b of buttons) {
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) { pressButton(b.id); return; }
  }
  pointer = { down: true, x, y };
});
canvas.addEventListener('pointermove', (e) => {
  const r = canvas.getBoundingClientRect();
  pointer.x = e.clientX - r.left; pointer.y = e.clientY - r.top;
});
addEventListener('pointerup', () => { pointer.down = false; });
function pressButton(id) {
  if (id === 'start' || id === 'restart') startCountdown();
  if (id === 'item') useItem(player);
  if (id === 'mute') muted = !muted;
  if (id === 'resume') state = 'racing';
}

function startCountdown() {
  resetRace();
  state = 'countdown';
  countdownT = 3.6;
  announce('On your marks…');
}
function announce(text) { message = text; messageT = 2.4; }

// ------------------------------------------------------------------- items
function useItem(k) {
  if (!k || !k.item || state !== 'racing' || k.spin > 0) return;
  const item = k.item; k.item = null;
  if (item === 'comet') { k.boost = Math.max(k.boost, 2.1); if (k === player) sfx.boost(); }
  if (item === 'bubble') { k.shield = 9; if (k === player) sfx.shield(); }
  if (item === 'bramble') {
    peels.push({ x: k.x - Math.cos(k.angle) * 34, y: k.y - Math.sin(k.angle) * 34, owner: k.i, age: 0 });
    if (k === player) sfx.peel();
  }
  if (item === 'gale') {
    if (k === player) sfx.horn();
    ring(k.x, k.y, '#9dff8f');
    for (const o of karts) {
      if (o === k) continue;
      const dx = o.x - k.x, dy = o.y - k.y, d = Math.hypot(dx, dy);
      if (d < 190 && d > 1) {
        if (o.shield > 0) { o.shield = 0; ring(o.x, o.y, '#7fd8ff'); continue; }
        o.vx += (dx / d) * 300; o.vy += (dy / d) * 300;
        o.speed *= 0.55;
        if (o === player) { shake = Math.max(shake, 7); announce('Shoved by a Gale Horn!'); }
      }
    }
  }
}
function ring(x, y, color) {
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * TAU;
    particles.push({ x, y, vx: Math.cos(a) * 260, vy: Math.sin(a) * 260, life: 0.45, max: 0.45, r: 4, color, grav: 0 });
  }
}
function sparkle(x, y, color, n = 14) {
  for (let i = 0; i < n; i++) {
    const a = rng() * TAU, sp = 40 + rng() * 170;
    particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40, life: 0.6, max: 0.6, r: 2.5 + rng() * 3, color, grav: 260 });
  }
}

// ------------------------------------------------------------------ update
function updateRanks() {
  const order = [...karts].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.progress - a.progress;
  });
  order.forEach((k, idx) => { k.rank = idx + 1; });
  return order;
}

function driveKart(k, ctrl, dt) {
  // Arcade kart physics: velocity split into forward / lateral grip.
  const fx = Math.cos(k.angle), fy = Math.sin(k.angle);
  let fwd = k.vx * fx + k.vy * fy;
  let lat = -k.vx * fy + k.vy * fx;
  const loc = locate(k.x, k.y, k.hint);
  k.hint = loc.idx; k.lat = loc.lat;
  k.offroad = Math.abs(loc.lat) > ROAD_HALF - 6;
  const dS = angleWrapS(loc.s - k.s);
  k.s = loc.s;
  if (state === 'racing') k.progress += dS;

  const boosting = k.boost > 0;
  let maxSpeed = (k === player ? 372 : 372 * k.skill);
  if (k.offroad) maxSpeed *= 0.52;
  if (boosting) maxSpeed *= 1.42;

  if (k.spin > 0) {
    k.spin -= dt;
    k.angle += dt * 9 * (k.i % 2 ? 1 : -1);
    fwd *= Math.pow(0.25, dt); lat *= Math.pow(0.25, dt);
  } else {
    if (ctrl.throttle) fwd += (boosting ? 460 : 300) * dt;
    if (ctrl.brake) fwd -= (fwd > 12 ? 430 : 190) * dt;
    // Steering authority grows with speed, then tapers so straights feel calm.
    const authority = clamp(Math.abs(fwd) / 130, 0, 1) * (1 - clamp(Math.abs(fwd) / 900, 0, 0.35));
    const driftHeld = ctrl.drift && Math.abs(fwd) > 170 && Math.abs(ctrl.steer) > 0.1;
    if (driftHeld) {
      if (k.drift === 0) k.driftDir = Math.sign(ctrl.steer);
      k.drift = Math.min(1.6, k.drift + dt);
    } else if (k.drift > 0) {
      if (k.drift > 0.55) { k.boost = Math.max(k.boost, 0.55 + k.drift * 0.45); if (k === player) sfx.boost(); }
      k.drift = 0;
    }
    const turnRate = (driftHeld ? 3.1 : 2.25) * authority;
    k.angle += ctrl.steer * turnRate * dt * (fwd < 0 ? -1 : 1);
    k.steerVis = lerp(k.steerVis, ctrl.steer, 1 - Math.pow(0.001, dt));
    // Lateral grip: drifting keeps some slide, normal driving kills it.
    lat *= Math.pow(driftHeld ? 0.55 : 0.0009, dt);
    if (driftHeld && rng() < 0.75) {
      skids.push({ x: k.x - fx * 14, y: k.y - fy * 14, a: k.angle, life: 4.5 });
      if (skids.length > 420) skids.shift();
    }
  }
  // Drag toward the surface's top speed; boosting punches through it.
  if (fwd > maxSpeed) fwd = Math.max(maxSpeed, fwd - 260 * dt);
  if (!ctrl.throttle && !boosting) fwd *= Math.pow(0.45, dt);
  fwd = clamp(fwd, -130, 560);
  k.speed = fwd;
  const nfx = Math.cos(k.angle), nfy = Math.sin(k.angle);
  k.vx = nfx * fwd - nfy * lat;
  k.vy = nfy * fwd + nfx * lat;
  k.x += k.vx * dt; k.y += k.vy * dt;
  k.wheelSpin += fwd * dt * 0.09;
  k.boost = Math.max(0, k.boost - dt);
  k.shield = Math.max(0, k.shield - dt);

  if (boosting && rng() < 0.9) {
    particles.push({
      x: k.x - nfx * 24, y: k.y - nfy * 24,
      vx: -nfx * 190 + (rng() - 0.5) * 60, vy: -nfy * 190 + (rng() - 0.5) * 60,
      life: 0.34, max: 0.34, r: 6 + rng() * 7, color: rng() < 0.5 ? '#ff9a3d' : '#ffd23d', grav: 0,
    });
  }
  if (k.offroad && Math.abs(fwd) > 90 && rng() < 0.6) {
    particles.push({
      x: k.x + (rng() - 0.5) * 24, y: k.y + (rng() - 0.5) * 24,
      vx: -k.vx * 0.25, vy: -k.vy * 0.25 - 30,
      life: 0.7, max: 0.7, r: 5 + rng() * 6, color: 'rgba(196,164,110,0.55)', grav: 60,
    });
  }
}
function angleWrapS(d) {
  if (d > TRACK_LEN / 2) return d - TRACK_LEN;
  if (d < -TRACK_LEN / 2) return d + TRACK_LEN;
  return d;
}

function aiControl(k, dt) {
  // Aim at a point up the centreline, offset into a personal lane that
  // wanders gently; brake for curvature seen ahead; mild rubber-banding so
  // the pack stays interesting without ever teleporting.
  const look = 110 + Math.abs(k.speed) * 0.42;
  const lane = clamp(k.laneBase + Math.sin(raceTime * 0.35 + k.lanePhase) * 34, -58, 58);
  const t = sampleAt(k.s + look);
  let tx = t.x + t.nx * lane, ty = t.y + t.ny * lane;
  // Swerve around bramble peels spotted close ahead.
  for (const p of peels) {
    const dx = p.x - k.x, dy = p.y - k.y;
    if (dx * dx + dy * dy < 130 * 130 && k.skill > 0.93) { tx += -dy * 0.7; ty += dx * 0.7; }
  }
  const want = Math.atan2(ty - k.y, tx - k.x);
  const diff = angleWrap(want - k.angle);
  const ahead = sampleAt(k.s + 260);
  const here = track[k.hint];
  const curve = Math.abs(angleWrap(Math.atan2(ahead.ty, ahead.tx) - Math.atan2(here.ty, here.tx)));
  let target = 372 * k.skill * (1 - clamp(curve * 0.34, 0, 0.42));
  const gap = player.progress - k.progress;
  target *= 1 + clamp(gap / 5200, -0.045, 0.06);
  if (k.offroad) target *= 0.8;
  k.itemTimer -= dt;
  if (k.item && k.itemTimer <= 0) { useItem(k); k.itemTimer = 3 + rng() * 5; }
  return {
    steer: clamp(diff * 2.4, -1, 1),
    throttle: k.speed < target,
    brake: k.speed > target + 46,
    drift: curve > 0.85 && k.speed > 240,
  };
}

function playerControl() {
  let steer = 0;
  if (keys['arrowleft'] || keys['a']) steer -= 1;
  if (keys['arrowright'] || keys['d']) steer += 1;
  let throttle = !!(keys['arrowup'] || keys['w']);
  const brake = !!(keys['arrowdown'] || keys['s']);
  if (pointer.down && steer === 0) {
    // Hold the mouse: the kart steers toward the cursor and keeps rolling.
    const sx = (player.x - camera.x) * camera.zoom + view.w / 2;
    const sy = (player.y - camera.y) * camera.zoom + view.h / 2;
    const want = Math.atan2(pointer.y - sy, pointer.x - sx);
    steer = clamp(angleWrap(want - player.angle) * 2.2, -1, 1);
    throttle = true;
  }
  return { steer, throttle, brake, drift: !!(keys['shift']) };
}

function collideKarts() {
  for (let i = 0; i < karts.length; i++) {
    for (let j = i + 1; j < karts.length; j++) {
      const a = karts[i], b = karts[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > 44 * 44 || d2 === 0) continue;
      const d = Math.sqrt(d2), push = (44 - d) / 2;
      const ux = dx / d, uy = dy / d;
      a.x -= ux * push; a.y -= uy * push;
      b.x += ux * push; b.y += uy * push;
      const rel = (b.vx - a.vx) * ux + (b.vy - a.vy) * uy;
      if (rel < -60) {
        a.vx += ux * rel * 0.42; a.vy += uy * rel * 0.42;
        b.vx -= ux * rel * 0.42; b.vy -= uy * rel * 0.42;
        if (a === player || b === player) { shake = Math.max(shake, 4); sfx.bump(); }
      }
    }
  }
}

function checkPickupsAndHazards(dt) {
  for (const c of crates) {
    if (c.taken > 0) { c.taken -= dt; continue; }
    for (const k of karts) {
      if (k.item || k.finished) continue;
      const dx = k.x - c.x, dy = k.y - c.y;
      if (dx * dx + dy * dy < 36 * 36) {
        k.item = ITEM_KEYS[Math.floor(rng() * ITEM_KEYS.length)];
        c.taken = 6;
        sparkle(c.x, c.y, ITEMS[k.item].color);
        if (k === player) { sfx.pickup(); announce(`${ITEMS[k.item].name} — ${ITEMS[k.item].blurb}. Space / click to use.`); }
        break;
      }
    }
  }
  for (let i = peels.length - 1; i >= 0; i--) {
    const p = peels[i];
    p.age += dt;
    if (p.age > 40) { peels.splice(i, 1); continue; }
    for (const k of karts) {
      if (k.i === p.owner && p.age < 1.2) continue;
      const dx = k.x - p.x, dy = k.y - p.y;
      if (dx * dx + dy * dy < 30 * 30) {
        peels.splice(i, 1);
        if (k.shield > 0) {
          k.shield = 0; ring(k.x, k.y, '#7fd8ff');
          if (k === player) announce('Bubble Aegis ate the bramble!');
        } else if (k.spin <= 0) {
          k.spin = 1.15; k.speed *= 0.3;
          sparkle(k.x, k.y, '#c58cff', 18);
          if (k === player) { sfx.spin(); shake = Math.max(shake, 6); announce('Bramble peel! You spin out!'); }
        }
        break;
      }
    }
  }
}

function checkLaps() {
  for (const k of karts) {
    const lapNow = clamp(Math.floor(k.progress / TRACK_LEN) + 1, 1, LAPS);
    if (lapNow > k.lap && !k.finished) {
      k.lap = lapNow;
      const lapTime = raceTime - k.lapStart;
      if (k.lapStart > 0 && (!k.bestLap || lapTime < k.bestLap)) k.bestLap = lapTime;
      k.lapStart = raceTime;
      if (k === player) {
        sfx.lap();
        announce(k.lap === LAPS ? 'Final lap!' : `Lap ${k.lap} of ${LAPS}`);
      }
    }
    if (!k.finished && k.progress >= LAPS * TRACK_LEN) {
      k.finished = true; k.finishTime = raceTime;
      if (k === player) finishRace();
    }
  }
}

function finishRace() {
  state = 'finished';
  finalOrder = updateRanks();
  sfx.fanfare();
  for (let i = 0; i < 90; i++) {
    particles.push({
      x: player.x + (rng() - 0.5) * 420, y: player.y - 160 - rng() * 160,
      vx: (rng() - 0.5) * 90, vy: 40 + rng() * 90,
      life: 2.4, max: 2.4, r: 3 + rng() * 4,
      color: ['#ff5d8f', '#ffcf3f', '#4fc3f7', '#7ed957', '#c58cff'][i % 5], grav: 130,
    });
  }
  const place = player.rank;
  announce(place === 1 ? 'You win the Cindercone Cup!' : `Finished ${ordinal(place)} of 8`);
  statusEl.textContent = `Race finished. You placed ${ordinal(place)} of 8.`;
}
const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][((n % 100) > 10 && (n % 100) < 14) ? 0 : Math.min(n % 10, 4)] || 'th');

let lastBeep = 99;
function update(dt) {
  messageT = Math.max(0, messageT - dt);
  goFlash = Math.max(0, goFlash - dt);
  shake = Math.max(0, shake - dt * 22);
  for (const p of particles) {
    p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += (p.grav || 0) * dt;
  }
  particles = particles.filter((p) => p.life > 0);
  for (const s of skids) s.life -= dt;
  skids = skids.filter((s) => s.life > 0);

  if (state === 'countdown') {
    countdownT -= dt;
    const n = Math.ceil(countdownT - 0.6);
    if (n !== lastBeep && n >= 1 && n <= 3) { lastBeep = n; sfx.beep(false); }
    if (countdownT <= 0.6) {
      state = 'racing'; raceTime = 0; goFlash = 1.1; lastBeep = 99;
      for (const k of karts) k.lapStart = 0;
      sfx.beep(true); announce('GO!');
    }
    updateCamera(dt);
    return;
  }
  if (state !== 'racing' && state !== 'finished') { updateCamera(dt); return; }

  if (state === 'racing') raceTime += dt;
  for (const k of karts) {
    const ctrl = k === player && state === 'racing'
      ? playerControl()
      : aiControl(k, dt);
    if (k.finished) { ctrl.throttle = k.speed < 190; ctrl.brake = false; }
    driveKart(k, ctrl, dt);
  }
  collideKarts();
  if (state === 'racing') { checkPickupsAndHazards(dt); checkLaps(); }
  updateRanks();
  updateCamera(dt);
  if (engineOsc && !muted) {
    const sp = clamp(Math.abs(player.speed) / 520, 0, 1);
    engineOsc.frequency.value = 55 + sp * 165 + (player.boost > 0 ? 40 : 0);
    engineGain.gain.value = state === 'racing' ? 0.028 + sp * 0.05 : 0.012;
  } else if (engineGain) engineGain.gain.value = 0;
}

// ------------------------------------------------------------------ camera
const view = { w: 1280, h: 720 };
function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  view.w = innerWidth; view.h = innerHeight;
  canvas.width = Math.floor(innerWidth * dpr);
  canvas.height = Math.floor(innerHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resize);
function snapCamera() {
  if (!player) return;
  camera.x = player.x; camera.y = player.y; camera.zoom = 0.82;
}
function updateCamera(dt) {
  if (!player) return;
  const lookX = player.x + Math.cos(player.angle) * clamp(player.speed, 0, 420) * 0.34;
  const lookY = player.y + Math.sin(player.angle) * clamp(player.speed, 0, 420) * 0.34;
  const t = 1 - Math.pow(0.0018, dt);
  camera.x = lerp(camera.x, lookX, t);
  camera.y = lerp(camera.y, lookY, t);
  const targetZoom = state === 'title' ? 0.5 : clamp(0.92 - Math.abs(player.speed) / 2600, 0.74, 0.92);
  camera.zoom = lerp(camera.zoom, targetZoom, 1 - Math.pow(0.01, dt));
}

// ------------------------------------------------------------------ render
function drawGround() {
  // Island: sea gradient, sand rim, grass interior, volcano cone.
  const g = ctx.createLinearGradient(0, 0, 0, 1900);
  g.addColorStop(0, '#2e7fb8'); g.addColorStop(1, '#1d5f8f');
  ctx.fillStyle = g;
  ctx.fillRect(-900, -700, 4500, 3300);
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  for (let i = 0; i < 40; i++) {
    const x = ((i * 613) % 2900) - 200, y = ((i * 389) % 2100) - 150;
    ctx.beginPath(); ctx.ellipse(x, y, 70, 9, 0.3, 0, TAU); ctx.fill();
  }
  islandShape(150, '#e8d29a');
  islandShape(95, '#79b657');
  islandShape(30, '#86c162');
  // Volcano: stacked cones with a lava cap and drifting smoke puffs.
  const v = VOLCANO;
  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  ctx.beginPath(); ctx.ellipse(v.x + 26, v.y + 34, v.r, v.r * 0.82, 0, 0, TAU); ctx.fill();
  for (let i = 5; i >= 0; i--) {
    const r = v.r * (0.35 + i * 0.13);
    ctx.fillStyle = ['#6e5546', '#7d6050', '#8c6c58', '#9a7862', '#a8846c', '#b59076'][i];
    ctx.beginPath(); ctx.ellipse(v.x, v.y - i * 7, r, r * 0.8, 0, 0, TAU); ctx.fill();
  }
  ctx.fillStyle = '#ff6a2a';
  ctx.beginPath(); ctx.ellipse(v.x, v.y - 42, 62, 42, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = '#ffc23d';
  ctx.beginPath(); ctx.ellipse(v.x, v.y - 44, 38, 25, 0, 0, TAU); ctx.fill();
  ctx.strokeStyle = 'rgba(255,106,42,0.75)'; ctx.lineWidth = 13; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(v.x + 40, v.y - 20);
  ctx.quadraticCurveTo(v.x + 150, v.y + 90, v.x + 205, v.y + 215); ctx.stroke();
  ctx.fillStyle = 'rgba(240,240,245,0.5)';
  for (let i = 0; i < 5; i++) {
    const t = (performance.now() / 2600 + i / 5) % 1;
    ctx.beginPath();
    ctx.ellipse(v.x + t * 120, v.y - 90 - t * 150, 22 + t * 46, 15 + t * 30, 0, 0, TAU);
    ctx.fill();
  }
}
function islandShape(inset, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  const cx = 1350, cy = 870, rx = 1420 - inset, ry = 980 - inset;
  for (let i = 0; i <= 60; i++) {
    const a = (i / 60) * TAU;
    const wob = 1 + Math.sin(a * 3 + 1.2) * 0.045 + Math.sin(a * 5) * 0.03;
    const x = cx + Math.cos(a) * rx * wob, y = cy + Math.sin(a) * ry * wob;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath(); ctx.fill();
}

function strokePath(width, style, dash = null) {
  ctx.strokeStyle = style; ctx.lineWidth = width;
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.setLineDash(dash || []);
  ctx.beginPath();
  track.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
  ctx.closePath(); ctx.stroke();
  ctx.setLineDash([]);
}
function drawTrack() {
  strokePath(ROAD_HALF * 2 + 34, 'rgba(0,0,0,0.20)');          // soft shadow
  // Kerbs: alternating segments hugging both edges.
  for (let i = 0; i < track.length; i += 7) {
    const a = track[i], b = track[(i + 7) % track.length];
    ctx.strokeStyle = (Math.floor(i / 7) % 2) ? '#e8e8ee' : '#d93b3b';
    ctx.lineWidth = 17; ctx.lineCap = 'butt';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(a.x + a.nx * side * (ROAD_HALF + 6), a.y + a.ny * side * (ROAD_HALF + 6));
      ctx.lineTo(b.x + b.nx * side * (ROAD_HALF + 6), b.y + b.ny * side * (ROAD_HALF + 6));
      ctx.stroke();
    }
  }
  const asphalt = ctx.createLinearGradient(0, 0, 2700, 1800);
  asphalt.addColorStop(0, '#4a4a58'); asphalt.addColorStop(0.5, '#55555f'); asphalt.addColorStop(1, '#464652');
  strokePath(ROAD_HALF * 2, asphalt);
  strokePath(5, 'rgba(255,255,255,0.5)', [46, 40]);             // centre dashes
  // Start/finish chequerboard.
  const p = sampleAt(START_S);
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(Math.atan2(p.ty, p.tx));
  const sq = 16;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < Math.floor((ROAD_HALF * 2) / sq); c++) {
      ctx.fillStyle = (r + c) % 2 ? '#17171f' : '#f5f5f8';
      ctx.fillRect(-sq * 1.5 + r * sq, -ROAD_HALF + c * sq, sq, sq);
    }
  }
  ctx.restore();
  // Start gantry: two posts and a banner naming the cup, set just past the
  // line so the chequerboard itself stays visible from the grid.
  const gp2 = sampleAt(START_S + 118);
  const g1 = { x: gp2.x + gp2.nx * (ROAD_HALF + 26), y: gp2.y + gp2.ny * (ROAD_HALF + 26) };
  const g2 = { x: gp2.x - gp2.nx * (ROAD_HALF + 26), y: gp2.y - gp2.ny * (ROAD_HALF + 26) };
  ctx.strokeStyle = '#2b2b3a'; ctx.lineWidth = 13; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(g1.x, g1.y); ctx.lineTo(g2.x, g2.y); ctx.stroke();
  ctx.save();
  ctx.translate(gp2.x, gp2.y);
  ctx.rotate(Math.atan2(gp2.ty, gp2.tx) + Math.PI / 2);
  ctx.fillStyle = '#ffcf3f';
  roundRect(-150, -27, 300, 54, 12); ctx.fill();
  ctx.fillStyle = '#2b2b3a';
  ctx.font = '800 27px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('CINDERCONE CUP', 0, 1);
  ctx.restore();
  // Grid slots painted behind the line.
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 4;
  for (let i = 0; i < 8; i++) {
    const row = Math.floor(i / 2), col = i % 2;
    const gp = sampleAt(START_S - 70 - row * 62);
    const lat = col === 0 ? -42 : 42;
    ctx.save();
    ctx.translate(gp.x + gp.nx * lat, gp.y + gp.ny * lat);
    ctx.rotate(Math.atan2(gp.ty, gp.tx));
    ctx.strokeRect(-26, -17, 52, 34);
    ctx.restore();
  }
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawDecor() {
  for (const d of decor) {
    ctx.save(); ctx.translate(d.x, d.y); ctx.rotate(d.rot);
    if (d.kind === 'palm') {
      ctx.fillStyle = 'rgba(0,0,0,0.15)';
      ctx.beginPath(); ctx.ellipse(6, 8, d.r, d.r * 0.6, 0, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#2e7d46'; ctx.lineWidth = 6; ctx.lineCap = 'round';
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * TAU + d.hue;
        ctx.beginPath(); ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(Math.cos(a) * d.r * 0.7, Math.sin(a) * d.r * 0.7,
          Math.cos(a) * d.r * 1.25, Math.sin(a) * d.r * 1.25 + 7);
        ctx.stroke();
      }
      ctx.fillStyle = '#8a6a45';
      ctx.beginPath(); ctx.arc(0, 0, 6, 0, TAU); ctx.fill();
    } else if (d.kind === 'rock') {
      ctx.fillStyle = '#6f6a66';
      ctx.beginPath();
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * TAU, rr = d.r * (0.7 + ((i * 37 + d.hue * 90) % 10) / 22);
        const x = Math.cos(a) * rr, y = Math.sin(a) * rr * 0.78;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath(); ctx.ellipse(-d.r * 0.25, -d.r * 0.25, d.r * 0.45, d.r * 0.25, -0.5, 0, TAU); ctx.fill();
    } else if (d.kind === 'shrub') {
      ctx.fillStyle = d.hue < 0.5 ? '#4e9a4e' : '#5cab57';
      for (let i = 0; i < 5; i++) {
        ctx.beginPath();
        ctx.arc(Math.cos(i * 2.4) * d.r * 0.4, Math.sin(i * 2.4) * d.r * 0.32, d.r * 0.52, 0, TAU);
        ctx.fill();
      }
    } else if (d.kind === 'umbrella') {
      const cols = ['#ff5d8f', '#4fc3f7', '#ffcf3f', '#7ed957'];
      for (let i = 0; i < 6; i++) {
        ctx.fillStyle = i % 2 ? '#ffffff' : cols[Math.floor(d.hue * 4) % 4];
        ctx.beginPath(); ctx.moveTo(0, 0);
        ctx.arc(0, 0, d.r, (i / 6) * TAU, ((i + 1) / 6) * TAU);
        ctx.closePath(); ctx.fill();
      }
    } else { // lava pool
      ctx.fillStyle = '#e85d1f';
      ctx.beginPath(); ctx.ellipse(0, 0, d.r * 1.3, d.r * 0.85, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = '#ffb03d';
      ctx.beginPath(); ctx.ellipse(0, 0, d.r * 0.85, d.r * 0.5, 0, 0, TAU); ctx.fill();
    }
    ctx.restore();
  }
}

function drawCratesAndPeels(now) {
  for (const c of crates) {
    if (c.taken > 0) continue;
    const bob = Math.sin(now / 380 + c.phase) * 4;
    ctx.save(); ctx.translate(c.x, c.y + bob);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath(); ctx.ellipse(0, 16 - bob, 17, 6, 0, 0, TAU); ctx.fill();
    const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, 34);
    glow.addColorStop(0, 'rgba(255,230,140,0.85)');
    glow.addColorStop(1, 'rgba(255,230,140,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(0, 0, 34, 0, TAU); ctx.fill();
    ctx.rotate(Math.sin(now / 620 + c.phase) * 0.16);
    ctx.fillStyle = '#ffb703';
    roundRect(-17, -17, 34, 34, 7); ctx.fill();
    ctx.strokeStyle = '#8a5a00'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#fff3d6';
    ctx.font = '900 24px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('?', 0, 1);
    ctx.restore();
  }
  for (const p of peels) {
    ctx.save(); ctx.translate(p.x, p.y);
    ctx.fillStyle = '#8e44ad';
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      ctx.beginPath();
      ctx.ellipse(Math.cos(a) * 10, Math.sin(a) * 10, 11, 5.5, a, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = '#d9b3ff';
    ctx.beginPath(); ctx.arc(0, 0, 7, 0, TAU); ctx.fill();
    ctx.fillStyle = '#5e2b7a';
    ctx.font = '900 11px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('!', 0, 0);
    ctx.restore();
  }
}

function drawKart(k) {
  ctx.save();
  ctx.translate(k.x, k.y);
  // Shadow + shield bubble under the bodywork.
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  ctx.beginPath(); ctx.ellipse(3, 7, 27, 17, k.angle, 0, TAU); ctx.fill();
  ctx.rotate(k.angle);
  const c = k.colors;
  // Wheels (front pair turns with steering).
  ctx.fillStyle = '#1c1c24';
  for (const [wx, wy, front] of [[15, -17, 1], [15, 17, 1], [-15, -18, 0], [-15, 18, 0]]) {
    ctx.save(); ctx.translate(wx, wy);
    if (front) ctx.rotate(k.steerVis * 0.45);
    roundRect(-8, -5, 16, 10, 4); ctx.fill();
    ctx.fillStyle = '#c9c9d4';
    ctx.beginPath(); ctx.arc(0, 0, 3.2, 0, TAU); ctx.fill();
    ctx.fillStyle = '#1c1c24';
    ctx.restore();
  }
  // Body: nose cone, side pods, seat, rear wing.
  ctx.fillStyle = c.body;
  ctx.beginPath();
  ctx.moveTo(27, 0); ctx.quadraticCurveTo(24, -13, 8, -14);
  ctx.lineTo(-16, -15); ctx.quadraticCurveTo(-25, -8, -25, 0);
  ctx.quadraticCurveTo(-25, 8, -16, 15);
  ctx.lineTo(8, 14); ctx.quadraticCurveTo(24, 13, 27, 0);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.28)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = c.trim;
  roundRect(-27, -19, 9, 38, 3); ctx.fill();                    // rear wing
  ctx.beginPath(); ctx.ellipse(13, 0, 10, 6.5, 0, 0, TAU); ctx.fill(); // nose stripe
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath(); ctx.arc(-4, 0, 8.5, 0, TAU); ctx.fill();    // number roundel
  ctx.fillStyle = '#2b2b3a';
  ctx.font = '900 11px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(k.i + 1), -4, 0.5);
  // Driver: suit shoulders + helmet with visor.
  ctx.fillStyle = c.trim;
  ctx.beginPath(); ctx.ellipse(-11, 0, 8, 10, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = c.helmet;
  ctx.beginPath(); ctx.arc(-10, 0, 8, 0, TAU); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.3)'; ctx.lineWidth = 1.6; ctx.stroke();
  ctx.fillStyle = '#22304a';
  ctx.beginPath(); ctx.ellipse(-5.5, 0, 4.4, 6.4, 0, 0, TAU); ctx.fill();
  ctx.restore();
  if (k.shield > 0) {
    ctx.save(); ctx.translate(k.x, k.y);
    const pulse = 1 + Math.sin(performance.now() / 160 + k.i) * 0.05;
    ctx.strokeStyle = 'rgba(127,216,255,0.9)'; ctx.lineWidth = 3.5;
    ctx.fillStyle = 'rgba(127,216,255,0.16)';
    ctx.beginPath(); ctx.arc(0, 0, 36 * pulse, 0, TAU); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  if (k.spin > 0) {
    ctx.save(); ctx.translate(k.x, k.y - 34);
    ctx.fillStyle = '#ffd23d'; ctx.font = '900 17px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('✦ ✦ ✦', 0, 0);
    ctx.restore();
  }
  // Name tag for rivals; the player gets a bouncing marker instead.
  ctx.save(); ctx.translate(k.x, k.y);
  ctx.font = '700 13px system-ui, sans-serif'; ctx.textAlign = 'center';
  if (k === player) {
    const bob = Math.sin(performance.now() / 240) * 4;
    ctx.fillStyle = '#ffcf3f';
    ctx.beginPath();
    ctx.moveTo(0, -44 + bob); ctx.lineTo(-9, -58 + bob); ctx.lineTo(9, -58 + bob);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = 1.5; ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(20,20,30,0.55)';
    const w = ctx.measureText(k.name).width + 12;
    roundRect(-w / 2, -52, w, 18, 9); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(k.name, 0, -38.5);
  }
  ctx.restore();
}

function drawWorld(now) {
  ctx.save();
  const shX = shake ? (rng() - 0.5) * shake : 0;
  const shY = shake ? (rng() - 0.5) * shake : 0;
  ctx.translate(view.w / 2 + shX, view.h / 2 + shY);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);
  drawGround();
  drawDecor();
  drawTrack();
  for (const s of skids) {
    ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(s.a);
    ctx.fillStyle = `rgba(18,18,24,${clamp(s.life / 4.5, 0, 1) * 0.5})`;
    ctx.fillRect(-9, -2.4, 18, 4.8);
    ctx.restore();
  }
  drawCratesAndPeels(now);
  const sorted = [...karts].sort((a, b) => a.y - b.y);
  for (const k of sorted) drawKart(k);
  for (const p of particles) {
    ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

// --------------------------------------------------------------------- HUD
function fmtTime(t) {
  if (!t) return '—';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}
function panel(x, y, w, h, alpha = 0.72) {
  ctx.fillStyle = `rgba(16,18,30,${alpha})`;
  roundRect(x, y, w, h, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1.5; ctx.stroke();
}
function drawHUD() {
  buttons.length = 0;
  const W = view.w, H = view.h;
  // Lap + position, top-left.
  panel(16, 16, 252, 86);
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.font = '900 34px system-ui, sans-serif';
  ctx.fillText(`LAP ${player.lap}/${LAPS}`, 32, 56);
  ctx.font = '800 21px system-ui, sans-serif';
  ctx.fillStyle = '#ffcf3f';
  ctx.fillText(`${ordinal(player.rank)} of 8`, 32, 86);
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = '600 16px system-ui, sans-serif';
  ctx.fillText(fmtTime(raceTime), 150, 86);
  // Standings, top-right.
  const order = updateRanks();
  panel(W - 216, 16, 200, 34 + order.length * 24);
  ctx.font = '800 15px system-ui, sans-serif'; ctx.fillStyle = '#ffffff';
  ctx.fillText('STANDINGS', W - 198, 40);
  order.forEach((k, idx) => {
    const y = 66 + idx * 24;
    ctx.fillStyle = k.colors.body;
    ctx.beginPath(); ctx.arc(W - 188, y - 5, 7, 0, TAU); ctx.fill();
    ctx.fillStyle = k === player ? '#ffcf3f' : 'rgba(255,255,255,0.92)';
    ctx.font = `${k === player ? '900' : '600'} 16px system-ui, sans-serif`;
    ctx.fillText(`${idx + 1}. ${k.name}`, W - 172, y);
    if (k.finished) { ctx.fillStyle = '#9dff8f'; ctx.fillText('✓', W - 44, y); }
  });
  // Item slot, bottom-left (also a clickable button).
  const ix = 16, iy = H - 118, iw = 196, ih = 102;
  panel(ix, iy, iw, ih, player.item ? 0.85 : 0.6);
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font = '700 13px system-ui, sans-serif';
  ctx.fillText('ITEM  (Space / click)', ix + 14, iy + 22);
  if (player.item) {
    const it = ITEMS[player.item];
    ctx.fillStyle = it.color;
    ctx.font = '900 40px system-ui, sans-serif';
    ctx.fillText(it.icon, ix + 14, iy + 68);
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 19px system-ui, sans-serif';
    ctx.fillText(it.name, ix + 58, iy + 62);
    buttons.push({ x: ix, y: iy, w: iw, h: ih, id: 'item' });
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '600 16px system-ui, sans-serif';
    ctx.fillText('drive through a ? crate', ix + 14, iy + 58);
  }
  if (player.shield > 0) {
    ctx.fillStyle = '#7fd8ff'; ctx.font = '700 14px system-ui, sans-serif';
    ctx.fillText(`shield ${player.shield.toFixed(0)}s`, ix + 14, iy + 90);
  }
  // Speedometer, bottom-right.
  panel(W - 196, H - 104, 180, 88);
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'right';
  ctx.font = '900 42px system-ui, sans-serif';
  ctx.fillText(String(Math.round(Math.abs(player.speed) * 0.36)), W - 66, H - 52);
  ctx.font = '700 15px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.fillText('km/h', W - 32, H - 52);
  ctx.textAlign = 'left';
  // Drift charge bar.
  if (player.drift > 0.05) {
    ctx.fillStyle = 'rgba(16,18,30,0.7)';
    roundRect(W / 2 - 90, H - 56, 180, 16, 8); ctx.fill();
    ctx.fillStyle = player.drift > 0.55 ? '#ff9a3d' : '#7fd8ff';
    roundRect(W / 2 - 86, H - 52, 172 * clamp(player.drift / 1.6, 0, 1), 8, 4); ctx.fill();
    ctx.fillStyle = '#ffffff'; ctx.font = '700 12px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(player.drift > 0.55 ? 'RELEASE FOR BOOST!' : 'DRIFTING…', W / 2, H - 64);
    ctx.textAlign = 'left';
  }
  drawMinimap();
  // Centre message + countdown lights.
  if (messageT > 0 && message) {
    ctx.font = '900 30px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(16,18,30,0.72)';
    const w = ctx.measureText(message).width + 44;
    roundRect(W / 2 - w / 2, 96, w, 52, 16); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(message, W / 2, 132);
    ctx.textAlign = 'left';
  }
  if (state === 'countdown') {
    const n = Math.ceil(countdownT - 0.6);
    panel(W / 2 - 128, 158, 256, 76, 0.82);
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = i < 4 - n ? '#ff4747' : 'rgba(255,255,255,0.22)';
      ctx.beginPath(); ctx.arc(W / 2 - 72 + i * 72, 196, 25, 0, TAU); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = 3; ctx.stroke();
    }
    ctx.fillStyle = '#ffffff'; ctx.font = '900 54px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(String(clamp(n, 1, 3)), W / 2, 306);
    ctx.textAlign = 'left';
  }
  if (goFlash > 0) {
    ctx.fillStyle = '#7ed957'; ctx.font = '900 92px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('GO!', W / 2, 300);
    ctx.textAlign = 'left';
  }
  // Mute button.
  panel(W - 64, H - 164, 48, 48, 0.6);
  ctx.fillStyle = '#ffffff'; ctx.font = '22px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText(muted ? '✕' : '♪', W - 40, H - 132);
  ctx.textAlign = 'left';
  buttons.push({ x: W - 64, y: H - 164, w: 48, h: 48, id: 'mute' });
}
function drawMinimap() {
  const W = view.w, H = view.h;
  const mw = 218, mh = 152, mx = W - mw - 16, my = H - mh - 196;
  panel(mx, my, mw, mh, 0.62);
  const sx = (x) => mx + 12 + (x / 2700) * (mw - 24);
  const sy = (y) => my + 12 + (y / 1800) * (mh - 24);
  ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 5; ctx.lineJoin = 'round';
  ctx.beginPath();
  track.forEach((p, i) => { if (i % 4) return; if (i === 0) ctx.moveTo(sx(p.x), sy(p.y)); else ctx.lineTo(sx(p.x), sy(p.y)); });
  ctx.closePath(); ctx.stroke();
  const sp = sampleAt(START_S);
  ctx.fillStyle = '#ffcf3f';
  ctx.fillRect(sx(sp.x) - 2, sy(sp.y) - 7, 4, 14);
  for (const k of karts) {
    ctx.fillStyle = k.colors.body;
    ctx.beginPath(); ctx.arc(sx(k.x), sy(k.y), k === player ? 6 : 4.5, 0, TAU); ctx.fill();
    if (k === player) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke(); }
  }
}

function bigButton(cx, y, label, id, primary = true) {
  const w = 320, h = 62, x = cx - w / 2;
  ctx.fillStyle = primary ? '#ffcf3f' : 'rgba(255,255,255,0.16)';
  roundRect(x, y, w, h, 16); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = primary ? '#2b2b3a' : '#ffffff';
  ctx.font = '900 25px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText(label, cx, y + 41);
  ctx.textAlign = 'left';
  buttons.push({ x, y, w, h, id });
}
function drawTitle() {
  buttons.length = 0;
  const W = view.w, H = view.h;
  ctx.fillStyle = 'rgba(10,14,26,0.45)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.font = '900 74px system-ui, sans-serif';
  ctx.fillStyle = '#ffcf3f';
  ctx.fillText('CINDERCONE', W / 2, H * 0.24);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('KART CUP', W / 2, H * 0.24 + 78);
  ctx.font = '600 21px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillText('Eight karts. Three laps around a volcano. First across the line takes the cup.', W / 2, H * 0.24 + 128);
  const lines = [
    'Drive:  W A S D  or  arrow keys        Hold mouse: steer toward cursor',
    'Drift:  hold Shift while turning, release for a boost',
    'Item:   Space / E / click the item box   ·   P pause   ·   M mute   ·   R restart',
    'Crates hold a Comet Dash, Bubble Aegis, Bramble Peel or Gale Horn.',
    'Grass and sand slow you down — the volcano does not care who wins.',
  ];
  ctx.font = '600 18px system-ui, sans-serif';
  lines.forEach((l, i) => ctx.fillText(l, W / 2, H * 0.52 + i * 30));
  ctx.textAlign = 'left';
  bigButton(W / 2, H * 0.52 + lines.length * 30 + 26, 'START RACE', 'start');
}
function drawResults() {
  const W = view.w, H = view.h;
  ctx.fillStyle = 'rgba(10,14,26,0.55)';
  ctx.fillRect(0, 0, W, H);
  const pw = 520, ph = 480, px = W / 2 - pw / 2, py = H / 2 - ph / 2;
  panel(px, py, pw, ph, 0.92);
  ctx.textAlign = 'center';
  ctx.font = '900 44px system-ui, sans-serif';
  ctx.fillStyle = player.rank === 1 ? '#ffcf3f' : '#ffffff';
  ctx.fillText(player.rank === 1 ? '🏆 YOU WIN!' : `FINISHED ${ordinal(player.rank).toUpperCase()}`, W / 2, py + 66);
  ctx.font = '600 18px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillText(`Your time ${fmtTime(player.finishTime)} · best lap ${fmtTime(player.bestLap)}`, W / 2, py + 98);
  ctx.textAlign = 'left';
  finalOrder.forEach((k, idx) => {
    const y = py + 146 + idx * 34;
    if (k === player) { ctx.fillStyle = 'rgba(255,207,63,0.18)'; roundRect(px + 22, y - 25, pw - 44, 32, 9); ctx.fill(); }
    ctx.fillStyle = k.colors.body;
    ctx.beginPath(); ctx.arc(px + 52, y - 7, 10, 0, TAU); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `${k === player ? '900' : '600'} 20px system-ui, sans-serif`;
    ctx.fillText(`${idx + 1}.  ${k.name}`, px + 76, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.fillText(k.finished ? fmtTime(k.finishTime) : `lap ${k.lap}`, px + pw - 40, y);
    ctx.textAlign = 'left';
  });
  bigButton(W / 2, py + ph - 84, 'RACE AGAIN', 'restart');
}
function drawPaused() {
  ctx.fillStyle = 'rgba(10,14,26,0.55)';
  ctx.fillRect(0, 0, view.w, view.h);
  ctx.fillStyle = '#ffffff'; ctx.font = '900 52px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('PAUSED', view.w / 2, view.h / 2 - 30);
  ctx.textAlign = 'left';
  bigButton(view.w / 2, view.h / 2 + 10, 'RESUME', 'resume');
  bigButton(view.w / 2, view.h / 2 + 92, 'RESTART RACE', 'restart', false);
}

// ------------------------------------------------------------- shot scenes
// Deterministic frozen scenes for screenshots (?shot=grid|race|corner|finish):
// the real game state, posed — same renderer, same HUD, no simulation drift.
function placeKart(k, s, lat, speed = 0) {
  const p = sampleAt(s);
  k.x = p.x + p.nx * lat; k.y = p.y + p.ny * lat;
  k.angle = Math.atan2(p.ty, p.tx);
  k.hint = p.idx; k.s = ((s % TRACK_LEN) + TRACK_LEN) % TRACK_LEN; k.lat = lat;
  k.progress = s - START_S;
  k.lap = clamp(Math.floor(k.progress / TRACK_LEN) + 1, 1, LAPS);
  k.speed = speed;
  k.vx = Math.cos(k.angle) * speed; k.vy = Math.sin(k.angle) * speed;
}
function setupShot(name) {
  resetRace();
  if (name === 'grid') {
    state = 'countdown'; countdownT = 2.2; message = ''; messageT = 0;
    const p = sampleAt(START_S + 60);
    camera.x = p.x - 60; camera.y = p.y - 30; camera.zoom = 0.66;
  } else if (name === 'race') {
    state = 'racing'; raceTime = 83.4;
    const base = START_S + TRACK_LEN * 1.115;     // lap 2, closing on an item row
    placeKart(player, base, -18, 338);
    player.item = 'comet'; player.boost = 1.4;
    const offs = [[150, 30], [96, -44], [52, 44], [-70, -30], [-128, 26], [-196, -48], [-262, 8]];
    offs.forEach(([ds, lat], i) => placeKart(karts[i + 1], base + ds, lat, 300));
    karts[2].shield = 5;
    const pp = sampleAt(base + 210);
    peels.push({ x: pp.x + pp.nx * 20, y: pp.y + pp.ny * 20, owner: 3, age: 3 });
    announce('Lap 2 of 3');
    camera.x = player.x + 90; camera.y = player.y - 40; camera.zoom = 0.8;
    for (let i = 0; i < 16; i++) {
      particles.push({
        x: player.x - Math.cos(player.angle) * (26 + i * 7),
        y: player.y - Math.sin(player.angle) * (26 + i * 7) + (rng() - 0.5) * 14,
        vx: 0, vy: 0, life: 0.3, max: 0.34, r: 5 + rng() * 6,
        color: i % 2 ? '#ff9a3d' : '#ffd23d', grav: 0,
      });
    }
  } else if (name === 'corner') {
    state = 'racing'; raceTime = 141.2;
    const base = START_S + TRACK_LEN * 2.52;      // final lap, eastern hairpins
    placeKart(player, base, 26, 296);
    player.item = 'bubble'; player.drift = 0.9; player.steerVis = 0.8;
    const offs = [[120, -34], [64, 40], [-58, -20], [-120, 34], [-190, -44], [-258, 14], [-330, -8]];
    offs.forEach(([ds, lat], i) => placeKart(karts[i + 1], base + ds, lat, 280));
    for (let i = 0; i < 22; i++) {
      const sp = sampleAt(base - i * 13);
      skids.push({ x: sp.x + sp.nx * 26, y: sp.y + sp.ny * 26, a: Math.atan2(sp.ty, sp.tx), life: 4.5 - i * 0.12 });
    }
    announce('Final lap!');
    camera.x = player.x; camera.y = player.y; camera.zoom = 0.78;
  } else if (name === 'finish') {
    state = 'finished'; raceTime = 196.8;
    const base = START_S + TRACK_LEN * 3 + 130;
    placeKart(player, base, -10, 240);
    player.finished = true; player.finishTime = 196.8; player.bestLap = 63.9;
    const offs = [[-210, 34], [-330, -28], [-470, 20], [-620, -40], [-790, 30], [-980, -16], [-1180, 42]];
    offs.forEach(([ds, lat], i) => {
      placeKart(karts[i + 1], base + ds, lat, 260);
      if (i < 2) { karts[i + 1].finished = true; karts[i + 1].finishTime = 198.4 + i * 2.7; }
    });
    finalOrder = updateRanks();
    camera.x = player.x; camera.y = player.y; camera.zoom = 0.8;
    for (let i = 0; i < 70; i++) {
      particles.push({
        x: player.x + (rng() - 0.5) * 560, y: player.y - 200 + rng() * 320,
        vx: 0, vy: 30, life: 2, max: 2.4, r: 3 + rng() * 4,
        color: ['#ff5d8f', '#ffcf3f', '#4fc3f7', '#7ed957', '#c58cff'][i % 5], grav: 0,
      });
    }
  } else {
    state = 'title';
    const p = sampleAt(START_S + 200);
    camera.x = p.x; camera.y = p.y - 120; camera.zoom = 0.62;
  }
  updateRanks();
}

// -------------------------------------------------------------------- loop
resize();
if (SHOT) {
  setupShot(SHOT);
} else {
  resetRace();
  state = 'title';
  const p = sampleAt(START_S + 200);
  camera.x = p.x; camera.y = p.y - 120; camera.zoom = 0.62;
}
statusEl.textContent = 'Cindercone Kart Cup. Press Enter or click Start Race.';

let lastT = performance.now();
function frame(now) {
  const dt = clamp((now - lastT) / 1000, 0, 0.05);
  lastT = now;
  if (!SHOT) update(dt);
  drawWorld(now);
  if (state === 'title') drawTitle();
  else {
    drawHUD();
    if (state === 'finished') drawResults();
    if (state === 'paused') drawPaused();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Small read-only hook so automated checks can watch a race unfold.
window.__kartCup = {
  get state() { return state; },
  get raceTime() { return raceTime; },
  get trackLength() { return TRACK_LEN; },
  standings: () => updateRanks().map((k) => ({
    name: k.name, lap: k.lap, rank: k.rank,
    progress: Math.round(k.progress), finished: k.finished,
  })),
};

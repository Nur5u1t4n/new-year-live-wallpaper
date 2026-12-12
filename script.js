/*
 * Пять минут до Нового года — живые новогодние обои для Lively Wallpaper.
 *
 * Вся сцена рисуется процедурно на Canvas 2D: ночной город, снег,
 * ёлка с гирляндой, спящий кот, фейерверки и обратный отсчёт до полуночи.
 * Внешних картинок нет, поэтому папку обоев можно переносить как есть.
 *
 * В Lively настройки приходят через LivelyProperties.json и функцию
 * window.livelyPropertyListener(name, val).
 */
(() => {
'use strict';

/* ---------------- Утилиты ---------------- */

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;

// Детерминированный генератор случайных чисел: сцена не «прыгает» при resize.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pluralDays(n) {
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return 'дней';
  if (mod10 === 1) return 'день';
  if (mod10 >= 2 && mod10 <= 4) return 'дня';
  return 'дней';
}

const toBool = (v) => v === true || v === 'true' || v === 1 || v === '1';
const toNum = (v, fallback) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};

/* ---------------- Настройки ---------------- */

const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const settings = {
  snowIntensity: 60,      // 0..100
  garlandBrightness: 85,  // 0..100
  showCat: true,
  showCountdown: true,
  autoFireworks: true,
  parallaxEnabled: !reducedMotion,
};

// Параметры для браузерного предпросмотра, напр. ?snow=20&cat=0
const urlParams = new URLSearchParams(location.search);
if (urlParams.has('snow')) settings.snowIntensity = clamp(toNum(urlParams.get('snow'), 60), 0, 100);
if (urlParams.has('garland')) settings.garlandBrightness = clamp(toNum(urlParams.get('garland'), 85), 0, 100);
if (urlParams.has('cat')) settings.showCat = toBool(urlParams.get('cat'));
if (urlParams.has('countdown')) settings.showCountdown = toBool(urlParams.get('countdown'));
if (urlParams.has('auto')) settings.autoFireworks = toBool(urlParams.get('auto'));
if (urlParams.has('parallax')) settings.parallaxEnabled = toBool(urlParams.get('parallax'));

/* ---------------- DOM ---------------- */

const canvas = document.getElementById('scene');
const ctx = canvas.getContext('2d');
const countdownEl = document.getElementById('countdown');
const countdownLabelEl = countdownEl ? countdownEl.querySelector('.countdown-label') : null;
const countdownValueEl = document.getElementById('countdownValue');
const hintEl = document.getElementById('hint');
const panelEl = document.getElementById('panel');
const panelToggleEl = document.getElementById('panelToggle');
const ui = {
  snow: document.getElementById('rngSnow'),
  garland: document.getElementById('rngGarland'),
  parallax: document.getElementById('chkParallax'),
  cat: document.getElementById('chkCat'),
  countdown: document.getElementById('chkCountdown'),
  autoFw: document.getElementById('chkAutoFw'),
};

/* ---------------- Состояние ---------------- */

let W = 0;
let H = 0;
// Нижняя полоса экрана, занятая панелью задач Windows (в CSS-пикселях).
// Реальное значение определяется в updateTaskbarInset(); 58 — запас на случай
// скрытой (auto-hide) панели задач, когда availHeight равен полной высоте.
let taskbarInset = 58;
let skyGradient = null;
let vignetteGradient = null;

const mouse = { x: -9999, y: -9999, inside: false };
let mouseWind = 0;                       // px/s, затухающий ветер от движения мыши
const parTarget = { x: 0, y: 0 };        // -1..1
const parCur = { x: 0, y: 0 };           // сглаженный параллакс

let scenery = null;         // звёзды, дома, украшения (нормализованные координаты)
let snowflakes = [];
let smokePuffs = [];
let rockets = [];
let fireParticles = [];
let fireRings = [];
let meteors = [];

let garlandFlashUntil = 0;  // вспышка гирлянды после клика по ёлке
let catStartleAt = -100000; // когда кота разбудили кликом
let nextAutoFireworkAt = performance.now() + 14000;
let nextMeteorAt = performance.now() + 9000;
let barrageUntil = 0;       // залп фейерверков в полночь
let barrageNextAt = 0;
let activeSnowCount = 0;    // сколько снежинок активно в текущем кадре

/* ---------------- Геометрия ёлки ---------------- */

// Ярусы ёлки: верхняя граница, нижняя граница и радиус в долях maxR (доли высоты дерева).
const TIERS = [
  { topF: 0.00, botF: 0.37, radF: 0.42 },
  { topF: 0.20, botF: 0.57, radF: 0.62 },
  { topF: 0.40, botF: 0.77, radF: 0.82 },
  { topF: 0.60, botF: 0.97, radF: 1.02 },
];

// Видимый радиус дерева на высоте yFrac (0 — макушка, 1 — низ), в долях maxR.
function treeRadiusAt(yFrac) {
  let r = 0;
  for (const tier of TIERS) {
    if (yFrac >= tier.topF && yFrac <= tier.botF) {
      const f = (yFrac - tier.topF) / (tier.botF - tier.topF);
      const rad = tier.radF * (0.12 + 0.88 * Math.pow(f, 0.9));
      if (rad > r) r = rad;
    }
  }
  if (r === 0) r = yFrac < 0.5 ? 0.12 : 1.0;
  return r;
}

/* ---------------- Генерация сцены ---------------- */

function generateScenery() {
  const rand = mulberry32(20261212);

  // Звёзды
  const stars = [];
  for (let i = 0; i < 170; i++) {
    stars.push({
      x: rand(), y: Math.pow(rand(), 1.4) * 0.62,
      r: 0.6 + rand() * 1.5, phase: rand() * TAU, speed: 0.4 + rand() * 1.6,
    });
  }

  // Дома: два плана. Координаты в долях экрана, окно = ячейка сетки.
  function genBuildings(seed, count, wMin, wMax, hMin, hMax, litProb) {
    const r = mulberry32(seed);
    const list = [];
    let x = -0.03;
    for (let i = 0; i < count && x < 1.05; i++) {
      const w = wMin + r() * (wMax - wMin);
      const h = hMin + r() * (hMax - hMin);
      const cols = Math.max(2, Math.round(w * 46));
      const rows = Math.max(3, Math.round(h * 52));
      const windows = [];
      for (let c = 0; c < cols; c++) {
        windows.push([]);
        for (let row = 0; row < rows; row++) {
          const lit = r() < litProb;
          windows[c].push(lit ? (r() < 0.82 ? 1 : 2) : 0); // 1 — тёплое окно, 2 — холодное
        }
      }
      list.push({ x, w, h, cols, rows, windows, chimney: r() < 0.4, phase: r() * TAU, tone: r() });
      x += w + 0.004 + r() * 0.02;
    }
    return list;
  }

  const farBuildings = genBuildings(11, 26, 0.045, 0.09, 0.10, 0.25, 0.40);
  const nearBuildings = genBuildings(23, 16, 0.07, 0.13, 0.14, 0.30, 0.30);

  // Блёстки на снегу
  const sparkles = [];
  for (let i = 0; i < 110; i++) {
    sparkles.push({ x: rand(), y: 0.84 + Math.pow(rand(), 1.6) * 0.16, phase: rand() * TAU, speed: 0.8 + rand() * 2 });
  }

  // Гирлянда через верх экрана: две провисшие дуги (квадратичные кривые Безье).
  function swag(x0, y0, cx, cy, x1, y1, n) {
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const u = 1 - t;
      pts.push({
        x: u * u * x0 + 2 * u * t * cx + t * t * x1,
        y: u * u * y0 + 2 * u * t * cy + t * t * y1,
      });
    }
    return pts;
  }
  const swagA = swag(-0.03, 0.008, 0.24, 0.12, 0.5, 0.014, 26);
  const swagB = swag(0.5, 0.014, 0.76, 0.12, 1.03, 0.008, 26);
  const topGarland = [];
  [swagA, swagB].forEach((curve, ci) => {
    curve.forEach((p, i) => {
      if (i % 2 === 0) topGarland.push({ x: p.x, y: p.y, phase: i * 0.7 + ci * 2, colorIdx: (i + ci * 3) % 5 });
    });
  });

  // Ёлочные игрушки (позиции в долях дерева)
  const ornaments = [];
  const ornRand = mulberry32(31);
  for (let i = 0; i < 40; i++) {
    const yFrac = 0.10 + ornRand() * 0.80;
    const half = treeRadiusAt(yFrac) * 0.82;
    ornaments.push({
      yFrac,
      xFrac: (ornRand() * 2 - 1) * half,
      rFrac: 0.009 + ornRand() * 0.006,
      colorIdx: Math.floor(ornRand() * 6),
      phase: ornRand() * TAU,
    });
  }

  scenery = { stars, farBuildings, nearBuildings, sparkles, swagA, swagB, topGarland, ornaments };
}

const BULB_COLORS = ['#ffd166', '#ff5964', '#6bf178', '#4cc9f0', '#f72585'];
const ORNAMENT_COLORS = ['#e63946', '#ffd166', '#4cc9f0', '#f72585', '#80ed99', '#ff9f1c'];

/* ---------------- Раскладка элементов ---------------- */

function fgOffset() {
  return { x: -parCur.x * 18, y: -parCur.y * 6 };
}

function computeLayout(off) {
  const horizonY = H * 0.815;
  // Линия над панелью задач: подарки, кот и ёлка стоят на снегу выше неё
  const bottomLine = H - taskbarInset;

  const treeH = Math.min(H * 0.68, W * 1.3);
  const treeBaseY = bottomLine - 2 + off.y;
  const tree = {
    cx: W * 0.845 + off.x,
    baseY: treeBaseY,
    topY: treeBaseY - treeH,
    h: treeH,
    maxR: Math.max(34, Math.min(W * 0.22, treeH * 0.30)),
  };

  // Кот на переднем плане, но не размером с дом: масштаб от меньшего края экрана
  const catS = clamp(Math.min(W, H) / 1500, 0.38, 0.68);
  const cat = {
    cx: W * (W > H ? 0.685 : 0.30) + off.x,
    // С учётом высоты пледа, чтобы кот целиком был над панелью задач
    baseY: bottomLine - 20 * catS + off.y,
    s: catS,
  };

  const cabinW = clamp(W * 0.165, 130, 300);
  const cabinH = cabinW * 0.66;
  const cabinBodyH = cabinH * 0.55;
  const cabinBaseY = Math.min(H * 0.905, bottomLine - 6);
  const cabin = {
    x: W * 0.05 + off.x,
    baseY: cabinBaseY + off.y,
    w: cabinW,
    h: cabinH,
    bodyH: cabinBodyH,
    roofH: cabinH * 0.45,
    chimneyX: W * 0.05 + off.x + cabinW * 0.68,
    chimneyY: cabinBaseY + off.y - cabinBodyH - cabinH * 0.45 * 0.62,
  };

  const lamp = { x: W * 0.415 + off.x, baseY: bottomLine - 12 + off.y, topY: H * 0.70 + off.y };

  return { horizonY, tree, cat, cabin, lamp };
}

/* ---------------- Resize ---------------- */

// Панель задач снизу уменьшает рабочую область: availHeight меньше полной
// высоты экрана ровно на высоту панели. Поднимаем над ней таймер, подарки,
// кота и остальные элементы у нижнего края. Заодно выставляем CSS-переменную
// --bottom-safe для DOM-элементов (табло, кнопки, подсказки).
function updateTaskbarInset() {
  let inset = 58;
  const scr = window.screen;
  if (scr && Number.isFinite(scr.height) && Number.isFinite(scr.availHeight)) {
    const workBottom = (scr.availTop || 0) + scr.availHeight;
    const screenBottom = (scr.top || 0) + scr.height;
    const diff = screenBottom - workBottom;
    if (diff > 0 && diff < 400) inset = diff;
  }
  taskbarInset = clamp(inset, 44, 180);
  const rootStyle = document.documentElement && document.documentElement.style;
  if (rootStyle && typeof rootStyle.setProperty === 'function') {
    rootStyle.setProperty('--bottom-safe', (taskbarInset + 12) + 'px');
  }
}

function resize() {
  const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
  W = window.innerWidth;
  H = window.innerHeight;
  updateTaskbarInset();
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  skyGradient = ctx.createLinearGradient(0, 0, 0, H);
  skyGradient.addColorStop(0, '#040814');
  skyGradient.addColorStop(0.45, '#0b1834');
  skyGradient.addColorStop(0.75, '#1d2f56');
  skyGradient.addColorStop(1, '#2c3a5e');

  vignetteGradient = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.42, W / 2, H / 2, Math.max(W, H) * 0.78);
  vignetteGradient.addColorStop(0, 'rgba(2,6,18,0)');
  vignetteGradient.addColorStop(1, 'rgba(2,6,18,0.42)');
}

window.addEventListener('resize', resize);

/* ---------------- Снег ---------------- */

function initSnow() {
  const rand = mulberry32(97);
  snowflakes = [];
  for (let i = 0; i < 240; i++) {
    snowflakes.push({
      x: rand() * Math.max(W, 1),
      y: rand() * Math.max(H, 1),
      depth: 0.25 + rand() * 0.75,
      r: 0.8 + rand() * 2.4,
      phase: rand() * TAU,
      sway: 6 + rand() * 18,
      front: rand() < 0.55,
    });
  }
}

function updateSnow(dt, tSec) {
  const activity = (settings.snowIntensity / 100) * (reducedMotion ? 0.45 : 1);
  const activeCount = Math.floor(snowflakes.length * activity);
  const baseWind = Math.sin(tSec * 0.11) * 14 + mouseWind;

  for (let i = 0; i < snowflakes.length; i++) {
    const f = snowflakes[i];
    if (i >= activeCount) continue;
    let vx = baseWind * f.depth + Math.sin(tSec * 0.9 + f.phase) * f.sway;
    let vy = (16 + f.depth * 42);
    if (mouse.inside) {
      const dx = f.x - mouse.x;
      const dy = f.y - mouse.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < 10000) { // курсор «сдувает» снег рядом с собой
        const d = Math.sqrt(d2) || 1;
        const force = (1 - d / 100) * 130;
        vx += (dx / d) * force;
        vy += (dy / d) * force * 0.6;
      }
    }
    f.x += vx * dt;
    f.y += vy * dt;
    if (f.y > H + 6) { f.y = -6; f.x = Math.random() * W; }
    if (f.x > W + 8) f.x = -8;
    if (f.x < -8) f.x = W + 8;
  }
  return activeCount;
}

function drawSnow(activeCount, front) {
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < activeCount; i++) {
    const f = snowflakes[i];
    if (f.front !== front) continue;
    ctx.globalAlpha = 0.25 + f.depth * 0.6;
    ctx.beginPath();
    ctx.arc(f.x, f.y, f.r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/* ---------------- Дым из трубы ---------------- */

function updateSmoke(dt, layout) {
  if (Math.random() < dt * 2.1 && smokePuffs.length < 14) {
    smokePuffs.push({
      x: layout.cabin.chimneyX, y: layout.cabin.chimneyY,
      r: 6 + Math.random() * 5, life: 0, maxLife: 3.4 + Math.random() * 1.6,
      vx: 6 + Math.random() * 8, vy: -(16 + Math.random() * 10),
    });
  }
  for (let i = smokePuffs.length - 1; i >= 0; i--) {
    const p = smokePuffs[i];
    p.life += dt;
    if (p.life >= p.maxLife) { smokePuffs.splice(i, 1); continue; }
    p.x += (p.vx + mouseWind * 0.25) * dt;
    p.y += p.vy * dt;
    p.r += 9 * dt;
  }
}

function drawSmoke() {
  for (const p of smokePuffs) {
    const fade = Math.sin((p.life / p.maxLife) * Math.PI);
    ctx.globalAlpha = fade * 0.40;
    ctx.fillStyle = '#c9d4e8';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/* ---------------- Фейерверки ---------------- */

const FIREWORK_COLORS = ['#ff5d8f', '#ffd166', '#6bf178', '#4cc9f0', '#b388ff', '#ff8fa3'];

function launchFirework(tx, ty) {
  const startX = clamp(tx + (Math.random() - 0.5) * W * 0.12, 30, W - 30);
  const flightTime = 0.75 + Math.random() * 0.45;
  rockets.push({
    x: startX, y: H + 6,
    vx: (tx - startX) / flightTime,
    vy: (ty - (H + 6)) / flightTime,
    targetY: ty,
    color: FIREWORK_COLORS[Math.floor(Math.random() * FIREWORK_COLORS.length)],
  });
}

function explode(x, y, color) {
  const style = Math.floor(Math.random() * 3); // 0 — сфера, 1 — кольцо, 2 — ива
  const isWillow = style === 2;
  const mainColor = isWillow ? '#ffd9a0' : color;
  const count = style === 1 ? 46 : 72;
  const ringSpeed = 120 + Math.random() * 50;

  fireRings.push({ x, y, r: 4, vr: ringSpeed * 0.55, life: 0, maxLife: 0.55, color: mainColor });

  for (let i = 0; i < count; i++) {
    const angle = Math.random() * TAU;
    const speed = style === 1 ? ringSpeed * (0.94 + Math.random() * 0.12)
      : Math.pow(Math.random(), 0.5) * (70 + Math.random() * 130);
    const roll = Math.random();
    fireParticles.push({
      x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 0,
      maxLife: isWillow ? 2.2 + Math.random() * 1.1 : 1.0 + Math.random() * 0.9,
      color: roll < 0.68 ? mainColor : (roll < 0.88 ? '#ffffff' : '#ffd166'),
      size: 1.1 + Math.random() * 1.7,
      grav: isWillow ? 42 : 68,
      drag: isWillow ? 0.55 : 1.15,
      twinkle: Math.random() < 0.4,
      phase: Math.random() * TAU,
    });
  }
}

function burstAt(x, y, color, count, speedMax, grav) {
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * TAU;
    const speed = Math.random() * speedMax;
    fireParticles.push({
      x, y,
      vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - speedMax * 0.25,
      life: 0, maxLife: 0.5 + Math.random() * 0.8,
      color, size: 1 + Math.random() * 1.8,
      grav, drag: 1.6, twinkle: true, phase: Math.random() * TAU,
    });
  }
}

function updateFireworks(dt, now) {
  for (let i = rockets.length - 1; i >= 0; i--) {
    const r = rockets[i];
    r.x += r.vx * dt;
    r.y += r.vy * dt;
    if (Math.random() < 0.7) {
      fireParticles.push({
        x: r.x, y: r.y + 3, vx: (Math.random() - 0.5) * 14, vy: 22 + Math.random() * 22,
        life: 0, maxLife: 0.35, color: '#ffc46b', size: 1 + Math.random(),
        grav: 0, drag: 0, twinkle: false, phase: 0,
      });
    }
    if (r.y <= r.targetY) {
      explode(r.x, r.targetY, r.color);
      rockets.splice(i, 1);
    }
  }
  for (let i = fireParticles.length - 1; i >= 0; i--) {
    const p = fireParticles[i];
    p.life += dt;
    if (p.life >= p.maxLife) { fireParticles.splice(i, 1); continue; }
    const damp = Math.max(0, 1 - p.drag * dt);
    p.vx *= damp;
    p.vy = p.vy * damp + p.grav * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
  }
  for (let i = fireRings.length - 1; i >= 0; i--) {
    const ring = fireRings[i];
    ring.life += dt;
    ring.r += ring.vr * dt;
    if (ring.life >= ring.maxLife) fireRings.splice(i, 1);
  }
  // Полуночный залп
  if (now < barrageUntil && now >= barrageNextAt) {
    launchFirework(W * (0.15 + Math.random() * 0.7), H * (0.12 + Math.random() * 0.3));
    barrageNextAt = now + 320 + Math.random() * 420;
  }
  // Редкие случайные фейерверки
  if (settings.autoFireworks && !reducedMotion && now >= nextAutoFireworkAt) {
    launchFirework(W * (0.12 + Math.random() * 0.76), H * (0.14 + Math.random() * 0.28));
    nextAutoFireworkAt = now + 20000 + Math.random() * 22000;
  }
}

function drawFireworks(now) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const r of rockets) {
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = '#ffe3a3';
    ctx.beginPath();
    ctx.arc(r.x, r.y, 2.4, 0, TAU);
    ctx.fill();
  }
  for (const ring of fireRings) {
    const fade = 1 - ring.life / ring.maxLife;
    ctx.globalAlpha = fade * 0.55;
    ctx.strokeStyle = ring.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(ring.x, ring.y, ring.r, 0, TAU);
    ctx.stroke();
  }
  for (const p of fireParticles) {
    const fade = 1 - p.life / p.maxLife;
    let alpha = fade;
    if (p.twinkle) alpha *= 0.55 + 0.45 * Math.sin(now * 0.02 + p.phase);
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * (0.5 + fade * 0.5), 0, TAU);
    ctx.fill();
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}

/* ---------------- Метеоры ---------------- */

function updateMeteors(dt, now) {
  if (now >= nextMeteorAt) {
    meteors.push({
      x: W * (0.35 + Math.random() * 0.6), y: H * (0.05 + Math.random() * 0.18),
      vx: -(260 + Math.random() * 220), vy: 110 + Math.random() * 80,
      life: 0, maxLife: 1.1,
    });
    nextMeteorAt = now + 12000 + Math.random() * 16000;
  }
  for (let i = meteors.length - 1; i >= 0; i--) {
    const m = meteors[i];
    m.life += dt;
    m.x += m.vx * dt;
    m.y += m.vy * dt;
    if (m.life >= m.maxLife) meteors.splice(i, 1);
  }
}

function drawMeteors() {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  for (const m of meteors) {
    const fade = Math.sin((m.life / m.maxLife) * Math.PI);
    const tailX = m.x - m.vx * 0.22;
    const tailY = m.y - m.vy * 0.22;
    const grad = ctx.createLinearGradient(m.x, m.y, tailX, tailY);
    grad.addColorStop(0, `rgba(255,255,255,${0.85 * fade})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(m.x, m.y);
    ctx.lineTo(tailX, tailY);
    ctx.stroke();
  }
  ctx.restore();
}

/* ---------------- Отрисовка: небо ---------------- */

function drawSky(tSec, off) {
  ctx.fillStyle = skyGradient;
  ctx.fillRect(0, 0, W, H);

  // Звёзды
  for (const s of scenery.stars) {
    const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(tSec * s.speed + s.phase));
    ctx.globalAlpha = tw * 0.85;
    ctx.fillStyle = '#dfe9ff';
    ctx.beginPath();
    ctx.arc(s.x * W + off.x, s.y * H + off.y, s.r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  drawMeteors();

  // Луна
  const moonX = W * 0.705 + off.x;
  const moonY = H * 0.145 + off.y;
  const moonR = clamp(Math.min(W, H) * 0.040, 16, 46);
  const glow = ctx.createRadialGradient(moonX, moonY, moonR * 0.4, moonX, moonY, moonR * 4.2);
  glow.addColorStop(0, 'rgba(244,241,222,0.30)');
  glow.addColorStop(1, 'rgba(244,241,222,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(moonX, moonY, moonR * 4.2, 0, TAU);
  ctx.fill();

  ctx.fillStyle = '#f4f1de';
  ctx.beginPath();
  ctx.arc(moonX, moonY, moonR, 0, TAU);
  ctx.fill();
  ctx.fillStyle = 'rgba(190,185,165,0.5)';
  const craters = [[-0.3, -0.15, 0.18], [0.25, 0.3, 0.13], [0.1, -0.42, 0.1], [-0.15, 0.42, 0.09]];
  for (const [dx, dy, dr] of craters) {
    ctx.beginPath();
    ctx.arc(moonX + dx * moonR, moonY + dy * moonR, dr * moonR, 0, TAU);
    ctx.fill();
  }
}

function drawTopGarland(tSec, off) {
  const bright = 0.3 + (settings.garlandBrightness / 100) * 0.7;
  ctx.save();
  ctx.lineCap = 'round';
  // Провода
  for (const curve of [scenery.swagA, scenery.swagB]) {
    ctx.strokeStyle = 'rgba(24,54,32,0.65)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    curve.forEach((p, i) => {
      if (i === 0) ctx.moveTo(p.x * W + off.x, p.y * H + off.y);
      else ctx.lineTo(p.x * W + off.x, p.y * H + off.y);
    });
    ctx.stroke();
  }
  // Лампочки
  const bulbR = clamp(H * 0.0055, 2.4, 5);
  for (const b of scenery.topGarland) {
    const tw = 0.74 + 0.26 * Math.sin(tSec * 2.4 + b.phase);
    const alpha = clamp(bright * tw, 0, 1);
    const x = b.x * W + off.x;
    const y = b.y * H + off.y + bulbR * 0.8;
    ctx.globalAlpha = alpha * 0.22;
    ctx.fillStyle = BULB_COLORS[b.colorIdx];
    ctx.beginPath();
    ctx.arc(x, y, bulbR * 3, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, bulbR, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}

/* ---------------- Отрисовка: город ---------------- */

function drawRidge(horizonY, off) {
  ctx.fillStyle = '#16294d';
  ctx.beginPath();
  ctx.moveTo(-40 + off.x, horizonY + 4);
  for (let x = -40; x <= W + 40; x += 24) {
    const y = horizonY - H * 0.045 - Math.sin(x * 0.004 + 1.3) * H * 0.018 - Math.sin(x * 0.0013) * H * 0.02;
    ctx.lineTo(x + off.x, y + off.y);
  }
  ctx.lineTo(W + 40 + off.x, horizonY + 4 + off.y);
  ctx.closePath();
  ctx.fill();
}

function drawBuildings(list, baseY, color, off, tSec) {
  for (const b of list) {
    const bw = b.w * W;
    const bh = b.h * H;
    const x = b.x * W + off.x;
    const y = baseY - bh + off.y;

    ctx.fillStyle = color;
    ctx.fillRect(x, y, bw, bh + 8);

    // Лёгкое различие оттенков соседних домов
    if (b.tone < 0.5) {
      ctx.fillStyle = `rgba(255,255,255,${b.tone * 0.12})`;
    } else {
      ctx.fillStyle = `rgba(0,0,0,${(b.tone - 0.5) * 0.3})`;
    }
    ctx.fillRect(x, y, bw, bh + 8);

    if (b.chimney) {
      ctx.fillRect(x + bw * 0.62, y - bh * 0.07, bw * 0.12, bh * 0.1);
    }

    // Снег на крыше
    ctx.strokeStyle = 'rgba(230,238,250,0.75)';
    ctx.lineWidth = Math.max(2, H * 0.004);
    ctx.beginPath();
    ctx.moveTo(x, y + 1);
    ctx.lineTo(x + bw, y + 1);
    ctx.stroke();

    // Окна
    const cellW = bw / b.cols;
    const cellH = bh / b.rows;
    const winW = Math.max(2, cellW * 0.45);
    const winH = Math.max(2.5, cellH * 0.5);
    for (let c = 0; c < b.cols; c++) {
      for (let r = 0; r < b.rows; r++) {
        const kind = b.windows[c][r];
        if (!kind) continue;
        const flicker = (c * 7 + r * 13) % 11 === 0
          ? 0.62 + 0.38 * Math.sin(tSec * 3 + b.phase + c + r)
          : 0.82;
        ctx.globalAlpha = flicker;
        ctx.fillStyle = kind === 1 ? '#ffd9a0' : '#a9c8ff';
        ctx.fillRect(x + cellW * c + (cellW - winW) / 2, y + cellH * r + (cellH - winH) / 2, winW, winH);
      }
    }
    ctx.globalAlpha = 1;
  }
}

/* ---------------- Отрисовка: снег на земле ---------------- */

function drawGround(tSec, off) {
  const grad = ctx.createLinearGradient(0, H * 0.8, 0, H);
  grad.addColorStop(0, '#8ea6c6');
  grad.addColorStop(0.35, '#aebfd9');
  grad.addColorStop(1, '#d7e2f1');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(-60 + off.x, H + 10);
  ctx.lineTo(-60 + off.x, H * 0.875 + off.y);
  ctx.quadraticCurveTo(W * 0.2 + off.x, H * 0.815 + off.y, W * 0.45 + off.x, H * 0.86 + off.y);
  ctx.quadraticCurveTo(W * 0.7 + off.x, H * 0.83 + off.y, W + 60 + off.x, H * 0.875 + off.y);
  ctx.lineTo(W + 60 + off.x, H + 10);
  ctx.closePath();
  ctx.fill();

  // Мягкие тени-сугробы, чтобы снег не был плоским
  ctx.fillStyle = 'rgba(70,100,150,0.12)';
  const drifts = [[0.16, 0.95, 0.15, 0.016], [0.52, 0.975, 0.21, 0.018], [0.79, 0.915, 0.12, 0.013], [0.34, 0.905, 0.09, 0.011], [0.93, 0.96, 0.1, 0.014]];
  for (const [dx, dy, rx, ry] of drifts) {
    ctx.beginPath();
    ctx.ellipse(dx * W + off.x, dy * H + off.y, rx * W, ry * H, 0, 0, TAU);
    ctx.fill();
  }

  // Блёстки на снегу
  ctx.fillStyle = '#ffffff';
  for (const s of scenery.sparkles) {
    const tw = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(tSec * s.speed + s.phase));
    ctx.globalAlpha = tw * 0.7;
    ctx.beginPath();
    ctx.arc(s.x * W + off.x, s.y * H + off.y, 1.3, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawShadow(x, y, rx, ry, alpha) {
  ctx.fillStyle = `rgba(24,40,70,${alpha})`;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

/* ---------------- Отрисовка: домик ---------------- */

function drawCabin(cabin) {
  const { x, baseY, w, bodyH, roofH } = cabin;
  const peakY = baseY - bodyH - roofH;
  const eaveY = baseY - bodyH;

  drawShadow(x + w / 2, baseY + 6, w * 0.58, w * 0.07, 0.28);

  // Труба
  ctx.fillStyle = '#5a3b2c';
  ctx.fillRect(cabin.chimneyX - w * 0.045, cabin.chimneyY - roofH * 0.22, w * 0.09, roofH * 0.3);
  ctx.fillStyle = '#e8eef7';
  ctx.fillRect(cabin.chimneyX - w * 0.05, cabin.chimneyY - roofH * 0.24, w * 0.1, roofH * 0.06);

  // Стены
  ctx.fillStyle = '#503829';
  ctx.fillRect(x, eaveY, w, bodyH);
  ctx.strokeStyle = 'rgba(28,18,10,0.5)';
  ctx.lineWidth = 1.5;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(x, eaveY + (bodyH / 4) * i);
    ctx.lineTo(x + w, eaveY + (bodyH / 4) * i);
    ctx.stroke();
  }

  // Фронтон — треугольная стена чердака под крышей.
  // Без неё треугольник оставался прозрачным и сквозь него были видны дома сзади.
  const gableApexY = peakY + roofH * 0.20;
  ctx.fillStyle = '#43301f';
  ctx.beginPath();
  ctx.moveTo(x, eaveY + 2);
  ctx.lineTo(x + w / 2, gableApexY);
  ctx.lineTo(x + w, eaveY + 2);
  ctx.closePath();
  ctx.fill();
  // Вертикальные доски фронтона
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x, eaveY + 2);
  ctx.lineTo(x + w / 2, gableApexY);
  ctx.lineTo(x + w, eaveY + 2);
  ctx.closePath();
  ctx.clip();
  ctx.strokeStyle = 'rgba(28,18,10,0.45)';
  ctx.lineWidth = 1.5;
  for (const f of [0.2, 0.35, 0.5, 0.65, 0.8]) {
    ctx.beginPath();
    ctx.moveTo(x + w * f, gableApexY);
    ctx.lineTo(x + w * f, eaveY + 2);
    ctx.stroke();
  }
  ctx.restore();

  // Крыша
  ctx.fillStyle = '#33231a';
  ctx.beginPath();
  ctx.moveTo(x - w * 0.08, eaveY + roofH * 0.08);
  ctx.lineTo(x + w / 2, peakY);
  ctx.lineTo(x + w * 1.08, eaveY + roofH * 0.08);
  ctx.lineTo(x + w * 0.96, eaveY - roofH * 0.04);
  ctx.lineTo(x + w / 2, peakY + roofH * 0.22);
  ctx.lineTo(x + w * 0.04, eaveY - roofH * 0.04);
  ctx.closePath();
  ctx.fill();

  // Снег на скатах крыши
  ctx.strokeStyle = 'rgba(238,244,252,0.95)';
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(3, w * 0.045);
  ctx.beginPath();
  ctx.moveTo(x - w * 0.06, eaveY + roofH * 0.03);
  ctx.lineTo(x + w / 2, peakY + roofH * 0.05);
  ctx.lineTo(x + w * 1.06, eaveY + roofH * 0.03);
  ctx.stroke();

  // Круглое чердачное окно в фронтоне
  const atticX = x + w / 2;
  const atticY = eaveY - roofH * 0.36;
  const atticR = Math.max(7, w * 0.055);
  const atticGlow = ctx.createRadialGradient(atticX, atticY, 2, atticX, atticY, atticR * 2.6);
  atticGlow.addColorStop(0, 'rgba(255,196,107,0.35)');
  atticGlow.addColorStop(1, 'rgba(255,196,107,0)');
  ctx.fillStyle = atticGlow;
  ctx.beginPath();
  ctx.arc(atticX, atticY, atticR * 2.6, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#ffcf8a';
  ctx.beginPath();
  ctx.arc(atticX, atticY, atticR, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#2e1f14';
  ctx.lineWidth = Math.max(2, atticR * 0.18);
  ctx.beginPath();
  ctx.arc(atticX, atticY, atticR, 0, TAU);
  ctx.stroke();
  ctx.lineWidth = Math.max(1.2, atticR * 0.12);
  ctx.beginPath();
  ctx.moveTo(atticX - atticR, atticY);
  ctx.lineTo(atticX + atticR, atticY);
  ctx.moveTo(atticX, atticY - atticR);
  ctx.lineTo(atticX, atticY + atticR);
  ctx.stroke();

  // Сосульки
  ctx.fillStyle = 'rgba(210,228,248,0.85)';
  const icicleXs = [0.12, 0.3, 0.52, 0.74, 0.9];
  icicleXs.forEach((f, i) => {
    const ix = x + w * f;
    const len = w * (0.035 + (i % 3) * 0.014);
    ctx.beginPath();
    ctx.moveTo(ix - 2.5, eaveY + roofH * 0.04);
    ctx.lineTo(ix + 2.5, eaveY + roofH * 0.04);
    ctx.lineTo(ix, eaveY + roofH * 0.04 + len);
    ctx.closePath();
    ctx.fill();
  });

  // Окна с тёплым светом
  function window_(wx, wy, ww, wh) {
    const glow = ctx.createRadialGradient(wx + ww / 2, wy + wh / 2, 2, wx + ww / 2, wy + wh / 2, ww * 1.1);
    glow.addColorStop(0, 'rgba(255,196,107,0.35)');
    glow.addColorStop(1, 'rgba(255,196,107,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(wx - ww * 0.6, wy - ww * 0.6, ww * 2.2, wh + ww * 1.2);

    ctx.fillStyle = '#ffcf8a';
    ctx.fillRect(wx, wy, ww, wh);
    ctx.strokeStyle = '#2e1f14';
    ctx.lineWidth = Math.max(1.5, ww * 0.06);
    ctx.strokeRect(wx, wy, ww, wh);
    ctx.beginPath();
    ctx.moveTo(wx + ww / 2, wy);
    ctx.lineTo(wx + ww / 2, wy + wh);
    ctx.moveTo(wx, wy + wh / 2);
    ctx.lineTo(wx + ww, wy + wh / 2);
    ctx.stroke();
  }
  window_(x + w * 0.10, eaveY + bodyH * 0.24, w * 0.20, bodyH * 0.44);
  window_(x + w * 0.68, eaveY + bodyH * 0.24, w * 0.20, bodyH * 0.44);

  // Дверь с венком
  const doorW = w * 0.17;
  const doorH = bodyH * 0.78;
  const doorX = x + w * 0.42;
  const doorY = baseY - doorH;
  ctx.fillStyle = '#2e1d12';
  ctx.fillRect(doorX, doorY, doorW, doorH);
  ctx.strokeStyle = 'rgba(0,0,0,0.4)';
  ctx.strokeRect(doorX, doorY, doorW, doorH);
  ctx.fillStyle = '#ffd166';
  ctx.beginPath();
  ctx.arc(doorX + doorW * 0.78, doorY + doorH * 0.52, Math.max(1.6, doorW * 0.045), 0, TAU);
  ctx.fill();

  const wreathR = doorW * 0.28;
  const wreathX = doorX + doorW / 2;
  const wreathY = doorY + doorH * 0.34;
  ctx.strokeStyle = '#2b6b3a';
  ctx.lineWidth = Math.max(2.5, wreathR * 0.42);
  ctx.beginPath();
  ctx.arc(wreathX, wreathY, wreathR, 0, TAU);
  ctx.stroke();
  ctx.fillStyle = '#e63946';
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU + 0.4;
    ctx.beginPath();
    ctx.arc(wreathX + Math.cos(a) * wreathR, wreathY + Math.sin(a) * wreathR, Math.max(1.8, wreathR * 0.16), 0, TAU);
    ctx.fill();
  }
}

/* ---------------- Отрисовка: фонарь ---------------- */

function drawLamp(lamp) {
  const { x, baseY, topY } = lamp;
  drawShadow(x, baseY + 4, 26, 7, 0.25);

  // Световое пятно на снегу
  const poolR = clamp(H * 0.095, 50, 125);
  const pool = ctx.createRadialGradient(x, baseY, 4, x, baseY, poolR);
  pool.addColorStop(0, 'rgba(255,209,130,0.32)');
  pool.addColorStop(1, 'rgba(255,209,130,0)');
  ctx.fillStyle = pool;
  ctx.beginPath();
  ctx.ellipse(x, baseY, poolR, poolR * 0.3, 0, 0, TAU);
  ctx.fill();

  // Столб
  ctx.strokeStyle = '#101826';
  ctx.lineWidth = clamp(H * 0.005, 3, 6);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x, baseY);
  ctx.quadraticCurveTo(x + 3, (baseY + topY) / 2, x, topY + 14);
  ctx.stroke();
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x - 9, baseY - 4);
  ctx.lineTo(x + 9, baseY - 4);
  ctx.stroke();

  // Фонарь
  const lampR = clamp(H * 0.017, 11, 20);
  const halo = ctx.createRadialGradient(x, topY, 2, x, topY, lampR * 4.4);
  halo.addColorStop(0, 'rgba(255,214,140,0.55)');
  halo.addColorStop(1, 'rgba(255,214,140,0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(x, topY, lampR * 4.4, 0, TAU);
  ctx.fill();

  ctx.fillStyle = '#ffe3a3';
  ctx.beginPath();
  ctx.arc(x, topY, lampR * 0.62, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#101826';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(x, topY, lampR * 0.78, 0, TAU);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - lampR * 0.78, topY);
  ctx.lineTo(x + lampR * 0.78, topY);
  ctx.stroke();

  // Шапка снега и крышечка
  ctx.fillStyle = '#101826';
  ctx.beginPath();
  ctx.moveTo(x - lampR * 1.1, topY - lampR * 0.75);
  ctx.lineTo(x, topY - lampR * 1.7);
  ctx.lineTo(x + lampR * 1.1, topY - lampR * 0.75);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(238,244,252,0.95)';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(x - lampR * 1.05, topY - lampR * 0.8);
  ctx.lineTo(x, topY - lampR * 1.65);
  ctx.lineTo(x + lampR * 1.05, topY - lampR * 0.8);
  ctx.stroke();
}

/* ---------------- Отрисовка: ёлка ---------------- */

function starPath(cx, cy, r) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const a = -Math.PI / 2 + (i / 10) * TAU;
    const px = cx + Math.cos(a) * rad;
    const py = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawTree(tree, tSec, now) {
  const { cx, baseY, topY, h, maxR } = tree;

  drawShadow(cx, baseY + 8, maxR * 1.15, maxR * 0.16, 0.30);

  // Подставка-горшок
  const potH = h * 0.055;
  ctx.fillStyle = '#7a2e2e';
  ctx.beginPath();
  ctx.moveTo(cx - maxR * 0.34, baseY);
  ctx.lineTo(cx - maxR * 0.26, baseY - potH);
  ctx.lineTo(cx + maxR * 0.26, baseY - potH);
  ctx.lineTo(cx + maxR * 0.34, baseY);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#c9a227';
  ctx.fillRect(cx - maxR * 0.28, baseY - potH, maxR * 0.56, Math.max(2, potH * 0.22));

  // Ствол
  ctx.fillStyle = '#4a2f1b';
  ctx.fillRect(cx - maxR * 0.07, baseY - potH - h * 0.05, maxR * 0.14, h * 0.06);

  const flash = now < garlandFlashUntil ? 1.9 : 1;
  const brightBase = (settings.garlandBrightness / 100) * flash;

  // Ярусы (снизу вверх: верхние накладываются на нижние)
  for (let ti = TIERS.length - 1; ti >= 0; ti--) {
    const tier = TIERS[ti];
    const tierTopY = topY + h * tier.topF;
    const tierBotY = topY + h * tier.botF;
    const radBot = maxR * tier.radF;

    const grad = ctx.createLinearGradient(0, tierTopY, 0, tierBotY);
    grad.addColorStop(0, ti === 0 ? '#256b37' : '#1d5430');
    grad.addColorStop(1, ti === 0 ? '#17402a' : '#102e1d');
    ctx.fillStyle = grad;
    ctx.globalAlpha = 1;

    const steps = 16;
    ctx.beginPath();
    // Правый склон: от макушки яруса вниз-вправо
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const px = cx + radBot * (0.12 + 0.88 * Math.pow(f, 0.9));
      const py = tierTopY + (tierBotY - tierTopY) * f;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    // Нижняя кромка с фестонами, справа налево
    for (let i = steps; i >= 0; i--) {
      const f = i / steps;
      const px = cx + radBot * f;
      const wave = Math.abs(Math.sin(f * Math.PI * 5)) * radBot * 0.10;
      ctx.lineTo(px, tierBotY - wave);
    }
    // Левый склон вверх
    for (let i = steps; i >= 0; i--) {
      const f = i / steps;
      const px = cx - radBot * (0.12 + 0.88 * Math.pow(f, 0.9));
      const py = tierTopY + (tierBotY - tierTopY) * f;
      ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();

    // Снежная пыль на ветвях: короткие белые штрихи по склонам, чуть внутри контура
    ctx.strokeStyle = 'rgba(238,244,252,0.15)';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1.5, radBot * 0.045);
    for (const f of [0.35, 0.58, 0.8]) {
      for (const side of [1, -1]) {
        const x1 = cx + side * radBot * (0.12 + 0.88 * Math.pow(f, 0.9)) * 0.9;
        const y1 = tierTopY + (tierBotY - tierTopY) * f;
        const f2 = f + 0.14;
        const x2 = cx + side * radBot * (0.12 + 0.88 * Math.pow(f2, 0.9)) * 0.9;
        const y2 = tierTopY + (tierBotY - tierTopY) * f2;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }
  }

  // Спираль гирлянды
  const bulbCount = 84;
  const spiralPts = [];
  for (let i = 0; i < bulbCount; i++) {
    const t = i / (bulbCount - 1);
    const yFrac = 0.05 + t * 0.9;
    const angle = t * TAU * 3.1 + 0.7;
    const halfPx = treeRadiusAt(yFrac) * maxR * 0.98;
    spiralPts.push({
      x: cx + Math.cos(angle) * halfPx,
      y: topY + h * yFrac,
      z: Math.sin(angle),
      phase: i * 0.55,
      colorIdx: i % 5,
    });
  }
  ctx.strokeStyle = 'rgba(10,26,16,0.4)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  spiralPts.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
  ctx.stroke();

  for (const p of spiralPts) {
    if (p.z < -0.35) continue; // лампочки сзади не рисуем
    const tw = 0.74 + 0.26 * Math.sin(tSec * 3.1 + p.phase);
    const alpha = clamp(brightBase * tw, 0, 1);
    const size = (1.1 + (p.z + 1) * 0.85) * (h / 850 + 0.35);
    const x = p.x;
    const y = p.y;
    ctx.globalAlpha = alpha * 0.20;
    ctx.fillStyle = BULB_COLORS[p.colorIdx];
    ctx.beginPath();
    ctx.arc(x, y, size * 2.4, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = alpha * 0.8;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x - size * 0.3, y - size * 0.35, size * 0.32, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Игрушки
  for (const o of scenery.ornaments) {
    const x = cx + o.xFrac * maxR;
    const y = topY + o.yFrac * h;
    const r = Math.max(2.5, o.rFrac * h);
    const pulse = 0.75 + 0.25 * Math.sin(tSec * 2 + o.phase);
    const color = ORNAMENT_COLORS[o.colorIdx];
    ctx.globalAlpha = clamp(brightBase, 0, 1) * pulse * 0.14;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.7, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 0.75;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x - r * 0.35, y - r * 0.4, r * 0.3, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Звезда на макушке
  const starR = Math.max(10, h * 0.032);
  const starY = topY - starR * 0.55;
  const starPulse = 0.75 + 0.25 * Math.sin(tSec * 2.2);
  const starGlow = ctx.createRadialGradient(cx, starY, 2, cx, starY, starR * 2.6);
  starGlow.addColorStop(0, `rgba(255,209,102,${0.38 * starPulse * clamp(brightBase + 0.25, 0, 1.4)})`);
  starGlow.addColorStop(1, 'rgba(255,209,102,0)');
  ctx.fillStyle = starGlow;
  ctx.beginPath();
  ctx.arc(cx, starY, starR * 2.6, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#ffd166';
  starPath(cx, starY, starR);
  ctx.fill();
  ctx.fillStyle = '#fff3c4';
  starPath(cx, starY, starR * 0.55);
  ctx.fill();

  // Подарки у основания
  const presents = [
    { dx: -0.62, w: 0.30, hF: 0.075, color: '#b83a3a', ribbon: '#ffd166' },
    { dx: -0.30, w: 0.22, hF: 0.058, color: '#2b6b8f', ribbon: '#e8eef7' },
    { dx: 0.42, w: 0.34, hF: 0.085, color: '#2b6b3a', ribbon: '#ffd166' },
    { dx: 0.74, w: 0.20, hF: 0.052, color: '#6b3a8f', ribbon: '#ffd9a0' },
  ];
  for (const p of presents) {
    const pw = p.w * maxR;
    const ph = p.hF * h;
    const px = cx + p.dx * maxR;
    const py = baseY - ph;
    ctx.fillStyle = p.color;
    ctx.fillRect(px, py, pw, ph);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(px, py + ph * 0.72, pw, ph * 0.28);
    ctx.fillStyle = p.ribbon;
    ctx.fillRect(px + pw * 0.44, py, pw * 0.12, ph);
    ctx.fillRect(px, py - 1, pw, Math.max(2, ph * 0.12));
    // Бантик
    ctx.strokeStyle = p.ribbon;
    ctx.lineWidth = Math.max(1.5, ph * 0.09);
    ctx.beginPath();
    ctx.arc(px + pw * 0.38, py - ph * 0.08, pw * 0.09, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(px + pw * 0.62, py - ph * 0.08, pw * 0.09, 0, TAU);
    ctx.stroke();
  }
}

/* ---------------- Отрисовка: кот ---------------- */

function drawCat(cat, tSec, now) {
  if (!settings.showCat) return;
  const { cx, baseY, s } = cat;
  const elapsedSinceStartle = now - catStartleAt;
  const awake = elapsedSinceStartle < 1600;
  const wagAmp = elapsedSinceStartle < 2600 ? Math.exp(-elapsedSinceStartle / 750) : 0;
  const breathe = 1 + Math.sin(tSec * 1.35) * 0.018;

  drawShadow(cx, baseY + 8 * s, 88 * s, 15 * s, 0.30);

  ctx.save();
  ctx.translate(cx, baseY);
  ctx.scale(s, s);

  // Плед
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, 2, 86, 19, 0, 0, TAU);
  ctx.clip();
  ctx.fillStyle = '#a63d40';
  ctx.fillRect(-86, -17, 172, 38);
  ctx.fillStyle = 'rgba(255,235,200,0.35)';
  for (let x = -72; x <= 72; x += 24) ctx.fillRect(x, -17, 7, 38);
  ctx.fillStyle = 'rgba(70,20,24,0.35)';
  for (let y = -12; y <= 12; y += 12) ctx.fillRect(-86, y, 172, 5);
  ctx.restore();
  ctx.strokeStyle = 'rgba(70,20,24,0.5)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(0, 2, 86, 19, 0, 0, TAU);
  ctx.stroke();

  // Тело (свернувшийся клубочком кот), «дышит»
  ctx.save();
  ctx.scale(1, breathe);
  const body = new Path2D();
  body.moveTo(-64, 0);
  body.bezierCurveTo(-72, -36, -34, -60, 8, -62);
  body.bezierCurveTo(52, -64, 74, -32, 66, 0);
  body.closePath();
  const bodyGrad = ctx.createLinearGradient(0, -62, 0, 0);
  bodyGrad.addColorStop(0, '#e08a3c');
  bodyGrad.addColorStop(1, '#b8621f');
  ctx.fillStyle = bodyGrad;
  ctx.fill(body);
  // Полоски
  ctx.save();
  ctx.clip(body);
  ctx.strokeStyle = 'rgba(146,76,18,0.65)';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  for (const [x, y, len] of [[-38, -44, 16], [-12, -52, 18], [16, -50, 15]]) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + len * 0.4, y + len);
    ctx.stroke();
  }
  ctx.restore();
  ctx.restore();

  // Хвост спереди, кончик дергается при пробуждении
  const wag = Math.sin(elapsedSinceStartle / 65) * 7 * wagAmp;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#c96f2e';
  ctx.lineWidth = 13;
  ctx.beginPath();
  ctx.moveTo(58, -8);
  ctx.quadraticCurveTo(30, 6, -6, -2);
  ctx.stroke();
  ctx.strokeStyle = '#e9a558';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.moveTo(-6, -2);
  ctx.quadraticCurveTo(2, -8 - wag, 10 - wag * 0.4, -16 - wag);
  ctx.stroke();

  // Лапка
  ctx.fillStyle = '#f3d9b0';
  ctx.beginPath();
  ctx.ellipse(18, -4, 15, 8, -0.2, 0, TAU);
  ctx.fill();

  // Голова
  const headX = 40;
  const headY = -40;
  const headR = 27;
  ctx.fillStyle = '#e08a3c';
  ctx.beginPath();
  ctx.arc(headX, headY, headR, 0, TAU);
  ctx.fill();

  // Уши
  function ear(ex, ey, flip, twitch) {
    ctx.save();
    ctx.translate(ex, ey);
    if (twitch) ctx.rotate(-0.32 * Math.exp(-elapsedSinceStartle / 380) * (0.5 + 0.5 * Math.sin(elapsedSinceStartle / 55)));
    ctx.fillStyle = '#d97c2b';
    ctx.beginPath();
    ctx.moveTo(-11 * flip, 4);
    ctx.lineTo(0, -18);
    ctx.lineTo(12 * flip, 3);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#f2b8c6';
    ctx.beginPath();
    ctx.moveTo(-5 * flip, 1);
    ctx.lineTo(0, -10);
    ctx.lineTo(6 * flip, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ear(headX - 17, headY - 19, -1, false);
  ear(headX + 18, headY - 19, 1, awake);

  // Мордочка: кремовая щёчка, нос, усы
  ctx.fillStyle = '#f6e3c2';
  ctx.beginPath();
  ctx.ellipse(headX + 6, headY + 11, 15, 10, 0, 0, TAU);
  ctx.fill();

  ctx.strokeStyle = 'rgba(90,50,20,0.55)';
  ctx.lineWidth = 2;
  for (const dy of [-4, 2]) {
    ctx.beginPath();
    ctx.moveTo(headX + 12, headY + 9 + dy);
    ctx.lineTo(headX + 34, headY + 6 + dy * 1.6);
    ctx.stroke();
  }

  ctx.fillStyle = '#d96a7a';
  ctx.beginPath();
  ctx.moveTo(headX + 1, headY + 6);
  ctx.lineTo(headX + 11, headY + 6);
  ctx.lineTo(headX + 6, headY + 11);
  ctx.closePath();
  ctx.fill();

  // Глаз: закрыт во сне, открыт при пробуждении
  ctx.strokeStyle = '#4a2a12';
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  if (awake) {
    ctx.fillStyle = '#2e1a08';
    ctx.beginPath();
    ctx.arc(headX - 4, headY - 3, 3.4, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(headX - 5, headY - 4.5, 1.2, 0, TAU);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.arc(headX - 4, headY - 5, 6.5, Math.PI * 0.18, Math.PI * 0.82);
    ctx.stroke();
  }

  // Полоски на голове
  ctx.strokeStyle = 'rgba(146,76,18,0.6)';
  ctx.lineWidth = 2.6;
  for (const dx of [-7, 1, 9]) {
    ctx.beginPath();
    ctx.moveTo(headX + dx, headY - headR + 3);
    ctx.lineTo(headX + dx + 2, headY - headR + 12);
    ctx.stroke();
  }

  // «Z z z» над головой
  if (!awake) {
    for (let i = 0; i < 3; i++) {
      const phase = (tSec * 0.16 + i / 3) % 1;
      const zx = headX + 16 + phase * 12;
      const zy = headY - headR - 10 - phase * 26;
      const size = 11 + phase * 11;
      ctx.globalAlpha = (1 - phase) * 0.65;
      ctx.fillStyle = '#cfe0ff';
      ctx.font = `700 ${size}px "Segoe UI", Arial, sans-serif`;
      ctx.fillText('z', zx, zy);
    }
    ctx.globalAlpha = 1;
  }

  ctx.restore();
}

/* ---------------- Главный рендер ---------------- */

function draw(now) {
  const tSec = now / 1000;
  const skyOff = { x: -parCur.x * 5, y: -parCur.y * 2 };
  const farOff = { x: -parCur.x * 10, y: -parCur.y * 3 };
  const nearOff = { x: -parCur.x * 16, y: -parCur.y * 5 };
  const groundOff = { x: -parCur.x * 12, y: -parCur.y * 4 };
  const layout = computeLayout(fgOffset());

  drawSky(tSec, skyOff);
  drawTopGarland(tSec, { x: -parCur.x * 4, y: -parCur.y * 2 });
  drawRidge(layout.horizonY, farOff);
  drawBuildings(scenery.farBuildings, layout.horizonY + H * 0.012, '#182a4a', farOff, tSec);
  drawBuildings(scenery.nearBuildings, layout.horizonY + H * 0.05, '#0d1729', nearOff, tSec);
  drawGround(tSec, groundOff);

  // Снежинки заднего плана — перед домиком и ёлкой, переднего — поверх сцены в frame()
  drawSnow(activeSnowCount, false);

  drawSmoke();
  drawCabin(layout.cabin);
  drawLamp(layout.lamp);
  drawTree(layout.tree, tSec, now);
  drawCat(layout.cat, tSec, now);

  drawFireworks(now);

  // Виньетка поверх сцены
  ctx.fillStyle = vignetteGradient;
  ctx.fillRect(0, 0, W, H);
}

/* ---------------- Обратный отсчёт ---------------- */

let demoMidnightAt = null;    // если задан — это тестовая полночь (мс)
let demoRepeat = false;       // ?midnight=N — повторять каждые 60 с для предпросмотра
// Если обои запустили уже 1 января, не устраивать залп при каждом запуске —
// празднуем только настоящий переход через полночь.
let midnightCelebrated = (new Date().getMonth() === 0 && new Date().getDate() === 1);
let lastCountdownText = '';

function startSimulation(seconds, repeat) {
  demoMidnightAt = Date.now() + seconds * 1000;
  demoRepeat = !!repeat;
  midnightCelebrated = false;
}

const urlMidnight = urlParams.get('midnight');
if (urlMidnight !== null && Number.isFinite(parseFloat(urlMidnight)) && parseFloat(urlMidnight) >= 2) {
  startSimulation(parseFloat(urlMidnight), true);
}

function celebrateNewYear() {
  const nowMs = performance.now();
  barrageUntil = nowMs + 9000;
  barrageNextAt = nowMs;
  catStartleAt = nowMs;
  if (countdownEl) countdownEl.classList.add('final');
}

function updateCountdown() {
  if (!countdownEl || !settings.showCountdown) return;

  const now = new Date();
  let mode = 'until';
  let targetMs = null;

  const isJan1 = now.getMonth() === 0 && now.getDate() === 1;
  if (demoMidnightAt !== null) {
    targetMs = demoMidnightAt;
  } else if (isJan1) {
    mode = 'greeting';
  } else {
    targetMs = new Date(now.getFullYear() + 1, 0, 1, 0, 0, 0).getTime();
  }

  if (mode === 'greeting') {
    if (!midnightCelebrated) {
      midnightCelebrated = true;
      celebrateNewYear();
    }
    if (countdownLabelEl) countdownLabelEl.textContent = 'С Новым годом!';
    if (countdownValueEl && lastCountdownText !== 'greeting') {
      countdownValueEl.textContent = '';
      lastCountdownText = 'greeting';
    }
    countdownEl.classList.remove('final');
    return;
  }

  if (countdownLabelEl) countdownLabelEl.textContent = 'До Нового года';

  let diff = targetMs - now.getTime();
  if (diff <= 0) {
    celebrateNewYear();
    if (demoMidnightAt !== null && demoRepeat) {
      demoMidnightAt = Date.now() + 60000;
    } else {
      demoMidnightAt = null; // после симуляции возвращаемся к настоящему отсчёту
    }
    diff = Math.max(0, (demoMidnightAt || (Date.now() + 1000)) - Date.now());
    if (demoMidnightAt === null) return; // настоящий Новый год: режим сменится на greeting
  }

  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');

  let text;
  if (days > 0) text = `${days} ${pluralDays(days)} · ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  else if (hours > 0) text = `${hours}:${pad(minutes)}:${pad(seconds)}`;
  else text = `00:${pad(minutes)}:${pad(seconds)}`;

  if (text !== lastCountdownText && countdownValueEl) {
    countdownValueEl.textContent = text;
    lastCountdownText = text;
  }
  countdownEl.classList.toggle('final', diff < 60000);
}

/* ---------------- Настройки: Lively + панель ---------------- */

function fireworkNow() {
  launchFirework(W * (0.2 + Math.random() * 0.6), H * (0.15 + Math.random() * 0.25));
}

function applyProperty(name, val) {
  switch (name) {
    case 'snowIntensity':
      settings.snowIntensity = clamp(toNum(val, settings.snowIntensity), 0, 100);
      if (ui.snow) ui.snow.value = String(Math.round(settings.snowIntensity));
      break;
    case 'garlandBrightness':
      settings.garlandBrightness = clamp(toNum(val, settings.garlandBrightness), 0, 100);
      if (ui.garland) ui.garland.value = String(Math.round(settings.garlandBrightness));
      break;
    case 'showCat':
      settings.showCat = toBool(val);
      if (ui.cat) ui.cat.checked = settings.showCat;
      break;
    case 'showCountdown':
      settings.showCountdown = toBool(val);
      if (ui.countdown) ui.countdown.checked = settings.showCountdown;
      if (countdownEl) countdownEl.classList.toggle('hidden', !settings.showCountdown);
      break;
    case 'autoFireworks':
      settings.autoFireworks = toBool(val);
      if (ui.autoFw) ui.autoFw.checked = settings.autoFireworks;
      break;
    case 'parallaxEnabled':
      settings.parallaxEnabled = toBool(val);
      if (ui.parallax) ui.parallax.checked = settings.parallaxEnabled;
      break;
    case 'fireworkNow':
      fireworkNow();
      break;
    default:
      break;
  }
}

// Lively Wallpaper вызывает эту функцию при загрузке и при изменении настроек.
window.livelyPropertyListener = applyProperty;

function syncPanelFromSettings() {
  if (ui.snow) ui.snow.value = String(Math.round(settings.snowIntensity));
  if (ui.garland) ui.garland.value = String(Math.round(settings.garlandBrightness));
  if (ui.parallax) ui.parallax.checked = settings.parallaxEnabled;
  if (ui.cat) ui.cat.checked = settings.showCat;
  if (ui.countdown) ui.countdown.checked = settings.showCountdown;
  if (ui.autoFw) ui.autoFw.checked = settings.autoFireworks;
  if (countdownEl) countdownEl.classList.toggle('hidden', !settings.showCountdown);
}

if (ui.snow) ui.snow.addEventListener('input', () => applyProperty('snowIntensity', ui.snow.value));
if (ui.garland) ui.garland.addEventListener('input', () => applyProperty('garlandBrightness', ui.garland.value));
if (ui.parallax) ui.parallax.addEventListener('change', () => applyProperty('parallaxEnabled', ui.parallax.checked));
if (ui.cat) ui.cat.addEventListener('change', () => applyProperty('showCat', ui.cat.checked));
if (ui.countdown) ui.countdown.addEventListener('change', () => applyProperty('showCountdown', ui.countdown.checked));
if (ui.autoFw) ui.autoFw.addEventListener('change', () => applyProperty('autoFireworks', ui.autoFw.checked));

const btnFirework = document.getElementById('btnFirework');
if (btnFirework) btnFirework.addEventListener('click', fireworkNow);
const btnMidnight = document.getElementById('btnMidnight');
if (btnMidnight) btnMidnight.addEventListener('click', () => startSimulation(8, false));

if (panelToggleEl && panelEl) {
  panelToggleEl.addEventListener('click', () => {
    const open = panelEl.hidden;
    panelEl.hidden = !open;
    panelToggleEl.classList.toggle('open', open);
  });
}

/* ---------------- Взаимодействие ---------------- */

window.addEventListener('pointermove', (e) => {
  const prevX = mouse.x;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  mouse.inside = true;
  if (prevX > -9000) {
    const dx = e.clientX - prevX;
    mouseWind = clamp(lerp(mouseWind, dx * 7, 0.5), -170, 170);
  }
  if (W > 0 && H > 0) {
    parTarget.x = ((e.clientX / W) - 0.5) * 2;
    parTarget.y = ((e.clientY / H) - 0.5) * 2;
  }
}, { passive: true });

canvas.addEventListener('pointerdown', (e) => {
  const x = e.clientX;
  const y = e.clientY;
  const layout = computeLayout(fgOffset());
  const now = performance.now();

  // Кот
  if (settings.showCat) {
    const { cx, baseY, s } = layout.cat;
    const rx = 95 * s;
    const ry = 62 * s;
    const dx = (x - cx) / rx;
    const dy = (y - (baseY - 30 * s)) / ry;
    if (dx * dx + dy * dy <= 1) {
      catStartleAt = now;
      return;
    }
  }

  // Ёлка: попадаем ли внутрь силуэта
  const tree = layout.tree;
  const yFrac = (y - tree.topY) / tree.h;
  if (yFrac >= 0 && yFrac <= 1) {
    const halfPx = treeRadiusAt(yFrac) * tree.maxR;
    if (Math.abs(x - tree.cx) <= halfPx + 8) {
      garlandFlashUntil = now + 1400;
      burstAt(x, y, '#ffd166', 26, 130, 130);
      return;
    }
  }

  // Небо: фейерверк в точку клика
  if (y < layout.horizonY) {
    launchFirework(x, clamp(y, 50, layout.horizonY - 40));
    return;
  }

  // Снег на земле: снежный всполох
  burstAt(x, y, '#eaf1fb', 22, 110, 190);
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    e.preventDefault();
    fireworkNow();
  }
});

/* ---------------- Цикл ---------------- */

let lastFrameAt = performance.now();

function frame(now) {
  requestAnimationFrame(frame);
  const dt = clamp((now - lastFrameAt) / 1000, 0, 0.05);
  lastFrameAt = now;
  if (document.hidden) return;

  // Ветер и параллакс затухают к базовым значениям
  mouseWind *= Math.pow(0.35, dt);
  const pTargetX = settings.parallaxEnabled ? parTarget.x : 0;
  const pTargetY = settings.parallaxEnabled ? parTarget.y : 0;
  parCur.x = lerp(parCur.x, pTargetX, 0.045);
  parCur.y = lerp(parCur.y, pTargetY, 0.045);

  activeSnowCount = updateSnow(dt, now / 1000);
  updateSmoke(dt, computeLayout(fgOffset()));
  updateFireworks(dt, now);
  updateMeteors(dt, now);
  updateCountdown();

  draw(now);
  // Снежинки переднего плана поверх сцены
  drawSnow(activeSnowCount, true);
}

/* ---------------- Инициализация ---------------- */

resize();
generateScenery();
initSnow();
syncPanelFromSettings();

// Лёгкий приветственный фейерверк при запуске в браузере
setTimeout(fireworkNow, 900);

// Подсказка гаснет через несколько секунд
if (hintEl) {
  setTimeout(() => hintEl.classList.add('faded'), 7500);
  setTimeout(() => hintEl.remove(), 9500);
}

requestAnimationFrame(frame);

})();

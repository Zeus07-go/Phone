import { BRAND_CONFIG } from '../config/brand.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const W = 74;
const H = 66;
const SCALE = 3;
const PERIOD = 2700;

let cachedRibbons = null;

function buildRibbons() {
  if (cachedRibbons) return cachedRibbons;

  function makeLoop(d, phase, light, shade) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    const length = path.getTotalLength();
    const points = Array.from({ length: 240 }, (_, i) => {
      const s = (i / 240) * length;
      const p = path.getPointAtLength(s);
      const q = path.getPointAtLength((s + 0.55) % length);
      return { x: p.x, y: p.y, angle: Math.atan2(q.y - p.y, q.x - p.x) };
    });
    return { points, phase, light, shade };
  }

  cachedRibbons = [
    makeLoop(
      'M 24 10 C 14 5 7 12 11 21 C 15 29 27 38 43 50 C 52 58 63 62 63 51 C 63 40 53 32 41 23 C 34 17 28 12 24 10 Z',
      0,
      '255,250,232',
      '91,37,12',
    ),
    makeLoop(
      'M 53 11 C 65 6 71 14 66 25 C 62 36 48 46 34 56 C 21 65 11 58 11 48 C 12 36 25 29 40 18 C 45 14 49 12 53 11 Z',
      0.46,
      '255,212,135',
      '79,25,2',
    ),
  ];
  return cachedRibbons;
}

/**
 * Creates a self-contained animated OYE logo instance using the exact
 * ribbon-flow canvas loop clipped to the PNG alpha silhouette.
 * Call controller.destroy() when removing from the DOM to stop RAF cleanly.
 */
export function createAnimatedLogo({ variant = 'header', scheme = 'dark' } = {}) {
  const el = document.createElement('span');
  el.className = `oye-logo oye-logo--${variant}`;
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', BRAND_CONFIG.logoAlt);

  const emblem = document.createElement('span');
  emblem.className = 'oye-emblem';

  const img = document.createElement('img');
  img.className = 'oye-original-mark';
  img.alt = BRAND_CONFIG.name;
  img.decoding = 'async';

  const canvas = document.createElement('canvas');
  canvas.className = 'oye-ribbon-flow';
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  canvas.setAttribute('aria-hidden', 'true');

  emblem.appendChild(img);
  emblem.appendChild(canvas);
  el.appendChild(emblem);

  const ctx = canvas.getContext('2d');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const ribbons = buildRibbons();

  let currentScheme = null;
  let raf = 0;
  let destroyed = false;

  function drawBand(ribbon, phase, along, across, color, opacity) {
    const idx = Math.floor((((phase % 1) + 1) % 1) * ribbon.points.length);
    const p = ribbon.points[idx];
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.scale(along, across);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, `rgba(${color},${opacity})`);
    g.addColorStop(0.36, `rgba(${color},${opacity * 0.76})`);
    g.addColorStop(0.72, `rgba(${color},${opacity * 0.22})`);
    g.addColorStop(1, `rgba(${color},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  function draw(now) {
    if (!ctx || !img.naturalWidth) return;
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';

    for (const ribbon of ribbons) {
      const t = now / PERIOD + ribbon.phase;
      for (let i = 0; i < 3; i++) {
        const p = t + i / 3;
        drawBand(ribbon, p - 0.064, 9.2, 10.6, ribbon.shade, 0.45);
        drawBand(ribbon, p, 9.8, 10.7, ribbon.light, 0.82);
        drawBand(ribbon, p + 0.022, 2.8, 9.4, ribbon.light, 0.44);
      }
    }

    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(img, 0, -2, 156, (156 * img.naturalHeight) / img.naturalWidth);
    ctx.globalCompositeOperation = 'source-over';
  }

  function tick(now) {
    raf = 0;
    if (destroyed || reduced.matches || document.hidden || !el.isConnected) return;
    draw(now);
    raf = requestAnimationFrame(tick);
  }

  function sync() {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    if (destroyed || !ctx) return;
    if (reduced.matches || document.hidden || !img.naturalWidth || !el.isConnected) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    raf = requestAnimationFrame(tick);
  }

  function setScheme(nextScheme) {
    const normalized = nextScheme === 'light' ? 'light' : 'dark';
    if (currentScheme === normalized) return;
    currentScheme = normalized;
    img.src = normalized === 'light' ? BRAND_CONFIG.logoLightSrc : BRAND_CONFIG.logoDarkSrc;
  }

  img.addEventListener('load', sync);
  reduced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);

  setScheme(scheme);

  return {
    el,
    setScheme,
    sync,
    destroy() {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      img.removeEventListener('load', sync);
      reduced.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    },
  };
}

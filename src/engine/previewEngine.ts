/**
 * Shared real-time DSP preview engine (Spec 006, S1).
 *
 * Parity constants shared with the Rust exporter (S2 overlay_gen / apply_to_clip):
 *  - Gaussian blur: sigma = t * 12, radius = ceil(3*sigma), where t is the
 *    primary slider normalised to [0,1]. Preview uses sigma = 0.8 + t*11.2
 *    clamped to [0.8, 12] so catalog defaults that sit at t=0.1 still read
 *    as a visible blur; t=1 lands exactly on sigma 12 like the exporter.
 *  - Glow: luma smoothstep threshold (0.55) -> same Gaussian -> screen blend,
 *    strength scaled by vis = 0.35 + 0.65*t.
 *  - Grain: seeded deterministic noise, midtone weight w = 1 - |luma-0.5|*1.4,
 *    amplitude = (0.18 + 0.55*t) * 255, matching the exporter's grain level.
 *  - Saturation is mixed against Rec.709 luma; CDL is lift/gamma/gain plus
 *    temperature/tint channel weights and a smoothstep S-curve for contrast.
 *
 * Cache choice: the engine is synchronous (renderEffectCanvas returns an
 * HTMLCanvasElement built from cached scene canvases with real ImageData
 * kernels). The LRU "bitmap cache" therefore stores canvases (their backing
 * stores are the bitmaps); components drawImage() them, which is instant on
 * a hit. createImageBitmap() would force an async API for no visual gain at
 * 320x180 / 480x270, so synchronous canvases are used deliberately.
 *
 * Scenes are drawn directly with Canvas2D (not SVG->Image) so the sync API
 * holds; the artwork mirrors the 005 SVG scenes (portrait/city/landscape/
 * motion plus a solid-green portrait variant for keying). Zero external files.
 */
import type { EffectEntry } from "../catalog/index";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "./kernels/registry.generated";
import { resolveThumbSpec } from "./kernels/thumbs";
import { ensureKernelRenderer, isKernelRendererReady, renderKernel } from "./kernels/render";
import { ensureScenes, isSceneLoaded, sceneCanvasSync } from "./kernels/scenes";

export type SampleScene = "portrait" | "city" | "landscape" | "motion";
export type EngineScene = SampleScene | "portrait-green";
export type SliderMap = Record<string, number>;

const CACHE_CAP = 80;
const effectCache = new Map<string, HTMLCanvasElement>();
const sceneCache = new Map<string, HTMLCanvasElement>();
let tempA: HTMLCanvasElement | null = null;
let tempB: HTMLCanvasElement | null = null;

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
function getTemp(which: "a" | "b", w: number, h: number): HTMLCanvasElement {
  let c = which === "a" ? tempA : tempB;
  if (!c) { c = makeCanvas(w, h); if (which === "a") tempA = c; else tempB = c; }
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return c;
}
function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return c.getContext("2d", { willReadFrequently: true });
}
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const clamp255 = (v: number) => clamp(Math.round(v), 0, 255);
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const luma709 = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Deterministic string hash -> [0,1). */
function hash01(s: string, salt = ""): number {
  let h = 2166136261;
  const str = salt + s;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 100000) / 100000;
}
function seededRng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------- scenes ------------------------------- */

function drawScene(ctx: CanvasRenderingContext2D, scene: EngineScene, w: number, h: number): void {
  ctx.save();
  ctx.scale(w / 320, h / 180);
  if (scene === "portrait" || scene === "portrait-green") {
    const green = scene === "portrait-green";
    const bg = ctx.createLinearGradient(0, 0, 0, 180);
    if (green) { bg.addColorStop(0, "#00b140"); bg.addColorStop(1, "#00b140"); }
    else { bg.addColorStop(0, "#2b3a4a"); bg.addColorStop(1, "#141e28"); }
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 320, 180);
    if (!green) {
      const glow = ctx.createRadialGradient(160, 68, 8, 160, 68, 130);
      glow.addColorStop(0, "rgba(255,255,255,0.42)"); glow.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = glow; ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = "#fde68a"; ctx.beginPath(); ctx.arc(48, 36, 11, 0, 7); ctx.fill();
      ctx.fillStyle = "#bae6fd"; ctx.beginPath(); ctx.arc(274, 30, 8, 0, 7); ctx.fill();
      ctx.fillStyle = "rgba(14,165,233,0.55)";
      ctx.save(); ctx.translate(245, 35); ctx.rotate(0.14); ctx.fillRect(-13, -17, 26, 34); ctx.restore();
      ctx.fillStyle = "rgba(0,0,0,0.35)"; ctx.beginPath(); ctx.ellipse(160, 174, 74, 9, 0, 0, 7); ctx.fill();
    }
    ctx.fillStyle = "#2563eb";
    ctx.beginPath(); ctx.moveTo(92, 180); ctx.quadraticCurveTo(100, 134, 160, 134);
    ctx.quadraticCurveTo(220, 134, 228, 180); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#e2e8f0";
    ctx.beginPath(); ctx.moveTo(148, 112); ctx.lineTo(172, 112); ctx.lineTo(160, 130); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#d9a06b"; ctx.fillRect(150, 98, 20, 18);
    ctx.fillStyle = "#e8b88a"; ctx.beginPath(); ctx.arc(160, 80, 25, 0, 7); ctx.fill();
    ctx.fillStyle = "#3b2a1e";
    ctx.beginPath(); ctx.arc(160, 76, 26, Math.PI, 0); ctx.closePath(); ctx.fill();
    ctx.fillRect(134, 74, 52, 7);
    ctx.fillStyle = "#1f2937";
    ctx.beginPath(); ctx.arc(151, 80, 2.6, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.arc(169, 80, 2.6, 0, 7); ctx.fill();
    ctx.strokeStyle = "#9a3412"; ctx.lineWidth = 2.4; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(152, 94); ctx.quadraticCurveTo(160, 100, 168, 94); ctx.stroke();
  } else if (scene === "city") {
    const sky = ctx.createLinearGradient(0, 0, 0, 180);
    sky.addColorStop(0, "#0b1026"); sky.addColorStop(0.65, "#312e81"); sky.addColorStop(1, "#7c2d12");
    ctx.fillStyle = sky; ctx.fillRect(0, 0, 320, 180);
    ctx.fillStyle = "rgba(226,232,240,0.9)"; ctx.beginPath(); ctx.arc(272, 28, 13, 0, 7); ctx.fill();
    const rng = seededRng(4242);
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < 26; i++) { ctx.globalAlpha = 0.4 + rng() * 0.5; ctx.fillRect(rng() * 320, rng() * 60, 1.8, 1.8); }
    ctx.globalAlpha = 1;
    const buildings = [
      { x: 6, w: 36, h: 92 }, { x: 46, w: 26, h: 62 }, { x: 76, w: 42, h: 118 }, { x: 122, w: 30, h: 80 },
      { x: 156, w: 46, h: 132 }, { x: 206, w: 28, h: 72 }, { x: 238, w: 40, h: 104 }, { x: 282, w: 32, h: 84 },
    ];
    buildings.forEach((b, bi) => {
      ctx.fillStyle = bi % 2 ? "#020617" : "#111827"; ctx.fillRect(b.x, 180 - b.h, b.w, b.h);
      const rows = Math.floor(b.h / 14), cols = Math.max(1, Math.floor(b.w / 11));
      for (let ry = 0; ry < rows; ry++) for (let rx = 0; rx < cols; rx++) {
        const lit = (bi * 7 + ry * 13 + rx * 5) % 3 !== 0;
        ctx.fillStyle = lit ? ((bi + ry + rx) % 4 === 0 ? "#38bdf8" : "#fbbf24") : "#1f2937";
        ctx.fillRect(b.x + 4 + rx * 11, 180 - b.h + 6 + ry * 14, 5, 7);
      }
    });
    ctx.strokeStyle = "#f472b6"; ctx.lineWidth = 2; ctx.strokeRect(80, 66, 34, 14);
    ctx.fillStyle = "#f9a8d4"; ctx.font = "700 9px sans-serif"; ctx.fillText("FX", 86, 77);
    ctx.strokeStyle = "#22d3ee"; ctx.strokeRect(214, 96, 30, 12);
    ctx.fillStyle = "#67e8f9"; ctx.font = "700 8px sans-serif"; ctx.fillText("BAR", 219, 105);
    ctx.fillStyle = "#020617"; ctx.fillRect(0, 172, 320, 8);
  } else if (scene === "landscape") {
    const sky = ctx.createLinearGradient(0, 0, 0, 180);
    sky.addColorStop(0, "#312e81"); sky.addColorStop(0.45, "#ec4899"); sky.addColorStop(0.75, "#f59e0b"); sky.addColorStop(1, "#fde68a");
    ctx.fillStyle = sky; ctx.fillRect(0, 0, 320, 180);
    ctx.fillStyle = "#fde68a"; ctx.beginPath(); ctx.arc(232, 104, 21, 0, 7); ctx.fill();
    const poly = (pts: number[][], fill: string) => {
      ctx.fillStyle = fill; ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
      ctx.closePath(); ctx.fill();
    };
    poly([[0, 128], [62, 64], [118, 128]], "#475569");
    poly([[82, 132], [156, 48], [232, 132]], "#334155");
    poly([[142, 132], [168, 86], [196, 132]], "#e2e8f0");
    poly([[188, 134], [262, 70], [320, 134]], "#1e293b");
    const lake = ctx.createLinearGradient(0, 132, 0, 180);
    lake.addColorStop(0, "rgba(245,158,11,0.85)"); lake.addColorStop(1, "#0c4a6e");
    ctx.fillStyle = lake; ctx.fillRect(0, 132, 320, 48);
    ctx.fillStyle = "rgba(253,230,138,0.7)"; ctx.fillRect(208, 136, 48, 4);
    ctx.fillStyle = "rgba(253,230,138,0.5)"; ctx.fillRect(216, 146, 32, 3);
    ctx.fillStyle = "rgba(253,230,138,0.35)"; ctx.fillRect(224, 154, 18, 3);
  } else {
    ctx.fillStyle = "#111827"; ctx.fillRect(0, 0, 320, 180);
    ctx.save(); ctx.translate(160, 90); ctx.rotate(-0.314);
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = i % 2 ? "#f59e0b" : "#e5e7eb"; ctx.globalAlpha = 0.28 + i * 0.09;
      ctx.fillRect(-230 + i * 62, -120, i % 2 ? 16 : 30, 240);
    }
    ctx.restore(); ctx.globalAlpha = 1;
    ctx.fillStyle = "#ffffff"; ctx.font = "italic 900 46px sans-serif"; ctx.fillText("MOTION", 22, 104);
    ctx.fillStyle = "#f59e0b"; ctx.fillRect(24, 116, 150, 6);
  }
  ctx.restore();
}

export function getSceneCanvas(scene: EngineScene, w = 320, h = 180): HTMLCanvasElement {
  const key = `${scene}|${w}x${h}`;
  const hit = sceneCache.get(key);
  if (hit) return hit;
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c);
  if (ctx) drawScene(ctx, scene, w, h);
  sceneCache.set(key, c);
  return c;
}

/** Draw a scene into an existing canvas (e.g. the 48x27 header thumbnail). */
export function drawSceneInto(canvas: HTMLCanvasElement, scene: EngineScene): void {
  const ctx = ctx2d(canvas);
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(getSceneCanvas(scene, 320, 180), 0, 0, canvas.width, canvas.height);
}

/* --------------------------- slider helpers --------------------------- */

export function primaryT(effect: EffectEntry, sliders: SliderMap): number {
  const s = effect.parametric_sliders?.[0];
  if (!s) return 0.7;
  const v = sliders[s.name] !== undefined ? sliders[s.name] : s.default;
  return clamp((v - s.min) / (s.max - s.min), 0, 1);
}
function sliderRaw(effect: EffectEntry, sliders: SliderMap, name: string, fallback: number): number {
  if (sliders[name] !== undefined) return sliders[name];
  const s = effect.parametric_sliders?.find((x) => x.name === name);
  return s ? s.default : fallback;
}
function sliderT(effect: EffectEntry, sliders: SliderMap, name: string): number {
  const s = effect.parametric_sliders?.find((x) => x.name === name);
  if (!s) return 0.7;
  const v = sliders[name] !== undefined ? sliders[name] : s.default;
  return clamp((v - s.min) / (s.max - s.min), 0, 1);
}
export function paramsKeyOf(sliders: SliderMap): string {
  return Object.keys(sliders).sort().map((k) => `${k}=${Math.round(sliders[k] * 100) / 100}`).join(",");
}
function defaultsOf(effect: EffectEntry): SliderMap {
  const out: SliderMap = {};
  effect.parametric_sliders?.forEach((s) => { out[s.name] = s.default; });
  return out;
}

/* ------------------------------ kernels ------------------------------- */

function snapshotOf(ctx: CanvasRenderingContext2D, w: number, h: number, which: "a" | "b"): HTMLCanvasElement {
  const t = getTemp(which, w, h);
  const tc = ctx2d(t);
  if (tc) tc.drawImage(ctx.canvas, 0, 0);
  return t;
}

function separableBlur(ctx: CanvasRenderingContext2D, w: number, h: number, kernel: number[]): void {
  const r = (kernel.length - 1) / 2;
  if (r < 1) return;
  const src = ctx.getImageData(0, 0, w, h).data;
  const tmp = new Uint8ClampedArray(src.length);
  const dst = new Uint8ClampedArray(src.length);
  const idx = (x: number, y: number) => (clamp(Math.round(y), 0, h - 1) * w + clamp(Math.round(x), 0, w - 1)) * 4;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let R = 0, G = 0, B = 0, A = 0;
    for (let k = -r; k <= r; k++) { const i = idx(x + k, y), kw = kernel[k + r]; R += src[i] * kw; G += src[i + 1] * kw; B += src[i + 2] * kw; A += src[i + 3] * kw; }
    const o = (y * w + x) * 4; tmp[o] = R; tmp[o + 1] = G; tmp[o + 2] = B; tmp[o + 3] = A;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let R = 0, G = 0, B = 0, A = 0;
    for (let k = -r; k <= r; k++) { const i = idx(x, y + k), kw = kernel[k + r]; R += tmp[i] * kw; G += tmp[i + 1] * kw; B += tmp[i + 2] * kw; A += tmp[i + 3] * kw; }
    const o = (y * w + x) * 4; dst[o] = R; dst[o + 1] = G; dst[o + 2] = B; dst[o + 3] = A;
  }
  ctx.putImageData(new ImageData(dst, w, h), 0, 0);
}
function gaussianKernel(sigma: number): number[] {
  if (sigma < 0.15) return [1];
  const r = Math.ceil(3 * sigma), k: number[] = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); sum += v; }
  return k.map((v) => v / sum);
}
const gaussianBlur = (ctx: CanvasRenderingContext2D, w: number, h: number, sigma: number) =>
  separableBlur(ctx, w, h, gaussianKernel(sigma));
function boxBlur(ctx: CanvasRenderingContext2D, w: number, h: number, radius: number): void {
  const r = Math.max(1, Math.round(radius)), k = new Array(2 * r + 1).fill(1 / (2 * r + 1));
  separableBlur(ctx, w, h, k);
}
function directionalBlur(ctx: CanvasRenderingContext2D, w: number, h: number, angleDeg: number, length: number): void {
  const steps = clamp(Math.round(length), 1, 44);
  if (steps < 2) return;
  const a = (angleDeg * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a);
  const src = ctx.getImageData(0, 0, w, h).data;
  const dst = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let R = 0, G = 0, B = 0;
    for (let s = 0; s < steps; s++) {
      const off = (s / (steps - 1) - 0.5) * length;
      const sx = clamp(Math.round(x + dx * off), 0, w - 1), sy = clamp(Math.round(y + dy * off), 0, h - 1);
      const i = (sy * w + sx) * 4; R += src[i]; G += src[i + 1]; B += src[i + 2];
    }
    const o = (y * w + x) * 4; dst[o] = R / steps; dst[o + 1] = G / steps; dst[o + 2] = B / steps; dst[o + 3] = 255;
  }
  ctx.putImageData(new ImageData(dst, w, h), 0, 0);
}
function radialBlur(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number): void {
  const src = ctx.getImageData(0, 0, w, h).data;
  const dst = new Uint8ClampedArray(src.length);
  const cx = w / 2, cy = h / 2, steps = 10;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1;
    let R = 0, G = 0, B = 0;
    for (let s = 0; s < steps; s++) {
      const f = (s / (steps - 1) - 0.5) * amount * 0.35;
      const sx = clamp(Math.round(x + (dx / d) * f), 0, w - 1), sy = clamp(Math.round(y + (dy / d) * f), 0, h - 1);
      const i = (sy * w + sx) * 4; R += src[i]; G += src[i + 1]; B += src[i + 2];
    }
    const o = (y * w + x) * 4; dst[o] = R / steps; dst[o + 1] = G / steps; dst[o + 2] = B / steps; dst[o + 3] = 255;
  }
  ctx.putImageData(new ImageData(dst, w, h), 0, 0);
}

type RgbFn = (r: number, g: number, b: number, x: number, y: number) => [number, number, number];
function pointOp(ctx: CanvasRenderingContext2D, w: number, h: number, fn: RgbFn): void {
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const [R, G, B] = fn(d[i], d[i + 1], d[i + 2], x, y);
    d[i] = clamp255(R); d[i + 1] = clamp255(G); d[i + 2] = clamp255(B);
  }
  ctx.putImageData(img, 0, 0);
}

function hueRotateRgb(r: number, g: number, b: number, deg: number): [number, number, number] {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [
    (0.213 + 0.787 * c - 0.213 * s) * r + (0.715 - 0.715 * c - 0.715 * s) * g + (0.072 - 0.072 * c + 0.928 * s) * b,
    (0.213 - 0.213 * c + 0.787 * s) * r + (0.715 + 0.285 * c + 0.143 * s) * g + (0.072 - 0.072 * c - 0.283 * s) * b,
    (0.213 - 0.213 * c - 0.213 * s) * r + (0.715 - 0.715 * c + 0.715 * s) * g + (0.072 + 0.928 * c + 0.072 * s) * b,
  ];
}
function sepiaRgb(r: number, g: number, b: number, amt: number): [number, number, number] {
  const R = 0.393 * r + 0.769 * g + 0.189 * b, G = 0.349 * r + 0.686 * g + 0.168 * b, B = 0.272 * r + 0.534 * g + 0.131 * b;
  return [r + (R - r) * amt, g + (G - g) * amt, b + (B - b) * amt];
}
function saturateRgb(r: number, g: number, b: number, f: number): [number, number, number] {
  const l = luma709(r, g, b);
  return [l + (r - l) * f, l + (g - l) * f, l + (b - l) * f];
}

interface CdlOpts { lift?: number; gain?: number; gamma?: number; temp?: number; tint?: number; sat?: number; contrast?: number; }
function cdlOp(ctx: CanvasRenderingContext2D, w: number, h: number, o: CdlOpts): void {
  const lift = o.lift ?? 0, gain = o.gain ?? 1, gamma = o.gamma ?? 1;
  const temp = o.temp ?? 0, tint = o.tint ?? 0, sat = o.sat ?? 1, con = o.contrast ?? 0;
  pointOp(ctx, w, h, (r0, g0, b0) => {
    let r = Math.pow(clamp(r0 / 255, 0, 1), 1 / gamma) * gain + lift;
    let g = Math.pow(clamp(g0 / 255, 0, 1), 1 / gamma) * gain + lift;
    let b = Math.pow(clamp(b0 / 255, 0, 1), 1 / gamma) * gain + lift;
    r *= 1 + temp * 0.35; b *= 1 - temp * 0.35; g *= 1 + tint * 0.22; r *= 1 - tint * 0.08;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat;
    const sc = (v: number) => { const vv = clamp(v, 0, 1); return vv + (vv * vv * (3 - 2 * vv) - vv) * con; };
    return [sc(r) * 255, sc(g) * 255, sc(b) * 255];
  });
}

function glowOp(ctx: CanvasRenderingContext2D, w: number, h: number, strength: number, sigma: number, threshold: number, tint?: [number, number, number]): void {
  const src = ctx.getImageData(0, 0, w, h).data;
  const glowC = getTemp("b", w, h);
  const gctx = ctx2d(glowC); if (!gctx) return;
  const gimg = gctx.createImageData(w, h), gd = gimg.data;
  for (let i = 0; i < src.length; i += 4) {
    const lum = luma709(src[i], src[i + 1], src[i + 2]) / 255;
    const e = smoothstep(threshold, 1, lum);
    gd[i] = tint ? tint[0] : src[i]; gd[i + 1] = tint ? tint[1] : src[i + 1]; gd[i + 2] = tint ? tint[2] : src[i + 2];
    gd[i] *= e; gd[i + 1] *= e; gd[i + 2] *= e; gd[i + 3] = 255;
  }
  gctx.putImageData(gimg, 0, 0);
  gaussianBlur(gctx, w, h, Math.max(0.6, sigma));
  const gd2 = gctx.getImageData(0, 0, w, h).data;
  const out = ctx.createImageData(w, h), od = out.data;
  for (let i = 0; i < src.length; i += 4) {
    const s = clamp(strength, 0, 2);
    od[i] = 255 - ((255 - src[i]) * (255 - gd2[i] * s)) / 255;
    od[i + 1] = 255 - ((255 - src[i + 1]) * (255 - gd2[i + 1] * s)) / 255;
    od[i + 2] = 255 - ((255 - src[i + 2]) * (255 - gd2[i + 2] * s)) / 255;
    od[i + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
}

function bilinear(d: Uint8ClampedArray, w: number, h: number, x: number, y: number, ch: number): number {
  const x0 = clamp(Math.floor(x), 0, w - 1), x1 = clamp(x0 + 1, 0, w - 1);
  const y0 = clamp(Math.floor(y), 0, h - 1), y1 = clamp(y0 + 1, 0, h - 1);
  const fx = clamp(x - x0, 0, 1), fy = clamp(y - y0, 0, 1);
  const a = d[(y0 * w + x0) * 4 + ch], b = d[(y0 * w + x1) * 4 + ch];
  const c = d[(y1 * w + x0) * 4 + ch], e = d[(y1 * w + x1) * 4 + ch];
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + e * fx * fy;
}
function warpOp(ctx: CanvasRenderingContext2D, w: number, h: number, map: (x: number, y: number) => [number, number]): void {
  const src = ctx.getImageData(0, 0, w, h).data;
  const dst = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [sx, sy] = map(x, y), o = (y * w + x) * 4;
    dst[o] = bilinear(src, w, h, sx, sy, 0); dst[o + 1] = bilinear(src, w, h, sx, sy, 1); dst[o + 2] = bilinear(src, w, h, sx, sy, 2); dst[o + 3] = 255;
  }
  ctx.putImageData(new ImageData(dst, w, h), 0, 0);
}
const brownConrady = (k1: number, k2 = 0) => (x: number, y: number, w: number, h: number): [number, number] => {
  const xn = (x - w / 2) / (w / 2), yn = (y - h / 2) / (h / 2);
  const r2 = xn * xn + yn * yn, f = 1 + k1 * r2 + k2 * r2 * r2;
  return [w / 2 + (x - w / 2) * f, h / 2 + (y - h / 2) * f];
};
const swirlMap = (angle: number) => (x: number, y: number, w: number, h: number): [number, number] => {
  const cx = w / 2, cy = h / 2, dx = x - cx, dy = y - cy;
  const r2 = (dx * dx + dy * dy) / ((Math.min(w, h) / 2) ** 2);
  const th = angle * Math.exp(-r2 * 1.6), c = Math.cos(th), s = Math.sin(th);
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
};

function chromaticOp(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number, radial: boolean): void {
  const src = ctx.getImageData(0, 0, w, h).data;
  const dst = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let ox = amount, oy = 0;
    if (radial) {
      const nx = (x - w / 2) / (w / 2), ny = (y - h / 2) / (h / 2), r2 = nx * nx + ny * ny;
      ox = nx * amount * r2 * 2; oy = ny * amount * r2 * 2;
    }
    const o = (y * w + x) * 4;
    dst[o] = bilinear(src, w, h, x + ox, y + oy, 0);
    dst[o + 1] = bilinear(src, w, h, x, y, 1);
    dst[o + 2] = bilinear(src, w, h, x - ox, y - oy, 2);
    dst[o + 3] = 255;
  }
  ctx.putImageData(new ImageData(dst, w, h), 0, 0);
}

function glitchOp(ctx: CanvasRenderingContext2D, w: number, h: number, strength: number, seed: number): void {
  const src = ctx.getImageData(0, 0, w, h).data;
  const dst = new Uint8ClampedArray(src.length);
  const rng = seededRng(seed);
  const rowShift = new Float32Array(h), rowChan = new Int32Array(h);
  for (let y = 0; y < h; y++) {
    if (rng() < strength * 0.5) rowShift[y] = (rng() * 2 - 1) * strength * 46;
    rowChan[y] = Math.round((rng() * 2 - 1) * strength * 4);
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, sh = rowShift[y], ch = rowChan[y];
    const wrap = (v: number) => ((Math.round(v) % w) + w) % w;
    dst[o] = src[(y * w + wrap(x - sh - ch)) * 4];
    dst[o + 1] = src[(y * w + wrap(x - sh)) * 4 + 1];
    dst[o + 2] = src[(y * w + wrap(x - sh + ch)) * 4 + 2];
    dst[o + 3] = 255;
  }
  ctx.putImageData(new ImageData(dst, w, h), 0, 0);
}

function grainOp(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number, seed: number, color: boolean): void {
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  const rng = seededRng(seed);
  for (let i = 0; i < d.length; i += 4) {
    const lum = luma709(d[i], d[i + 1], d[i + 2]) / 255;
    const mid = clamp(1 - Math.abs(lum - 0.5) * 1.4, 0.15, 1);
    const n = (rng() * 2 - 1) * amount * 255 * (0.35 + 0.65 * mid);
    if (color) {
      d[i] = clamp255(d[i] + n * (0.6 + rng() * 0.4));
      d[i + 1] = clamp255(d[i + 1] + n * (0.6 + rng() * 0.4));
      d[i + 2] = clamp255(d[i + 2] + n * (0.6 + rng() * 0.4));
    } else {
      d[i] = clamp255(d[i] + n); d[i + 1] = clamp255(d[i + 1] + n); d[i + 2] = clamp255(d[i + 2] + n);
    }
  }
  ctx.putImageData(img, 0, 0);
}

function posterizeOp(ctx: CanvasRenderingContext2D, w: number, h: number, levels: number): void {
  const L = clamp(Math.round(levels), 2, 32), steps = L - 1;
  pointOp(ctx, w, h, (r, g, b) => [
    (Math.round((r / 255) * steps) / steps) * 255,
    (Math.round((g / 255) * steps) / steps) * 255,
    (Math.round((b / 255) * steps) / steps) * 255,
  ]);
}

function sobelLuma(data: Uint8ClampedArray, w: number, h: number): Float32Array {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = luma709(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
  return lum;
}
function sobelMag(lum: Float32Array, w: number, h: number, x: number, y: number): number {
  const at = (xx: number, yy: number) => lum[clamp(yy, 0, h - 1) * w + clamp(xx, 0, w - 1)];
  const gx = -at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1) + at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1);
  const gy = -at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1) + at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1);
  return Math.hypot(gx, gy);
}
function sobelEdgeOp(ctx: CanvasRenderingContext2D, w: number, h: number, mode: "edge" | "sketch", gain: number): void {
  const data = ctx.getImageData(0, 0, w, h).data;
  const lum = sobelLuma(data, w, h);
  const img = ctx.createImageData(w, h), d = img.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const m = clamp(sobelMag(lum, w, h, x, y) * gain, 0, 255);
    const o = (y * w + x) * 4;
    if (mode === "edge") { d[o] = d[o + 1] = d[o + 2] = m; }
    else { const v = 255 - m; d[o] = v; d[o + 1] = v; d[o + 2] = v; }
    d[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}
function embossOp(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const data = ctx.getImageData(0, 0, w, h).data;
  const lum = sobelLuma(data, w, h);
  const img = ctx.createImageData(w, h), d = img.data;
  const at = (x: number, y: number) => lum[clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = clamp255(128 + (-2 * at(x - 1, y - 1) - at(x, y - 1) + at(x - 1, y + 1) + at(x + 1, y - 1) + at(x + 1, y) + 2 * at(x + 1, y + 1)) * 0.55);
    const o = (y * w + x) * 4; d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function vignetteOp(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number): void {
  pointOp(ctx, w, h, (r, g, b, x, y) => {
    const nx = (x - w / 2) / (w / 2), ny = (y - h / 2) / (h / 2);
    const dist = Math.hypot(nx, ny) / Math.SQRT2;
    const f = 1 - amount * smoothstep(0.45, 0.98, dist) * 0.88;
    return [r * f, g * f, b * f];
  });
}

function pixelateOp(ctx: CanvasRenderingContext2D, w: number, h: number, block: number): void {
  const b = clamp(Math.round(block), 2, 32);
  const snap = snapshotOf(ctx, w, h, "a");
  const small = getTemp("b", Math.max(2, Math.round(w / b)), Math.max(2, Math.round(h / b)));
  const sctx = ctx2d(small); if (!sctx) return;
  sctx.imageSmoothingEnabled = true; sctx.clearRect(0, 0, small.width, small.height);
  sctx.drawImage(snap, 0, 0, small.width, small.height);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, w, h); ctx.drawImage(small, 0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
}

function halftoneOp(ctx: CanvasRenderingContext2D, w: number, h: number, cell: number): void {
  const data = ctx.getImageData(0, 0, w, h).data;
  const lum = sobelLuma(data, w, h);
  const cs = clamp(Math.round(cell), 4, 24);
  const cols = Math.ceil(w / cs), rows = Math.ceil(h / cs);
  const avg = new Float32Array(cols * rows);
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
    let s = 0, n = 0;
    for (let y = cy * cs; y < Math.min(h, (cy + 1) * cs); y++) for (let x = cx * cs; x < Math.min(w, (cx + 1) * cs); x++) { s += lum[y * w + x]; n++; }
    avg[cy * cols + cx] = n ? s / n : 128;
  }
  const img = ctx.createImageData(w, h), d = img.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const cx = Math.floor(x / cs), cy = Math.floor(y / cs);
    const ccx = cx * cs + cs / 2, ccy = cy * cs + cs / 2;
    const rad = (cs / 2) * (1 - avg[cy * cols + cx] / 255);
    const inside = Math.hypot(x - ccx, y - ccy) <= rad;
    const o = (y * w + x) * 4;
    if (inside) { d[o] = 30; d[o + 1] = 41; d[o + 2] = 82; } else { d[o] = 240; d[o + 1] = 244; d[o + 2] = 248; }
    d[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function scanlinesOp(ctx: CanvasRenderingContext2D, w: number, h: number, gap: number, alpha: number): void {
  pointOp(ctx, w, h, (r, g, b, _x, y) => {
    const f = y % Math.max(2, Math.round(gap)) === Math.max(2, Math.round(gap)) - 1 ? 1 - alpha : 1;
    return [r * f, g * f, b * f];
  });
}

function checkerFill(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const s = Math.max(6, Math.round(w / 24));
  for (let y = 0; y < h; y += s) for (let x = 0; x < w; x += s) {
    ctx.fillStyle = ((x / s + y / s) | 0) % 2 ? "#3a3f4a" : "#9aa1ad";
    ctx.fillRect(x, y, s, s);
  }
}

function chromaKeyOp(ctx: CanvasRenderingContext2D, w: number, h: number, softness: number, mode: "chroma" | "luma"): void {
  const src = snapshotOf(ctx, w, h, "a").getContext("2d", { willReadFrequently: true })?.getImageData(0, 0, w, h).data;
  if (!src) return;
  const img = ctx.createImageData(w, h), d = img.data;
  const s = Math.max(6, Math.round(w / 24));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, r = src[i], g = src[i + 1], b = src[i + 2];
    let alpha: number;
    if (mode === "luma") {
      alpha = smoothstep(0.35, 0.75, luma709(r, g, b) / 255);
    } else {
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      const dist = Math.hypot(cb - 43.6, cr - 21.2);
      const greenDom = g - (r + b) / 2;
      const lo = 26 + softness * 20, hi = lo + 34 + softness * 30;
      alpha = smoothstep(lo, hi, dist) * (greenDom > 18 ? smoothstep(18, 60, dist + greenDom * 0.4) * 0.4 + 0.4 : 1);
      alpha = clamp(alpha, 0, 1);
    }
    const chk = ((Math.floor(x / s) + Math.floor(y / s)) % 2) ? 58 : 154;
    const gg = Math.round(g * alpha + (g - (r + b) / 2 > 20 ? (r + b) / 2 : g) * (1 - alpha) * 0.4);
    d[i] = r * alpha + chk * (1 - alpha);
    d[i + 1] = gg * alpha + chk * (1 - alpha);
    d[i + 2] = b * alpha + chk * (1 - alpha);
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function maskEllipseOp(ctx: CanvasRenderingContext2D, w: number, h: number, cx: number, cy: number, rx: number, ry: number, feather: number): void {
  const src = ctx.getImageData(0, 0, w, h).data;
  const img = ctx.createImageData(w, h), d = img.data;
  const s = Math.max(6, Math.round(w / 24));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const nx = (x - cx) / rx, ny = (y - cy) / ry;
    const inside = smoothstep(1 + feather, 1 - feather, Math.hypot(nx, ny));
    const chk = ((Math.floor(x / s) + Math.floor(y / s)) % 2) ? 58 : 154;
    const i = (y * w + x) * 4;
    d[i] = src[i] * inside + chk * (1 - inside);
    d[i + 1] = src[i + 1] * inside + chk * (1 - inside);
    d[i + 2] = src[i + 2] * inside + chk * (1 - inside);
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function transformOp(
  ctx: CanvasRenderingContext2D, w: number, h: number,
  o: { scale?: number; rotateDeg?: number; tx?: number; ty?: number; flipX?: boolean; flipY?: boolean; skewX?: number }
): void {
  const snap = snapshotOf(ctx, w, h, "a");
  ctx.save();
  ctx.fillStyle = "#000000"; ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2 + (o.tx ?? 0), h / 2 + (o.ty ?? 0));
  if (o.rotateDeg) ctx.rotate((o.rotateDeg * Math.PI) / 180);
  if (o.skewX) ctx.transform(1, 0, o.skewX, 1, 0, 0);
  ctx.scale((o.flipX ? -1 : 1) * (o.scale ?? 1), (o.flipY ? -1 : 1) * (o.scale ?? 1));
  ctx.drawImage(snap, -w / 2, -h / 2, w, h);
  ctx.restore();
}

function echoOp(ctx: CanvasRenderingContext2D, w: number, h: number, count: number, dx: number, dy: number): void {
  // Ghost copies are composited OVER the base at low alpha (screen blend) —
  // echoes under an opaque full-frame scene would be invisible.
  const snap = snapshotOf(ctx, w, h, "a");
  const n = clamp(Math.round(count), 1, 6);
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let i = n - 1; i >= 1; i--) {
    ctx.globalAlpha = Math.max(0.1, 0.34 - i * 0.045);
    ctx.drawImage(snap, dx * i, dy * i);
  }
  ctx.restore();
}

function silhouetteCanvas(w: number, h: number, color: string, blurSigma: number): HTMLCanvasElement {
  const src = getTemp("a", w, h);
  const c = makeCanvas(w, h);
  const sctx = ctx2d(c); if (!sctx) return c;
  sctx.drawImage(src, 0, 0);
  sctx.globalCompositeOperation = "source-in";
  sctx.fillStyle = color; sctx.fillRect(0, 0, w, h);
  sctx.globalCompositeOperation = "source-over";
  if (blurSigma > 0.3) gaussianBlur(sctx, w, h, blurSigma);
  return c;
}
function shadowOp(ctx: CanvasRenderingContext2D, w: number, h: number, color: string, dx: number, dy: number, blur: number, alpha: number, steps = 1): void {
  // The scene is an opaque full frame, so a subject-alpha shadow behind it
  // would be hidden. Instead the blurred dark silhouette is composited OVER
  // the frame at partial alpha, offset toward (dx,dy): coverage darkens
  // most on the shadow side and falls off smoothly through the blur — the
  // standard full-frame approximation of a drop/long shadow. `steps`
  // layers build the long-shadow gradient.
  snapshotOf(ctx, w, h, "a"); // populates tempA, which silhouetteCanvas reads
  const sil = silhouetteCanvas(w, h, color, blur);
  ctx.save();
  for (let i = steps; i >= 1; i--) {
    ctx.globalAlpha = clamp(alpha, 0, 1) * (steps === 1 ? 0.55 : 0.5 - (i - 1) / (steps + 2));
    ctx.drawImage(sil, dx * i, dy * i);
  }
  ctx.restore();
}
function outlineOp(ctx: CanvasRenderingContext2D, w: number, h: number, color: string, width: number): void {
  // Edge-tinted outline (Sobel magnitude blended toward the outline colour),
  // which reads on a full-frame scene the way a subject stroke would.
  const rgb = color.includes("255,255,255") ? [255, 255, 255] : [34, 211, 238];
  const data = ctx.getImageData(0, 0, w, h).data;
  const lum = sobelLuma(data, w, h);
  const img = ctx.createImageData(w, h), d = img.data;
  const gain = 0.5 + clamp(width, 1, 6) * 0.22;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    const m = clamp(sobelMag(lum, w, h, x, y) * 0.012 * gain, 0, 0.85);
    d[o] = data[o] + (rgb[0] - data[o]) * m;
    d[o + 1] = data[o + 1] + (rgb[1] - data[o + 1]) * m;
    d[o + 2] = data[o + 2] + (rgb[2] - data[o + 2]) * m;
    d[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

/* ------------------------- generator overlays ------------------------- */

function drawGeneratorOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, id: string, vis: number): void {
  const seed = Math.round(hash01(id, "gen") * 100000) + 7;
  const rng = seededRng(seed);
  const u = w / 320, v = h / 180;
  ctx.save(); ctx.scale(u, v);
  if (id === "generators_lightning") {
    ctx.strokeStyle = "#fef9c3"; ctx.lineWidth = 5; ctx.lineJoin = "round"; ctx.shadowColor = "#fde68a"; ctx.shadowBlur = 12;
    ctx.beginPath(); ctx.moveTo(196, 4); ctx.lineTo(158, 74); ctx.lineTo(186, 78); ctx.lineTo(128, 168); ctx.stroke();
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(196, 4); ctx.lineTo(158, 74); ctx.lineTo(186, 78); ctx.lineTo(128, 168); ctx.stroke();
    ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const bx = 150 + rng() * 50, by = 50 + rng() * 60;
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx - 18 - rng() * 22, by + 22 + rng() * 26); ctx.stroke();
    }
  } else if (id === "generators_fire") {
    const g = ctx.createRadialGradient(160, 185, 10, 160, 185, 150);
    g.addColorStop(0, "rgba(249,115,22,0.9)"); g.addColorStop(0.55, "rgba(220,38,38,0.45)"); g.addColorStop(1, "rgba(220,38,38,0)");
    ctx.globalAlpha = 0.35 + vis * 0.6; ctx.fillStyle = g; ctx.fillRect(0, 0, 320, 180);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#fbbf24";
    for (let i = 0; i < 22; i++) { ctx.beginPath(); ctx.arc(90 + rng() * 140, 150 - rng() * 70, 1 + rng() * 2.4, 0, 7); ctx.fill(); }
  } else if (id === "generators_smoke") {
    ctx.fillStyle = "rgba(180,190,205,0.5)";
    for (let i = 0; i < 14; i++) {
      const x = 40 + rng() * 240, y = 130 - rng() * 110, r = 12 + rng() * 26;
      const g = ctx.createRadialGradient(x, y, 2, x, y, r);
      g.addColorStop(0, "rgba(200,208,220,0.35)"); g.addColorStop(1, "rgba(200,208,220,0)");
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    }
  } else if (id === "generators_rain") {
    ctx.strokeStyle = "rgba(186,230,253,0.75)"; ctx.lineWidth = 1.4;
    for (let i = 0; i < 70; i++) {
      const x = rng() * 340, y = rng() * 180;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 4, y + 11); ctx.stroke();
    }
  } else if (id === "generators_snow") {
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < 80; i++) { ctx.globalAlpha = 0.5 + rng() * 0.5; ctx.beginPath(); ctx.arc(rng() * 320, rng() * 180, 0.8 + rng() * 1.8, 0, 7); ctx.fill(); }
    ctx.globalAlpha = 1;
  } else if (id === "generators_particles") {
    const cols = ["#fbbf24", "#38bdf8", "#f472b6", "#a3e635", "#ffffff"];
    for (let i = 0; i < 110; i++) {
      ctx.fillStyle = cols[Math.floor(rng() * cols.length)];
      ctx.globalAlpha = 0.4 + rng() * 0.6;
      ctx.beginPath(); ctx.arc(rng() * 320, rng() * 180, 0.7 + rng() * 2.2, 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else if (id === "generators_audio_spectrum" || id === "generators_equalizer") {
    const bars = id === "generators_equalizer" ? 18 : 32;
    const bw = 320 / bars;
    for (let i = 0; i < bars; i++) {
      const bh = (0.18 + rng() * 0.72) * 130 * vis;
      ctx.fillStyle = i % 3 === 0 ? "#f59e0b" : i % 3 === 1 ? "#22d3ee" : "#a78bfa";
      ctx.globalAlpha = 0.85; ctx.fillRect(i * bw + 1, 180 - bh, bw - 2, bh);
    }
    ctx.globalAlpha = 1;
  } else if (id === "generators_audio_waveform") {
    ctx.strokeStyle = "#22d3ee"; ctx.lineWidth = 2.5; ctx.beginPath();
    for (let x = 0; x <= 320; x += 4) {
      const y = 90 + Math.sin(x * 0.05) * 34 * vis + (rng() - 0.5) * 10;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  } else if (id === "generators_countdown") {
    ctx.fillStyle = "#fbbf24"; ctx.font = "700 34px monospace"; ctx.textAlign = "center";
    ctx.shadowColor = "rgba(251,191,36,0.8)"; ctx.shadowBlur = 12;
    ctx.fillText("00:00:12:07", 160, 102); ctx.shadowBlur = 0; ctx.textAlign = "left";
  } else if (id === "generators_timecode") {
    ctx.fillStyle = "#f8fafc"; ctx.font = "700 15px monospace"; ctx.shadowColor = "#000"; ctx.shadowBlur = 4;
    ctx.fillText("TC 01:23:45:09", 320 - 118, 172); ctx.shadowBlur = 0;
  } else if (id === "generators_grid") {
    ctx.strokeStyle = "rgba(125,211,252,0.4)"; ctx.lineWidth = 1;
    for (let x = 0; x <= 320; x += 20) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 180); ctx.stroke(); }
    for (let y = 0; y <= 180; y += 20) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(320, y); ctx.stroke(); }
  } else if (id === "generators_colour_generator") {
    ctx.globalCompositeOperation = "screen"; ctx.globalAlpha = 0.35 + vis * 0.4;
    ctx.fillStyle = "#7dd3fc"; ctx.fillRect(0, 0, 320, 180);
    ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
  } else if (id === "generators_gradient_generator") {
    const g = ctx.createLinearGradient(0, 0, 320, 180);
    g.addColorStop(0, "rgba(236,72,153,0.5)"); g.addColorStop(1, "rgba(34,211,238,0.5)");
    ctx.globalCompositeOperation = "overlay"; ctx.fillStyle = g; ctx.fillRect(0, 0, 320, 180);
    ctx.globalCompositeOperation = "source-over";
  } else if (id === "generators_fractal_generator") {
    ctx.strokeStyle = "#a78bfa"; ctx.lineWidth = 1.6;
    for (let i = 0; i < 9; i++) {
      ctx.save(); ctx.translate(160, 90); ctx.rotate(i * 0.35);
      ctx.strokeRect(-90 + i * 8, -62 + i * 6, 180 - i * 16, 124 - i * 12);
      ctx.restore();
    }
    ctx.strokeStyle = "#22d3ee";
    ctx.beginPath(); ctx.arc(160, 90, 26, 0, 7); ctx.stroke();
  } else if (id === "generators_light_rays") {
    ctx.fillStyle = "rgba(253,224,71,0.32)";
    for (let i = 0; i < 5; i++) {
      const a0 = 2.3 + i * 0.22;
      ctx.beginPath(); ctx.moveTo(280, -10);
      ctx.lineTo(280 + Math.cos(a0) * 260, -10 + Math.sin(a0) * 260);
      ctx.lineTo(280 + Math.cos(a0 + 0.13) * 260, -10 + Math.sin(a0 + 0.13) * 260);
      ctx.closePath(); ctx.fill();
    }
  }
  ctx.restore();
}

/* ----------------------------- dispatch ------------------------------- */

/**
 * Typed lookup into the generated kernel registry (the ONLY dispatch source).
 * No substring matching, no hash bias, no generic fallback.
 */
function registrySpec(effectId: string): GeneratedKernelSpec | null {
  return (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[effectId] ?? resolveThumbSpec(effectId) ?? null;
}

/** Assigned scene canvas for a registry effect (legacy portrait otherwise). */
export function sceneForEffect(effect: EffectEntry | string, w = 320, h = 180): HTMLCanvasElement {
  const id = typeof effect === "string" ? effect : effect.id;
  const spec = registrySpec(id);
  if (!spec) return getSceneCanvas("portrait", w, h);
  if (!isSceneLoaded(spec.scene)) void ensureScenes([spec.scene]);
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c);
  if (ctx) ctx.drawImage(sceneCanvasSync(spec.scene), 0, 0, w, h);
  return c;
}

/** Before image for before/after toggles: the untouched assigned CC0 scene. */
export function renderEffectBefore(effect: EffectEntry, w = 320, h = 180): HTMLCanvasElement {
  return sceneForEffect(effect, w, h);
}

/** Normalised primary control value (registry primaryKey) for an effect. */
export function primaryControlT(effect: EffectEntry, sliders: SliderMap): number {
  const spec = registrySpec(effect.id);
  const key = spec ? spec.primaryKey : effect.parametric_sliders?.[0]?.name;
  const s =
    effect.parametric_sliders?.find((x) => x.name === key) ?? effect.parametric_sliders?.[0];
  if (!s) return 0.6;
  const v = sliders[s.name] !== undefined ? sliders[s.name] : s.default;
  const span = s.max - s.min;
  return span > 0 ? clamp((v - s.min) / span, 0, 1) : clamp(v, 0, 1);
}

/**
 * Render an effect preview at w x h through the single shared GPU kernel
 * runtime using the effect's assigned CC0 scene + registry spec. Results are
 * LRU-cached (cap 80 canvases) only once the renderer AND scene are ready, so
 * a cold frame is never cached stale.
 */
export function renderEffectCanvas(
  effect: EffectEntry,
  scene: SampleScene | EngineScene,
  sliders: SliderMap,
  w = 320,
  h = 180
): HTMLCanvasElement {
  const effective: SliderMap = sliders && Object.keys(sliders).length ? sliders : defaultsOf(effect);
  const spec = registrySpec(effect.id);
  const sceneKey = spec ? spec.scene : String(scene);
  const key = `${effect.id}|${sceneKey}|${w}x${h}|${paramsKeyOf(effective)}`;
  const hit = effectCache.get(key);
  if (hit) {
    effectCache.delete(key);
    effectCache.set(key, hit);
    return hit;
  }

  const out = makeCanvas(w, h);
  const ctx = ctx2d(out);
  let cacheable = false;
  if (ctx) {
    if (spec) {
      if (!isKernelRendererReady()) void ensureKernelRenderer();
      if (!isSceneLoaded(spec.scene)) void ensureScenes([spec.scene]);
      const source = sceneCanvasSync(spec.scene);
      const t = primaryControlT(effect, effective);
      const rendered = renderKernel(spec, source, { t, phase: 0.25, time: 2 });
      if (rendered) {
        ctx.drawImage(rendered, 0, 0, w, h);
        cacheable = isKernelRendererReady() && isSceneLoaded(spec.scene);
      } else {
        ctx.drawImage(source, 0, 0, w, h);
      }
    } else {
      // Non-registry internal scenes (legacy procedural canvases only).
      ctx.drawImage(getSceneCanvas(scene, w, h), 0, 0, w, h);
      cacheable = true;
    }
  }
  if (cacheable) {
    effectCache.set(key, out);
    while (effectCache.size > CACHE_CAP) {
      const oldest = effectCache.keys().next().value;
      if (oldest === undefined) break;
      effectCache.delete(oldest);
    }
  }
  return out;
}

/** Raw (before) legacy procedural scene canvas. */
export function renderRawScene(scene: EngineScene, w = 320, h = 180): HTMLCanvasElement {
  return getSceneCanvas(scene, w, h);
}

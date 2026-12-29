/**
 * Pure frame compositor for the INSANE-FX studio (Spec 008, S1).
 *
 * renderFrame(documentState, hoverPreviewState, frame, w, h) -> canvas
 *   - layers bottom -> top, each with transform = base (+) animation (+) keyframed tracks
 *   - per-layer effect stack driven by evaluated keyframe tracks
 *   - hover preview applied on top WITHOUT touching the document (gate 2)
 *   - LRU frame cache (max 60) keyed `${docRevision}|${hoverKey}|${frame}|${w}x${h}`
 *   - canvas pool (max 8) for all intermediate work
 *
 * Effect -> DSP mapping (applyEffectToCanvas), by catalogue category:
 *   blur_focus        blur / directional smear / radial zoom smear / channel split
 *                     (canvas `filter: blur()` + pooled snapshots; sigma parity
 *                     with previewEngine: 0.8 + t*11.2 for the primary slider)
 *   light_glow        thresholded bright pass -> blur -> screen/add/overlay blend
 *   color_correction  brightness/contrast/saturate/gain/gamma via `filter`,
 *                     temperature as an overlay tint; invert / grayscale /
 *                     sepia / hue-rotate special cases by id
 *   distortion_warp   RGB channel split, radial scale warp + blur fallback
 *   glitch_digital    RGB channel split + seeded scanline displacement
 *   stylize_artistic  posterize (seeded quantize) or saturate/contrast/hue
 *   noise_texture     seeded deterministic grain (alpha preserved)
 *   transform_motion  translate/rotate/scale snapshot draw
 *   shadow_outline    offset blurred silhouette (shadow) or contrast edge boost
 *   keying_masking    chroma / luma key to alpha, elliptical mask feather
 *   time_based        screen-blended echo (time selection itself is not pixel DSP)
 *   generators_vfx    deterministic seeded generator artwork overlay
 *   default           saturate/contrast fallback varied by id hash
 *
 * Determinism: no Math.random; all noise uses a seeded xorshift PRNG keyed by
 * the effect id, so the same document/frame always hashes identically.
 */
import type {
  DocumentState,
  EffectInstance,
  Layer,
  ParamTrack,
  Point2,
} from "../store/types";
import { evaluateTrack } from "./keyframes";
import { evaluateAnimation } from "./animations";
import { effectParamSchema } from "../catalog/views";
import type { ParamSchema } from "../catalog/views";
import { ALL_EFFECTS } from "../catalog/index";
import { getRevision } from "../store/documentStore";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "./kernels/registry.generated";
import {
  ensureKernelRenderer,
  hoverAnimation,
  renderKernel,
  type KernelBackgroundMode,
} from "./kernels/render";

/* -------------------------------- utilities ------------------------------- */

type Ctx2D = CanvasRenderingContext2D;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number): number => clamp(v, 0, 1);
const clamp255 = (v: number): number => clamp(Math.round(v), 0, 255);

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  return canvas;
}

function ctx2d(canvas: HTMLCanvasElement): Ctx2D | null {
  return canvas.getContext("2d", { willReadFrequently: true });
}

/** Deterministic FNV-1a hash -> [0,1). */
function hash01(text: string, salt = ""): number {
  let h = 2166136261;
  const s = salt + text;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/** Deterministic xorshift PRNG (no Math.random). */
function seededRng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* -------------------------------- canvas pool ------------------------------ */

const POOL_MAX = 8;
interface PoolSlot {
  canvas: HTMLCanvasElement;
  inUse: boolean;
}
const pool: PoolSlot[] = [];

function poolAcquire(w: number, h: number): HTMLCanvasElement {
  const width = Math.max(1, Math.round(w));
  const height = Math.max(1, Math.round(h));
  let slot = pool.find((s) => !s.inUse);
  if (!slot) {
    if (pool.length < POOL_MAX) {
      slot = { canvas: makeCanvas(width, height), inUse: false };
      pool.push(slot);
    } else {
      // Synchronous rendering never needs > 8 live canvases; evict the oldest.
      slot = pool[0];
    }
  }
  slot.inUse = true;
  if (slot.canvas.width !== width || slot.canvas.height !== height) {
    slot.canvas.width = width;
    slot.canvas.height = height;
  }
  return slot.canvas;
}

function poolRelease(canvas: HTMLCanvasElement): void {
  const slot = pool.find((s) => s.canvas === canvas);
  if (slot) slot.inUse = false;
}

/** Shared canvas pool (max 8) for preview/export compositing. */
export const canvasPool = {
  get: poolAcquire,
  release: poolRelease,
  size: (): number => pool.length,
};

/* ------------------------------ LRU frame cache ---------------------------- */

const FRAME_CACHE_MAX = 60;
const frameCache = new Map<string, HTMLCanvasElement>();

function frameCacheGet(key: string): HTMLCanvasElement | undefined {
  const hit = frameCache.get(key);
  if (hit) {
    frameCache.delete(key);
    frameCache.set(key, hit); // LRU touch
  }
  return hit;
}

function frameCacheSet(key: string, canvas: HTMLCanvasElement): void {
  frameCache.set(key, canvas);
  while (frameCache.size > FRAME_CACHE_MAX) {
    const oldest = frameCache.keys().next().value;
    if (oldest === undefined) break;
    frameCache.delete(oldest);
  }
}

export function clearFrameCache(): void {
  frameCache.clear();
}

export function frameCacheSize(): number {
  return frameCache.size;
}

/* -------------------------------- rendering -------------------------------- */

function resetCtx(ctx: Ctx2D, w: number, h: number): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.filter = "none";
  ctx.clearRect(0, 0, w, h);
}

interface ResolvedTransform {
  anchor: Point2;
  scale: number;
  rotation: number;
  position: Point2;
  opacity: number;
  blur: number;
}

/**
 * Compose base transform (+) animation channels (+) keyframed transform tracks.
 * Keyframed tracks (when present) override the field they animate.
 */
function layerTransformAt(layer: Layer, frame: number, fps: number): ResolvedTransform {
  const base = layer.transform;
  const anchor: Point2 = { ...base.anchor };
  const position: Point2 = { ...base.position };
  let scale = base.scale;
  let rotation = base.rotation;
  let opacity = base.opacity;
  let blur = 0;

  if (layer.animationId) {
    const anim = evaluateAnimation(layer.animationId, frame, fps, layer.animationParams ?? {});
    if (anim.scale !== undefined) scale *= anim.scale;
    if (anim.rotation !== undefined) rotation += anim.rotation;
    if (anim.positionX !== undefined) position.x += anim.positionX;
    if (anim.positionY !== undefined) position.y += anim.positionY;
    if (anim.opacity !== undefined) opacity *= anim.opacity;
    if (anim.blur !== undefined) blur += anim.blur;
  }

  const tracks = layer.transformTracks;
  if (tracks) {
    if (tracks.scale) scale = evaluateTrack(tracks.scale, frame);
    if (tracks.rotation) rotation = evaluateTrack(tracks.rotation, frame);
    if (tracks.opacity) opacity = evaluateTrack(tracks.opacity, frame);
    if (tracks.positionX) position.x = evaluateTrack(tracks.positionX, frame);
    if (tracks.positionY) position.y = evaluateTrack(tracks.positionY, frame);
    if (tracks.anchorX) anchor.x = evaluateTrack(tracks.anchorX, frame);
    if (tracks.anchorY) anchor.y = evaluateTrack(tracks.anchorY, frame);
  }

  return { anchor, scale, rotation, position, opacity: clamp01(opacity), blur: Math.max(0, blur) };
}

function textFont(size: number): string {
  return `700 ${size}px "Segoe UI", system-ui, -apple-system, sans-serif`;
}

/**
 * Text layers: centered white fillText with a soft shadow. The font size is
 * derived from the canvas resolution (`scale` here is the proxy-resolution
 * ratio h/180); the layer transform then scales the whole layer, so the zoom
 * animation is applied exactly once.
 */
function drawTextLayer(ctx: Ctx2D, layer: Layer, w: number, h: number): void {
  const text = layer.text ?? layer.name ?? "";
  if (!text) return;
  const resolutionScale = h / 180;
  let size = Math.max(8, Math.round(48 * resolutionScale));
  const maxWidth = w * 0.92;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = textFont(size);
  while (size > 8 && ctx.measureText(text).width > maxWidth) {
    size -= 1;
    ctx.font = textFont(size);
  }
  ctx.fillStyle = "#ffffff";
  ctx.shadowColor = "rgba(0,0,0,0.6)";
  ctx.shadowBlur = Math.max(2, size * 0.25);
  ctx.shadowOffsetY = Math.max(1, size * 0.08);
  ctx.fillText(text, w / 2, h / 2);
  ctx.restore();
}

/* ------------------------------- media layers ------------------------------ */

type MediaElement = HTMLImageElement | HTMLVideoElement;
interface MediaEntry {
  element: MediaElement;
  kind: "image" | "video";
}
const mediaCache = new Map<string, MediaEntry>();
const MEDIA_CACHE_MAX = 8;

/** Convert a filesystem path to something the webview can load. */
function resolveMediaUrl(srcPath: string): string {
  if (/^(data:|blob:|https?:|file:)/i.test(srcPath)) return srcPath;
  try {
    const win = window as unknown as {
      __TAURI__?: { core?: { convertFileSrc?: (path: string) => string } };
    };
    const convert = win.__TAURI__?.core?.convertFileSrc;
    if (typeof convert === "function") return convert(srcPath);
  } catch {
    /* not in the desktop shell: fall through to the raw path */
  }
  return srcPath;
}

/** Cached <img>/<video> for a source path; null until it can be drawn. */
function getMediaSource(
  srcPath: string,
  kind: "video" | "image",
  frame: number,
  fps: number
): CanvasImageSource | null {
  let entry = mediaCache.get(srcPath);
  if (entry) {
    // LRU touch
    mediaCache.delete(srcPath);
    mediaCache.set(srcPath, entry);
  }
  if (!entry) {
    if (kind === "image") {
      const img = new Image();
      img.decoding = "async";
      img.src = resolveMediaUrl(srcPath);
      entry = { element: img, kind: "image" };
    } else {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.src = resolveMediaUrl(srcPath);
      entry = { element: video, kind: "video" };
    }
    // Bounded LRU (max 8 sources) so imported user media never grows decoders
    // without limit.
    while (mediaCache.size >= MEDIA_CACHE_MAX) {
      const oldest = mediaCache.keys().next().value as string | undefined;
      if (oldest === undefined || oldest === srcPath) break;
      const old = mediaCache.get(oldest);
      mediaCache.delete(oldest);
      if (old) {
        try {
          if (old.element instanceof HTMLVideoElement) {
            old.element.pause();
            old.element.removeAttribute("src");
            old.element.load();
          } else if (old.element instanceof HTMLImageElement) {
            old.element.removeAttribute("src");
          }
        } catch {
          /* disposal is best effort */
        }
      }
    }
    mediaCache.set(srcPath, entry);
  }
  if (entry.kind === "image") {
    const img = entry.element as HTMLImageElement;
    return img.complete && img.naturalWidth > 0 ? img : null;
  }
  const video = entry.element as HTMLVideoElement;
  if (video.readyState >= 2 && video.videoWidth > 0) {
    const target = fps > 0 ? frame / fps : 0;
    if (Math.abs(video.currentTime - target) > 0.5 / Math.max(fps, 1)) {
      try {
        video.currentTime = Math.max(0, Math.min(target, video.duration || target));
      } catch {
        /* seek before metadata is a no-op */
      }
    }
    return video;
  }
  return null;
}

function drawMediaContain(ctx: Ctx2D, source: CanvasImageSource, w: number, h: number): void {
  const iw =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth
        : w;
  const ih =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight
        : h;
  if (!iw || !ih) return;
  const scale = Math.min(w / iw, h / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function drawMediaPlaceholder(ctx: Ctx2D, layer: Layer, w: number, h: number): void {
  ctx.save();
  ctx.fillStyle = "#0b0f16";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(148,163,184,0.35)";
  ctx.lineWidth = 1;
  ctx.strokeRect(1.5, 1.5, w - 3, h - 3);
  ctx.strokeStyle = "rgba(148,163,184,0.16)";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w, h);
  ctx.moveTo(w, 0);
  ctx.lineTo(0, h);
  ctx.stroke();
  const label = layer.srcPath ? (layer.srcPath.split(/[\\/]/).pop() ?? layer.name) : layer.name;
  const size = Math.max(9, Math.round(h * 0.075));
  ctx.fillStyle = "rgba(226,232,240,0.85)";
  ctx.font = `600 ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, w / 2, h / 2);
  ctx.restore();
}

function drawLayerContent(ctx: Ctx2D, layer: Layer, frame: number, fps: number, w: number, h: number): void {
  if (layer.kind === "text") {
    drawTextLayer(ctx, layer, w, h);
    return;
  }
  const source = layer.srcPath ? getMediaSource(layer.srcPath, layer.kind, frame, fps) : null;
  if (source) {
    drawMediaContain(ctx, source, w, h);
    return;
  }
  drawMediaPlaceholder(ctx, layer, w, h);
}

/* ------------------------------ effect stack ------------------------------- */

function evaluateParams(params: Record<string, ParamTrack>, frame: number): Record<string, number> {
  const out: Record<string, number> = {};
  Object.keys(params).forEach((key) => {
    out[key] = evaluateTrack(params[key], frame);
  });
  return out;
}

function applyEffectStack(
  ctx: Ctx2D,
  effects: EffectInstance[],
  frame: number,
  w: number,
  h: number
): void {
  for (const effect of effects) {
    if (!effect.enabled) continue;
    if (effect.zone) {
      if (frame < effect.zone.inFrame) continue;
      if (effect.zone.outFrame !== null && frame > effect.zone.outFrame) continue;
    }
    applyEffectToCanvas(
      { id: effect.effectId, name: effect.name },
      ctx,
      w,
      h,
      evaluateParams(effect.params, frame)
    );
  }
}

function drawLayer(out: Ctx2D, layer: Layer, frame: number, fps: number, w: number, h: number): void {
  const transform = layerTransformAt(layer, frame, fps);
  if (transform.opacity <= 0.001) return;
  const content = poolAcquire(w, h);
  try {
    const cctx = ctx2d(content);
    if (!cctx) return;
    resetCtx(cctx, w, h);
    drawLayerContent(cctx, layer, frame, fps, w, h);
    applyEffectStack(cctx, layer.effects, frame, w, h);

    out.save();
    out.globalAlpha = transform.opacity;
    out.translate(w / 2 + transform.position.x, h / 2 + transform.position.y);
    out.rotate((transform.rotation * Math.PI) / 180);
    out.scale(transform.scale, transform.scale);
    if (transform.blur > 0.1) out.filter = `blur(${transform.blur.toFixed(2)}px)`;
    out.drawImage(content, -w / 2 - transform.anchor.x, -h / 2 - transform.anchor.y);
    out.restore();
  } finally {
    poolRelease(content);
  }
}

/** Deterministic hover time used when no clock is supplied (gate tests). */
export const HOVER_HERO_MS = 620;

/**
 * Hover preview: apply the hovered catalogue effect on top of the composed
 * frame through the shared GPU kernel registry. Purely visual - never
 * touches the document, undo stack or revision.
 */
function drawHoverPreview(ctx: Ctx2D, effectId: string, w: number, h: number, hoverTimeMs: number): void {
  const spec = (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[effectId];
  if (!spec) return;
  const anim = hoverAnimation(hoverTimeMs);
  applyEffectToCanvas({ id: effectId }, ctx, w, h, {}, { t: anim.t, phase: anim.phase, time: anim.time });
}

function drawFrame(
  ctx: Ctx2D,
  doc: DocumentState,
  hover: string | null,
  frame: number,
  w: number,
  h: number,
  hoverTimeMs: number,
  backgroundMode: KernelBackgroundMode = "transparent"
): void {
  resetCtx(ctx, w, h);
  for (const layer of doc.layers) drawLayer(ctx, layer, frame, doc.fps, w, h);
  if (hover) drawHoverPreview(ctx, hover, w, h, hoverTimeMs);
  if (backgroundMode === "black") {
    ctx.save();
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  } else if (backgroundMode === "opaque") {
    ctx.save();
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "#0e1014";
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
}

/**
 * Render one frame of the document. Pure with respect to the document (only
 * the module LRU cache is mutated) and deterministic for a given revision.
 *
 * `hoverTimeMs` drives the animated hover showcase at 30 fps; the cache key
 * quantises it to 33 ms so the frame LRU stays bounded.
 */
export function renderFrame(
  doc: DocumentState,
  hover: string | null,
  frame: number,
  w = 320,
  h = 180,
  hoverTimeMs = HOVER_HERO_MS,
  backgroundMode: KernelBackgroundMode = "transparent"
): HTMLCanvasElement {
  const width = Math.max(1, Math.round(w));
  const height = Math.max(1, Math.round(h));
  const f = Math.round(frame);
  const hoverTick = hover ? Math.round(hoverTimeMs / 33) : 0;
  const key = `${getRevision()}|${hover ?? ""}|${hoverTick}|${f}|${width}x${height}|${backgroundMode}`;
  const cached = frameCacheGet(key);
  if (cached) return cached;

  const out = makeCanvas(width, height);
  const ctx = ctx2d(out);
  if (ctx) {
    try {
      drawFrame(ctx, doc, hover, f, width, height, hover ? hoverTimeMs : HOVER_HERO_MS, backgroundMode);
    } catch {
      // A bad layer/effect must never blank the monitor.
      resetCtx(ctx, width, height);
    }
  }
  frameCacheSet(key, out);
  return out;
}

/* --------------------------------- hashing -------------------------------- */

/**
 * Position-weighted checksum of a canvas (for gate comparisons).
 * FNV-1a over non-zero pixels weighted by their (x, y) position, so moving a
 * shape changes the hash even when the color histogram is identical.
 */
export function frameHash(canvas: HTMLCanvasElement): number {
  const ctx = ctx2d(canvas);
  if (!ctx) return 0;
  const w = canvas.width;
  const h = canvas.height;
  if (w < 1 || h < 1) return 0;
  const data = ctx.getImageData(0, 0, w, h).data;
  let hash = 2166136261;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = data[i] + data[i + 1] * 3 + data[i + 2] * 7 + data[i + 3] * 11;
      if (v === 0) continue;
      hash ^= (v * ((x + 1) * 31 + (y + 1) * 131)) | 0;
      hash = Math.imul(hash, 16777619);
    }
  }
  return hash >>> 0;
}

/* ------------------------------ effect -> DSP ----------------------------- */

export interface EffectLike {
  id: string;
  name?: string;
  category?: string;
}

export interface EffectApplyOptions {
  /** Normalised primary control override (hover sweep). */
  t?: number;
  /** Loopable phase [0,1) for temporal kernels. */
  phase?: number;
  /** Seconds for temporal kernels. */
  time?: number;
  /** Background mode for WebGL renderer. */
  backgroundMode?: KernelBackgroundMode;
}

function primaryTFromParams(spec: GeneratedKernelSpec, params: Record<string, number>): number {
  const schema = effectParamSchema(spec.id);
  const p =
    schema.find((s) => s.key === spec.primaryKey) ??
    schema.find((s) => s.type !== "bool" && s.type !== "enum" && s.max > s.min);
  if (!p) return 0.6;
  const raw = params[p.key];
  const v = typeof raw === "number" && Number.isFinite(raw) ? raw : p.default;
  const span = p.max - p.min;
  return span > 0 ? clamp01((v - p.min) / span) : clamp01(v);
}

/**
 * Apply one catalogue effect to a canvas through the generated kernel
 * registry and the single shared GPU renderer. Exact typed dispatch only:
 * no substring matching, no category switch, no hash-bias fallback.
 * Never throws; leaves the context in a clean state.
 */
export function applyEffectToCanvas(
  effectLike: EffectLike,
  ctx: Ctx2D,
  w: number,
  h: number,
  params: Record<string, number> = {},
  opts?: EffectApplyOptions
): void {
  const id = effectLike.id ?? "";
  const spec = (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[id];
  if (!spec) return;
  const t = opts && opts.t !== undefined ? clamp01(opts.t) : primaryTFromParams(spec, params);
  const phase = opts?.phase ?? 0;
  const time = opts?.time ?? phase * 8;
  try {
    const out = renderKernel(spec, ctx.canvas as HTMLCanvasElement, {
      t,
      phase,
      time,
      dynamicSource: true,
      backgroundMode: opts?.backgroundMode ?? "transparent",
    });
    if (!out) {
      void ensureKernelRenderer();
      return; // renderer still warming up: leave the source untouched
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.filter = "none";
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(out, 0, 0, w, h);
    ctx.restore();
  } catch {
    /* a failing kernel must never break the frame */
  }
}

/**
 * Scene photographs for the GPU preview kernels.
 *
 * 23 CC0 / public-domain photographs live in `public/scenes/` (see
 * `public/scenes/manifest.json`). They are stored as compact 480px WebP
 * images (23 files, ~0.63 MB total; `autumn_leaves` aliases `forest_path`)
 * so the shipped frontend stays tiny. In the desktop shell each scene is also
 * persisted (WebP) into `%LOCALAPPDATA%\INSANE-FX\preview-cache\scene-<slug>.webp`
 * through the existing `cache_put` / `cache_get` bridge commands, so the
 * 80 MiB LRU preview cache owns the disk copy and CSP `asset:` scope remains
 * valid. In the browser build the bundled URL is used directly.
 */
import { cacheGet, cachePut, isDesktop } from "../tauriBridge";

export const KERNEL_W = 320;
export const KERNEL_H = 180;

/** Scene slug -> bundled file (missing slugs alias an existing photo). */
const SCENE_FILE: Record<string, string> = {
  autumn_leaves: "forest_path.webp",
};

export function sceneFile(slug: string): string {
  return SCENE_FILE[slug] ?? `${slug}.webp`;
}

export function sceneUrl(slug: string): string {
  const base = (import.meta.env && import.meta.env.BASE_URL) || "/";
  return `${base}scenes/${sceneFile(slug)}`;
}

function makeCanvas(w = KERNEL_W, h = KERNEL_H): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function drawCover(ctx: CanvasRenderingContext2D, img: CanvasImageSource, sw: number, sh: number, w: number, h: number): void {
  if (!sw || !sh) return;
  const scale = Math.max(w / sw, h / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

/** Deterministic procedural stand-in used only before/without a decoded photo. */
function drawFallback(ctx: CanvasRenderingContext2D, slug: string, w: number, h: number): void {
  let hash = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    hash ^= slug.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const h1 = (hash >>> 0) / 4294967296;
  const h2 = ((hash >>> 8) & 255) / 255;
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, `hsl(${Math.round(180 + h1 * 160)}, 45%, 22%)`);
  grad.addColorStop(1, `hsl(${Math.round(20 + h2 * 180)}, 55%, 34%)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "rgba(255,255,255,0.12)";
  for (let i = 0; i < 6; i++) {
    const t = (i + 1) / 7;
    ctx.beginPath();
    ctx.arc(w * (h1 * 0.6 + t * 0.4), h * (h2 * 0.6 + t * 0.3), 18 + i * 10, 0, Math.PI * 2);
    ctx.fill();
  }
}

function sanitizeCacheName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]/g, "_");
}

const sceneCanvases = new Map<string, HTMLCanvasElement>();
const scenePromises = new Map<string, Promise<HTMLCanvasElement>>();
const listeners = new Set<() => void>();

export function onSceneLoaded(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function notify(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      /* listeners must not break the loader */
    }
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("scene image failed: " + src));
    img.src = src;
  });
}

async function decodeCachedScene(slug: string): Promise<HTMLCanvasElement | null> {
  if (!isDesktop()) return null;
  const name = `scene-${sanitizeCacheName(slug)}.webp`;
  const b64 = await cacheGet("preview", name);
  if (!b64) return null;
  try {
    const img = await loadImage(`data:image/webp;base64,${b64}`);
    const c = makeCanvas();
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    drawCover(ctx, img, img.naturalWidth, img.naturalHeight, KERNEL_W, KERNEL_H);
    return c;
  } catch {
    return null;
  }
}

/** Load (and cache) the 320x180 scene canvas for a slug. Never rejects. */
export function loadScene(slug: string): Promise<HTMLCanvasElement> {
  const hit = sceneCanvases.get(slug);
  if (hit) return Promise.resolve(hit);
  const pending = scenePromises.get(slug);
  if (pending) return pending;

  const promise = (async (): Promise<HTMLCanvasElement> => {
    let canvas = await decodeCachedScene(slug);
    let fromDisk = !!canvas;
    if (!canvas) {
      try {
        const img = await loadImage(sceneUrl(slug));
        canvas = makeCanvas();
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("2d context unavailable");
        drawCover(ctx, img, img.naturalWidth, img.naturalHeight, KERNEL_W, KERNEL_H);
      } catch {
        canvas = makeCanvas();
        const ctx = canvas.getContext("2d");
        if (ctx) drawFallback(ctx, slug, KERNEL_W, KERNEL_H);
      }
    }
    if (!canvas) {
      canvas = makeCanvas();
    }
    sceneCanvases.set(slug, canvas);
    notify();
    if (!fromDisk && isDesktop()) {
      try {
        const dataUrl = canvas.toDataURL("image/webp", 0.82);
        const comma = dataUrl.indexOf(",");
        if (comma > 0) {
          void cachePut("preview", `scene-${sanitizeCacheName(slug)}.webp`, dataUrl.slice(comma + 1)).catch(
            (): undefined => undefined
          );
        }
      } catch {
        /* cache is best effort */
      }
    }
    scenePromises.delete(slug);
    return canvas;
  })();

  scenePromises.set(slug, promise);
  return promise;
}

/**
 * Synchronous scene lookup for the render loop. Returns the decoded photo,
 * or a deterministic procedural fallback while the photo is still loading.
 */
export function sceneCanvasSync(slug: string): HTMLCanvasElement {
  const hit = sceneCanvases.get(slug);
  if (hit) return hit;
  void loadScene(slug);
  const c = makeCanvas();
  const ctx = c.getContext("2d");
  if (ctx) drawFallback(ctx, slug, KERNEL_W, KERNEL_H);
  return c;
}

export function isSceneLoaded(slug: string): boolean {
  return sceneCanvases.has(slug);
}

/** Resolve once every requested scene photo is decoded. */
export async function ensureScenes(slugs: string[]): Promise<void> {
  await Promise.all([...new Set(slugs)].map((slug) => loadScene(slug)));
}

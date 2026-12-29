/**
 * Frame-exact GPU -> FFmpeg export (Spec 010 Phase B).
 *
 * Every frame is produced by `renderFrame` (the SAME composition code the
 * Preview Monitor uses) and its RGBA bytes are streamed to the Rust
 * `gpu_export_*` commands, which feed FFmpeg a raw RGBA stream. There is no
 * second renderer and no "gray box" placeholder.
 */
import type { DocumentState, EffectInstance } from "../store/types";
import { evaluateTrack } from "./keyframes";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "./kernels/registry.generated";
import { renderKernel, unpremultiplyRgba, type KernelBackgroundMode } from "./kernels/render";
import { HOVER_HERO_MS, renderFrame } from "./renderFrame";
import {
  gpuExportCancel,
  gpuExportFinish,
  gpuExportFrame,
  gpuExportStart,
  type GpuExportFormat,
  type GpuExportQuality,
} from "./tauriBridge";
import { logEvent } from "../services/consoleLog";

export interface CompositionExportOptions {
  format: GpuExportFormat;
  durationSeconds: 5 | 10 | number;
  fps: 24 | 25 | 30 | 50 | 60;
  quality: GpuExportQuality;
  name: string;
  /** Transparent background (WebM / ProRes alpha). */
  alpha?: boolean;
  /** Optional explicit background mode ("transparent" | "black" | "opaque"). */
  backgroundMode?: KernelBackgroundMode;
  /** Use the hover-free composition at frame 0 for the export. */
  hover?: string | null;
}

export interface CompositionExportResult {
  path: string;
  frames: number;
}

const W = 320;
const H = 180;

function specOf(id: string): GeneratedKernelSpec | null {
  return (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[id] ?? null;
}

/** Document with a layer's effects removed (used to build an alpha mask). */
function withoutEffects(doc: DocumentState, layerId: string): DocumentState {
  return {
    ...doc,
    layers: doc.layers.map((l) =>
      l.id === layerId ? { ...l, effects: [], animationId: undefined } : l
    ),
  };
}

function copyCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (ctx) ctx.drawImage(src, 0, 0);
  return c;
}

function effectValue(effect: EffectInstance, key: string, frame: number): number {
  const track = effect.params[key];
  if (!track) return 0.6;
  return evaluateTrack(track, frame);
}

/**
 * Render one frame with true transparent alpha (or pure black emission for
 * Screen/Add MP4 overlays):
 *  1. render the layer stack with effects stripped on a transparent canvas,
 *  2. run each stacked effect sequentially through the shared GPU kernel with
 *     `backgroundMode: "transparent"` so outer glows/halos/shadows expand
 *     freely without being clipped by `destination-in`!
 */
export function renderAlphaFrame(
  doc: DocumentState,
  frame: number,
  w = W,
  h = H,
  backgroundMode: "transparent" | "black" = "transparent"
): HTMLCanvasElement {
  const layer = doc.layers.find((l) => l.id === doc.selectedLayerId) ?? doc.layers[0];
  // A sentinel hover key avoids colliding with the cached full-composition
  // frame (renderFrame keys on revision/frame/size, not document contents).
  const HOVER_SENTINEL = `__alpha_base_${backgroundMode}__`;
  if (!layer || layer.effects.length === 0) {
    return renderFrame(withoutEffects(doc, layer?.id ?? ""), HOVER_SENTINEL, frame, w, h, HOVER_HERO_MS, backgroundMode);
  }
  const base = renderFrame(withoutEffects(doc, layer.id), HOVER_SENTINEL, frame, w, h, HOVER_HERO_MS, "transparent");
  const out = copyCanvas(base);
  const octx = out.getContext("2d", { willReadFrequently: true });
  if (!octx) return out;

  const enabled = layer.effects.filter((e) => e.enabled);
  for (let idx = 0; idx < enabled.length; idx++) {
    const effect = enabled[idx];
    const spec = specOf(effect.effectId);
    if (!spec) continue;
    const primary = spec.primaryKey;
    const isLast = idx === enabled.length - 1;
    const fx = renderKernel(spec, out, {
      t: effectValue(effect, primary, frame),
      phase: frame / Math.max(1, doc.fps * 5),
      time: frame / Math.max(1, doc.fps),
      dynamicSource: true,
      backgroundMode: isLast ? backgroundMode : "transparent",
    });
    if (!fx) continue;
    octx.save();
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.globalAlpha = 1;
    octx.globalCompositeOperation = "source-over";
    octx.clearRect(0, 0, out.width, out.height);
    octx.drawImage(fx, 0, 0, out.width, out.height);
    octx.restore();
  }
  if (backgroundMode === "black") {
    octx.save();
    octx.globalCompositeOperation = "destination-over";
    octx.fillStyle = "#000000";
    octx.fillRect(0, 0, out.width, out.height);
    octx.restore();
  }
  return out;
}

export { unpremultiplyRgba };

/** Drive the whole export. `onProgress` is called once per submitted frame. */
export async function exportComposition(
  doc: DocumentState,
  opts: CompositionExportOptions,
  onProgress?: (done: number, total: number) => void
): Promise<CompositionExportResult> {
  const fps = Math.max(1, Math.min(60, Math.round(opts.fps)));
  const total = Math.max(1, Math.round(opts.durationSeconds * fps));
  const t0 = performance.now();
  logEvent(
    "info",
    "export",
    `exportComposition start: ${opts.name} (${opts.format}, ${total} frames @ ${fps}fps, ${opts.quality})`
  );
  const session = await gpuExportStart(W, H, fps, opts.name);
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };
  if (typeof window !== "undefined") {
    (window as unknown as { __fxCancelExport?: () => void }).__fxCancelExport = cancel;
  }
  try {
    for (let frame = 0; frame < total; frame++) {
      if (cancelled) throw new Error("export cancelled");
      const canvas = opts.alpha
        ? renderAlphaFrame(doc, frame, W, H, "transparent")
        : opts.backgroundMode === "black"
          ? renderAlphaFrame(doc, frame, W, H, "black")
          : renderFrame(doc, opts.hover ?? null, frame, W, H, 620, opts.backgroundMode ?? "transparent");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("export: 2D context unavailable");
      const data = ctx.getImageData(0, 0, W, H).data;
      await gpuExportFrame(session.id, new Uint8Array(data.buffer));
      onProgress?.(frame + 1, total);
      // Yield to the UI so Esc / progress updates are responsive.
      if (frame % 4 === 3) await new Promise<void>((r) => setTimeout(r, 0));
    }
    // 2D CanvasRenderingContext2D.getImageData() returns straight RGBA.
    const path = await gpuExportFinish(session.id, opts.format, opts.name, opts.quality, false);
    const dt = (performance.now() - t0).toFixed(0);
    logEvent("info", "export", `exportComposition complete (${dt}ms, ${total} frames): ${path}`);
    return { path, frames: total };
  } catch (err) {
    logEvent("error", "export", `exportComposition failed: ${err instanceof Error ? err.message : String(err)}`);
    await gpuExportCancel(session.id);
    throw err;
  } finally {
    if (typeof window !== "undefined") {
      delete (window as unknown as { __fxCancelExport?: () => void }).__fxCancelExport;
    }
  }
}

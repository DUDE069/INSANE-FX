/**
 * 33x33x33 HALD 3D LUT baker through the shared PixiJS WebGL pipeline.
 *
 * Packs all 35,937 (R-fastest -> G -> B-slowest) RGB lattice points onto a
 * 320x180 canvas (KERNEL_W x KERNEL_H), runs the active GPU kernel with
 * nearest-neighbor sampling and zero bilinear bleed, and reads back straight
 * RGB triplets in [0.0, 1.0] for `.cube` serialization.
 */
import { effectParamSchema } from "../catalog/views";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "./kernels/registry.generated";
import {
  ensureKernelRenderer,
  isKernelRendererReady,
  readIdentityWebGLRgba,
  readKernelStraightRgba,
} from "./kernels/render";
import { KERNEL_H, KERNEL_W } from "./kernels/scenes";
import { logEvent } from "../services/consoleLog";

export const HALD_SIZE = 33;
export const HALD_COUNT = HALD_SIZE * HALD_SIZE * HALD_SIZE; // 35,937

export type LutTriplet = [number, number, number];

export interface BakedHaldLut {
  effectId: string;
  size: number;
  triplets: LutTriplet[];
  cubeText: string;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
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
 * Build a 320x180 identity HALD RGB canvas containing all 33^3 = 35,937 entries
 * in R-fastest -> G -> B-slowest order at exact 1:1 pixel coordinates.
 */
export function createIdentityHaldCanvas(): {
  canvas: HTMLCanvasElement;
  inputTriplets: LutTriplet[];
} {
  const canvas = document.createElement("canvas");
  canvas.width = KERNEL_W;
  canvas.height = KERNEL_H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const inputTriplets: LutTriplet[] = new Array(HALD_COUNT);
  if (!ctx) {
    for (let i = 0; i < HALD_COUNT; i++) inputTriplets[i] = [0, 0, 0];
    return { canvas, inputTriplets };
  }
  const img = ctx.createImageData(KERNEL_W, KERNEL_H);
  const d = img.data;
  let idx = 0;
  for (let b = 0; b < HALD_SIZE; b++) {
    const bByte = Math.round((b * 255) / (HALD_SIZE - 1));
    for (let g = 0; g < HALD_SIZE; g++) {
      const gByte = Math.round((g * 255) / (HALD_SIZE - 1));
      for (let r = 0; r < HALD_SIZE; r++) {
        const rByte = Math.round((r * 255) / (HALD_SIZE - 1));
        const off = idx * 4;
        d[off] = rByte;
        d[off + 1] = gByte;
        d[off + 2] = bByte;
        d[off + 3] = 255;
        inputTriplets[idx] = [rByte / 255, gByte / 255, bByte / 255];
        idx++;
      }
    }
  }
  for (let p = HALD_COUNT; p < KERNEL_W * KERNEL_H; p++) {
    const off = p * 4;
    d[off] = 0;
    d[off + 1] = 0;
    d[off + 2] = 0;
    d[off + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return { canvas, inputTriplets };
}

/** Format 35,937 RGB triplets into an Adobe 3D `.cube` string. */
export function formatCubeLut(title: string, triplets: LutTriplet[]): string {
  const safeTitle = title.replace(/"/g, "'");
  const lines = [
    `TITLE "${safeTitle}"`,
    `LUT_3D_SIZE ${HALD_SIZE}`,
    "DOMAIN_MIN 0 0 0",
    "DOMAIN_MAX 1 1 1",
  ];
  for (let i = 0; i < triplets.length; i++) {
    const [r, g, b] = triplets[i];
    lines.push(`${clamp01(r).toFixed(6)} ${clamp01(g).toFixed(6)} ${clamp01(b).toFixed(6)}`);
  }
  return lines.join("\n") + "\n";
}

/**
 * Bake an effect's 33x33x33 `.cube` LUT directly through the PixiJS WebGL shader
 * pipeline. Returns null if the WebGL renderer is not yet ready.
 */
export async function bakeHaldLut(
  effectId: string,
  params: Record<string, number> = {},
  tOverride?: number
): Promise<BakedHaldLut | null> {
  if (!isKernelRendererReady()) {
    const ok = await ensureKernelRenderer();
    if (!ok) {
      logEvent("warn", "lut", `bakeHaldLut(${effectId}): WebGL renderer unavailable`);
      return null;
    }
  }
  const spec = (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[effectId];
  if (!spec) {
    logEvent("error", "lut", `bakeHaldLut(${effectId}): missing kernel spec`);
    return null;
  }

  const t0 = performance.now();
  const { canvas } = createIdentityHaldCanvas();
  const t = tOverride !== undefined ? clamp01(tOverride) : primaryTFromParams(spec, params);
  const rgba = readKernelStraightRgba(spec, canvas, {
    t,
    phase: 0,
    time: 0,
    dynamicSource: true,
    backgroundMode: "opaque",
    nearest: true,
  });
  if (!rgba) {
    logEvent("error", "lut", `bakeHaldLut(${effectId}): readKernelStraightRgba returned null`);
    return null;
  }

  const triplets: LutTriplet[] = new Array(HALD_COUNT);
  for (let i = 0; i < HALD_COUNT; i++) {
    const off = i * 4;
    triplets[i] = [
      clamp01(rgba[off] / 255),
      clamp01(rgba[off + 1] / 255),
      clamp01(rgba[off + 2] / 255),
    ];
  }

  const dt = (performance.now() - t0).toFixed(1);
  logEvent("info", "lut", `bakeHaldLut(${effectId}): baked ${HALD_COUNT} triplets (${dt}ms, t=${t.toFixed(2)})`);
  return {
    effectId,
    size: HALD_SIZE,
    triplets,
    cubeText: formatCubeLut(`INSANE-EFFECTS ${effectId}`, triplets),
  };
}

/**
 * Run a 33x33x33 identity HALD canvas through the PixiJS WebGL pipeline with an
 * identity pass and return the maximum per-channel error across all 35,937 entries.
 */
export async function verifyIdentityHaldWebGL(): Promise<{ maxErr: number; count: number } | null> {
  if (!isKernelRendererReady()) {
    const ok = await ensureKernelRenderer();
    if (!ok) return null;
  }
  const { canvas, inputTriplets } = createIdentityHaldCanvas();
  const rgba = readIdentityWebGLRgba(canvas, true);
  if (!rgba) {
    logEvent("error", "lut", "verifyIdentityHaldWebGL: readIdentityWebGLRgba returned null");
    return null;
  }
  let maxErr = 0;
  for (let i = 0; i < HALD_COUNT; i++) {
    const off = i * 4;
    const dr = Math.abs(rgba[off] / 255 - inputTriplets[i][0]);
    const dg = Math.abs(rgba[off + 1] / 255 - inputTriplets[i][1]);
    const db = Math.abs(rgba[off + 2] / 255 - inputTriplets[i][2]);
    if (dr > maxErr) maxErr = dr;
    if (dg > maxErr) maxErr = dg;
    if (db > maxErr) maxErr = db;
  }
  logEvent("info", "lut", `verifyIdentityHaldWebGL: maxErr=${maxErr.toExponential(2)} (${HALD_COUNT} pts)`);
  return { maxErr, count: HALD_COUNT };
}

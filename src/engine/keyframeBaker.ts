/**
 * Keyframe baker: adaptive sampling of a curve to host keyframes.
 *
 * Algorithm (matches the Rust `bake_curve` command in src-tauri/src/keyframes.rs):
 *  1. Sample the curve at 1-frame resolution over [0, durationFrames].
 *  2. Map progress through [v0, v1] (default 0 -> 1), optionally clamping
 *     overshoot for guard-protected properties (position / anchor).
 *  3. Greedily insert keys: start with endpoints, repeatedly add the frame
 *     with the largest deviation from the linear interpolation of the keys
 *     selected so far, until max error < tolerance * range or cap reached.
 *  4. Keys carry linear interpolation and a replace tag
 *     `insane.curve:<instanceId>:<property>` so re-baking replaces old keys
 *     instead of stacking them.
 */
import type { CurveDef, CurveModel } from "./curveModels";
import { sampleCurve } from "./curveModels";

export interface BakeTarget {
  instanceId: string;
  property: string;
  durationFrames: number;
  fps: number;
  /** Start / end values. Default 0 -> 1. */
  from?: number;
  to?: number;
}

export interface CurveApplyRequest {
  curveId?: string;
  curve?: CurveDef;
  target: BakeTarget;
  mode: "bake" | "native-easing" | "speed-ramp";
  /** Auto-forced true for position / anchor properties. */
  guardOvershoot: boolean;
}

export interface BakedKey {
  frame: number;
  value: number;
  interp: "linear";
  tag: string;
}

export interface BakedCurveResult {
  keys: BakedKey[];
  tag: string;
  keyCount: number;
  overshootClamped: boolean;
  mode: string;
}

export const DEFAULT_TOLERANCE = 0.005; // 0.5% of the value range
export const MAX_KEYS_CAP = 61;

/** Properties where overshoot looks wrong on the timeline and must be clamped. */
export const OVERSHOOT_GUARDED_PROPERTIES = ["position", "positionX", "positionY", "anchor", "anchorX", "anchorY"];

export function curveTag(instanceId: string, property: string): string {
  return `insane.curve:${instanceId}:${property}`;
}

export function shouldGuardOvershoot(property: string, requested: boolean): boolean {
  const p = property.toLowerCase();
  const isGuarded = OVERSHOOT_GUARDED_PROPERTIES.some((g) => p === g.toLowerCase() || p.startsWith(g.toLowerCase()));
  return requested || isGuarded;
}

export interface BakeOptions {
  tolerance?: number;
  maxKeys?: number;
}

/**
 * Adaptive bake. Pure and deterministic; mirrors the Rust implementation so
 * TS preview and native export produce identical keyframe tables.
 */
export function bakeCurve(
  curve: CurveDef | CurveModel,
  params: Record<string, number> | undefined,
  target: BakeTarget,
  guardOvershoot: boolean,
  options: BakeOptions = {}
): BakedCurveResult {
  const duration = Math.max(1, Math.round(target.durationFrames));
  const from = target.from ?? 0;
  const to = target.to ?? 1;
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const maxKeys = Math.max(2, Math.min(MAX_KEYS_CAP, options.maxKeys ?? MAX_KEYS_CAP));
  const tag = curveTag(target.instanceId, target.property);
  const guard = shouldGuardOvershoot(target.property, guardOvershoot);

  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const raw: number[] = new Array(duration + 1);
  let overshootClamped = false;
  for (let f = 0; f <= duration; f++) {
    const t = f / duration;
    const s = typeof curve === "string" ? sampleCurve(curve, t, params) : sampleCurve(curve, t);
    const v = from + (to - from) * s;
    if (guard && (v < lo - 1e-9 || v > hi + 1e-9)) {
      overshootClamped = true;
      raw[f] = v < lo ? lo : hi;
    } else {
      raw[f] = v;
    }
  }
  raw[0] = from;
  raw[duration] = to;

  const range = Math.max(Math.abs(to - from), 1e-6);
  const threshold = tolerance * range;

  const selected: number[] = [0, duration];
  const selectedSet = new Set<number>(selected);

  // Precompute deviation helper against the current piecewise-linear table.
  const maxDeviation = (): { frame: number; dev: number } => {
    let bestFrame = -1;
    let bestDev = 0;
    const sortedSel = [...selected].sort((a, b) => a - b);
    for (let i = 0; i < sortedSel.length - 1; i++) {
      const a = sortedSel[i];
      const b = sortedSel[i + 1];
      if (b - a <= 1) continue;
      const va = raw[a];
      const vb = raw[b];
      for (let f = a + 1; f < b; f++) {
        const lin = va + ((vb - va) * (f - a)) / (b - a);
        const dev = Math.abs(raw[f] - lin);
        if (dev > bestDev) {
          bestDev = dev;
          bestFrame = f;
        }
      }
    }
    return { frame: bestFrame, dev: bestDev };
  };

  while (selected.length < maxKeys) {
    const { frame, dev } = maxDeviation();
    if (frame < 0 || dev <= threshold) break;
    if (selectedSet.has(frame)) break;
    selected.push(frame);
    selectedSet.add(frame);
  }

  selected.sort((a, b) => a - b);
  const keys: BakedKey[] = selected.map((frame) => ({
    frame,
    value: raw[frame],
    interp: "linear",
    tag,
  }));

  return {
    keys,
    tag,
    keyCount: keys.length,
    overshootClamped,
    mode: "bake",
  };
}

/**
 * Replace existing baked keys carrying `tag` with the new key set. Keys
 * without the tag (hand-authored) are preserved. Idempotent.
 */
export function replaceTaggedKeys<T extends { frame: number; value: number; interp?: string; tag?: string; id?: string }>(
  existing: T[],
  baked: BakedCurveResult,
  makeKey: (k: BakedKey, index: number) => T
): T[] {
  const kept = existing.filter((k) => k.tag !== baked.tag);
  const inserted = baked.keys.map((k, i) => makeKey(k, i));
  return [...kept, ...inserted].sort((a, b) => a.frame - b.frame);
}

/** Native-easing least-squares match against the classic bezier table (label: closest). */
export interface NativeEaseMatch {
  interp: "linear" | "ease_in" | "ease_out" | "ease_in_out" | "bezier";
  bezier?: { x1: number; y1: number; x2: number; y2: number };
  label: string;
  rmse: number;
}

const HOST_EASES: Array<{ interp: NativeEaseMatch["interp"]; bezier?: NativeEaseMatch["bezier"]; label: string; f: (t: number) => number }> = [
  { interp: "linear", label: "Linear", f: (t) => t },
  { interp: "ease_in", label: "Ease In", f: (t) => t * t },
  { interp: "ease_out", label: "Ease Out", f: (t) => 1 - (1 - t) * (1 - t) },
  { interp: "ease_in_out", label: "Ease In Out", f: (t) => t * t * (3 - 2 * t) },
  {
    interp: "bezier",
    bezier: { x1: 0.33, y1: 0, x2: 0.67, y2: 1 },
    label: "Bezier (0.33,0,0.67,1)",
    f: (t) => {
      // Sample cubic-bezier via the shared sampler (linear fallback avoided).
      const x1 = 0.33;
      const y1 = 0;
      const x2 = 0.67;
      const y2 = 1;
      let s = t;
      for (let i = 0; i < 8; i++) {
        const ms = 1 - s;
        const x = 3 * ms * ms * s * x1 + 3 * ms * s * s * x2 + s * s * s - t;
        const dx = 3 * ms * ms * x1 + 6 * ms * s * (x2 - x1) + 3 * s * s * (1 - x2);
        if (Math.abs(dx) < 1e-6) break;
        s = Math.min(1, Math.max(0, s - x / dx));
      }
      const ms = 1 - s;
      return 3 * ms * ms * s * y1 + 3 * ms * s * s * y2 + s * s * s;
    },
  },
];

/** Closest host-native easing for a curve over 16 samples. Never claims exactness. */
export function closestNativeEase(curve: CurveDef): NativeEaseMatch {
  let best: NativeEaseMatch | null = null;
  for (const host of HOST_EASES) {
    let sum = 0;
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      const d = sampleCurve(curve, t) - host.f(t);
      sum += d * d;
    }
    const rmse = Math.sqrt(sum / 17);
    if (!best || rmse < best.rmse) {
      best = { interp: host.interp, bezier: host.bezier, label: `${host.label} (closest)`, rmse };
    }
  }
  return best!;
}

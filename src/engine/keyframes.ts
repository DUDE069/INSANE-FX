/**
 * Keyframe interpolation, spring and velocity math (Spec 008, S1).
 *
 * Shared parity formulas with the Rust/FFmpeg exporter (documented here so the
 * TS preview and the native export can be verified against the same table):
 *
 *  - linear:      f(t) = t
 *  - hold:        f(t) = 0 for t < 1, 1 at t = 1
 *  - ease_in:     f(t) = t^2
 *  - ease_out:    f(t) = 1 - (1 - t)^2
 *  - ease_in_out: f(t) = t^2 (3 - 2t)           (smoothstep)
 *  - bezier:      CSS cubic-bezier(x1,y1,x2,y2): solve X(s) = t for s
 *                 (Newton-Raphson, bisection fallback), return Y(s).
 *                 Default handle {0.42, 0, 0.58, 1}.
 *  - spring:      x(t) = 1 - e^(-zeta*omega*t) * (cos(wd*t) + (zeta*omega/wd)*sin(wd*t))
 *                 omega = sqrt(k/m), zeta = c / (2*sqrt(k*m)), wd = omega*sqrt(1-zeta^2)
 *                 (critically/over-damped variants use the closed forms below).
 *
 * All functions are deterministic and allocation-light; no Math.random.
 */
import type { Interp, Keyframe, ParamTrack } from "../store/types";

export interface BezierHandle {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Default CSS ease-in-out handle used when a bezier keyframe has no handle. */
export const DEFAULT_BEZIER: BezierHandle = { x1: 0.42, y1: 0, x2: 0.58, y2: 1 };

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/* ------------------------------ cubic bezier ------------------------------ */

/** X(s) for the unit cubic bezier with control x-coords p1, p2 (P0=0, P3=1). */
function bezierAxis(s: number, p1: number, p2: number): number {
  const ms = 1 - s;
  return 3 * ms * ms * s * p1 + 3 * ms * s * s * p2 + s * s * s;
}

/** dX/ds for the same curve. */
function bezierAxisDerivative(s: number, p1: number, p2: number): number {
  const ms = 1 - s;
  return 3 * ms * ms * p1 + 6 * ms * s * (p2 - p1) + 3 * s * s * (1 - p2);
}

/**
 * Evaluate a CSS-style cubic-bezier easing at progress `x` in [0,1].
 * Newton-Raphson on X(s) - x with a bisection fallback for flat regions.
 */
export function cubicBezierEase(
  x: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  // CSS requires x control points inside [0,1]; y may leave the range.
  const cx1 = clamp01(x1);
  const cx2 = clamp01(x2);

  let s = x;
  for (let i = 0; i < 8; i++) {
    const err = bezierAxis(s, cx1, cx2) - x;
    if (Math.abs(err) < 1e-6) return clamp01(bezierAxis(s, y1, y2));
    const d = bezierAxisDerivative(s, cx1, cx2);
    if (Math.abs(d) < 1e-6) break;
    s = clamp01(s - err / d);
  }

  // Bisection fallback (guaranteed monotone X because cx1, cx2 in [0,1]).
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (bezierAxis(mid, cx1, cx2) < x) lo = mid;
    else hi = mid;
  }
  return clamp01(bezierAxis((lo + hi) / 2, y1, y2));
}

/* ------------------------------ interpolation ----------------------------- */

/**
 * Interpolate between two keyframe values.
 * @param valueA left value
 * @param valueB right value
 * @param t      normalized progress in [0,1]
 * @param interp interpolation mode (the LEFT keyframe's mode)
 * @param bezier optional handle for `bezier`
 */
export function interpolate(
  valueA: number,
  valueB: number,
  t: number,
  interp: Interp = "linear",
  bezier?: BezierHandle
): number {
  const tt = clamp01(t);
  switch (interp) {
    case "hold":
      return tt < 1 ? valueA : valueB;
    case "ease_in":
      return valueA + (valueB - valueA) * (tt * tt);
    case "ease_out":
      return valueA + (valueB - valueA) * (1 - (1 - tt) * (1 - tt));
    case "ease_in_out":
      return valueA + (valueB - valueA) * (tt * tt * (3 - 2 * tt));
    case "bezier": {
      const b = bezier ?? DEFAULT_BEZIER;
      return valueA + (valueB - valueA) * cubicBezierEase(tt, b.x1, b.y1, b.x2, b.y2);
    }
    case "sine":
      return valueA + (valueB - valueA) * (0.5 - 0.5 * Math.cos(Math.PI * tt));
    case "elastic": {
      if (tt <= 0) return valueA;
      if (tt >= 1) return valueB;
      // Decaying oscillation with a soft overshoot (Lottie elastic bounce).
      const decay = Math.pow(2, -8 * tt);
      return (
        valueA +
        (valueB - valueA) *
          (1 - decay * Math.cos((tt * 9 - 0.75) * ((2 * Math.PI) / 3)))
      );
    }
    case "linear":
    default:
      return valueA + (valueB - valueA) * tt;
  }
}

/** Keyframes sorted by frame (ascending), without mutating the input. */
export function sortedKeyframes(keyframes: Keyframe[]): Keyframe[] {
  return [...keyframes].sort((a, b) => a.frame - b.frame || a.id.localeCompare(b.id));
}

/**
 * Evaluate a parameter track at an integer (or fractional) frame.
 *  - no keyframes            -> track.value
 *  - before first / after last -> clamp to the nearest keyframe
 *  - between two keyframes   -> interpolate using the LEFT keyframe's interp
 */
export function evaluateTrack(track: ParamTrack, frame: number): number {
  const kfs = track.keyframes;
  if (!kfs || kfs.length === 0) return track.value;
  if (kfs.length === 1) return kfs[0].value;

  const sorted = sortedKeyframes(kfs);
  if (frame <= sorted[0].frame) return sorted[0].value;
  const last = sorted[sorted.length - 1];
  if (frame >= last.frame) return last.value;

  let lo = 0;
  let hi = sorted.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].frame <= frame) lo = mid;
    else hi = mid;
  }
  const left = sorted[lo];
  const right = sorted[hi];
  const span = right.frame - left.frame;
  const t = span <= 0 ? 0 : (frame - left.frame) / span;
  return interpolate(left.value, right.value, t, left.interp, left.bezier);
}

/* --------------------------------- spring --------------------------------- */

export interface SpringConfig {
  stiffness?: number;
  damping?: number;
  mass?: number;
}

export const DEFAULT_SPRING: Required<SpringConfig> = {
  stiffness: 170,
  damping: 26,
  mass: 1,
};

/**
 * Damped harmonic oscillator progress, normalized so x(0) = 0 and x(inf) = 1.
 * Under-damped solutions overshoot above 1 (the "bounce"); critical and
 * over-damped solutions approach 1 monotonically.
 *
 * @param frame frame index (may be fractional)
 * @param fps   frames per second
 */
export function spring(frame: number, fps: number, config: SpringConfig = {}): number {
  const stiffness = config.stiffness ?? DEFAULT_SPRING.stiffness;
  const damping = config.damping ?? DEFAULT_SPRING.damping;
  const mass = config.mass ?? DEFAULT_SPRING.mass;
  const fpsSafe = fps > 0 ? fps : 30;
  const t = frame / fpsSafe;
  if (!Number.isFinite(t) || t <= 0) return 0;

  const omega = Math.sqrt(Math.max(stiffness, 1e-6) / Math.max(mass, 1e-6));
  const zeta = damping / (2 * Math.sqrt(Math.max(stiffness, 1e-6) * Math.max(mass, 1e-6)));

  if (zeta < 1 - 1e-6) {
    // Under-damped: decaying cosine with an overshoot.
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const env = Math.exp(-zeta * omega * t);
    return 1 - env * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
  }
  if (Math.abs(zeta - 1) <= 1e-6) {
    // Critically damped.
    return 1 - Math.exp(-omega * t) * (1 + omega * t);
  }
  // Over-damped: two real roots.
  const s = omega * Math.sqrt(zeta * zeta - 1);
  const r1 = -zeta * omega + s;
  const r2 = -zeta * omega - s;
  return 1 - (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r2 - r1);
}

/* -------------------------------- velocity -------------------------------- */

/**
 * Finite-difference derivative of a track at `frame` (value units per frame).
 * Central difference: (f(frame+eps) - f(frame-eps)) / (2*eps).
 * Used by the Speed graph in the keyframe editor.
 */
export function speedOf(track: ParamTrack, frame: number, eps = 0.5): number {
  const e = Math.max(1e-3, eps);
  return (evaluateTrack(track, frame + e) - evaluateTrack(track, frame - e)) / (2 * e);
}

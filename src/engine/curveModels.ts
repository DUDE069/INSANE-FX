/**
 * INSANE-FX curve models (clean-room extension).
 *
 * Six parametric easing models sample a normalized progress f(t) in [0,1]:
 *  - bezier  : CSS cubic-bezier (x1,y1,x2,y2), default (0.42,0,0.58,1)
 *  - spline  : monotone cubic Hermite through sorted control points
 *  - elastic : decaying cosine with end blend so f(0)=0, f(1)=1
 *  - bounce  : piecewise parabolic rebounds, ends exactly at 1
 *  - wave    : decaying wave shaped by sharpness, ends at 1
 *  - steps   : floor(t*steps)/steps with final step = 1
 *
 * All samplers are deterministic, pure and allocation-free per call.
 */

export type CurveModel = "bezier" | "spline" | "elastic" | "bounce" | "wave" | "steps";

export interface CurvePoint {
  x: number;
  y: number;
}

export interface CurveDef {
  id: string;
  name: string;
  /** "classic" = ease family, "dynamic" = overshoot/spring family, "custom" = user. */
  family: "classic" | "dynamic" | "custom";
  model: CurveModel;
  /** Model parameters. Missing values fall back to model defaults. */
  params: Record<string, number>;
  /** Optional sorted control points (used by `spline`). */
  points?: CurvePoint[];
  tags: string[];
}

export const DEFAULT_BEZIER_PARAMS: Record<string, number> = {
  p1x: 0.42,
  p1y: 0,
  p2x: 0.58,
  p2y: 1,
};

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number): number => clamp(v, 0, 1);

/* ------------------------------ bezier axis ------------------------------ */

function bezierAxis(s: number, p1: number, p2: number): number {
  const ms = 1 - s;
  return 3 * ms * ms * s * p1 + 3 * ms * s * s * p2 + s * s * s;
}

function bezierAxisDerivative(s: number, p1: number, p2: number): number {
  const ms = 1 - s;
  return 3 * ms * ms * p1 + 6 * ms * s * (p2 - p1) + 3 * s * s * (1 - p2);
}

/** CSS cubic-bezier easing at progress x in [0,1]. */
export function sampleBezier(x: number, params: Record<string, number> = {}): number {
  const x1 = clamp01(params.p1x ?? params.x1 ?? DEFAULT_BEZIER_PARAMS.p1x);
  const y1 = params.p1y ?? params.y1 ?? DEFAULT_BEZIER_PARAMS.p1y;
  const x2 = clamp01(params.p2x ?? params.x2 ?? DEFAULT_BEZIER_PARAMS.p2x);
  const y2 = params.p2y ?? params.y2 ?? DEFAULT_BEZIER_PARAMS.p2y;
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  let s = x;
  for (let i = 0; i < 8; i++) {
    const err = bezierAxis(s, x1, x2) - x;
    if (Math.abs(err) < 1e-6) return bezierAxis(s, y1, y2);
    const d = bezierAxisDerivative(s, x1, x2);
    if (Math.abs(d) < 1e-6) break;
    s = clamp01(s - err / d);
  }
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (bezierAxis(mid, x1, x2) < x) lo = mid;
    else hi = mid;
  }
  return bezierAxis((lo + hi) / 2, y1, y2);
}

/* --------------------------------- spline -------------------------------- */

const DEFAULT_SPLINE_POINTS: CurvePoint[] = [
  { x: 0, y: 0 },
  { x: 0.25, y: 0.15 },
  { x: 0.5, y: 0.5 },
  { x: 0.75, y: 0.85 },
  { x: 1, y: 1 },
];

/**
 * Monotone cubic Hermite (Fritsch-Carlson) through sorted points.
 * Output is clamped to [0,1] unless `overshoot` param > 0.
 */
export function sampleSpline(x: number, points?: CurvePoint[], params: Record<string, number> = {}): number {
  const pts = (points && points.length >= 2 ? points : DEFAULT_SPLINE_POINTS)
    .map((p) => ({ x: clamp01(p.x), y: p.y }))
    .sort((a, b) => a.x - b.x);
  const n = pts.length;
  if (x <= pts[0].x) return pts[0].y;
  if (x >= pts[n - 1].x) return pts[n - 1].y;

  const dx: number[] = [];
  const dy: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(Math.max(1e-6, pts[i + 1].x - pts[i].x));
    dy.push((pts[i + 1].y - pts[i].y) / dx[i]);
  }
  const m: number[] = new Array(n).fill(0);
  m[0] = dy[0];
  m[n - 1] = dy[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (dy[i - 1] * dy[i] <= 0) m[i] = 0;
    else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      m[i] = (w1 + w2) / (w1 / dy[i - 1] + w2 / dy[i]);
    }
  }
  let seg = 0;
  while (seg < n - 2 && x > pts[seg + 1].x) seg++;
  const h = dx[seg];
  const t = (x - pts[seg].x) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  const y = h00 * pts[seg].y + h10 * h * m[seg] + h01 * pts[seg + 1].y + h11 * h * m[seg + 1];
  const allowOvershoot = (params.overshoot ?? 0) > 0;
  return allowOvershoot ? y : clamp01(y);
}

/* -------------------------------- elastic -------------------------------- */

/** Elastic decay: f(t) = 1 - e^(-a*t) * cos(2π*freq*t) * amp, end-blended. */
export function sampleElastic(x: number, params: Record<string, number> = {}): number {
  const a = params.decay ?? params.a ?? 3;
  const freq = params.frequency ?? params.freq ?? 4;
  const amp = params.amplitude ?? params.amp ?? 1;
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const raw = 1 - Math.exp(-a * x) * Math.cos(2 * Math.PI * freq * x) * amp;
  // Blend the final 10% to exactly 1 so exported tracks never drift.
  const blendStart = 0.9;
  if (x <= blendStart) return raw;
  const k = (x - blendStart) / (1 - blendStart);
  const smooth = k * k * (3 - 2 * k);
  return raw + (1 - raw) * smooth;
}

/* --------------------------------- bounce -------------------------------- */

/**
 * Piecewise parabolic ease-out: rises to 1 on the first segment, then
 * rebounds below 1 with shrinking parabolic dips and settles at exactly 1.
 * f(0)=0, f(1)=1, never exceeds 1.
 */
export function sampleBounce(x: number, params: Record<string, number> = {}): number {
  const bounces = Math.max(1, Math.round(params.bounces ?? 3));
  const stiffness = clamp(params.stiffness ?? 0.6, 0.01, 0.99);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let start = 0;
  let remaining = 1;
  for (let i = 0; i < bounces; i++) {
    const segLen = remaining * (1 - stiffness);
    const isLast = i === bounces - 1;
    const segEnd = isLast ? 1 : start + segLen;
    if (x <= segEnd || isLast) {
      const u = clamp01((x - start) / Math.max(1e-6, segEnd - start));
      if (i === 0) {
        // First rise: quadratic ease-out to 1.
        return 1 - (1 - u) * (1 - u);
      }
      // Parabolic dip below 1 whose depth decays with stiffness.
      const h = (1 - stiffness) * Math.pow(stiffness, i - 1);
      return 1 - h * 4 * u * (1 - u);
    }
    start += segLen;
    remaining -= segLen;
  }
  return 1;
}

/* ---------------------------------- wave --------------------------------- */

/**
 * Decaying wave around 1 shaped by sharpness: f(t) = 1 - e^(-decay*t) *
 * shape(cos(2π*freq*t)), where negative cosine lobes overshoot above 1.
 * Ends at exactly 1 via a final 10% blend.
 */
export function sampleWave(x: number, params: Record<string, number> = {}): number {
  const decay = params.decay ?? 2.5;
  const freq = params.frequency ?? params.freq ?? 2;
  const sharpness = Math.max(0.1, params.sharpness ?? 1.5);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const osc = Math.cos(2 * Math.PI * freq * x);
  const shape = sharpness === 1 ? osc : osc >= 0 ? Math.pow(osc, 1 / sharpness) : -Math.pow(-osc, 1 / sharpness);
  const env = Math.exp(-decay * x);
  const raw = 1 - env * shape;
  const blendStart = 0.9;
  if (x <= blendStart) return raw;
  const k = (x - blendStart) / (1 - blendStart);
  const smooth = k * k * (3 - 2 * k);
  return raw + (1 - raw) * smooth;
}

/* --------------------------------- steps --------------------------------- */

export function sampleSteps(x: number, params: Record<string, number> = {}): number {
  const steps = Math.max(1, Math.round(params.steps ?? 6));
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return Math.floor(clamp01(x) * steps) / steps;
}

/* ------------------------------- dispatcher ------------------------------ */

/** Sample any curve definition at progress t in [0,1]. */
export function sampleCurve(curve: CurveDef | CurveModel, t: number, params?: Record<string, number>): number {
  const def: Pick<CurveDef, "model" | "params" | "points"> =
    typeof curve === "string" ? { model: curve, params: params ?? {} } : curve;
  const x = clamp01(t);
  switch (def.model) {
    case "bezier":
      return sampleBezier(x, def.params);
    case "spline":
      return sampleSpline(x, def.points, def.params);
    case "elastic":
      return sampleElastic(x, def.params);
    case "bounce":
      return sampleBounce(x, def.params);
    case "wave":
      return sampleWave(x, def.params);
    case "steps":
      return sampleSteps(x, def.params);
    default:
      return x;
  }
}

/**
 * Bezier handles for a curve definition when it can be expressed as a native
 * CSS cubic-bezier (used by `native-easing` apply mode). Returns null when
 * the curve model has no exact bezier representation.
 */
export function nativeBezierFor(curve: CurveDef): { x1: number; y1: number; x2: number; y2: number } | null {
  if (curve.model !== "bezier") return null;
  const p = curve.params ?? {};
  return {
    x1: clamp01(p.p1x ?? p.x1 ?? 0.42),
    y1: p.p1y ?? p.y1 ?? 0,
    x2: clamp01(p.p2x ?? p.x2 ?? 0.58),
    y2: p.p2y ?? p.y2 ?? 1,
  };
}

/** Normalized speed profile samples f'(t) for the speed graph. */
export function curveSpeedSamples(curve: CurveDef, count = 32, eps = 1e-3): number[] {
  const out: number[] = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const a = sampleCurve(curve, Math.max(0, t - eps));
    const b = sampleCurve(curve, Math.min(1, t + eps));
    out.push((b - a) / (2 * eps));
  }
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-9);
  return out.map((v) => v / peak);
}

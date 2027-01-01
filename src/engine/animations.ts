/**
 * In / Out / Loop animation presets (Spec 008, S1).
 *
 * An AnimationSpec is a pure `apply(t01, params) -> channels` function where
 * t01 is the normalized progress in [0,1]. `evaluateAnimation` maps a frame to
 * t01 (duration/delay/repeat/reverse + easing) and returns the channel deltas
 * that renderFrame composes with the layer transform:
 *
 *   scale       multiplier on layer scale
 *   rotation    degrees added to layer rotation
 *   positionX/Y pixels added to layer position
 *   opacity     multiplier on layer opacity
 *   blur        extra gaussian blur in pixels
 *
 * Easing uses the shared `interpolate` table (keyframes.ts); bounce presets use
 * the shared damped `spring()` evaluated over a normalized 0.75 s window, so
 * preview and native export can share one parity table. Deterministic only.
 */
import type { Interp } from "../store/types";
import { interpolate, spring } from "./keyframes";

export type AnimationGroup = "in" | "out" | "loop";

export interface AnimationOutput {
  scale?: number;
  rotation?: number;
  positionX?: number;
  positionY?: number;
  opacity?: number;
  blur?: number;
}

export type SlideDirection = "left" | "right" | "up" | "down";

export interface AnimationParams {
  /** seconds, default 1.5, clamped to [0.2, 5] */
  duration?: number;
  /** seconds, default 0 */
  delay?: number;
  easing?: Interp;
  /** only meaningful for slide/floating presets; numbers map 0=left 1=right 2=up 3=down */
  direction?: SlideDirection | number;
  startValue?: number;
  endValue?: number;
  /** loop cycles (repeats); accepted but ignored by In/Out presets */
  repeat?: number;
  reverse?: boolean;
}

export interface AnimationSpec {
  id: string;
  name: string;
  group: AnimationGroup;
  apply(t01: number, params: AnimationParams): AnimationOutput;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Map the optional numeric direction to a slide direction (0=left..3=down). */
function directionOf(params: AnimationParams, fallback: SlideDirection = "right"): SlideDirection {
  const d = params.direction;
  if (d === "left" || d === "right" || d === "up" || d === "down") return d;
  if (typeof d === "number" && Number.isFinite(d)) {
    return (["left", "right", "up", "down"] as const)[Math.round(clamp(d, 0, 3))];
  }
  return fallback;
}

/** Default travel distance for slide presets (layer-space pixels). */
const SLIDE_TRAVEL = 240;
/** Default extra blur for blur presets. */
const BLUR_TRAVEL = 12;

/**
 * Spring progress in [0,1] (with overshoot) using the shared damped oscillator.
 * The normalized t01 is mapped to 0.75 s at a 60 fps reference; damping is
 * lowered so the bounce overshoots visibly.
 */
function springProgress(t01: number): number {
  return spring(t01 * 45, 60, { stiffness: 170, damping: 14, mass: 1 });
}

/** Deterministic stepped flicker value for step index `i` (no Math.random). */
function flickerAt(i: number): number {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

const TAU = Math.PI * 2;

/* -------------------------------- presets -------------------------------- */

export const IN_ANIMATIONS: AnimationSpec[] = [
  {
    id: "fade_in",
    name: "Fade In",
    group: "in",
    apply: (t, p) => ({ opacity: lerp(p.startValue ?? 0, p.endValue ?? 1, t) }),
  },
  {
    id: "zoom_in",
    name: "Zoom In",
    group: "in",
    apply: (t, p) => ({
      scale: lerp(p.startValue ?? 0.3, p.endValue ?? 1, t),
      opacity: clamp(t * 1.6, 0, 1),
    }),
  },
  {
    id: "slide_left",
    name: "Slide Left",
    group: "in",
    apply: (t, p) => ({
      positionX: (1 - t) * -Math.abs(p.startValue ?? SLIDE_TRAVEL),
      opacity: clamp(t * 1.4, 0, 1),
    }),
  },
  {
    id: "slide_right",
    name: "Slide Right",
    group: "in",
    apply: (t, p) => ({
      positionX: (1 - t) * Math.abs(p.startValue ?? SLIDE_TRAVEL),
      opacity: clamp(t * 1.4, 0, 1),
    }),
  },
  {
    id: "bounce_in",
    name: "Bounce In",
    group: "in",
    apply: (t) => {
      const s = springProgress(t);
      return { scale: clamp(s, 0, 1.35), opacity: clamp(t * 3, 0, 1) };
    },
  },
  {
    id: "pop_up",
    name: "Pop Up",
    group: "in",
    apply: (t) => ({
      scale: lerp(0.6, 1, t),
      positionY: (1 - t) * 40,
      opacity: clamp(t * 1.5, 0, 1),
    }),
  },
  {
    id: "rotate_in",
    name: "Rotate In",
    group: "in",
    apply: (t, p) => ({
      rotation: (1 - t) * (p.startValue ?? -180),
      scale: lerp(0.5, 1, t),
      opacity: clamp(t * 1.5, 0, 1),
    }),
  },
  {
    id: "blur_in",
    name: "Blur In",
    group: "in",
    apply: (t, p) => ({
      blur: (1 - t) * Math.abs(p.startValue ?? BLUR_TRAVEL),
      opacity: clamp(t * 1.4, 0, 1),
    }),
  },
];

export const OUT_ANIMATIONS: AnimationSpec[] = [
  {
    id: "fade_out",
    name: "Fade Out",
    group: "out",
    apply: (t, p) => ({ opacity: lerp(p.startValue ?? 1, p.endValue ?? 0, t) }),
  },
  {
    id: "zoom_out",
    name: "Zoom Out",
    group: "out",
    apply: (t, p) => ({
      scale: lerp(p.startValue ?? 1, p.endValue ?? 0.3, t),
      opacity: 1 - t,
    }),
  },
  {
    id: "slide_out",
    name: "Slide Out",
    group: "out",
    apply: (t, p) => {
      const dir = directionOf(p, "right");
      const travel = Math.abs(p.startValue ?? SLIDE_TRAVEL) * t;
      const axis =
        dir === "left"
          ? { x: -travel, y: 0 }
          : dir === "right"
            ? { x: travel, y: 0 }
            : dir === "up"
              ? { x: 0, y: -travel }
              : { x: 0, y: travel };
      return { positionX: axis.x, positionY: axis.y, opacity: 1 - t };
    },
  },
  {
    id: "bounce_out",
    name: "Bounce Out",
    group: "out",
    apply: (t) => {
      const s = springProgress(t);
      return { scale: 1 - s * 0.35, opacity: 1 - t };
    },
  },
  {
    id: "rotate_out",
    name: "Rotate Out",
    group: "out",
    apply: (t, p) => ({
      rotation: t * (p.endValue ?? 180),
      scale: lerp(1, 0.6, t),
      opacity: 1 - t,
    }),
  },
  {
    id: "shrink",
    name: "Shrink",
    group: "out",
    apply: (t, p) => ({
      scale: lerp(1, p.endValue ?? 0.1, t),
      opacity: 1 - t,
    }),
  },
  {
    id: "blur_out",
    name: "Blur Out",
    group: "out",
    apply: (t, p) => ({
      blur: t * Math.abs(p.endValue ?? BLUR_TRAVEL),
      opacity: 1 - t,
    }),
  },
];

export const LOOP_ANIMATIONS: AnimationSpec[] = [
  {
    id: "pulse",
    name: "Pulse",
    group: "loop",
    apply: (t, p) => ({ scale: 1 + (p.startValue ?? 0.08) * Math.sin(TAU * t) }),
  },
  {
    id: "floating",
    name: "Floating",
    group: "loop",
    apply: (t, p) => ({ positionY: Math.sin(TAU * t) * (p.startValue ?? 12) }),
  },
  {
    id: "shake",
    name: "Shake",
    group: "loop",
    apply: (t, p) => {
      const amp = p.startValue ?? 6;
      return { positionX: Math.sin(TAU * t * 3) * amp, positionY: Math.cos(TAU * t * 5) * amp * 0.5 };
    },
  },
  {
    id: "swing",
    name: "Swing",
    group: "loop",
    apply: (t, p) => ({ rotation: Math.sin(TAU * t) * (p.startValue ?? 8) }),
  },
  {
    id: "bounce",
    name: "Bounce",
    group: "loop",
    apply: (t, p) => ({ positionY: -Math.abs(Math.sin(Math.PI * t)) * (p.startValue ?? 18) }),
  },
  {
    id: "breathing",
    name: "Breathing",
    group: "loop",
    apply: (t, p) => ({ scale: 1 + (p.startValue ?? 0.05) * (0.5 - 0.5 * Math.cos(TAU * t)) }),
  },
  {
    id: "flicker",
    name: "Flicker",
    group: "loop",
    apply: (t, p) => {
      const steps = Math.max(2, Math.round(p.endValue ?? 12));
      const step = Math.floor(t * steps) % steps;
      return { opacity: clamp(0.45 + 0.55 * flickerAt(step), 0, 1) };
    },
  },
  {
    id: "rotation_loop",
    name: "Rotation Loop",
    group: "loop",
    apply: (t) => ({ rotation: 360 * t }),
  },
];

/** All presets in UI order: In (8) -> Out (7) -> Loop (8). */
export const ANIMATIONS: AnimationSpec[] = [...IN_ANIMATIONS, ...OUT_ANIMATIONS, ...LOOP_ANIMATIONS];

export const ANIMATION_GROUPS: ReadonlyArray<{
  id: AnimationGroup;
  label: string;
  items: AnimationSpec[];
}> = [
  { id: "in", label: "In", items: IN_ANIMATIONS },
  { id: "out", label: "Out", items: OUT_ANIMATIONS },
  { id: "loop", label: "Loop", items: LOOP_ANIMATIONS },
];

const ANIMATION_BY_ID: Record<string, AnimationSpec> = ANIMATIONS.reduce(
  (acc, a) => {
    acc[a.id] = a;
    return acc;
  },
  {} as Record<string, AnimationSpec>
);

export function getAnimation(id: string): AnimationSpec | undefined {
  return ANIMATION_BY_ID[id];
}

export function animationIds(): string[] {
  return ANIMATIONS.map((a) => a.id);
}

/* ------------------------------- evaluation ------------------------------- */

/** Normalize the loose command/UI params (Record<string, number> allowed). */
export function normalizeAnimationParams(
  params: AnimationParams | Record<string, number> = {}
): AnimationParams {
  const raw = params as Record<string, unknown>;
  const num = (key: string, fallback: number): number => {
    const v = raw[key];
    return typeof v === "number" && Number.isFinite(v) ? v : fallback;
  };
  const easing = typeof raw.easing === "string" ? (raw.easing as Interp) : undefined;
  const direction =
    typeof raw.direction === "string" || typeof raw.direction === "number"
      ? (raw.direction as SlideDirection | number)
      : undefined;
  const reverse = raw.reverse === true || (typeof raw.reverse === "number" && raw.reverse > 0.5);
  const startValue = typeof raw.startValue === "number" ? raw.startValue : undefined;
  const endValue = typeof raw.endValue === "number" ? raw.endValue : undefined;
  return {
    duration: clamp(num("duration", 1.5), 0.2, 5),
    delay: Math.max(0, num("delay", 0)),
    easing,
    direction,
    startValue,
    endValue,
    repeat: Math.max(1, Math.round(num("repeat", 1))),
    reverse,
  };
}

/** Map a frame to normalized progress for the given group. */
function progressAt(group: AnimationGroup, frame: number, fps: number, p: AnimationParams): number {
  const fpsSafe = fps > 0 ? fps : 30;
  const duration = clamp(p.duration ?? 1.5, 0.2, 5);
  const delay = Math.max(0, p.delay ?? 0);
  const repeat = Math.max(1, Math.round(p.repeat ?? 1));
  const time = frame / fpsSafe - delay;
  if (group === "loop") {
    const phase = (time / duration) * repeat;
    const wrapped = phase - Math.floor(phase);
    return p.reverse ? 1 - wrapped : wrapped;
  }
  const t = clamp(time / duration, 0, 1);
  return p.reverse ? 1 - t : t;
}

/**
 * Evaluate an animation preset at a frame.
 * Unknown ids return an empty channel set (identity).
 */
export function evaluateAnimation(
  animationId: string,
  frame: number,
  fps: number,
  params: AnimationParams | Record<string, number> = {}
): AnimationOutput {
  const spec = ANIMATION_BY_ID[animationId];
  if (!spec) return {};
  const p = normalizeAnimationParams(params);
  let t = progressAt(spec.group, frame, fps, p);
  const rawEased = p.easing
    ? p.easing
    : spec.group === "in" || spec.group === "out"
      ? ("ease_out" as Interp)
      : ("linear" as Interp);
  if (rawEased !== "linear") {
    t = interpolate(0, 1, t, rawEased);
  }
  return spec.apply(clamp(t, 0, 1), p);
}

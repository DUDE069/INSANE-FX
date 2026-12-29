/**
 * INSANE-FX built-in curve catalog: 21 INSANE dynamic curves + 23 classic
 * ease curves (44 total). Original names; no third-party curve data.
 */
import type { CurveDef, CurveModel } from "./curveModels";

const classic = (id: string, name: string, model: CurveModel, params: Record<string, number>, tags: string[]): CurveDef => ({
  id,
  name,
  family: "classic",
  model,
  params,
  tags,
});

const dynamic = (id: string, name: string, model: CurveModel, params: Record<string, number>, tags: string[]): CurveDef => ({
  id,
  name,
  family: "dynamic",
  model,
  params,
  tags,
});

/* 23 classic eases */
const CLASSIC: CurveDef[] = [
  classic("classic-linear", "Linear", "bezier", { p1x: 0, p1y: 0, p2x: 1, p2y: 1 }, ["linear", "speed"]),
  classic("classic-ease", "CSS Ease", "bezier", { p1x: 0.25, p1y: 0.1, p2x: 0.25, p2y: 1 }, ["ease", "smooth"]),
  classic("classic-ease-in-out", "CSS Ease In Out", "bezier", { p1x: 0.42, p1y: 0, p2x: 0.58, p2y: 1 }, ["ease-in-out", "smooth"]),
  classic("classic-ease-in", "CSS Ease In", "bezier", { p1x: 0.42, p1y: 0, p2x: 1, p2y: 1 }, ["ease-in"]),
  classic("classic-ease-out", "CSS Ease Out", "bezier", { p1x: 0, p1y: 0, p2x: 0.58, p2y: 1 }, ["ease-out"]),
  classic("classic-quad-in", "Quad In", "bezier", { p1x: 0.11, p1y: 0, p2x: 0.5, p2y: 0 }, ["ease-in"]),
  classic("classic-quad-out", "Quad Out", "bezier", { p1x: 0.5, p1y: 1, p2x: 0.89, p2y: 1 }, ["ease-out"]),
  classic("classic-quad-in-out", "Quad In Out", "bezier", { p1x: 0.45, p1y: 0, p2x: 0.55, p2y: 1 }, ["ease-in-out"]),
  classic("classic-cubic-in", "Cubic In", "bezier", { p1x: 0.32, p1y: 0, p2x: 0.67, p2y: 0 }, ["ease-in"]),
  classic("classic-cubic-out", "Cubic Out", "bezier", { p1x: 0.33, p1y: 1, p2x: 0.68, p2y: 1 }, ["ease-out"]),
  classic("classic-cubic-in-out", "Cubic In Out", "bezier", { p1x: 0.65, p1y: 0, p2x: 0.35, p2y: 1 }, ["ease-in-out"]),
  classic("classic-quart-in", "Quart In", "bezier", { p1x: 0.5, p1y: 0, p2x: 0.75, p2y: 0 }, ["ease-in"]),
  classic("classic-quart-out", "Quart Out", "bezier", { p1x: 0.25, p1y: 1, p2x: 0.5, p2y: 1 }, ["ease-out"]),
  classic("classic-quart-in-out", "Quart In Out", "bezier", { p1x: 0.76, p1y: 0, p2x: 0.24, p2y: 1 }, ["ease-in-out"]),
  classic("classic-quint-in", "Quint In", "bezier", { p1x: 0.64, p1y: 0, p2x: 0.78, p2y: 0 }, ["ease-in"]),
  classic("classic-quint-out", "Quint Out", "bezier", { p1x: 0.22, p1y: 1, p2x: 0.36, p2y: 1 }, ["ease-out"]),
  classic("classic-quint-in-out", "Quint In Out", "bezier", { p1x: 0.83, p1y: 0, p2x: 0.17, p2y: 1 }, ["ease-in-out"]),
  classic("classic-expo-in", "Expo In", "bezier", { p1x: 0.7, p1y: 0, p2x: 0.84, p2y: 0 }, ["ease-in", "snappy"]),
  classic("classic-expo-out", "Expo Out", "bezier", { p1x: 0.16, p1y: 1, p2x: 0.3, p2y: 1 }, ["ease-out", "snappy"]),
  classic("classic-expo-in-out", "Expo In Out", "bezier", { p1x: 0.87, p1y: 0, p2x: 0.13, p2y: 1 }, ["ease-in-out", "snappy"]),
  classic("classic-circ-in", "Circ In", "bezier", { p1x: 0.55, p1y: 0, p2x: 1, p2y: 0.45 }, ["ease-in"]),
  classic("classic-circ-out", "Circ Out", "bezier", { p1x: 0, p1y: 0.55, p2x: 0.45, p2y: 1 }, ["ease-out"]),
  classic("classic-circ-in-out", "Circ In Out", "bezier", { p1x: 0.85, p1y: 0, p2x: 0.15, p2y: 1 }, ["ease-in-out"]),
];

/* 21 INSANE dynamic curves */
const DYNAMIC: CurveDef[] = [
  dynamic("insane-spring-soft", "Spring Soft", "elastic", { decay: 4.5, frequency: 2, amplitude: 0.6 }, ["overshoot", "soft"]),
  dynamic("insane-spring-tight", "Spring Tight", "elastic", { decay: 5.5, frequency: 3.5, amplitude: 0.9 }, ["overshoot", "snappy"]),
  dynamic("insane-spring-wild", "Spring Wild", "elastic", { decay: 2.2, frequency: 5, amplitude: 1.2 }, ["overshoot", "playful"]),
  dynamic("insane-elastic-pop", "Elastic Pop", "elastic", { decay: 3, frequency: 4, amplitude: 1 }, ["overshoot", "pop"]),
  dynamic("insane-elastic-snap", "Elastic Snap", "elastic", { decay: 6, frequency: 6, amplitude: 1 }, ["overshoot", "snappy"]),
  dynamic("insane-elastic-slow", "Elastic Slow", "elastic", { decay: 1.6, frequency: 2.5, amplitude: 1 }, ["overshoot", "slow"]),
  dynamic("insane-bounce-drop", "Bounce Drop", "bounce", { bounces: 3, stiffness: 0.6 }, ["bounce"]),
  dynamic("insane-bounce-heavy", "Bounce Heavy", "bounce", { bounces: 2, stiffness: 0.75 }, ["bounce", "heavy"]),
  dynamic("insane-bounce-playful", "Bounce Playful", "bounce", { bounces: 5, stiffness: 0.55 }, ["bounce", "playful"]),
  dynamic("insane-bounce-elastic", "Bounce Elastic", "bounce", { bounces: 4, stiffness: 0.45 }, ["bounce", "overshoot"]),
  dynamic("insane-bounce-settle", "Bounce Settle", "bounce", { bounces: 6, stiffness: 0.5 }, ["bounce", "settle"]),
  dynamic("insane-wave-gentle", "Wave Gentle", "wave", { decay: 2.5, frequency: 1.5, sharpness: 1 }, ["wave", "smooth"]),
  dynamic("insane-wave-ripple", "Wave Ripple", "wave", { decay: 1.8, frequency: 3, sharpness: 1.5 }, ["wave"]),
  dynamic("insane-wave-flutter", "Wave Flutter", "wave", { decay: 1.2, frequency: 5, sharpness: 2 }, ["wave", "fast"]),
  dynamic("insane-wave-pulse", "Wave Pulse", "wave", { decay: 3.5, frequency: 2, sharpness: 0.7 }, ["wave", "soft"]),
  dynamic("insane-spline-s-curve", "Spline S-Curve", "spline", { overshoot: 0 }, ["smooth", "overshoot-safe"]),
  dynamic("insane-spline-snap", "Spline Snap", "spline", { overshoot: 0 }, ["snappy", "overshoot-safe"],),
  dynamic("insane-spline-drift", "Spline Drift", "spline", { overshoot: 1 }, ["overshoot"]),
  dynamic("insane-steps-4", "Steps 4", "steps", { steps: 4 }, ["stepped"]),
  dynamic("insane-steps-8", "Steps 8", "steps", { steps: 8 }, ["stepped"]),
  dynamic("insane-steps-12", "Steps 12", "steps", { steps: 12 }, ["stepped"]),
];

export const INSANE_CURVES: CurveDef[] = [...CLASSIC, ...DYNAMIC];

export const CURVE_BY_ID: Record<string, CurveDef> = Object.fromEntries(
  INSANE_CURVES.map((curve) => [curve.id, curve])
);

export const CURVE_FAMILIES: Array<"classic" | "dynamic" | "custom"> = ["classic", "dynamic", "custom"];

export function curvesByFamily(family: "classic" | "dynamic" | "custom"): CurveDef[] {
  return INSANE_CURVES.filter((curve) => curve.family === family);
}

/** Search curves by name or tag. */
export function searchCurves(query: string): CurveDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return INSANE_CURVES;
  return INSANE_CURVES.filter(
    (curve) =>
      curve.name.toLowerCase().includes(q) ||
      curve.id.toLowerCase().includes(q) ||
      curve.tags.some((tag) => tag.includes(q))
  );
}

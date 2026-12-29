/**
 * Effects browser views + schema-driven parameter definitions (Spec 008, S1).
 *
 * The 12 catalogue categories are presented through the 12 display groups
 * required by the brief. Every catalogue effect lands in exactly one view
 * (Audio Effects is defined but empty because the catalogue has no audio
 * category; audio generator effects stay under Video Effects).
 *
 * Parameter schemas are the source of truth for the inspector and for
 * `apply_effect` payloads: exact schemas for the four flagship families from
 * the brief, with the catalogue's `parametric_sliders` merged in when present.
 */
import { ALL_EFFECTS, CATEGORIES } from "./index";
import type { EffectEntry, ParametricSlider } from "./index";
import { prettyParamLabel } from "./packages";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "../engine/kernels/registry.generated";

/* --------------------------------- views --------------------------------- */

export const VIEW_GROUP_LABELS: readonly string[] = [
  "Video Effects",
  "Color Effects",
  "Blur & Sharpen",
  "Distortion",
  "Stylize",
  "Lighting",
  "Cinematic",
  "Texture",
  "Keying",
  "Masks",
  "Transitions",
  "Audio Effects",
] as const;

export interface EffectView {
  id: string;
  label: string;
  effects: EffectEntry[];
}

/** Display group for a catalogue category. */
const CATEGORY_TO_VIEW: Record<string, string> = {
  blur_focus: "Blur & Sharpen",
  light_glow: "Lighting",
  color_correction: "Color Effects",
  distortion_warp: "Distortion",
  glitch_digital: "Video Effects",
  stylize_artistic: "Stylize",
  noise_texture: "Texture",
  transform_motion: "Video Effects",
  shadow_outline: "Cinematic",
  keying_masking: "Keying",
  time_based: "Video Effects",
  generators_vfx: "Video Effects",
};

/**
 * Resolve the display group for one effect. Id-level refinements keep the
 * Masks / Transitions groups meaningful while still assigning every effect
 * to exactly one group.
 */
export function viewGroupForEffect(effect: EffectEntry): string {
  // Exact registry lookup (no substring matching): Masks are the mask_glsl
  // kernel family, Transitions are the gl-transitions engine family.
  const spec = (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[effect.id];
  if (spec) {
    if (spec.kernel === "mask_glsl") return "Masks";
    if (spec.engine === "transition") return "Transitions";
  }
  return CATEGORY_TO_VIEW[effect.category] ?? "Video Effects";
}

/**
 * The 12 display views in fixed order, each with its effects in catalogue
 * order (all views are defined even when empty).
 */
export function getViews(): EffectView[] {
  const buckets = new Map<string, EffectEntry[]>();
  VIEW_GROUP_LABELS.forEach((label) => buckets.set(label, []));
  CATEGORIES.forEach((category) => {
    category.effects.forEach((effect) => {
      const group = viewGroupForEffect(effect);
      const bucket = buckets.get(group);
      if (bucket) bucket.push(effect);
      else buckets.get("Video Effects")?.push(effect);
    });
  });
  return VIEW_GROUP_LABELS.map((label) => ({
    id: label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    label,
    effects: buckets.get(label) ?? [],
  }));
}

/* ---------------------------- favorites / recents -------------------------- */

const FAVORITES_KEY = "insane-fx-favorites";
const RECENTS_KEY = "insane-fx-recents";

function storageGet(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readIdList(key: string): string[] {
  const store = storageGet();
  if (!store) return [];
  try {
    const raw = store.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string" && v in ALL_EFFECTS)
      : [];
  } catch {
    return [];
  }
}

function writeIdList(key: string, ids: string[]): void {
  const store = storageGet();
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify(ids));
  } catch {
    /* storage full / disabled: views still work in-memory */
  }
}

export function getFavorites(): string[] {
  return readIdList(FAVORITES_KEY);
}

export function isFavorite(effectId: string): boolean {
  return getFavorites().includes(effectId);
}

/** Toggle a favorite; returns the new favorite state. */
export function toggleFavorite(effectId: string): boolean {
  const ids = getFavorites();
  const idx = ids.indexOf(effectId);
  if (idx >= 0) {
    ids.splice(idx, 1);
    writeIdList(FAVORITES_KEY, ids);
    return false;
  }
  ids.unshift(effectId);
  writeIdList(FAVORITES_KEY, ids.slice(0, 200));
  return true;
}

export function getRecents(): string[] {
  return readIdList(RECENTS_KEY);
}

/** Push an effect onto the recents list (most recent first, capped). */
export function pushRecent(effectId: string, cap = 24): void {
  if (!(effectId in ALL_EFFECTS)) return;
  const ids = getRecents().filter((id) => id !== effectId);
  ids.unshift(effectId);
  writeIdList(RECENTS_KEY, ids.slice(0, cap));
}

/* -------------------------------- trending -------------------------------- */

/** Deterministic FNV-1a hash -> [0,1). */
function hash01(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * Deterministic trending score: hashed id (80%) + slider richness (20%).
 * Stable across sessions and platforms, no randomness or time input.
 */
export function trendingScore(effect: EffectEntry): number {
  const base = hash01(effect.id);
  const richness = Math.min((effect.parametric_sliders?.length ?? 0) / 8, 1);
  return Math.round((base * 0.8 + richness * 0.2) * 1e6) / 1e6;
}

/** Top trending effects, highest score first (ties broken by id). */
export function getTrending(limit = 30): EffectEntry[] {
  return Object.values(ALL_EFFECTS)
    .sort((a, b) => trendingScore(b) - trendingScore(a) || a.id.localeCompare(b.id))
    .slice(0, limit);
}

/* ----------------------------- parameter schema --------------------------- */

export type ParamType = "float" | "int" | "bool" | "enum";

export interface ParamSchema {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  type?: ParamType;
  /** enum option values (integers) */
  values?: number[];
  /** enum option labels, parallel to `values` */
  valueLabels?: string[];
  description?: string;
}

const BOOL = (key: string, label: string, def = 1): ParamSchema => ({
  key,
  label,
  min: 0,
  max: 1,
  step: 1,
  default: def,
  type: "bool",
});

const ENUM = (
  key: string,
  label: string,
  labels: string[],
  def = 0
): ParamSchema => ({
  key,
  label,
  min: 0,
  max: Math.max(0, labels.length - 1),
  step: 1,
  default: def,
  type: "enum",
  values: labels.map((_, i) => i),
  valueLabels: labels,
});

/** Exact schema from the brief for Gaussian Blur. */
const BLUR_GAUSSIAN_SCHEMA: ParamSchema[] = [
  { key: "blur_amount", label: "Blur Amount", min: 0, max: 100, step: 1, default: 10 },
  { key: "horizontal_blur", label: "Horizontal Blur", min: 0, max: 100, step: 1, default: 10 },
  { key: "vertical_blur", label: "Vertical Blur", min: 0, max: 100, step: 1, default: 10 },
  BOOL("repeat_edge_pixels", "Repeat Edge Pixels", 1),
  BOOL("enabled", "Enabled", 1),
];

/** Exact schema from the brief for every glow_* effect. */
const GLOW_SCHEMA: ParamSchema[] = [
  { key: "threshold", label: "Threshold", min: 0, max: 1, step: 0.01, default: 0.5 },
  { key: "radius", label: "Radius", min: 0, max: 100, step: 1, default: 20 },
  { key: "intensity", label: "Intensity", min: 0, max: 10, step: 0.1, default: 1 },
  ENUM("blend", "Blend", ["Screen", "Add", "Overlay", "Soft Light"], 0),
];

/** Exact schema from the brief for RGB Glitch. */
const GLITCH_RGB_SCHEMA: ParamSchema[] = [
  { key: "intensity", label: "Intensity", min: 0, max: 1, step: 0.01, default: 0.5 },
  { key: "red_offset", label: "Red Offset", min: -50, max: 50, step: 1, default: 10 },
  { key: "green_offset", label: "Green Offset", min: -50, max: 50, step: 1, default: 0 },
  { key: "blue_offset", label: "Blue Offset", min: -50, max: 50, step: 1, default: -10 },
  ENUM("direction", "Direction", ["Horizontal", "Vertical", "Diagonal", "Radial"], 0),
  { key: "blend_amount", label: "Blend Amount", min: 0, max: 1, step: 0.01, default: 1 },
];

/** Exact schema from the brief for every color_* effect. */
const COLOR_SCHEMA: ParamSchema[] = [
  { key: "brightness", label: "Brightness", min: -100, max: 100, step: 1, default: 0 },
  { key: "contrast", label: "Contrast", min: -100, max: 100, step: 1, default: 0 },
  { key: "saturation", label: "Saturation", min: -100, max: 100, step: 1, default: 0 },
  { key: "temperature", label: "Temperature", min: -100, max: 100, step: 1, default: 0 },
  { key: "lift", label: "Lift", min: -100, max: 100, step: 1, default: 0 },
  { key: "gamma", label: "Gamma", min: 0.1, max: 5, step: 0.01, default: 1 },
  { key: "gain", label: "Gain", min: 0, max: 3, step: 0.01, default: 1 },
];

function sliderToSchema(slider: ParametricSlider): ParamSchema {
  return {
    key: slider.name,
    label: prettyParamLabel(slider.name),
    min: slider.min,
    max: slider.max,
    step: slider.step,
    default: slider.default,
    description: slider.description,
  };
}

/**
 * Parameter schema for an effect id.
 * Base family schema (blur_gaussian / glow_* / glitch_rgb / color_*) plus any
 * catalogue `parametric_sliders` not already covered (matched by key or label).
 * Unknown effects with no sliders get a single generic Intensity slider.
 */
export function effectParamSchema(effectId: string): ParamSchema[] {
  const base: ParamSchema[] =
    effectId === "blur_gaussian"
      ? BLUR_GAUSSIAN_SCHEMA.map((p) => ({ ...p }))
      : effectId.startsWith("glow_")
        ? GLOW_SCHEMA.map((p) => ({ ...p }))
        : effectId === "glitch_rgb"
          ? GLITCH_RGB_SCHEMA.map((p) => ({ ...p }))
          : effectId.startsWith("color_")
            ? COLOR_SCHEMA.map((p) => ({ ...p }))
            : [];

  const entry = ALL_EFFECTS[effectId];
  entry?.parametric_sliders?.forEach((slider) => {
    const covered = base.some(
      (p) =>
        p.key === slider.name ||
        p.label.toLowerCase() === slider.name.toLowerCase() ||
        p.label.toLowerCase() === prettyParamLabel(slider.name).toLowerCase()
    );
    if (!covered) base.push(sliderToSchema(slider));
  });

  if (base.length === 0) {
    base.push({ key: "intensity", label: "Intensity", min: 0, max: 1, step: 0.01, default: 0.5 });
  }
  return base;
}

/** Default parameter values (key -> default) for an effect id. */
export function defaultParamValues(effectId: string): Record<string, number> {
  const out: Record<string, number> = {};
  effectParamSchema(effectId).forEach((p) => {
    out[p.key] = p.default;
  });
  return out;
}

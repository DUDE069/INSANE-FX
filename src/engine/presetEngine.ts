/**
 * Data-driven Versioned JSON Preset Engine (Phase 2).
 *
 * Implements:
 *  - Versioned preset schema (`PresetDefinitionV1`) & `migratePreset()`
 *  - Normalized progress math `p = clamp((t - t0) / D, 0, 1)` + named easing
 *    reusing `cubicBezierEase` / `sampleElastic` / `sampleBounce`
 *  - FPS timing conversion across 24 / 25 / 30 / 60 fps
 *  - Reduced-flash dampening for strobe / flash presets
 *  - Reusable primitive evaluation (`evaluatePresetAtProgress`) with zero
 *    one-off hardcoded renderer per preset
 *  - Capability matching & Blank-Overlay Rule target mapping
 */
import type { EffectEntry } from "../catalog/index";
import p0P1Raw from "../catalog/presets_p0_p1.json";
import viralRaw from "../catalog/presets_viral.json";
import { cubicBezierEase } from "./keyframes";
import { sampleBounce, sampleElastic } from "./curveModels";
import { isFilmCraftRecipe, isVisiblePixelEffect, mapToFilmCraftEffect, mapToFilmCraftTransition } from "./filmcraftSupport";
import type { NleMode } from "./nleAdapter";

export type PresetPriority = "P0" | "P1" | "P2" | "P3" | "P4";

export type PresetEasingName =
  | "linear"
  | "easeIn"
  | "easeOut"
  | "easeOutExpo"
  | "backOvershoot"
  | "easeInOut"
  | "easeInOutCubic"
  | "elastic"
  | "bounce";

export type PresetOperation =
  | "translate"
  | "scale"
  | "rotate"
  | "opacity"
  | "directionalBlur"
  | "zoomBlur"
  | "gaussianBlur"
  | "colorTint"
  | "vignette"
  | "maskWipe"
  | "rgbSplit"
  | "shake"
  | "lightLeak"
  | "shader"
  | "composite";

export type PresetFallbackMode =
  | "apply_to_selected_cut"
  | "apply_to_bound_clip"
  | "render_prores_mov"
  | "export_cube_lut";

export type ParamUnit = "s" | "px" | "deg" | "%" | "0-1";

export interface PresetParameterSchema {
  label: string;
  default: number;
  min: number;
  max: number;
  step: number;
  unit: ParamUnit;
}

export interface PresetHostStatusMap {
  filmcraft: "supported" | "planned" | "export_only";
  premiere: "supported" | "planned" | "export_only";
  resolve: "supported" | "planned" | "export_only";
  export: "supported" | "planned";
}

export interface PresetDefinitionV1 {
  id: string;
  name: string;
  category: string;
  viralGroup?: string;
  priority: PresetPriority;
  version: 1;
  durationSeconds: number;
  minDurationSeconds?: number;
  maxDurationSeconds?: number;
  easing: PresetEasingName;
  reducedFlashSafe?: boolean;
  parameters: Record<string, PresetParameterSchema>;
  operations: PresetOperation[];
  requires: string[];
  fallback: PresetFallbackMode;
  license: string;
  hostStatus: PresetHostStatusMap;
  sourceUrl: string;
  aliases?: string[];
  tags?: string[];
}

export interface AdapterCapabilityFlags {
  live: boolean;
  twoClips?: boolean;
  transform?: boolean;
  blur?: boolean;
  mask?: boolean;
  opacity?: boolean;
  color?: boolean;
  shader?: boolean;
}

export interface PresetFrameState {
  presetId: string;
  rawProgress: number;
  easedProgress: number;
  durationSeconds: number;
  totalFrames: number;
  fps: number;
  reducedFlashApplied: boolean;
  translateX: number;
  translateY: number;
  scale: number;
  rotationDeg: number;
  opacity: number;
  blurPx: number;
  zoomBlur: number;
  wipeProgress: number;
  rgbSplitPx: number;
  flashAlpha: number;
  lightLeakAlpha: number;
  shakeOffsetX: number;
  shakeOffsetY: number;
}

export const SUPPORTED_FPS = [24, 25, 30, 60] as const;

export const EASING_OPTIONS: readonly PresetEasingName[] = [
  "linear",
  "easeIn",
  "easeOut",
  "easeOutExpo",
  "backOvershoot",
  "easeInOut",
  "easeInOutCubic",
  "elastic",
  "bounce",
] as const;

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Evaluate normalized progress p = clamp((t - t0) / D, 0, 1). */
export function computeNormalizedProgress(
  tSeconds: number,
  startSeconds: number,
  durationSeconds: number
): number {
  const safeDuration = Math.max(0.01, durationSeconds);
  return clamp01((tSeconds - startSeconds) / safeDuration);
}

/** Convert duration in seconds to project frames at 24/25/30/60 fps cleanly. */
export function secondsToFramesForFps(seconds: number, fps: number): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  return Math.max(1, Math.round(Math.max(0, seconds) * safeFps));
}

/** Apply named easing curve using shared keyframe / curveModels primitives. */
export function evaluateEasing(p: number, easing: PresetEasingName): number {
  const t = clamp01(p);
  switch (easing) {
    case "linear":
      return t;
    case "easeIn":
      return cubicBezierEase(t, 0.42, 0, 1, 1);
    case "easeOut":
      return cubicBezierEase(t, 0, 0, 0.58, 1);
    case "easeOutExpo":
      return cubicBezierEase(t, 0.16, 1, 0.3, 1);
    case "backOvershoot":
      return cubicBezierEase(t, 0.34, 1.45, 0.64, 1);
    case "easeInOut":
      return cubicBezierEase(t, 0.42, 0, 0.58, 1);
    case "easeInOutCubic":
      return cubicBezierEase(t, 0.65, 0, 0.35, 1);
    case "elastic":
      return clamp01(sampleElastic(t, { amplitude: 0.9, frequency: 2.8, decay: 5.5 }));
    case "bounce":
      return clamp01(sampleBounce(t, { bounces: 3, decay: 0.55 }));
    default:
      return t;
  }
}

/** Infer an explicit unit for catalog sliders that omit explicit units. */
export function inferParamUnit(key: string, explicitUnit?: string): ParamUnit {
  if (
    explicitUnit === "s" ||
    explicitUnit === "px" ||
    explicitUnit === "deg" ||
    explicitUnit === "%" ||
    explicitUnit === "0-1"
  ) {
    return explicitUnit;
  }
  const k = key.toLowerCase();
  if (/sec|duration|hold|time/.test(k)) return "s";
  if (/angle|rot|deg/.test(k)) return "deg";
  if (/px|radius|shift|distance|feather|blur|amp/.test(k)) return "px";
  if (/pct|percent|scale|overscan|opacity|warmth|mix|contrast|bias|peak/.test(k)) return "%";
  return "0-1";
}

/** Migrate v0 / partial JSON preset records into strict PresetDefinitionV1. */
export function migratePreset(raw: Record<string, unknown>): PresetDefinitionV1 {
  const paramsRaw =
    raw.parameters && typeof raw.parameters === "object"
      ? (raw.parameters as Record<string, Record<string, unknown>>)
      : {};
  const parameters: Record<string, PresetParameterSchema> = {};
  for (const [k, def] of Object.entries(paramsRaw)) {
    const min = typeof def?.min === "number" ? def.min : 0;
    const max = typeof def?.max === "number" ? def.max : 1;
    const defVal = typeof def?.default === "number" ? def.default : min;
    parameters[k] = {
      label: typeof def?.label === "string" && def.label ? def.label : k,
      default: Math.max(min, Math.min(max, defVal)),
      min,
      max: max > min ? max : min + 1,
      step: typeof def?.step === "number" && def.step > 0 ? def.step : 0.01,
      unit: inferParamUnit(k, typeof def?.unit === "string" ? def.unit : undefined),
    };
  }
  const easing = EASING_OPTIONS.includes(raw.easing as PresetEasingName)
    ? (raw.easing as PresetEasingName)
    : "easeInOut";
  const hostRaw =
    raw.hostStatus && typeof raw.hostStatus === "object"
      ? (raw.hostStatus as Partial<PresetHostStatusMap>)
      : {};
  return {
    id: String(raw.id ?? `preset_${Date.now()}`),
    name: String(raw.name ?? "Untitled Preset"),
    category: String(raw.category ?? "motion_p1"),
    ...(typeof raw.viralGroup === "string" ? { viralGroup: raw.viralGroup } : {}),
    priority: (["P0", "P1", "P2", "P3", "P4"].includes(String(raw.priority))
      ? raw.priority
      : "P1") as PresetPriority,
    version: 1,
    durationSeconds:
      typeof raw.durationSeconds === "number" && raw.durationSeconds > 0
        ? raw.durationSeconds
        : 0.45,
    ...(typeof raw.minDurationSeconds === "number" ? { minDurationSeconds: raw.minDurationSeconds } : {}),
    ...(typeof raw.maxDurationSeconds === "number" ? { maxDurationSeconds: raw.maxDurationSeconds } : {}),
    easing,
    ...(raw.reducedFlashSafe === true ? { reducedFlashSafe: true } : {}),
    parameters,
    operations: Array.isArray(raw.operations)
      ? (raw.operations as PresetOperation[])
      : ["composite"],
    requires: Array.isArray(raw.requires) ? raw.requires.map(String) : [],
    fallback: (typeof raw.fallback === "string" ? raw.fallback : "apply_to_bound_clip") as PresetFallbackMode,
    license: typeof raw.license === "string" && raw.license ? raw.license : "clean-room-original",
    hostStatus: {
      filmcraft: hostRaw.filmcraft ?? "supported",
      premiere: hostRaw.premiere ?? "planned",
      resolve: hostRaw.resolve ?? "planned",
      export: hostRaw.export ?? "supported",
    },
    sourceUrl:
      typeof raw.sourceUrl === "string" && raw.sourceUrl
        ? raw.sourceUrl
        : "https://ffmpeg.org/ffmpeg-filters.html",
    ...(Array.isArray(raw.aliases) ? { aliases: raw.aliases.map(String) } : {}),
    ...(Array.isArray(raw.tags) ? { tags: raw.tags.map(String) } : {}),
  };
}

export const P0_P1_ONLY_PRESETS: readonly PresetDefinitionV1[] = (p0P1Raw as Record<string, unknown>[]).map(
  migratePreset
);

export const VIRAL_PRESETS: readonly PresetDefinitionV1[] = (viralRaw as Record<string, unknown>[]).map(
  migratePreset
);

export const P0_P1_PRESETS: readonly PresetDefinitionV1[] = [
  ...VIRAL_PRESETS,
  ...P0_P1_ONLY_PRESETS,
];

export const P0_P1_BY_ID: Record<string, PresetDefinitionV1> = Object.fromEntries(
  P0_P1_PRESETS.map((p) => [p.id, p])
);

export const VIRAL_BY_ID: Record<string, PresetDefinitionV1> = Object.fromEntries(
  VIRAL_PRESETS.map((p) => [p.id, p])
);

/** Convert a versioned PresetDefinitionV1 into an EffectEntry for unified catalog browsing. */
export function presetToEffectEntry(p: PresetDefinitionV1): EffectEntry {
  const isTransition =
    p.category.startsWith("transition") ||
    p.category === "viral_transitions" ||
    p.category === "ae_transitions" ||
    p.requires.includes("twoClips");
  const visibleOverlay = p.fallback === "render_prores_mov";
  return {
    id: p.id,
    name: p.name,
    category: isTransition ? "time_based" : (p.category === "viral_text" || p.category === "ae_text") ? "viral_text" : "transform_motion",
    ...(p.viralGroup ? { viralGroup: p.viralGroup } : {}),
    ...(p.aliases ? { aliases: p.aliases } : {}),
    ...(p.tags ? { tags: p.tags } : {}),
    description: `${p.priority} ${p.operations.join(" + ")} (${p.durationSeconds}s, ${p.easing})`,
    nle_usage: `Priority ${p.priority} data-driven preset (${p.fallback}) — ${p.sourceUrl}`,
    delivery_tier: visibleOverlay ? "alpha_mov" : "prfpset",
    blend_mode: visibleOverlay ? "screen" : "normal",
    parametric_sliders: Object.entries(p.parameters).map(([key, def]) => ({
      name: key,
      min: def.min,
      max: def.max,
      step: def.step,
      default: def.default,
      description: `${def.label} (${def.unit})`,
    })),
    output_tiers: visibleOverlay ? ["alpha_mov", "prfpset"] : ["prfpset", "alpha_mov"],
  };
}

export const VIRAL_EFFECT_ENTRIES: readonly EffectEntry[] = VIRAL_PRESETS.map(
  presetToEffectEntry
);

export const P0_P1_EFFECT_ENTRIES: readonly EffectEntry[] = P0_P1_PRESETS.map(
  presetToEffectEntry
);

/** Convert any EffectEntry (194 catalog) into a PresetDefinitionV1 cleanly. */
export function effectToPresetDefinition(effect: EffectEntry): PresetDefinitionV1 {
  const mappedP = P0_P1_BY_ID[effect.id];
  if (mappedP) return mappedP;
  const parameters: Record<string, PresetParameterSchema> = {};
  for (const s of effect.parametric_sliders ?? []) {
    parameters[s.name] = {
      label: s.name.replace(/[_-]+/g, " "),
      default: s.default,
      min: s.min,
      max: s.max,
      step: s.step,
      unit: inferParamUnit(s.name),
    };
  }
  const isTransition = effect.category === "time_based" || effect.id.includes("transition");
  const isVisible = isVisiblePixelEffect(effect.id);
  const ops: PresetOperation[] = isTransition
    ? ["opacity", "scale", "composite"]
    : effect.id.startsWith("blur_")
      ? ["gaussianBlur", "composite"]
      : effect.id.startsWith("color_")
        ? ["colorTint", "composite"]
        : ["shader", "composite"];
  return {
    id: effect.id,
    name: effect.name,
    category: effect.category,
    priority: isTransition ? "P0" : "P1",
    version: 1,
    durationSeconds: 0.5,
    easing: "easeInOut",
    ...(effect.id.includes("flash") || effect.id.startsWith("glitch_") ? { reducedFlashSafe: true } : {}),
    parameters,
    operations: ops,
    requires: effect.id.startsWith("blur_") ? ["blur"] : isTransition ? ["twoClips"] : ["shader"],
    fallback:
      effect.delivery_tier === "lute"
        ? "export_cube_lut"
        : isVisible
          ? "render_prores_mov"
          : "apply_to_bound_clip",
    license: "clean-room-original",
    hostStatus: {
      filmcraft: mapToFilmCraftEffect(effect.id) || isVisible ? "supported" : "export_only",
      premiere: effect.delivery_tier === "prfpset" ? "supported" : "planned",
      resolve: "planned",
      export: "supported",
    },
    sourceUrl: "https://ffmpeg.org/ffmpeg-filters.html",
  };
}

/**
 * Data-driven evaluation of a preset at raw progress p in [0, 1] for any FPS.
 * Strictly respects Reduced Flash dampening and produces smooth bell/arc curves at p=0.5.
 */
export function evaluatePresetAtProgress(
  preset: PresetDefinitionV1,
  rawProgress: number,
  options: {
    fps?: number;
    durationSeconds?: number;
    easing?: PresetEasingName;
    reducedFlash?: boolean;
    overrides?: Record<string, number>;
  } = {}
): PresetFrameState {
  const fps = options.fps && options.fps > 0 ? options.fps : 30;
  const durationSeconds =
    options.durationSeconds && options.durationSeconds > 0
      ? options.durationSeconds
      : preset.durationSeconds;
  const easing = options.easing ?? preset.easing;
  const p = clamp01(rawProgress);
  const eased = evaluateEasing(p, easing);
  const bell = Math.sin(Math.PI * p); // Peaks cleanly at p = 0.5 (50% transition midpoint)
  const damp = options.reducedFlash && preset.reducedFlashSafe ? 0.35 : 1;

  const val = (key: string, fallback = 0): number =>
    options.overrides && typeof options.overrides[key] === "number"
      ? options.overrides[key]!
      : preset.parameters[key]?.default ?? fallback;

  let translateX = 0;
  let translateY = 0;
  let scale = 1;
  let rotationDeg = 0;
  let opacity = 1;
  let blurPx = 0;
  let zoomBlur = 0;
  let wipeProgress = 0;
  let rgbSplitPx = 0;
  let flashAlpha = 0;
  let lightLeakAlpha = 0;
  let shakeOffsetX = 0;
  let shakeOffsetY = 0;

  if (preset.operations.includes("translate")) {
    const dist = val("distancePx", 1920);
    if (preset.id.includes("left")) translateX = -dist * eased;
    else if (preset.id.includes("right")) translateX = dist * eased;
    else if (preset.id.includes("up")) translateY = -dist * eased;
    else if (preset.id.includes("down")) translateY = dist * eased;
    else {
      const rad = (val("angleDeg", 0) * Math.PI) / 180;
      translateX = Math.cos(rad) * 1920 * eased;
      translateY = Math.sin(rad) * 1080 * eased;
    }
  }
  if (preset.operations.includes("scale")) {
    const overscan = val("overscanPct", 100) / 100;
    const targetPct = preset.parameters.scalePct
      ? val("scalePct", 115) / 100
      : preset.parameters.zoomPct
        ? val("zoomPct", 128) / 100
        : 1 + val("zoomStrength", 0.45) * 0.6;
    const midBell = preset.id.includes("cross") || preset.id.includes("whip") ? bell : eased;
    scale = Math.max(overscan, 1 + (targetPct - 1) * midBell);
  }
  if (preset.operations.includes("rotate")) {
    rotationDeg = val("angleDeg", 90) * eased;
  }
  if (preset.operations.includes("opacity")) {
    if (preset.id.includes("dip")) {
      opacity = Math.max(0, 1 - bell * (val("contrastMix", 100) / 100));
    } else if (preset.id === "p0_fade_out") {
      opacity = 1 - eased * (1 - val("endOpacity", 0) / 100);
    } else if (preset.id === "p0_fade_in") {
      opacity = val("startOpacity", 0) / 100 + eased * (1 - val("startOpacity", 0) / 100);
    } else {
      opacity = eased;
    }
  }
  if (preset.operations.includes("directionalBlur") || preset.operations.includes("gaussianBlur")) {
    const baseBlur = preset.parameters.blurPx
      ? val("blurPx", 24)
      : val("blurStrength", 0.65) * 48;
    blurPx = baseBlur * bell;
  }
  if (preset.operations.includes("zoomBlur")) {
    zoomBlur = clamp01(val("zoomStrength", val("blurStrength", 0.5)) * bell);
  }
  if (preset.operations.includes("maskWipe")) {
    wipeProgress = eased;
  }
  if (preset.operations.includes("rgbSplit")) {
    rgbSplitPx = val("rgbShiftPx", 16) * bell * damp;
  }
  if (preset.id.includes("flash") || preset.id === "p0_dip_white") {
    const peak = preset.parameters.flashIntensity
      ? val("flashIntensity", 0.85)
      : val("peakWhite", 90) / 100;
    flashAlpha = clamp01(peak * bell * damp);
  }
  if (preset.operations.includes("lightLeak")) {
    lightLeakAlpha = clamp01(val("glowMix", 0.7) * bell);
  }
  if (preset.operations.includes("shake")) {
    const amp = val("amplitudePx", 20) * (1 - p * 0.4) * damp;
    const freq = val("frequencyHz", 12);
    const phase = p * freq * Math.PI * 2;
    shakeOffsetX = Math.sin(phase) * amp;
    shakeOffsetY = Math.cos(phase * 1.3) * amp * 0.7;
  }

  return {
    presetId: preset.id,
    rawProgress: p,
    easedProgress: eased,
    durationSeconds,
    totalFrames: secondsToFramesForFps(durationSeconds, fps),
    fps,
    reducedFlashApplied: Boolean(options.reducedFlash && preset.reducedFlashSafe),
    translateX,
    translateY,
    scale,
    rotationDeg,
    opacity,
    blurPx,
    zoomBlur,
    wipeProgress,
    rgbSplitPx,
    flashAlpha,
    lightLeakAlpha,
    shakeOffsetX,
    shakeOffsetY,
  };
}

/** Check preset requires[] against cached host capabilities + Blank-Overlay Rule. */
export function checkPresetCapabilities(
  preset: PresetDefinitionV1,
  caps: AdapterCapabilityFlags,
  nleMode: NleMode
): {
  supported: boolean;
  missing: string[];
  badge: "Native" | "Bake" | "Overlay" | "Transition" | "Keyframe" | "Concat" | "AE";
  primaryActionLabel: string;
} {
  const missing: string[] = [];
  if (!caps.live && nleMode === "FilmCraft") {
    missing.push("FilmCraft :9886 offline");
  }
  for (const req of preset.requires) {
    if (req === "twoClips" && caps.twoClips === false) missing.push("twoClips");
    if (req === "blur" && caps.blur === false) missing.push("blur");
    if (req === "mask" && caps.mask === false) missing.push("mask");
  }
  const hasRecipe = isFilmCraftRecipe(preset.id);
  const hasMapped = Boolean(mapToFilmCraftEffect(preset.id));
  const hasTrans = Boolean(mapToFilmCraftTransition(preset.id));
  const visible = isVisiblePixelEffect(preset.id);
  const isTransition =
    preset.category.startsWith("transition") ||
    preset.category === "viral_transitions" ||
    preset.category === "ae_transitions" ||
    preset.category === "time_based" ||
    preset.requires.includes("twoClips");
  if (nleMode === "Concat") {
    return {
      supported: true,
      missing: [],
      badge: visible ? "Overlay" : isTransition ? "Transition" : "Concat",
      primaryActionLabel: visible ? "Send Overlay to Concat" : "Send to Concat / Render",
    };
  }
  if (nleMode === "AfterEffects") {
    return {
      supported: true,
      missing: [],
      badge: visible ? "Overlay" : "AE",
      primaryActionLabel: "Export .jsx (After Effects)",
    };
  }
  if (caps.live && hasRecipe) {
    return {
      supported: true,
      missing: [],
      badge: "Keyframe",
      primaryActionLabel: "Apply Keyframes to Clip",
    };
  }
  if (caps.live && hasMapped) {
    return {
      supported: true,
      missing: [],
      badge: "Native",
      primaryActionLabel: "Apply to Selected Clip",
    };
  }
  if (isTransition || (caps.live && hasTrans)) {
    return {
      supported: missing.length === 0,
      missing,
      badge: "Transition",
      primaryActionLabel: caps.live ? "Apply Transition to Clip" : "Apply to Cut (bake)",
    };
  }
  if (visible) {
    return {
      supported: true,
      missing,
      badge: "Overlay",
      primaryActionLabel: "Render ProRes 4444 .mov",
    };
  }
  return {
    supported: true,
    missing,
    badge: "Bake",
    primaryActionLabel: "Apply to Clip (bake)",
  };
}

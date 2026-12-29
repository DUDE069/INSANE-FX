import type { EffectEntry } from "../catalog/index";
import { defaultSliders } from "./tauriBridge";
import { effectToPresetDefinition, type PresetEasingName } from "./presetEngine";

export type PresetApplyPosition = "playhead" | "start" | "end";

export interface PerPresetOverride {
  durationSec?: number;
  easing?: PresetEasingName;
  sliders?: Record<string, number>;
}

export interface ResolvedPresetApplyConfig {
  effectId: string;
  durationSec: number;
  easing: PresetEasingName;
  sliders: Record<string, number>;
  intensity: number;
  reducedFlash: boolean;
  applyPosition: PresetApplyPosition;
}

/**
 * Resolve duration, easing, and sliders strictly from the target effect's own
 * schema + that effect ID's scoped override entry. Never leaks keys, duration,
 * or easing from any previously selected effect.
 */
export function resolvePresetApplyConfig(
  effect: EffectEntry,
  perPresetOverrides: Record<string, PerPresetOverride | undefined>,
  reducedFlash: boolean,
  applyPosition: PresetApplyPosition
): ResolvedPresetApplyConfig {
  const preset = effectToPresetDefinition(effect);
  const scoped = perPresetOverrides[effect.id];
  const baseDefaults = defaultSliders(effect);
  const allowedKeys = new Set<string>(Object.keys(baseDefaults));
  for (const s of effect.parametric_sliders ?? []) {
    allowedKeys.add(s.name);
  }
  for (const [k, def] of Object.entries(preset.parameters ?? {})) {
    allowedKeys.add(k);
    if (typeof baseDefaults[k] !== "number") {
      baseDefaults[k] = def.default;
    }
  }

  const sliders: Record<string, number> = { ...baseDefaults };
  if (scoped?.sliders) {
    for (const [k, v] of Object.entries(scoped.sliders)) {
      if (allowedKeys.has(k) && typeof v === "number" && Number.isFinite(v)) {
        sliders[k] = v;
      }
    }
  }

  const durationSec =
    typeof scoped?.durationSec === "number" && Number.isFinite(scoped.durationSec)
      ? scoped.durationSec
      : preset.durationSeconds;
  const easing: PresetEasingName = scoped?.easing ?? preset.easing;

  const intensity =
    typeof sliders.intensity === "number"
      ? sliders.intensity
      : typeof sliders.flashIntensity === "number"
        ? sliders.flashIntensity
        : typeof sliders.amplitude === "number"
          ? sliders.amplitude / 30
          : typeof sliders.zoomPct === "number"
            ? (sliders.zoomPct - 100) / 24
            : 1.0;

  return {
    effectId: effect.id,
    durationSec,
    easing,
    sliders,
    intensity,
    reducedFlash,
    applyPosition,
  };
}

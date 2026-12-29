/**
 * INSANE-FX Effect Catalogue
 * 
 * Exports the 12-category effect catalogue with strict TypeScript schema validation.
 * All 185+ effects are stored in modular JSON files under src/catalog/.
 * 
 * Schema validation ensures:
 * - 100% unique effect IDs across all categories
 * - Valid delivery tiers (prfpset, lute, alpha_mov, blend_mp4)
 * - All 12 categories fully populated
 * - Valid parametric slider ranges
 * - No duplicate entries
 */

import blurFocus from "./01_blur_focus.json";
import lightGlow from "./02_light_glow.json";
import colorCorrection from "./03_color_correction.json";
import distortionWarp from "./04_distortion_warp.json";
import glitchDigital from "./05_glitch_digital.json";
import stylizeArtistic from "./06_stylize_artistic.json";
import noiseTexture from "./07_noise_texture.json";
import transformMotion from "./08_transform_motion.json";
import shadowOutline from "./09_shadow_outline.json";
import keyingMasking from "./10_keying_masking.json";
import timeBased from "./11_time_based.json";
import generatorsVfx from "./12_generators_vfx.json";

// Category type definitions
export type DeliveryTier = "prfpset" | "lute" | "alpha_mov" | "blend_mp4";

export type BlendMode =
  | "normal"
  | "add"
  | "screen"
  | "multiply"
  | "overlay"
  | "hard_light"
  | "color_dodge";

export const VALID_BLEND_MODES: readonly BlendMode[] = [
  "normal",
  "add",
  "screen",
  "multiply",
  "overlay",
  "hard_light",
  "color_dodge",
] as const;

export type ParametricSlider = {
  name: string;
  min: number;
  max: number;
  step: number;
  default: number;
  description: string;
};

export type EffectEntry = {
  id: string;
  name: string;
  category: string;
  description: string;
  nle_usage: string;
  delivery_tier: DeliveryTier;
  blend_mode: BlendMode;
  /** Optional public preview image/GIF/loop URL (cached locally). */
  previewUrl?: string;
  parametric_sliders?: ParametricSlider[];
  output_tiers: DeliveryTier[];
  /** Search aliases & creator tags (Viral Pack / P0-P1 presets). */
  aliases?: string[];
  tags?: string[];
  viralGroup?: string;
};

// Category configuration with expected effect count
export type CategoryConfig = {
  name: string;
  effects: EffectEntry[];
  expectedCount: number;
};

// All 12 categories in order
export const CATEGORIES: CategoryConfig[] = [
  {
    name: "blur_focus",
    effects: blurFocus as EffectEntry[],
    expectedCount: 17,
  },
  {
    name: "light_glow",
    effects: lightGlow as EffectEntry[],
    expectedCount: 19,
  },
  {
    name: "color_correction",
    effects: colorCorrection as EffectEntry[],
    expectedCount: 24,
  },
  {
    name: "distortion_warp",
    effects: distortionWarp as EffectEntry[],
    expectedCount: 20,
  },
  {
    name: "glitch_digital",
    effects: glitchDigital as EffectEntry[],
    expectedCount: 17,
  },
  {
    name: "stylize_artistic",
    effects: stylizeArtistic as EffectEntry[],
    expectedCount: 23,
  },
  {
    name: "noise_texture",
    effects: noiseTexture as EffectEntry[],
    expectedCount: 14,
  },
  {
    name: "transform_motion",
    effects: transformMotion as EffectEntry[],
    expectedCount: 20,
  },
  {
    name: "shadow_outline",
    effects: shadowOutline as EffectEntry[],
    expectedCount: 14,
  },
  {
    name: "keying_masking",
    effects: keyingMasking as EffectEntry[],
    expectedCount: 14,
  },
  {
    name: "time_based",
    effects: timeBased as EffectEntry[],
    expectedCount: 12,
  },
  {
    name: "generators_vfx",
    effects: generatorsVfx as EffectEntry[],
    expectedCount: 17,
  },
];

// Validate catalogue on import
export function validateCatalogue(): {
  valid: boolean;
  errors: string[];
  stats: {
    totalEffects: number;
    totalUniqueIds: number;
    categoriesPopulated: number;
    categoriesWithDuplicates: number;
    categoriesMissingEffects: number;
  };
} {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  let totalEffects = 0;
  let totalUniqueIds = 0;
  let categoriesPopulated = 0;
  let categoriesWithDuplicates = 0;
  let categoriesMissingEffects = 0;

  CATEGORIES.forEach((category, idx) => {
    const effects = category.effects;
    totalEffects += effects.length;

    // Check for unique IDs within category
    const categorySeenIds = new Set<string>();
    let hasDuplicates = false;

    effects.forEach((effect) => {
      totalEffects++;
      if (seenIds.has(effect.id)) {
        errors.push(`Duplicate effect ID: ${effect.id} in category ${category.name}`);
        hasDuplicates = true;
      }
      if (categorySeenIds.has(effect.id)) {
        errors.push(`Duplicate effect ID within category: ${effect.id} in ${category.name}`);
        hasDuplicates = true;
      }
      seenIds.add(effect.id);
      categorySeenIds.add(effect.id);

      // Validate delivery tiers
      if (!effect.delivery_tier) {
        errors.push(`Missing delivery_tier for effect ${effect.id} in ${category.name}`);
      } else if (
        !["prfpset", "lute", "alpha_mov", "blend_mp4"].includes(effect.delivery_tier)
      ) {
        errors.push(
          `Invalid delivery_tier: ${effect.delivery_tier} for effect ${effect.id} in ${category.name}`
        );
      }

      // Validate output_tiers
      if (!Array.isArray(effect.output_tiers)) {
        errors.push(`Invalid output_tiers for effect ${effect.id} in ${category.name}`);
      } else {
        effect.output_tiers.forEach((tier) => {
          if (!["prfpset", "lute", "alpha_mov", "blend_mp4"].includes(tier)) {
            errors.push(
              `Invalid output_tier: ${tier} for effect ${effect.id} in ${category.name}`
            );
          }
        });
      }

      // Validate blend_mode
      if (!effect.blend_mode) {
        errors.push(`Missing blend_mode for effect ${effect.id} in ${category.name}`);
      } else if (!VALID_BLEND_MODES.includes(effect.blend_mode)) {
        errors.push(
          `Invalid blend_mode: ${effect.blend_mode} for effect ${effect.id} in ${category.name}`
        );
      }

      // Validate parametric sliders
      if (effect.parametric_sliders) {
        effect.parametric_sliders.forEach((slider, sliderIdx) => {
          if (slider.min >= slider.max) {
            errors.push(
              `Slider ${sliderIdx} min (${slider.min}) must be less than max (${slider.max}) for effect ${effect.id} in ${category.name}`
            );
          }
          if (slider.default < slider.min || slider.default > slider.max) {
            errors.push(
              `Slider ${sliderIdx} default (${slider.default}) out of range for effect ${effect.id} in ${category.name}`
            );
          }
          if (!slider.name) {
            errors.push(`Slider ${sliderIdx} missing name for effect ${effect.id} in ${category.name}`);
          }
        });
      }

      // Validate NLE usage tip exists
      if (!effect.nle_usage || effect.nle_usage.trim().length < 5) {
        errors.push(`Missing or too short nle_usage for effect ${effect.id} in ${category.name}`);
      }
    });

    if (effects.length !== category.expectedCount) {
      errors.push(
        `Category ${category.name} has ${effects.length} effects, expected ${category.expectedCount}`
      );
      categoriesMissingEffects++;
    }

    if (hasDuplicates) {
      categoriesWithDuplicates++;
    }

    if (effects.length > 0) {
      categoriesPopulated++;
    }
  });

  // Check total unique IDs across all categories
  totalUniqueIds = seenIds.size;

  // Check all 12 categories are populated
  if (CATEGORIES.filter((c) => c.effects.length > 0).length !== 12) {
    errors.push("Not all 12 categories have effects loaded");
  }

  return {
    valid: errors.length === 0,
    errors,
    stats: {
      totalEffects,
      totalUniqueIds,
      categoriesPopulated,
      categoriesWithDuplicates,
      categoriesMissingEffects,
    },
  };
}

// Export all effects flattened by ID for easy lookup
export const ALL_EFFECTS: Record<string, EffectEntry> = CATEGORIES.reduce(
  (acc, category) => {
    category.effects.forEach((effect) => {
      acc[effect.id] = effect;
    });
    return acc;
  },
  {} as Record<string, EffectEntry>
);

// Export category lookup
export const CATEGORY_BY_NAME: Record<string, CategoryConfig> = CATEGORIES.reduce(
  (acc, category) => {
    acc[category.name] = category;
    return acc;
  },
  {} as Record<string, CategoryConfig>
);

export default CATEGORIES;
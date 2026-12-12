/** NLE mode adapter for INSANE-FX
 * 
 * Maps effect categories and parameters to NLE (Non-Linear Editor) formats.
 * Supports Universal, FilmCraft, and Premiere Pro modes.
 */

// Supported NLE modes
export type NleMode = "Universal" | "FilmCraft" | "Premiere";

// Current NLE mode setting
let currentMode: NleMode = "Universal";

// NLE mode switcher
export function setNleMode(mode: NleMode): void {
  currentMode = mode;
}

export function getNleMode(): NleMode {
  return currentMode;
}

// Category mappings per NLE mode
// These map INSANE-FX categories to NLE effect names/presets

// FilmCraft mode mappings - FilmCraft-specific effect names
export const filmCraftMappings: Record<string, string> = {
  "blur_focus": "Blur",
  "light_glow": "Glow",
  "color_correction": "Color Correct",
  "distortion_warp": "Distort",
  "glitch_digital": "Glitch",
  "stylize_artistic": "Stylize",
  "noise_texture": "Noise",
  "transform_motion": "Transform",
  "shadow_outline": "Shadow",
  "keying_masking": "Key",
  "time_based": "Time",
  "generators_vfx": "Generator",
};

// Premiere Pro mode mappings
export const premiereMappings: Record<string, string> = {
  "blur_focus": "Gaussian Blur",
  "light_glow": "Outer Glow",
  "color_correction": "Color Balance",
  "distortion_warp": "Displace",
  "glitch_digital": "RGB Shift",
  "stylize_artistic": "Film Look",
  "noise_texture": "Noise",
  "transform_motion": "Transform",
  "shadow_outline": "Drop Shadow",
  "keying_masking": "Keylight",
  "time_based": "Time Remap",
  "generators_vfx": "Generate",
};

// Universal mode - uses original category names
export const universalMappings: Record<string, string> = {
  "blur_focus": "Blur & Focus",
  "light_glow": "Light & Glow",
  "color_correction": "Color Correction",
  "distortion_warp": "Distortion & Warp",
  "glitch_digital": "Glitch Digital",
  "stylize_artistic": "Stylize Artistic",
  "noise_texture": "Noise & Texture",
  "transform_motion": "Transform & Motion",
  "shadow_outline": "Shadow & Outline",
  "keying_masking": "Keying & Masking",
  "time_based": "Time Based",
  "generators_vfx": "Generators & VFX",
};

/**
 * Get the NLE display name for a category
 * @param category The effect category
 * @param mode The NLE mode (defaults to current mode)
 * @returns The NLE display name
 */
export function getCategoryName(category: string, mode: NleMode = currentMode): string {
  switch (mode) {
    case "FilmCraft":
      return filmCraftMappings[category] || category;
    case "Premiere":
      return premiereMappings[category] || category;
    case "Universal":
    default:
      return universalMappings[category] || category;
  }
}

/**
 * Get the NLE plugin name for an effect ID
 * @param effectId The effect ID
 * @param mode The NLE mode (defaults to current mode)
 * @returns The NLE plugin name or effect name
 */
export function getEffectName(effectId: string, mode: NleMode = currentMode): string {
  // Try to get the category from the effect and map it
  // In a full implementation, this would look up the effect's category
  const category = effectId.replace(/_/g, " ").toLowerCase(); // fallback
  return getCategoryName(category, mode);
}

/**
 * Convert delivery tier to NLE output format
 * @param tier The delivery tier
 * @param mode The NLE mode
 * @returns The NLE output format string
 */
export function getOutputTier(tier: string, mode: NleMode = currentMode): string {
  switch (tier) {
    case "prfpset":
      return "Preset (.prfpset)";
    case "lute":
      return "LUTE file";
    case "alpha_mov":
      return "Alpha-channel MOV";
    case "blend_mp4":
      return "MP4 blend";
    default:
      return tier;
  }
}

/**
 * Get the recommended import method for an effect in a specific NLE
 * @param tier The delivery tier
 * @param mode The NLE mode
 * @returns Description of import method
 */
export function getImportMethod(tier: string, mode: NleMode = currentMode): string {
  switch (tier) {
    case "prfpset":
      return "Import as preset file into effects panel";
    case "lute":
      return "Load LUTE color grading file";
    case "alpha_mov":
      return "Import as overlay with alpha channel";
    case "blend_mp4":
      return "Import as MP4 overlay for blending";
    default:
      return "Import as compatible effect";
  }
}
/** NLE mode adapter for INSANE-FX
 * 
 * Maps effect categories and parameters to NLE (Non-Linear Editor) formats.
 * Primary first-class targets: FilmCraft and Concat (+ Universal/Premiere/Kdenlive/CapCut).
 */

// Supported NLE modes
export type NleMode =
  | "FilmCraft"
  | "Concat"
  | "Universal"
  | "Premiere"
  | "Kdenlive"
  | "CapCut"
  | "FilmForth"
  | "AfterEffects";

export interface NleCapabilityInfo {
  mode: NleMode;
  label: string;
  primaryFormats: string[];
  fallbackFormats: string[];
  supportsStraightAlpha: boolean;
  note: string;
}

export const NLE_CAPABILITIES: Record<NleMode, NleCapabilityInfo> = {
  FilmCraft: {
    mode: "FilmCraft",
    label: "FilmCraft Live",
    primaryFormats: ["ProRes 4444 (.mov)", "VP9 Alpha (.webm)"],
    fallbackFormats: ["33³ LUT (.cube)", "H.264 Black (.mp4)"],
    supportsStraightAlpha: true,
    note: "Live TCP :9886 engine.execute, ProRes 4444 / VP9 alpha overlays & 3D LUTs.",
  },
  Concat: {
    mode: "Concat",
    label: "Concat",
    primaryFormats: ["ProRes 4444 (.mov)", "VP9 Alpha (.webm)", "H.264 Screen/Add (.mp4)"],
    fallbackFormats: ["33³ LUT (.cube)"],
    supportsStraightAlpha: true,
    note: "Concat JSON-RPC media.import & drag-out overlays (ProRes 4444 / Screen MP4 / .cube LUT).",
  },
  Universal: {
    mode: "Universal",
    label: "Universal",
    primaryFormats: ["ProRes 4444 (.mov)", "VP9 Alpha (.webm)", "33³ LUT (.cube)"],
    fallbackFormats: ["H.264 Black (.mp4)", "Chroma Green (.mp4)"],
    supportsStraightAlpha: true,
    note: "Best all-around straight alpha ProRes 4444 & 3D LUT delivery.",
  },
  Premiere: {
    mode: "Premiere",
    label: "Premiere Pro",
    primaryFormats: ["PremiereData v3 (.prfpset)", "ProRes 4444 (.mov)"],
    fallbackFormats: ["33³ LUT (.cube)", "H.264 Black (.mp4)"],
    supportsStraightAlpha: true,
    note: "Native PremiereData XML presets + straight-alpha ProRes 4444.",
  },
  Kdenlive: {
    mode: "Kdenlive",
    label: "Kdenlive",
    primaryFormats: ["MLT XML (.mlt)", "ProRes 4444 (.mov)", "VP9 Alpha (.webm)"],
    fallbackFormats: ["33³ LUT (.cube)", "H.264 Black (.mp4)"],
    supportsStraightAlpha: true,
    note: "Native frei0r/avfilter/qtblend .mlt presets + straight-alpha MOV/WebM.",
  },
  CapCut: {
    mode: "CapCut",
    label: "CapCut / Filmora / Resolve",
    primaryFormats: ["ProRes 4444 (.mov)", "VP9 Alpha (.webm)"],
    fallbackFormats: ["H.264 Screen (.mp4)", "33³ LUT (.cube)"],
    supportsStraightAlpha: true,
    note: "Straight-alpha MOV/WebM overlays + Screen MP4 fallback + 33³ LUT.",
  },
  FilmForth: {
    mode: "FilmForth",
    label: "FilmForth (Legacy)",
    primaryFormats: ["H.264 Black Screen/Add (.mp4)", "Chroma Green (.mp4)"],
    fallbackFormats: ["33³ LUT (.cube)", "Premiere Preset (.prfpset)"],
    supportsStraightAlpha: false,
    note: "Pure #000000 Screen/Add overlays & #00B140 chroma key MP4s + .cube LUTs.",
  },
  AfterEffects: {
    mode: "AfterEffects",
    label: "After Effects (Secondary)",
    primaryFormats: ["ExtendScript (.jsx)", "Preset (.ffx)", "ProRes 4444 (.mov)"],
    fallbackFormats: ["H.264 Screen/Add (.mp4)", "33³ LUT (.cube)"],
    supportsStraightAlpha: true,
    note: "Secondary ExtendScript (.jsx) & ProRes 4444 overlay export.",
  },
};

export function getNleCapability(mode: NleMode = currentMode): NleCapabilityInfo {
  return NLE_CAPABILITIES[mode] ?? NLE_CAPABILITIES.FilmCraft;
}

// Current NLE mode setting (FilmCraft primary default)
let currentMode: NleMode = "FilmCraft";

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
    case "AfterEffects":
    case "Premiere":
      return premiereMappings[category] || category;
    case "FilmCraft":
    case "Concat":
    case "FilmForth":
      return filmCraftMappings[category] || category;
    case "Kdenlive":
    case "CapCut":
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
import React, { useState, useRef, useEffect, useMemo } from "react";
import { EffectEntry, CATEGORY_BY_NAME, ALL_EFFECTS, CATEGORIES } from "../catalog/index";
import { PACKAGE_TABS, countPackagesForTab } from "../catalog/packages";

// Fuzzy search scoring with weighted ranking
const fuzzyScore = (query: string, text: string): number => {
  if (!query || !text) return 0;
  const q = query.toLowerCase();
  const t = text.toLowerCase();

  // Exact match at start = highest score
  if (t.startsWith(q)) return 1000;

  // Contains match
  if (t.includes(q)) {
    // Base score for contains, penalize by position
    const pos = t.indexOf(q);
    return Math.max(100, 500 - pos * 10);
  }

  // Prefix match on any word
  const qWords = q.split(/\s+/).filter(w => w.length > 0);
  if (qWords.length > 0) {
    let best = 0;
    for (const qw of qWords) {
      if (t.startsWith(qw)) {
        best = Math.max(best, 300);
      }
      if (t.includes(qw)) {
        best = Math.max(best, 100);
      }
    }
    return best;
  }

  return 0;
};

// Creator synonym map: alternate names/creators that map to effect IDs
const CREATOR_SYNONYM_MAP: Record<string, string[]> = {
  // Blur & Focus category synonyms
  "blur_gaussian": ["blur_gaussian", "gaussian_blur", "gaussian"],
  "blur_box": ["blur_box", "box_blur", "box"],
  "blur_direction": ["blur_direction", "directional_blur", "directional"],
  "blur_radial": ["blur_radial", "radial_blur", "radial"],
  "blur_zoom": ["blur_zoom", "zoom_blur", "zoom"],
  "blur_motion": ["blur_motion", "motion_blur", "motion"],
  "blur_bokeh": ["blur_bokeh", "bokeh", "bokeh_blur"],
  "blur_lens": ["blur_lens", "lens_blur", "lens"],

  // Light & Glow synonyms
  "glow_standard": ["glow_standard", "standard_glow", "glow"],
  "glow_edge": ["glow_edge", "edge_glow", "edge"],
  "glow_echo": ["glow_echo", "echo_glow", "echo"],
  "glow_neon": ["glow_neon", "neon_glow", "neon"],
  "glow_volumetric": ["glow_volumetric", "volumetric_glow", "volumetric"],
  "glow_god_rays": ["glow_god_rays", "god_rays", "godrays", "rays"],
  "glow_halo": ["glow_halo", "halo_glow", "halo"],
  "glow_light_burst": ["glow_light_burst", "light_burst", "lightburst", "burst"],

  // Color Correction synonyms
  "color_brightness": ["color_brightness", "brightness", "brightness_"],
  "color_contrast": ["color_contrast", "contrast", "contrast_"],
  "color_saturation": ["color_saturation", "saturation", "saturation_"],
  "color_warmth": ["color_warmth", "warmth", "warmth_"],
  "color_shadows": ["color_shadows", "shadows", "shadows_"],
  "color_highlights": ["color_highlights", "highlights", "highlights_"],
  "color_midtones": ["color_midtones", "midtones", "midtones_"],
  "color_wheel": ["color_wheel", "color_wheel_", "wheel"],
  "color_warm_cool": ["color_warm_cool", "warm_cool", "warmcool"],
  "color_hue_shift": ["color_hue_shift", "hue_shift", "hueshift"],
  "color_luminance": ["color_luminance", "luminance", "luminance_"],
  "color_gamma": ["color_gamma", "gamma", "gamma_"],
  "color_gain": ["color_gain", "gain", "gain_"],
  "color_offset": ["color_offset", "offset", "offset_"],
  "color_wipe": ["color_wipe", "wipe", "wipe_"],

  // Distortion & Warp synonyms
  "dist_wave_warp": ["dist_wave_warp", "wave_warp", "wavewarp", "wave"],
  "dist_turbulent": ["dist_turbulent", "turbulent", "turbulence"],
  "dist_twirl": ["dist_twirl", "twirl", "twirl_"],
  "dist_spherize": ["dist_spherize", "spherize", "spherize_"],
  "dist_ripple": ["dist_ripple", "ripple", "ripple_"],
  "dist_pin": ["dist_pin", "pin", "pin_"],
  "dist_barrel": ["dist_barrel", "barrel", "barrel_"],
  "dist_pinch": ["dist_pinch", "pinch", "pinch_"],
  "dist_stretch": ["dist_stretch", "stretch", "stretch_"],
  "dist_polar": ["dist_polar", "polar", "polar_"],
  "dist_wavelet": ["dist_wavelet", "wavelet", "wavelet_"],
  "dist_remap": ["dist_remap", "remap", "remap_"],
  "dist_displace": ["dist_displace", "displace", "displace_"],

  // Glitch & Digital synonyms
  "glitch_digital": ["glitch_digital", "digital_glitch", "digitalglitch", "digital"],
  "glitch_rgb": ["glitch_rgb", "rgb_glitch", "rgbglitch", "rgb"],
  "glitch_vhs": ["glitch_vhs", "vhs_glitch", "vhsglitch", "vhs"],
  "glitch_datamosh": ["glitch_datamosh", "datamosh", "datamosh_", "datamoshing"],
  "glitch_pixel_sort": ["glitch_pixel_sort", "pixel_sort", "pixelsort", "pixelsort_"],
  "glitch_scanlines": ["glitch_scanlines", "scanlines", "scanlines_"],
  "glitch_noise": ["glitch_noise", "noise_glitch", "noiseglitch", "noise"],
  "glitch_signal": ["glitch_signal", "signal_glitch", "signalglitch", "signal"],
  "glitch_screen_tear": ["glitch_screen_tear", "screen_tear", "screen tear", "tear"],
  "glitch_frame_skip": ["glitch_frame_skip", "frame_skip", "frameskip", "skip"],
  "glitch_mosaic": ["glitch_mosaic", "mosaic", "mosaic_"],
  "glitch_hologram": ["glitch_hologram", "hologram", "hologram_"],
  "glitch_pixelate": ["glitch_pixelate", "pixelate", "pixelate_"],
  "glitch_distortion": ["glitch_distortion", "distortion_glitch", "distortionglitch", "distortion"],

  // Stylize & Artistic synonyms
  "stylize_posterize": ["stylize_posterize", "posterize", "posterize_"],
  "stylize_cartoon": ["stylize_cartoon", "cartoon", "cartoon_"],
  "stylize_sketch": ["stylize_sketch", "sketch", "sketch_"],
  "stylize_pencil_sketch": ["stylize_pencil_sketch", "pencil_sketch", "pencelsketch"],
  "stylize_watercolor": ["stylize_watercolor", "watercolor", "watercolor_"],
  "stylize_oil_painting": ["stylize_oil_painting", "oil_painting", "oilpainting"],
  "stylize_emboss": ["stylize_emboss", "emboss", "emboss_"],
  "stylize_find_edges": ["stylize_find_edges", "find_edges", "findedges"],
  "stylize_edge_detect": ["stylize_edge_detect", "edge_detect", "ededetect"],
  "stylize_brush_strokes": ["stylize_brush_strokes", "brush_strokes", "brushstrokes"],
  "stylize_mosaic": ["stylize_mosaic", "mosaic_", "mosaic__"],
  "stylize_roughen_edges": ["stylize_roughen_edges", "roughen_edges", "roughenedges"],
  "stylize_halftone": ["stylize_halftone", "halftone", "halftone_"],
  "stylize_comic_book": ["stylize_comic_book", "comic_book", "comicbook"],
  "stylize_vintage": ["stylize_vintage", "vintage", "vintage_"],
  "stylize_duotone": ["stylize_duotone", "duotone", "duotone_"],
  "stylize_tri_tone": ["stylize_tri_tone", "tri_tone", "tri-tone", "tritone"],
  "stylize_negative": ["stylize_negative", "negative", "negative_"],
  "stylize_crosshatch": ["stylize_crosshatch", "crosshatch", "crosshatch_"],

  // Noise & Texture synonyms
  "noise_film_grain": ["noise_film_grain", "film_grain", "filmgrain", "filmgrain"],
  "noise_gaussian": ["noise_gaussian", "gaussian_noise", "gaussiannoise"],
  "noise_fractal": ["noise_fractal", "fractal_noise", "fractalnoise"],
  "noise_digital": ["noise_digital", "digital_noise", "digitalnoise"],
  "noise_dust_scraches": ["noise_dust_scraches", "dust_scraches", "dustscraches", "dust"],
  "noise_paper_texture": ["noise_paper_texture", "paper_texture", "papertexture"],
  "noise_grunge": ["noise_grunge", "grunge", "grunge_"],
  "noise_scratches": ["noise_scratches", "scratches", "scratches_"],
  "noise_vignette": ["noise_vignette", "vignette", "vignette_"],
  "noise_film_damage": ["noise_film_damage", "film_damage", "filmdamage"],
  "noise_grain_flicker": ["noise_grain_flicker", "grain_flicker", "grainflicker"],
  "noise_texture_overlay": ["noise_texture_overlay", "texture_overlay", "textureoverlay"],
  "noise_displacement": ["noise_displacement", "displacement", "displacement_"],

  // Transform & Motion synonyms
  "transform_transform": ["transform_transform", "transform", "transform_"],
  "transform_3d_rotate": ["transform_3d_rotate", "rotate_3d", "rotate3d", "rotate"],
  "transform_spin": ["transform_spin", "spin", "spin_"],
  "transform_grow": ["transform_grow", "grow", "grow_"],
  "transform_shrink": ["transform_shrink", "shrink", "shrink_"],
  "transform_move": ["transform_move", "move", "move_"],
  "transform_wiggle": ["transform_wiggle", "wiggle", "wiggle_"],
  "transform_camera_shake": ["transform_camera_shake", "camera_shake", "camerashake", "shake"],
  "transform_zoom_in": ["transform_zoom_in", "zoom_in", "zoomin", "zoom"],
  "transform_zoom_out": ["transform_zoom_out", "zoom_out", "zoomout", "out"],
  "transform_flip_horizontal": ["transform_flip_horizontal", "flip_horizontal", "fliph", "horizontal_flip"],
  "transform_flip_vertical": ["transform_flip_vertical", "flip_vertical", "flipv", "vertical_flip"],
  "transform_auto_reframe": ["transform_auto_reframe", "auto_reframe", "reframe"],
  "transform_offset": ["transform_offset", "offset", "offset_"],
  "transform_motion_tracking": ["transform_motion_tracking", "motion_tracking", "motiontracking"],
  "transform_stabilization": ["transform_stabilization", "stabilization", "stabilization_"],
  "transform_motion_tile": ["transform_motion_tile", "motion_tile", "motiontile"],
  "transform_replicate": ["transform_replicate", "replicate", "replicate_"],
  "transform_echo": ["transform_echo", "echo", "echo_"],

  // Shadow & Outline synonyms
  "shadow_drop": ["shadow_drop", "drop_shadow", "dropshadow", "drop"],
  "shadow_long": ["shadow_long", "long_shadow", "longshadow", "long"],
  "shadow_inner": ["shadow_inner", "inner_shadow", "innershadow"],
  "shadow_outer": ["shadow_outer", "outer_shadow", "outershadow"],
  "shadow_outline": ["shadow_outline", "outline", "outline_"],
  "shadow_stroke": ["shadow_stroke", "stroke", "stroke_"],
  "shadow_edge_feather": ["shadow_edge_feather", "edge_feather", "feather"],
  "shadow_bevel": ["shadow_bevel", "bevel", "bevel_"],
  "shadow_extrude": ["shadow_extrude", "extrude", "extrude_"],
  "shadow_3d_shadow": ["shadow_3d_shadow", "3d_shadow", "3dshadow"],
  "shadow_reflection": ["shadow_reflection", "reflection", "reflection_"],
  "shadow_mirror": ["shadow_mirror", "mirror", "mirror_"],
  "shadow_alpha_glow": ["shadow_alpha_glow", "alpha_glow", "alphaglow"],

  // Keying & Masking synonyms
  "keying_chroma": ["keying_chroma", "chroma_key", "chroma", "chroma_key_"],
  "keying_ultra": ["keying_ultra", "ultra_key", "ultrakey", "ultra"],
  "keying_luma": ["keying_luma", "luma_key", "lumakey", "luma"],
  "keying_colour": ["keying_colour", "colour_key", "colourkey", "colour"],
  "keying_alpha_mask": ["keying_alpha_mask", "alpha_mask", "alphamask"],
  "keying_track_mat": ["keying_track_mat", "track_mat", "trackmat"],
  "keying_object_mask": ["keying_object_mask", "object_mask", "objectmask"],
  "keying_face_mask": ["keying_face_mask", "face_mask", "facemask"],
  "keying_mask_feather": ["keying_mask_feather", "mask_feather", "feather_"],
  "keying_mask_expand": ["keying_mask_expand", "mask_expand", "expand_"],
  "keying_rotoscoping": ["keying_rotoscoping", "rotoscoping", "rotoskoping"],
  "keying_difference_mat": ["keying_difference_mat", "difference_mat", "differencemat"],
  "keying_garbage_mat": ["keying_garbage_mat", "garbage_mat", "gamat"],
  "keying_compositing": ["keying_compositing", "compositing", "compositing_"],

  // Time Based synonyms
  "time_slow_motion": ["time_slow_motion", "slow_motion", "slowmotion", "slow"],
  "time_fast_motion": ["time_fast_motion", "fast_motion", "fastmotion", "fast"],
  "time_remapping": ["time_remapping", "remapping", "remap"],
  "time_reverse": ["time_reverse", "reverse", "reverse_"],
  "time_freeze_frame": ["time_freeze_frame", "freeze_frame", "freeze"],
  "time_frame_blending": ["time_frame_blending", "frame_blending", "blend"],
  "time_optical_flow": ["time_optical_flow", "optical_flow", "opticalflow"],
  "time_posterize_time": ["time_posterize_time", "posterize_time", "postertime"],
  "time_strobe": ["time_strobe", "strobe", "strobe_"],
  "time_frame_echo": ["time_frame_echo", "frame_echo", "echo_"],
  "time_time_displacement": ["time_time_displacement", "time_displacement", "displacement"],
  "time_motion_trails": ["time_motion_trails", "motion_trails", "trails"],

  // Generators & VFX synonyms
  "generators_lightning": ["generators_lightning", "lightning", "lightning_"],
  "generators_fire": ["generators_fire", "fire", "fire_"],
  "generators_smoke": ["generators_smoke", "smoke", "smoke_"],
  "generators_rain": ["generators_rain", "rain", "rain_"],
  "generators_snow": ["generators_snow", "snow", "snow_"],
  "generators_particles": ["generators_particles", "particles", "particles_"],
  "generators_audio_spectrum": ["generators_audio_spectrum", "audio_spectrum", "audiospectrum"],
  "generators_audio_waveform": ["generators_audio_waveform", "audio_waveform", "audiowaveform"],
  "generators_equalizer": ["generators_equalizer", "equalizer", "equalizer_"],
  "generators_countdown": ["generators_countdown", "countdown", "countdown_"],
  "generators_timecode": ["generators_timecode", "timecode", "timecode_"],
  "generators_grid": ["generators_grid", "grid", "grid_"],
  "generators_colour_generator": ["generators_colour_generator", "colour_generator", "colourgenerator"],
  "generators_gradient_generator": ["generators_gradient_generator", "gradient_generator", "gradientgenerator"],
  "generators_fractal_generator": ["generators_fractal_generator", "fractal_generator", "fractalgenerator"],
  "generators_light_rays": ["generators_light_rays", "light_rays", "lightrays"],
};

// Weighted fuzzy search with creator synonym boosting
const weightedSearch = (
  query: string,
  effects: EffectEntry[],
  selectedCategory?: string
): { effect: EffectEntry; score: number }[] => {
  if (!query.trim()) return [];

  const q = query.toLowerCase();
  const results: { effect: EffectEntry; score: number }[] = [];

  for (const effect of effects) {
    // Skip if category filter doesn't match (unless "all")
    if (selectedCategory && selectedCategory !== "all" && effect.category !== selectedCategory) {
      continue;
    }

    let score = 0;

    // 1. Exact name match at start (highest priority)
    if (effect.name.toLowerCase().startsWith(q)) {
      score += 1000;
    }
    // 2. Name contains query
    else if (effect.name.toLowerCase().includes(q)) {
      score += 500;
    }

    // 3. Creator/synonym boosting
    // Check if query matches any creator synonym for this effect
    const synonyms = CREATOR_SYNONYM_MAP[effect.id] || [];
    for (const syn of synonyms) {
      if (syn.toLowerCase().startsWith(q)) {
        score += 200; // Synonym prefix match
        break;
      }
      if (syn.toLowerCase().includes(q)) {
        score += 100; // Synonym contains match
        break;
      }
    }

    // 4. Description match
    if (effect.description && effect.description.toLowerCase().includes(q)) {
      score += 200;
    }

    // 5. Category bonus
    if (selectedCategory && selectedCategory !== "all") {
      // Small bonus for category match
      score += 50;
    }

    // 6. Category name match
    const categoryConfig = CATEGORY_BY_NAME[effect.category];
    if (categoryConfig && categoryConfig.name.toLowerCase().includes(q)) {
      score += 100;
    }

    if (score > 0) {
      results.push({ effect, score });
    }
  }

  // Sort by score descending
  results.sort((a, b) => b.score - a.score);

  return results;
};

const searchStyle = {
  width: "100%",
  padding: "8px 12px",
  boxSizing: "border-box" as const,
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: "8px",
  fontSize: "13px",
  background: "#0E1014",
  color: "#F1F5F9",
  outline: "none",
};

const pillStyle = {
  margin: "2px 3px",
  padding: "5px 10px",
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: "20px",
  fontSize: "11px",
  cursor: "pointer",
  transition: "all 0.2s",
  background: "#1B1F2A",
  color: "#8B95A7",
};

const activePillStyle = {
  margin: "2px 3px",
  padding: "5px 10px",
  border: "1px solid #3B82F6",
  borderRadius: "20px",
  fontSize: "11px",
  color: "#fff",
  background: "#3B82F6",
  cursor: "pointer",
};

const tabStyle = {
  margin: "0 4px",
  padding: "6px 10px",
  borderRadius: "4px",
  fontSize: "12px",
  cursor: "pointer",
  color: "#8B95A7",
  borderBottom: "2px solid transparent",
  transition: "color 0.2s, border-color 0.2s",
};

const activeTabStyle = {
  margin: "0 4px",
  padding: "6px 10px",
  borderRadius: "4px",
  fontSize: "12px",
  color: "#3B82F6",
  borderBottom: "2px solid #3B82F6",
  fontWeight: "600",
};

const moodChipStyle = {
  padding: "4px 10px",
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: "16px",
  fontSize: "11px",
  cursor: "pointer",
  transition: "all 0.15s",
  background: "#1B1F2A",
  color: "#8B95A7",
};

const activeMoodChipStyle = {
  padding: "4px 10px",
  border: "1px solid #06B6D4",
  borderRadius: "16px",
  fontSize: "11px",
  cursor: "pointer",
  background: "#06B6D4",
  color: "#0E1014",
};

export interface SearchFilterBarProps {
  onSearchChange: (query: string) => void;
  onCategorySelect: (category: string) => void;
  onTabSelect: (tab: string) => void;
  onMoodSelect?: (mood: string) => void;
  /** Coordinator-supplied Concat packages loaded from the optional snapshot. */
  concatPackageCount?: number;
  initialTab?: string;
}

export const SearchFilterBar: React.FC<SearchFilterBarProps> = ({
  onSearchChange,
  onCategorySelect,
  onTabSelect,
  onMoodSelect,
  concatPackageCount = 0,
  initialTab = "all",
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTab, setSelectedTab] = useState(initialTab);
  const [selectedCategory, setSelectedCategory] = useState("");
  const [moodChips, setMoodChips] = useState<Set<string>>(new Set());
  const [focused, setFocused] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  // Ctrl+K / Ctrl+/ focus search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "/" || e.key.toLowerCase() === "k")) {
        e.preventDefault();
        setFocused(true);
        if (searchRef.current) {
          searchRef.current.focus();
          searchRef.current.select();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Esc clear search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setSearchQuery("");
        setMoodChips(new Set());
        setFocused(false);
        if (searchRef.current) {
          searchRef.current.blur();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [searchQuery]);

  // Category pills - all 12 categories
  const categories = [
    "blur_focus",
    "light_glow",
    "color_correction",
    "distortion_warp",
    "glitch_digital",
    "stylize_artistic",
    "noise_texture",
    "transform_motion",
    "shadow_outline",
    "keying_masking",
    "time_based",
    "generators_vfx",
  ];

  // Category names for display
  const categoryNames: Record<string, string> = {
    blur_focus: "Blur & Focus",
    light_glow: "Light & Glow",
    color_correction: "Color Correction",
    distortion_warp: "Distortion & Warp",
    glitch_digital: "Glitch & Digital",
    stylize_artistic: "Stylize & Artistic",
    noise_texture: "Noise & Texture",
    transform_motion: "Transform & Motion",
    shadow_outline: "Shadow & Outline",
    keying_masking: "Keying & Masking",
    time_based: "Time Based",
    generators_vfx: "Generators & VFX",
  };

  // Mood chips - thematic groupings
  const moodOptions = [
    { id: "warm", label: "Warm" },
    { id: "cool", label: "Cool" },
    { id: "retro", label: "Retro" },
    { id: "cinematic", label: "Cinematic" },
    { id: "neon", label: "Neon" },
    { id: "minimal", label: "Minimal" },
  ];

  // Get category name from tab
  const getCategoryFromTab = (tab: string): string => {
    const mapping: Record<string, string> = {
      "blur": "blur_focus",
      "glow": "light_glow",
      "color": "color_correction",
      "distortion": "distortion_warp",
      "glitch": "glitch_digital",
      "stylize": "stylize_artistic",
      "noise": "noise_texture",
      "transform": "transform_motion",
      "shadow": "shadow_outline",
      "keying": "keying_masking",
      "time": "time_based",
      "generators": "generators_vfx",
    };
    return mapping[tab] || "";
  };

  // Weighted fuzzy search
  const searchResults = useMemo(() => {
    return weightedSearch(searchQuery, Object.values(ALL_EFFECTS), selectedCategory);
  }, [searchQuery, selectedCategory]);

  // Get top N results for display
  const topResults = searchResults.slice(0, 20);

  return (
    <div style={{ padding: "14px 12px", background: "transparent" }}>
      <input
        ref={searchRef}
        type="text"
        placeholder="Search effects... (Ctrl+K)"
        style={searchStyle}
        value={searchQuery}
        onChange={(e) => {
          setSearchQuery(e.target.value);
          onSearchChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setSearchQuery("");
            onSearchChange("");
          }
        }}
      />

      {/* Mood chips */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "10px" }}>
        {moodOptions.map((mood) => (
        <div
          key={mood.id}
          style={moodChips.has(mood.id) ? activeMoodChipStyle : moodChipStyle}
          onClick={() => {
            const newMoods = moodChips.has(mood.id)
              ? new Set([...moodChips].filter(id => id !== mood.id))
              : new Set([...moodChips, mood.id]);
            setMoodChips(newMoods);
            onMoodSelect?.(mood.id);
          }}
        >
          {mood.label}
        </div>
        ))}
      </div>

      {/* Category pills */}
      <div style={{ display: "flex", flexWrap: "wrap", marginTop: "12px" }}>
        <div
          style={selectedTab === "all" ? activePillStyle : pillStyle}
          onClick={() => {
            setSelectedTab("all");
            setSelectedCategory("");
            onTabSelect("all");
          }}
        >
          All
        </div>

        {categories.map((cat) => {
          const isActive = selectedTab === cat || (selectedCategory === cat && selectedTab === "all");
          const displayName = categoryNames[cat] || cat;
          return (
            <div
              key={cat}
              style={isActive ? activePillStyle : pillStyle}
              onClick={() => {
                setSelectedTab(cat);
                setSelectedCategory(cat);
                onCategorySelect(cat);
                onTabSelect(cat);
              }}
            >
              {displayName}
            </div>
          );
        })}
      </div>

      {/* Package-kind tabs (Spec 007): Effects / Animations In-Out-Combo /
          Transitions / Color LUTs. Clicking one clears the category filter. */}
      <div
        style={{ marginTop: "12px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px" }}
        data-package-tabs="true"
      >
        {PACKAGE_TABS.map((tab) => {
          const isActive = selectedTab === tab.id;
          return (
            <div
              key={tab.id}
              data-package-tab={tab.id}
              style={isActive ? activePillStyle : pillStyle}
              title={`${tab.label} (${countPackagesForTab(tab.id)})`}
              onClick={() => {
                setSelectedTab(tab.id);
                setSelectedCategory("");
                onCategorySelect("");
                onTabSelect(tab.id);
              }}
            >
              {tab.label}
              <span style={{ opacity: 0.7, marginLeft: "4px", fontSize: "10px" }}>
                {countPackagesForTab(tab.id)}
              </span>
            </div>
          );
        })}
      </div>

      {concatPackageCount > 0 && (
        <div
          data-concat-packages={concatPackageCount}
          style={{ marginTop: "6px", fontSize: "10px", color: "#8B95A7" }}
        >
          Concat metadata: {concatPackageCount} package{concatPackageCount === 1 ? "" : "s"} loaded
        </div>
      )}

      {/* Tabs for Fav/Recent/Custom/SFX */}
      <div style={{ marginTop: "12px", display: "flex", justifyContent: "space-around" }}>
        <div
          style={selectedTab === "favorites" ? activeTabStyle : tabStyle}
          onClick={() => {
            setSelectedTab("favorites");
            onTabSelect("favorites");
          }}
        >
          Fav
        </div>
        <div
          style={selectedTab === "recent" ? activeTabStyle : tabStyle}
          onClick={() => {
            setSelectedTab("recent");
            onTabSelect("recent");
          }}
        >
          Recent
        </div>
        <div
          style={selectedTab === "custom" ? activeTabStyle : tabStyle}
          onClick={() => {
            setSelectedTab("custom");
            onTabSelect("custom");
          }}
        >
          Custom
        </div>
        <div
          style={selectedTab === "sfx" ? activeTabStyle : tabStyle}
          onClick={() => {
            setSelectedTab("sfx");
            onTabSelect("sfx");
          }}
        >
          SFX
        </div>
      </div>

      {/* Weighted fuzzy search results with scores */}
      {focused && searchQuery.length > 0 && (
        <div style={{
          marginTop: "8px",
          maxHeight: "200px",
          overflow: "auto",
          border: "1px solid rgba(255,255,255,0.08)",
          borderRadius: "4px",
          background: "#151820",
        }}>
          {topResults.map(({ effect, score }: { effect: EffectEntry; score: number }) => (
            <div
              key={effect.id}
              style={{
                padding: "6px 12px",
                borderBottom: "1px solid rgba(255,255,255,0.08)",
                cursor: "pointer",
                fontSize: "12px",
                color: "#F1F5F9",
                display: "flex",
                alignItems: "center",
                gap: "8px",
              }}
              onClick={() => {
                setSearchQuery("");
                setSelectedTab(effect.category);
                setSelectedCategory(effect.category);
                onTabSelect(effect.category);
                onCategorySelect(effect.category);
                onSearchChange("");
              }}
            >
              <span style={{ fontSize: "11px", color: "#8B95A7", width: "20px" }}>
                {score >= 500 ? "★" : ""}
              </span>
              <span>
                {effect.name}
                <span style={{ fontSize: "10px", color: "#8B95A7", marginLeft: "4px" }}>
                  ({score})
                </span>
              </span>
            </div>
          ))}
          {topResults.length === 0 && (
            <div style={{ padding: "8px", color: "#8B95A7", fontSize: "12px" }}>
              No effects found. Try Ctrl+K to focus, or browse categories.
            </div>
          )}
        </div>
      )}

      {/* Category filter chips when focused */}
      {focused && selectedCategory && (
        <div style={{ marginTop: "4px", fontSize: "10px", color: "#8B95A7" }}>
          Filtered by: {categoryNames[selectedCategory] || selectedCategory}
        </div>
      )}
    </div>
  );
};

// Export the creator synonym map for use elsewhere
export { CREATOR_SYNONYM_MAP };
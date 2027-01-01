import type { EffectEntry } from "../catalog/index";
import type { NleMode } from "./nleAdapter";

/** Mirror of Rust `overlay_gen::has_alpha_content`. */
export function isVisiblePixelEffect(effectId: string): boolean {
  const id = effectId.toLowerCase();
  return (
    id.includes("flare") ||
    id.includes("glint") ||
    id.includes("aperture") ||
    id.includes("reflection") ||
    id.startsWith("light") ||
    id.includes("leak") ||
    id.includes("burn") ||
    id.includes("halo") ||
    id.includes("halation") ||
    id.includes("pro_mist") ||
    id.includes("bloom") ||
    id.includes("echo") ||
    id.startsWith("glow_") ||
    id.includes("deep_glow") ||
    id.includes("neon_edge") ||
    id.startsWith("glitch_") ||
    id.includes("rgb_glitch") ||
    id.includes("digital_glitch") ||
    id.includes("rgb_split") ||
    id.includes("vhs") ||
    id.includes("crt") ||
    id.includes("scanline") ||
    id.startsWith("noise_") ||
    id.includes("grain") ||
    id.includes("dust") ||
    id.includes("scratch") ||
    id.includes("vignette") ||
    id.includes("flash") ||
    id.includes("exposure") ||
    id.includes("strobe") ||
    id.includes("flicker") ||
    id.includes("dip_white") ||
    id.startsWith("p0_fade") ||
    id.includes("luma") ||
    id.includes("wipe") ||
    id.includes("kinetic") ||
    id.includes("typewriter") ||
    id.includes("tracking") ||
    id.includes("glow_flicker") ||
    id.startsWith("shadow_") ||
    id.startsWith("generators_")
  );
}

const FILMCRAFT_RECIPE_SET = new Set<string>([
  "viral_impact_shake",
  "p1_shake",
  "viral_earthquake",
  "viral_punch_zoom",
  "viral_impact_zoom",
  "transform_zoom",
  "viral_zoom_in",
  "transform_zoom_in",
  "p0_scale",
  "viral_zoom_out",
  "transform_zoom_out",
  "p1_whip_pan_left",
  "p1_whip_pan_right",
  "viral_whip_pan_left",
  "viral_whip_pan_right",
  "viral_whip_pan_up",
  "viral_whip_pan_down",
  "p1_cross_zoom",
  "p1_zoom_blur",
  "viral_cross_zoom",
  "viral_zoom_blur",
  "viral_bounce_pop",
  "anim_bounce",
  "viral_elastic_pop",
  "anim_pop",
  "p0_slide_left",
  "p0_slide_right",
  "p0_slide_up",
  "p0_slide_down",
  "p0_push",
  "viral_slide_in",
  "viral_slide_out",
  "viral_spin_impact",
  "viral_spin_zoom",
  "p0_rotation",
  "p1_flash",
  "p0_dip_white",
  "viral_white_flash",
  "p0_fade_in",
  "viral_fade_in",
  "p0_fade_out",
  "viral_fade_out",
  "viral_ken_burns",
  "viral_flicker",
  "time_strobe",
  "viral_velocity_ramp",
  "time_speed_ramp",
  "viral_rgb_glitch",
  "p1_glitch_rgb_split",
  "viral_chromatic",
  "viral_digital_glitch",
  "viral_vhs",
  "viral_crt",
  "viral_film_burn",
  "p1_light_leak",
  "viral_shake_cut",
  "viral_smooth_slide",
]);

export function isFilmCraftRecipe(effectId: string): boolean {
  return FILMCRAFT_RECIPE_SET.has(effectId.trim().toLowerCase());
}

const FILMCRAFT_TRANSITION_MAP: Record<string, string> = {
  p0_cross_dissolve: "cross_dissolve",
  cross_dissolve: "cross_dissolve",
  p0_dip_black: "dip_to_black",
  dip_to_black: "dip_to_black",
  p0_dip_white: "dip_to_white",
  dip_to_white: "dip_to_white",
  p0_slide_left: "slide",
  p0_slide_right: "slide",
  p0_slide_up: "slide",
  p0_slide_down: "slide",
  viral_smooth_slide: "slide",
  p0_push: "push",
  p0_wipe_linear: "linear_wipe",
  p0_wipe_radial: "radial_wipe",
  p1_whip_pan_left: "whip",
  p1_whip_pan_right: "whip",
  viral_whip_pan_left: "whip",
  viral_whip_pan_right: "whip",
  viral_whip_pan_up: "whip",
  viral_whip_pan_down: "whip",
  p1_cross_zoom: "cross_zoom",
  viral_cross_zoom: "cross_zoom",
  p1_zoom_blur: "zoom_blur",
  viral_zoom_blur: "zoom_blur",
  p1_flash: "flash",
  viral_white_flash: "flash",
  p1_light_leak: "light_leak",
  viral_film_burn: "light_leak",
  p1_glitch_rgb_split: "glitch",
  viral_rgb_glitch: "glitch",
  viral_shake_cut: "earthquake",
  viral_luma_fade: "luma_fade",
  viral_spin_zoom: "spin_motion",
};

export function mapToFilmCraftTransition(id: string): string | null {
  return FILMCRAFT_TRANSITION_MAP[id.trim().toLowerCase()] ?? null;
}

const FILMCRAFT_EFFECT_MAP: Record<string, string> = {
  // Blur & Focus (verified live FilmCraft Video IDs)
  blur_gaussian: "gaussian_blur",
  gaussian_blur: "gaussian_blur",
  blur_direction: "directional_blur",
  directional_blur: "directional_blur",
  blur_motion: "directional_blur",
  blur_pixel_motion: "directional_blur",
  blur_bokeh: "bokeh_blur",
  bokeh_blur: "bokeh_blur",
  blur_focus_: "focus_blur",
  focus_blur: "focus_blur",
  blur_compound: "compound_blur",
  compound_blur: "compound_blur",
  blur_channel: "channel_blur",
  channel_blur: "channel_blur",
  blur_defocus: "camera_blur",
  camera_blur: "camera_blur",
  viral_dreamy_focus: "camera_blur",
  blur_lens: "vr_blur",
  blur_smart: "vr_blur",
  blur_surface: "vr_blur",
  vr_blur: "vr_blur",
  stylize_sharpen: "sharpen",
  color_sharpen: "sharpen",
  sharpen: "sharpen",
  unsharp_mask: "unsharp_mask",
  vr_sharpen: "vr_sharpen",

  // Light & Glow
  glow_standard: "alpha_glow",
  alpha_glow: "alpha_glow",
  shadow_alpha_glow: "alpha_glow",
  shadow_outer: "alpha_glow",
  glow_edge: "edge_glow",
  edge_glow: "edge_glow",
  viral_neon_edge: "edge_glow",
  glow_echo: "echo_glow",
  echo_glow: "echo_glow",
  glow_neon: "wonder_glow",
  glow_halo: "wonder_glow",
  wonder_glow: "wonder_glow",
  viral_pro_mist: "wonder_glow",
  viral_halation: "wonder_glow",
  glow_lens_flare: "lens_flare",
  generators_lens_flare: "lens_flare",
  lens_flare: "lens_flare",
  glow_light_leak: "light_leaks",
  light_leak_golden: "light_leaks",
  light_leaks: "light_leaks",
  p1_light_leak: "light_leaks",
  viral_film_burn: "light_leaks",
  glow_glint: "glint",
  glow_light_sweep: "glint",
  glow_aperture: "glint",
  glow_lens_reflections: "glint",
  glint: "glint",
  glow_volumetric: "volumetric_rays",
  glow_god_rays: "volumetric_rays",
  glow_light_burst: "volumetric_rays",
  generators_light_rays: "volumetric_rays",
  volumetric_rays: "volumetric_rays",

  // Color Correction
  color_brightness: "brightness_contrast",
  color_contrast: "brightness_contrast",
  brightness_contrast: "brightness_contrast",
  color_saturation: "lumetri",
  color_vibrance: "lumetri",
  color_temperature: "lumetri",
  color_exposure: "lumetri",
  color_rgb_curves: "lumetri",
  color_lut: "lumetri",
  lumetri: "lumetri",
  color_wheel: "three_way_color",
  three_way_color: "three_way_color",
  color_tint: "tint",
  color_tint2: "tint",
  stylize_duotone: "tint",
  tint: "tint",
  color_gamma: "gamma_correction",
  gamma_correction: "gamma_correction",
  "color_b&w": "black_white",
  black_white: "black_white",
  color_invert: "invert",
  stylize_negative: "invert",
  invert: "invert",
  color_levels: "levels",
  levels: "levels",
  color_hue_shift: "proc_amp",
  proc_amp: "proc_amp",
  color_false_colour: "extract",
  extract: "extract",
  color_replace: "color_replace",
  color_pass: "color_pass",
  color_isolation: "color_pass",
  color_channel_mixer: "channel_mix",
  channel_mix: "channel_mix",
  color_posterize: "posterize",
  stylize_posterize: "posterize",
  posterize: "posterize",

  // Distortion & Warp
  dist_wave_warp: "wave_warp",
  dist_ripple: "wave_warp",
  dist_ripple_warp: "wave_warp",
  glitch_screen_tear: "wave_warp",
  glitch_distortion: "wave_warp",
  wave_warp: "wave_warp",
  dist_turbulent: "turbulent_displace",
  dist_heat: "turbulent_displace",
  noise_displacement: "turbulent_displace",
  turbulent_displace: "turbulent_displace",
  dist_twirl: "twirl",
  twirl: "twirl",
  dist_spherize: "spherize",
  dist_pinch: "spherize",
  spherize: "spherize",
  dist_lens_distortion: "lens_distortion",
  dist_fisheye: "lens_distortion",
  viral_prism_warp: "lens_distortion",
  lens_distortion: "lens_distortion",
  dist_rgb_split: "rgb_split",
  glitch_rgb: "rgb_split",
  p1_glitch_rgb_split: "rgb_split",
  viral_rgb_glitch: "rgb_split",
  viral_chromatic: "rgb_split",
  rgb_split: "rgb_split",
  dist_chromatic_aberration: "vr_chromatic_aberrations",
  vr_chromatic_aberrations: "vr_chromatic_aberrations",
  dist_corner_pin: "corner_pin",
  dist_perspective: "corner_pin",
  corner_pin: "corner_pin",
  dist_bulge: "magnify",
  magnify: "magnify",

  // Glitch, Stylize, Noise & Texture
  glitch_digital: "vr_digital_glitch",
  glitch_vhs: "vr_digital_glitch",
  glitch_crt_effect: "vr_digital_glitch",
  glitch_scanlines: "vr_digital_glitch",
  glitch_cyberpunk: "vr_digital_glitch",
  glitch_hologram: "vr_digital_glitch",
  glitch_signal: "vr_digital_glitch",
  viral_vhs: "vr_digital_glitch",
  viral_crt: "vr_digital_glitch",
  viral_digital_glitch: "vr_digital_glitch",
  vr_digital_glitch: "vr_digital_glitch",
  glitch_noise: "noise",
  noise_film_grain: "noise",
  noise_gaussian: "noise",
  noise_digital: "noise",
  noise_grain_flicker: "noise",
  viral_35mm_grain: "noise",
  noise: "noise",
  noise_fractal: "vr_fractal_noise",
  noise_grunge: "vr_fractal_noise",
  vr_fractal_noise: "vr_fractal_noise",
  noise_vignette: "vignette",
  shadow_vignette: "vignette",
  viral_cine_vignette: "vignette",
  vignette: "vignette",
  glitch_mosaic: "mosaic",
  glitch_pixelate: "mosaic",
  stylize_mosaic: "mosaic",
  mosaic: "mosaic",
  stylize_emboss: "emboss",
  emboss: "emboss",
  stylize_find_edges: "find_edges",
  stylize_edge_detect: "find_edges",
  find_edges: "find_edges",
  stylize_brush_strokes: "brush_strokes",
  brush_strokes: "brush_strokes",
  stylize_roughen_edges: "roughen_edges",
  roughen_edges: "roughen_edges",

  // Transform & Motion
  transform_transform: "transform",
  transform: "transform",
  transform_3d_rotate: "rotate_3d",
  rotate_3d: "rotate_3d",
  transform_spin: "spin",
  spin: "spin",
  transform_grow: "grow",
  transform_zoom_in: "grow",
  grow: "grow",
  transform_shrink: "shrink",
  transform_zoom_out: "shrink",
  shrink: "shrink",
  transform_move: "move",
  move: "move",
  transform_wiggle: "wiggle",
  viral_handheld_drift: "wiggle",
  wiggle: "wiggle",
  transform_camera_shake: "camera_shake",
  p1_shake: "camera_shake",
  viral_impact_shake: "camera_shake",
  viral_earthquake: "camera_shake",
  camera_shake: "camera_shake",
  transform_flip_horizontal: "horizontal_flip",
  horizontal_flip: "horizontal_flip",
  transform_flip_vertical: "vertical_flip",
  vertical_flip: "vertical_flip",
  transform_auto_reframe: "auto_reframe",
  auto_reframe: "auto_reframe",
  transform_offset: "offset",
  offset: "offset",
  transform_stabilization: "warp_stabilizer",
  warp_stabilizer: "warp_stabilizer",
  transform_replicate: "replicate",
  replicate: "replicate",
  transform_echo: "echo",
  echo: "echo",

  // Shadow, Outline & Keying
  shadow_drop: "drop_shadow",
  shadow_drop_shadow: "drop_shadow",
  drop_shadow: "drop_shadow",
  shadow_long: "long_shadow",
  long_shadow: "long_shadow",
  shadow_edge_feather: "edge_feather",
  edge_feather: "edge_feather",
  shadow_bevel: "bevel_alpha",
  bevel_alpha: "bevel_alpha",
  shadow_mirror: "mirror",
  mirror: "mirror",
  keying_chroma: "color_key",
  keying_chroma_key: "color_key",
  keying_colour: "color_key",
  color_key: "color_key",
  keying_ultra: "ultra_key",
  ultra_key: "ultra_key",
  keying_luma: "luma_key",
  luma_key: "luma_key",
  keying_track_mat: "track_matte",
  track_matte: "track_matte",

  // Time & Generators
  time_remapping: "time_remap",
  time_remap: "time_remap",
  time_posterize_time: "posterize_time",
  posterize_time: "posterize_time",
  time_strobe: "strobe",
  strobe: "strobe",
  generators_lightning: "lightning",
  lightning: "lightning",
  generators_timecode: "timecode",
  timecode: "timecode",
  generators_grid: "grid",
  grid: "grid",
  generators_gradient_generator: "four_color_gradient",
  four_color_gradient: "four_color_gradient",
};

/** Returns the FilmCraft effect ID if this catalog effect has a native equivalent. */
export function mapToFilmCraftEffect(catalogId: string): string | null {
  return FILMCRAFT_EFFECT_MAP[catalogId.trim().toLowerCase()] ?? null;
}

/**
 * True only when dragging this effect produces a real playable media file
 * (.mov overlay, .cube LUT, .mp4, .prfpset, or .mlt) rather than a native
 * FilmCraft filter or dead .json receipt.
 */
export function isPlayableFileDraggable(effect: EffectEntry, nleMode: NleMode): boolean {
  if (nleMode === "FilmCraft" && (isFilmCraftRecipe(effect.id) || mapToFilmCraftEffect(effect.id))) {
    return false;
  }
  const tier = effect.delivery_tier.toLowerCase();
  if (effect.id.startsWith("color_") || tier === "lute" || tier === "lut" || tier === "cube") {
    return true;
  }
  return isVisiblePixelEffect(effect.id);
}

#!/usr/bin/env node
/**
 * Generates the exhaustive kernel registry (Phase A, Spec 010).
 *
 * Input : src/catalog/*.json (194 effects) + the explicit kernel groups below.
 * Output: src/engine/kernels/registry.generated.ts
 *
 * Every catalogue effect is assigned BY NAME to exactly one kernel + variant
 * (mode). There is no runtime substring dispatch and no hash-derived fallback:
 * a missing id fails generation. `kernel:mode` is unique across all 194
 * entries, so two cards can never silently share a pass configuration.
 *
 * Run: node scripts/gen-kernel-registry.cjs [--check]
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CATALOG_DIR = path.join(ROOT, "src", "catalog");
const OUT_FILE = path.join(ROOT, "src", "engine", "kernels", "registry.generated.ts");

/** 24 CC0 scenes (public/scenes + preview-cache/scenes). */
const SCENES = [
  "portrait_studio", "portrait_window", "city_neon", "city_street",
  "landscape_alps", "forest_path", "desert_dunes", "ocean_wave",
  "waterfall", "autumn_leaves", "flowers_macro", "architecture",
  "neon_sign", "fire_flames", "rain", "snow",
  "night_sky", "road_highway", "abstract_light", "geometric",
  "paper_texture", "product_still", "green_screen", "motion_blur",
];

/** Explicit per-kernel group lists. Order inside a group = mode (variant) index. */
const KERNEL_GROUPS = {
  /* ---- pixi-filters (18) ---- */
  glow: ["glow_standard", "glow_edge", "glow_neon"],
  advanced_bloom: [
    "glow_lens_flare", "glow_light_leak", "glow_glint", "glow_light_burst",
    "blur_bokeh",
  ],
  rgb_split: ["dist_rgb_split", "dist_chromatic_aberration", "glitch_rgb", "blur_channel"],
  glitch: [
    "glitch_digital", "glitch_vhs", "glitch_datamosh", "glitch_signal",
    "glitch_screen_tear", "glitch_frame_skip", "glitch_distortion",
    "glitch_cyberpunk", "glitch_hologram",
  ],
  crt: ["glitch_crt_effect", "glitch_scanlines"],
  old_film: [
    "stylize_vintage", "noise_dust_scraches", "noise_scratches", "noise_film_damage",
  ],
  kawase_blur: [
    "blur_gaussian", "blur_box", "blur_defocus", "blur_compound",
    "blur_lens", "blur_smart", "blur_surface",
  ],
  motion_blur: ["blur_direction", "blur_motion", "blur_pixel_motion"],
  zoom_blur: ["blur_zoom", "blur_radial", "blur_focus_"],
  tilt_shift: ["blur_tilt"],
  bulge_pinch: ["dist_bulge", "dist_pinch", "dist_spherize", "dist_fisheye"],
  shockwave: ["dist_wave_warp", "dist_ripple", "dist_ripple_warp", "dist_heat"],
  godray: [
    "glow_god_rays", "glow_volumetric", "glow_light_sweep", "glow_aperture",
    "glow_lens_reflections",
  ],
  adjustment: [
    "color_brightness", "color_contrast", "color_saturation", "color_temperature",
    "color_exposure", "color_gamma", "color_tint2", "color_lut",
  ],
  hsl_adjustment: [
    "color_vibrance", "color_hue_shift", "color_tint", "color_wheel",
    "color_pass", "color_isolation",
  ],
  color_map: ["color_colorize", "color_false_colour"],
  pixelate: ["glitch_pixelate", "glitch_mosaic", "stylize_mosaic"],
  ascii: ["stylize_crosshatch", "stylize_pencil_sketch"],

  /* ---- custom WebGL2 passes (6 required + families) ---- */
  film_grain: [
    "noise_film_grain", "noise_gaussian", "noise_fractal", "noise_digital",
    "noise_grain_flicker", "glitch_noise",
  ],
  halation: ["glow_echo", "glow_halo"],
  halftone: ["stylize_halftone", "stylize_comic_book"],
  paper_texture: ["noise_paper_texture", "noise_texture_overlay", "noise_grunge"],
  vignette: ["noise_vignette"],
  duotone: ["stylize_duotone", "stylize_tri_tone", "stylize_negative"],

  grade_glsl: [
    "color_rgb_curves", "color_b&w", "color_invert", "color_solarize",
    "color_replace", "color_channel_mixer", "color_posterize",
  ],
  stylize_glsl: [
    "stylize_posterize", "stylize_cartoon", "stylize_sketch", "stylize_watercolor",
    "stylize_oil_painting", "stylize_emboss", "stylize_find_edges",
    "stylize_edge_detect", "stylize_brush_strokes", "stylize_roughen_edges",
  ],
  warp_glsl: [
    "dist_turbulent", "dist_twirl", "dist_displacement", "dist_mesh",
    "dist_warp", "dist_lens_distortion", "dist_perspective", "dist_corner_pin",
    "dist_rolling_shutter", "glitch_pixel_sort", "noise_displacement",
  ],
  key_glsl: [
    "keying_chroma", "keying_ultra", "keying_luma", "keying_colour",
    "keying_difference_mat",
  ],
  mask_glsl: [
    "keying_alpha_mask", "keying_track_mat", "keying_object_mask", "keying_face_mask",
    "keying_mask_feather", "keying_mask_expand", "keying_rotoscoping",
    "keying_garbage_mat", "keying_compositing",
  ],
  shadow_glsl: [
    "shadow_drop", "shadow_long", "shadow_inner", "shadow_outer", "shadow_outline",
    "shadow_stroke", "shadow_edge_feather", "shadow_bevel", "shadow_extrude",
    "shadow_3d_shadow", "shadow_reflection", "shadow_mirror", "shadow_alpha_glow",
  ],
  transform_glsl: [
    "transform_transform", "transform_3d_rotate", "transform_spin", "transform_grow",
    "transform_shrink", "transform_move", "transform_wiggle", "transform_camera_shake",
    "transform_zoom_in", "transform_zoom_out", "transform_flip_horizontal",
    "transform_flip_vertical", "transform_auto_reframe", "transform_offset",
    "transform_motion_tracking", "transform_stabilization", "transform_motion_tile",
    "transform_replicate", "transform_echo",
  ],
  procedural_glsl: [
    "generators_lightning", "generators_fire", "generators_smoke", "generators_rain",
    "generators_snow", "generators_particles", "generators_audio_spectrum",
    "generators_audio_waveform", "generators_equalizer", "generators_countdown",
    "generators_timecode", "generators_grid", "generators_colour_generator",
    "generators_gradient_generator", "generators_fractal_generator",
    "generators_light_rays",
  ],

  /* ---- gl-transitions GLSL (12 time-based effects) ---- */
  "tr:Fade": ["time_slow_motion"],
  "tr:CrossWarp": ["time_fast_motion"],
  "tr:SimpleFlip": ["time_remapping"],
  "tr:LeftRight": ["time_reverse"],
  "tr:BowTieHorizontal": ["time_freeze_frame"],
  "tr:NoiseDissolve": ["time_frame_blending"],
  "tr:Dreamy": ["time_optical_flow"],
  "tr:WindowBlinds": ["time_posterize_time"],
  "tr:FlashFade": ["time_strobe"],
  "tr:HorizontalOpen": ["time_frame_echo"],
  "tr:GlitchDisplace": ["time_time_displacement"],
  "tr:TangentMotionBlur": ["time_motion_trails"],
};

/** Kernel family -> engine kind (drives the shared WebGL stage). */
const ENGINE_BY_KERNEL = {
  glow: "pixi", advanced_bloom: "pixi", rgb_split: "pixi", glitch: "pixi", crt: "pixi",
  old_film: "pixi", kawase_blur: "pixi", motion_blur: "pixi", zoom_blur: "pixi",
  tilt_shift: "pixi", bulge_pinch: "pixi", shockwave: "pixi", godray: "pixi",
  adjustment: "pixi", hsl_adjustment: "pixi", color_map: "pixi", pixelate: "pixi", ascii: "pixi",
  film_grain: "glsl", halation: "glsl", halftone: "glsl", paper_texture: "glsl",
  vignette: "glsl", duotone: "glsl", grade_glsl: "glsl", stylize_glsl: "glsl",
  warp_glsl: "glsl", key_glsl: "glsl", mask_glsl: "glsl", shadow_glsl: "glsl",
  transform_glsl: "glsl", procedural_glsl: "glsl",
};

/** Explicit palette pairs (colorA, colorB) per kernel family. */
const PALETTE = {
  glow: ["#ffb347", "#ff5e8a"], advanced_bloom: ["#ffe6a8", "#7dd3fc"],
  rgb_split: ["#ff3b6b", "#3b82f6"], glitch: ["#22d3ee", "#f43f5e"],
  crt: ["#84cc16", "#1d4ed8"], old_film: ["#d6b26e", "#5b4636"],
  kawase_blur: ["#cfe8ff", "#64748b"], motion_blur: ["#93c5fd", "#312e81"],
  zoom_blur: ["#fde68a", "#fb7185"], tilt_shift: ["#86efac", "#0f172a"],
  bulge_pinch: ["#f0abfc", "#22d3ee"], shockwave: ["#7dd3fc", "#a78bfa"],
  godray: ["#fef3c7", "#f59e0b"], adjustment: ["#ffffff", "#f97316"],
  hsl_adjustment: ["#c084fc", "#22d3ee"], color_map: ["#38bdf8", "#f472b6"],
  pixelate: ["#fb7185", "#38bdf8"], ascii: ["#a3e635", "#0f172a"],
  film_grain: ["#e2e8f0", "#0f172a"], halation: ["#fb923c", "#f43f5e"],
  halftone: ["#111827", "#f8fafc"], paper_texture: ["#e7d7b8", "#8b6f47"],
  vignette: ["#000000", "#fde68a"], duotone: ["#0ea5e9", "#f43f5e"],
  grade_glsl: ["#f59e0b", "#38bdf8"], stylize_glsl: ["#f472b6", "#22d3ee"],
  warp_glsl: ["#60a5fa", "#c084fc"], key_glsl: ["#22c55e", "#ef4444"],
  mask_glsl: ["#f8fafc", "#0ea5e9"], shadow_glsl: ["#0f172a", "#f8fafc"],
  transform_glsl: ["#f97316", "#6366f1"], procedural_glsl: ["#fde047", "#f97316"],
  "tr:Fade": ["#fef08a", "#38bdf8"], "tr:CrossWarp": ["#fda4af", "#818cf8"],
  "tr:SimpleFlip": ["#86efac", "#0ea5e9"], "tr:LeftRight": ["#fcd34d", "#a855f7"],
  "tr:BowTieHorizontal": ["#f9a8d4", "#22d3ee"], "tr:NoiseDissolve": ["#e2e8f0", "#f97316"],
  "tr:Dreamy": ["#fbcfe8", "#38bdf8"], "tr:WindowBlinds": ["#fef3c7", "#0f172a"],
  "tr:FlashFade": ["#ffffff", "#fb7185"], "tr:HorizontalOpen": ["#a7f3d0", "#6366f1"],
  "tr:GlitchDisplace": ["#22d3ee", "#f43f5e"], "tr:TangentMotionBlur": ["#fde047", "#3b82f6"],
};

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function loadCatalog() {
  const files = fs.readdirSync(CATALOG_DIR).filter((f) => /^\d{2}_.*\.json$/.test(f)).sort();
  const effects = [];
  files.forEach((file, catIndex) => {
    const arr = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, file), "utf8"));
    arr.forEach((entry, effectIndex) => effects.push({ ...entry, catIndex, effectIndex }));
  });
  return effects;
}

function fail(msg) {
  console.error("gen-kernel-registry: " + msg);
  process.exit(1);
}

function main() {
  const effects = loadCatalog();
  const byId = new Map(effects.map((e) => [e.id, e]));
  const assigned = new Map();

  for (const [kernel, ids] of Object.entries(KERNEL_GROUPS)) {
    if (!PALETTE[kernel]) fail("missing palette for kernel " + kernel);
    ids.forEach((id, mode) => {
      if (!byId.has(id)) fail(`unknown catalogue id '${id}' in kernel '${kernel}'`);
      if (assigned.has(id)) fail(`duplicate assignment for '${id}'`);
      const engine = kernel.startsWith("tr:") ? "transition" : ENGINE_BY_KERNEL[kernel];
      if (!engine) fail("missing engine kind for kernel " + kernel);
      assigned.set(id, { kernel, mode, variant: id, engine });
    });
  }
  for (const e of effects) {
    if (!assigned.has(e.id)) fail(`catalogue id '${e.id}' has no kernel assignment`);
    if (!e.parametric_sliders || e.parametric_sliders.length === 0) {
      fail(`'${e.id}' has no parametric slider (primary control missing)`);
    }
  }

  const sigs = new Set();
  const rows = [];
  for (const e of effects) {
    const a = assigned.get(e.id);
    const sig = `${a.kernel}#${a.mode}`;
    if (sigs.has(sig)) fail("non-unique kernel signature " + sig);
    sigs.add(sig);
    const scene = SCENES[(e.catIndex * 7 + e.effectIndex * 3) % SCENES.length];
    const heroU = Number((0.4 + ((e.effectIndex * 7 + e.catIndex * 3) % 16) / 100).toFixed(2));
    const primary = e.parametric_sliders[0];
    const [cA, cB] = PALETTE[a.kernel];
    // Explicit static look values baked below (never derived from a runtime hash).
    const m = a.mode;
    const look = [
      Number((0.30 + m * 0.07).toFixed(2)),
      Number((0.22 + m * 0.11).toFixed(2)),
      Number((0.45 + m * 0.05).toFixed(2)),
      Number((0.15 + m * 0.09).toFixed(2)),
    ];
    rows.push({
      id: e.id,
      kernel: a.kernel,
      engine: a.engine,
      mode: a.mode,
      variant: a.variant,
      signature: sig,
      scene,
      heroU,
      primaryKey: primary.name,
      primaryLabel: primary.name === "progress" ? "Progress" : primary.name.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      colors: [cA, cB],
      look,
      rgbA: hexToRgb(cA),
      rgbB: hexToRgb(cB),
    });
  }

  const lines = [];
  lines.push("/* eslint-disable */");
  lines.push("// AUTO-GENERATED by scripts/gen-kernel-registry.cjs - do not edit by hand.");
  lines.push("// Exhaustive registry: every catalogue effect maps to one kernel + mode.");
  lines.push("export type EffectId =");
  lines.push(effects.map((e) => `  | ${JSON.stringify(e.id)}`).join("\n") + ";");
  lines.push("");
  lines.push("export interface GeneratedKernelSpec {");
  lines.push("  id: EffectId;");
  lines.push("  kernel: string;");
  lines.push('  engine: "pixi" | "glsl" | "transition";');
  lines.push("  mode: number;");
  lines.push("  variant: string;");
  lines.push("  signature: string;");
  lines.push("  scene: string;");
  lines.push("  heroU: number;");
  lines.push("  primaryKey: string;");
  lines.push("  primaryLabel: string;");
  lines.push("  colors: [string, string];");
  lines.push("  look: [number, number, number, number];");
  lines.push("  rgbA: [number, number, number];");
  lines.push("  rgbB: [number, number, number];");
  lines.push("}");
  lines.push("");
  lines.push("export const SCENE_SLUGS = [");
  lines.push(SCENES.map((s) => `  ${JSON.stringify(s)},`).join("\n"));
  lines.push("] as const;");
  lines.push("");
  lines.push("export const KERNEL_SPECS: Record<EffectId, GeneratedKernelSpec> = {");
  for (const r of rows) {
    lines.push(
      `  ${JSON.stringify(r.id)}: { id: ${JSON.stringify(r.id)}, kernel: ${JSON.stringify(r.kernel)}, engine: ${JSON.stringify(r.engine)}, mode: ${r.mode}, variant: ${JSON.stringify(r.variant)}, signature: ${JSON.stringify(r.signature)}, scene: ${JSON.stringify(r.scene)}, heroU: ${r.heroU.toFixed(2)}, primaryKey: ${JSON.stringify(r.primaryKey)}, primaryLabel: ${JSON.stringify(r.primaryLabel)}, colors: [${JSON.stringify(r.colors[0])}, ${JSON.stringify(r.colors[1])}], look: [${r.look.join(", ")}], rgbA: [${r.rgbA.join(", ")}], rgbB: [${r.rgbB.join(", ")}] },`
    );
  }
  lines.push("};");
  lines.push("");

  const text = lines.join("\n");
  if (process.argv.includes("--check")) {
    const current = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, "utf8") : "";
    if (current !== text) fail("registry.generated.ts is stale; run node scripts/gen-kernel-registry.cjs");
    console.log(`registry OK: ${rows.length} effects, ${sigs.size} unique kernel signatures`);
    return;
  }
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, text);
  console.log(`wrote ${path.relative(ROOT, OUT_FILE)}: ${rows.length} effects, ${sigs.size} unique signatures, ${Object.keys(KERNEL_GROUPS).length} kernels`);
}

main();

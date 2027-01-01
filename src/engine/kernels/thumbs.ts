/**
 * Resting hero thumbnails (Spec 010 Phase A).
 *
 * Every catalogue effect gets ONE deterministic resting thumbnail, baked at
 * its registry `heroU` frame with its real GPU kernel over its assigned CC0
 * scene. Baking is:
 *   - lazy (only cards that mount ask for their slug),
 *   - memory bounded (LruCache, ObjectURLs revoked on eviction),
 *   - disk cached in the desktop preview cache (thumb-<slug>.webp) so the
 *     Rust 80 MiB LRU owns the persistent copy.
 *
 * Before/after: `ensureThumbnail(id, "before")` bakes the untouched assigned
 * scene (thumb-before-<slug>.webp) for before/after toggles.
 */
import { base64ToBytes, cacheGet, cachePut, isDesktop } from "../tauriBridge";
import { LruCache } from "./cache";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "./registry.generated";
import { ensureKernelRenderer, isKernelRendererReady, renderKernel } from "./render";
import { ensureScenes, sceneCanvasSync, KERNEL_H, KERNEL_W } from "./scenes";

export type ThumbVariant = "after" | "before";

// 224 = the full 194-effect catalogue + headroom for before/after variants;
// still strictly bounded and every eviction revokes its ObjectURL.
const THUMB_LRU_MAX = 224;
const urlCache = new LruCache<string, string>(THUMB_LRU_MAX, (url) => {
  try {
    URL.revokeObjectURL(url);
  } catch {
    /* ignore */
  }
});
const pending = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      /* listeners must never break baking */
    }
  }
}

export function onThumbnailChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function thumbnailUrl(id: string, variant: ThumbVariant = "after"): string | null {
  return urlCache.get(`${variant}:${id}`) ?? null;
}

/** Hero primary-control value for the resting frame (visible, deterministic). */
export function heroT(spec: GeneratedKernelSpec): number {
  return 0.58 + (spec.heroU - 0.4) * 0.5;
}

export function heroRenderOptions(spec: GeneratedKernelSpec): {
  t: number;
  phase: number;
  time: number;
  progress: number;
} {
  return { t: heroT(spec), phase: spec.heroU, time: spec.heroU * 8, progress: spec.heroU };
}

function diskName(id: string, variant: ThumbVariant): string {
  const safe = id.replace(/[^A-Za-z0-9._-]/g, "_");
  return variant === "before" ? `thumb-before-${safe}.webp` : `thumb-${safe}.webp`;
}

function blobFromBase64(b64: string, type = "image/webp"): Blob | null {
  try {
    const bytes = base64ToBytes(b64);
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    return new Blob([copy.buffer], { type });
  } catch {
    return null;
  }
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), "image/webp", 0.82);
    } catch {
      resolve(null);
    }
  });
}

async function blobToBase64(blob: Blob): Promise<string | null> {
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const chunk = 0x8000;
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i += chunk) {
      parts.push(String.fromCharCode(...Array.from(bytes.subarray(i, i + chunk))));
    }
    return btoa(parts.join(""));
  } catch {
    return null;
  }
}

function store(key: string, url: string): string {
  urlCache.set(key, url);
  notify();
  return url;
}

const P0_P1_THUMB_FALLBACK: Record<string, string> = {
  p0_cross_dissolve: "time_frame_blending",
  p0_dip_black: "noise_vignette",
  p0_dip_white: "glow_light_burst",
  p0_slide_left: "time_reverse",
  p0_slide_right: "time_reverse",
  p0_slide_up: "time_horizontal_open",
  p0_slide_down: "time_horizontal_open",
  p0_push: "blur_direction",
  p0_scale: "transform_zoom_in",
  p0_rotation: "transform_spin",
  p0_wipe_linear: "time_posterize_time",
  p0_wipe_radial: "time_freeze_frame",
  p0_fade_in: "time_slow_motion",
  p0_fade_out: "time_slow_motion",
  p1_whip_pan_left: "blur_direction",
  p1_whip_pan_right: "blur_direction",
  p1_cross_zoom: "blur_zoom",
  p1_zoom_blur: "blur_zoom",
  p1_flash: "time_strobe",
  p1_glitch_rgb_split: "glitch_rgb",
  p1_light_leak: "glow_light_leak",
  p1_motion_blur: "blur_motion",
  p1_shake: "transform_camera_shake",
  viral_whip_pan_left: "blur_direction",
  viral_whip_pan_right: "blur_direction",
  viral_whip_pan_up: "blur_motion",
  viral_whip_pan_down: "blur_motion",
  viral_cross_zoom: "blur_zoom",
  viral_zoom_blur: "blur_zoom",
  viral_spin_zoom: "transform_spin",
  viral_white_flash: "time_strobe",
  viral_film_burn: "glow_light_leak",
  viral_rgb_glitch: "glitch_rgb",
  viral_shake_cut: "transform_camera_shake",
  viral_luma_fade: "noise_vignette",
  viral_smooth_slide: "blur_direction",
  viral_impact_shake: "transform_camera_shake",
  viral_earthquake: "transform_camera_shake",
  viral_punch_zoom: "transform_zoom_in",
  viral_zoom_in: "transform_zoom_in",
  viral_zoom_out: "transform_zoom_out",
  viral_velocity_ramp: "time_speed_ramp",
  viral_bounce_pop: "transform_grow",
  viral_elastic_pop: "transform_grow",
  viral_flicker: "time_strobe",
  viral_spin_impact: "transform_spin",
  viral_ken_burns: "transform_zoom_in",
  viral_handheld_drift: "transform_wiggle",
  viral_pro_mist: "glow_halo",
  viral_chromatic: "dist_rgb_split",
  viral_vhs: "glitch_vhs",
  viral_crt: "glitch_crt_effect",
  viral_digital_glitch: "glitch_digital",
  viral_35mm_grain: "noise_film_grain",
  viral_cine_vignette: "noise_vignette",
  viral_neon_edge: "glow_edge",
  viral_dreamy_focus: "blur_defocus",
  viral_prism_warp: "dist_lens_distortion",
  ae_smooth_zoom_in: "transform_zoom_in",
  ae_smooth_zoom_out: "transform_zoom_out",
  ae_swish_rotation: "transform_spin",
  ae_exposure_dip: "glow_light_burst",
  ae_match_cut_slide: "blur_direction",
  ae_lens_distortion_warp: "dist_lens_distortion",
  ae_beat_camera_shake: "transform_camera_shake",
  ae_speed_ramp_expo_out: "blur_motion",
  ae_speed_ramp_overshoot: "transform_grow",
  ae_speed_ramp_snappy: "blur_direction",
  ae_parallax_zoom: "transform_zoom_in",
  ae_deep_glow: "glow_standard",
  ae_halation: "glow_halo",
  ae_film_grain_vignette: "noise_film_grain",
  ae_focus_pull: "blur_defocus",
  ae_twitch_strobe: "time_strobe",
  ae_turbulent_heat_displace: "dist_turbulent",
  ae_kinetic_slam: "transform_grow",
  ae_typewriter_glitch: "glitch_digital",
  ae_tracking_expand: "blur_focus_",
  ae_glow_flicker: "glow_neon",
};

export function resolveThumbSpec(id: string): GeneratedKernelSpec | undefined {
  const specs = KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>;
  if (specs[id]) return specs[id];
  const mapped = P0_P1_THUMB_FALLBACK[id];
  if (mapped && specs[mapped]) return specs[mapped];
  if (id.startsWith("user_")) {
    for (const [k, s] of Object.entries(specs)) {
      if (id.includes(k)) return s;
    }
  }
  return undefined;
}

/**
 * Resolve (and bake on first use) the resting thumbnail for an effect id.
 * Never rejects; returns null while the GPU/scene is still warming up.
 */
export function ensureThumbnail(id: string, variant: ThumbVariant = "after"): Promise<string | null> {
  const key = `${variant}:${id}`;
  const hit = urlCache.get(key);
  if (hit) return Promise.resolve(hit);
  const inflight = pending.get(key);
  if (inflight) return inflight;

  const task = (async (): Promise<string | null> => {
    const spec = resolveThumbSpec(id);
    if (!spec) return null;

    if (isDesktop()) {
      try {
        const b64 = await cacheGet("preview", diskName(id, variant));
        if (b64) {
          const blob = blobFromBase64(b64);
          if (blob) return store(key, URL.createObjectURL(blob));
        }
      } catch {
        /* disk cache is best effort */
      }
    }

    if (variant === "after") {
      const ok = await ensureKernelRenderer();
      if (!ok || !isKernelRendererReady()) return null;
    }
    await ensureScenes([spec.scene]);
    const source = sceneCanvasSync(spec.scene);

    let canvas: HTMLCanvasElement | null = null;
    if (variant === "before") {
      const src2d = document.createElement("canvas");
      src2d.width = KERNEL_W;
      src2d.height = KERNEL_H;
      const sctx = src2d.getContext("2d");
      if (!sctx) return null;
      sctx.drawImage(source, 0, 0, KERNEL_W, KERNEL_H);
      canvas = src2d;
    } else {
      const out = renderKernel(spec, source, heroRenderOptions(spec));
      if (!out) return null;
      const copy = document.createElement("canvas");
      copy.width = KERNEL_W;
      copy.height = KERNEL_H;
      const cctx = copy.getContext("2d");
      if (!cctx) return null;
      cctx.drawImage(out, 0, 0, KERNEL_W, KERNEL_H);
      canvas = copy;
    }

    const blob = await canvasToBlob(canvas);
    let url: string;
    if (blob) {
      url = URL.createObjectURL(blob);
      if (isDesktop()) {
        const b64 = await blobToBase64(blob);
        if (b64) {
          void cachePut("preview", diskName(id, variant), b64).catch((): undefined => undefined);
        }
      }
    } else {
      try {
        url = canvas.toDataURL("image/webp", 0.82);
      } catch {
        return null;
      }
    }
    return store(key, url);
  })();

  pending.set(key, task);
  void task.finally(() => {
    pending.delete(key);
  });
  return task;
}

/** Clear the RAM thumbnail cache (tests / memory pressure). */
export function clearThumbnailCache(): void {
  urlCache.clear();
  pending.clear();
  notify();
}

export function thumbnailCacheSize(): number {
  return urlCache.size;
}

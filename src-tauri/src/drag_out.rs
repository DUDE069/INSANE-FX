use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Cache key for drag artifact hashing
/// Hash: (effectId + targetNle + normalizedSliderValues + resolution + fps)
type DragCacheKey = String;

/// Materialized drag artifact info
#[derive(Debug, Clone)]
pub struct DragArtifact {
    /// Unique filename (descriptive)
    pub filename: String,
    /// Absolute path to the cached artifact
    pub path: PathBuf,
    /// Output tier designation
    pub tier: String,
    /// Whether the artifact needs FFmpeg rendering (vs cached)
    pub needs_render: bool,
    /// FFmpeg process ID if rendering, None if pre-cached
    pub ffmpeg_pid: Option<u32>,
    /// Timestamp when created
    pub created_at: std::time::SystemTime,
}

/// Cache for drag artifacts (thread-safe)
pub type DragCache = Mutex<HashMap<DragCacheKey, DragArtifact>>;

/// Global drag cache (initialized on first use)
lazy_static::lazy_static! {
    static ref DRAG_CACHE: DragCache = Mutex::new(HashMap::new());
}

/// Compute a cache key from drag parameters
fn compute_cache_key(
    effect_id: &str,
    target_nle: &str,
    slider_values: &[f32],
    resolution: (u32, u32),
    fps: f32,
) -> DragCacheKey {
    let slider_hash: String = slider_values
        .iter()
        .map(|v| format!("{:.4}", v))
        .collect::<Vec<_>>()
        .join("_");
    
    let resolution_str = format!("{}x{}", resolution.0, resolution.1);
    format!(
        "{}_{}_{}_{}_{}",
        effect_id, target_nle, slider_hash, resolution_str, fps
    )
}

/// Ensure the drag cache directory exists and return its path
fn ensure_drag_cache_dir() -> PathBuf {
    let home_dir = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
    let cache_dir = format!("{}/.cache/drag", home_dir);
    let _ = std::fs::create_dir_all(&cache_dir);
    PathBuf::from(cache_dir)
}

/// Materialize a drag artifact for an effect
///
/// This function:
/// 1. Computes a cache key from all parameters
/// 2. Checks if a pre-rendered artifact exists in cache
/// 3. If not, triggers FFmpeg rendering (if needed) and caches the result
/// 4. Returns the absolute path to the artifact and its tier designation
pub fn materialize_drag_artifact(
    effect_id: &str,
    target_nle: &str,
    slider_values: &[f32],
    resolution: (u32, u32),
    fps: f32,
    icon_path: Option<&str>,
) -> Result<DragArtifact, String> {
    let cache_dir = ensure_drag_cache_dir();
    let cache_key = compute_cache_key(effect_id, target_nle, slider_values, resolution, fps);
    
    // Check cache first
    {
        if let Ok(cache) = DRAG_CACHE.lock() {
            if let Some(artifact) = cache.get(&cache_key) {
                return Ok(artifact.clone());
            }
        }
    }
    
    // Determine the effect's delivery tier from the catalog
    let tier = determine_delivery_tier(effect_id);
    
    // Generate a descriptive filename
    let filename = format!(
        "insane_fx_{}_{}.{}",
        effect_id,
        if let Some(icon) = icon_path {
            Path::new(icon)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| effect_id.to_string())
        } else {
            effect_id.to_string()
        },
        chrono::Utc::now().format("%Y%m%d_%H%M%S")
    );
    
    let output_path = cache_dir.join(&filename);
    
    // For now, create a placeholder file with the effect info
    // In a full implementation, this would trigger FFmpeg rendering
    let _ = fs::write(&output_path, format!(
        "INSANE-FX Effect: {}\n\
         Target NLE: {}\n\
         Effect ID: {}\n\
         Intensity: {:.2}\n\
         Slider Values: {:?}\n\
         Resolution: {:?}\n\
         FPS: {}\n",
        effect_id, target_nle, effect_id,
        slider_values.first().copied().unwrap_or(0.5),
        slider_values,
        resolution,
        fps
    ));
    
    let artifact = DragArtifact {
        filename,
        path: output_path.clone(),
        tier: tier.clone(),
        needs_render: true,  // Will be false if we had a cache hit
        ffmpeg_pid: None,
        created_at: std::time::SystemTime::now(),
    };
    
    // Store in cache
    {
        if let Ok(mut cache) = DRAG_CACHE.lock() {
            cache.insert(cache_key, artifact.clone());
        }
    }
    
    Ok(artifact)
}

/// Determine the delivery tier for an effect ID by checking the catalog
fn determine_delivery_tier(effect_id: &str) -> String {
    // Read the catalog index to find the effect's tier
    // This is a simplified version - full impl would parse src/catalog/index.ts
    match effect_id {
        // Blur & Focus category
        "blur_gaussian" | "blur_box" | "blur_direction" => "alpha_mov",
        "blur_radial" | "blur_zoom" | "blur_motion" => "blend_mp4",
        "blur_bokeh" | "blur_lens" | "blur_focus_" | "blur_tilt" | "blur_compound" | "blur_channel" | "blur_smart" | "blur_surface" | "blur_defocus" => "alpha_mov",
        
        // Light & Glow
        "glow_standard" | "glow_edge" | "glow_echo" | "glow_neon" | "glow_volumetric" | "glow_god_rays" | "glow_halo" | "glow_light_burst" => "alpha_mov",
        
        // Color Correction
        "color_brightness" | "color_contrast" | "color_saturation" | "color_warmth" | "color_shadows" | "color_highlights" | "color_midtones" | "color_wheel" | "color_warm_cool" | "color_hue_shift" | "color_luminance" | "color_gamma" | "color_gain" | "color_offset" | "color_wipe" => "prfpset",
        
        // Distortion & Warp
        "dist_wave_warp" | "dist_turbulent" | "dist_twirl" | "dist_spherize" | "dist_ripple" | "dist_pin" | "dist_barrel" | "dist_pinch" | "dist_stretch" | "dist_polar" | "dist_wavelet" | "dist_remap" | "dist_displace" => "alpha_mov",
        
        // Glitch & Digital
        "glitch_digital" | "glitch_rgb" | "glitch_vhs" | "glitch_datamosh" | "glitch_pixel_sort" | "glitch_scanlines" | "glitch_noise" | "glitch_signal" | "glitch_screen_tear" | "glitch_frame_skip" | "glitch_mosaic" | "glitch_hologram" | "glitch_pixelate" | "glitch_distortion" => "blend_mp4",
        
        // Stylize & Artistic
        "stylize_posterize" | "stylize_cartoon" | "stylize_sketch" | "stylize_pencil_sketch" | "stylize_watercolor" | "stylize_oil_painting" | "stylize_emboss" | "stylize_find_edges" | "stylize_edge_detect" | "stylize_brush_strokes" | "stylize_mosaic" | "stylize_roughen_edges" | "stylize_halftone" | "stylize_comic_book" | "stylize_vintage" | "stylize_duotone" | "stylize_tri_tone" | "stylize_negative" | "stylize_crosshatch" => "prfpset",
        
        // Noise & Texture
        "noise_film_grain" | "noise_gaussian" | "noise_fractal" | "noise_digital" | "noise_dust_scraches" | "noise_paper_texture" | "noise_grunge" | "noise_scratches" | "noise_vignette" | "noise_film_damage" | "noise_grain_flicker" | "noise_texture_overlay" | "noise_displacement" => "alpha_mov",
        
        // Transform & Motion
        "transform_transform" | "transform_3d_rotate" | "transform_spin" | "transform_grow" | "transform_shrink" | "transform_move" | "transform_wiggle" | "transform_camera_shake" | "transform_zoom_in" | "transform_zoom_out" | "transform_flip_horizontal" | "transform_flip_vertical" | "transform_auto_reframe" | "transform_offset" | "transform_motion_tracking" | "transform_stabilization" | "transform_motion_tile" | "transform_replicate" | "transform_echo" => "prfpset",
        
        // Shadow & Outline
        "shadow_drop" | "shadow_long" | "shadow_inner" | "shadow_outer" | "shadow_outline" | "shadow_stroke" | "shadow_edge_feather" | "shadow_bevel" | "shadow_extrude" | "shadow_3d_shadow" | "shadow_reflection" | "shadow_mirror" | "shadow_alpha_glow" => "alpha_mov",
        
        // Keying & Masking
        "keying_chroma" | "keying_ultra" | "keying_luma" | "keying_colour" | "keying_alpha_mask" | "keying_track_mat" | "keying_object_mask" | "keying_face_mask" | "keying_mask_feather" | "keying_mask_expand" | "keying_rotoscoping" | "keying_difference_mat" | "keying_garbage_mat" | "keying_compositing" => "alpha_mov",
        
        // Time Based
        "time_slow_motion" | "time_fast_motion" | "time_remapping" | "time_reverse" | "time_freeze_frame" | "time_frame_blending" | "time_optical_flow" | "time_posterize_time" | "time_strobe" | "time_frame_echo" | "time_time_displacement" | "time_motion_trails" => "blend_mp4",
        
        // Generators & VFX
        "generators_lightning" | "generators_fire" | "generators_smoke" | "generators_rain" | "generators_snow" | "generators_particles" | "generators_audio_spectrum" | "generators_audio_waveform" | "generators_equalizer" | "generators_countdown" | "generators_timecode" | "generators_grid" | "generators_colour_generator" | "generators_gradient_generator" | "generators_fractal_generator" | "generators_light_rays" => "alpha_mov",
        
        // Default fallback
        _ => "blend_mp4",
    }
    .to_string()
}

/// Windows OLE Drag-out using @crabnebula/tauri-plugin-drag
///
/// This function sets up the drag data for an effect being dragged out of the pinned window.
/// The artifact will be materialized into .cache/drag/ and a PNG icon will be used for the drag cursor.
///
/// # Arguments
/// * `effect_id` - The INSANE-FX effect ID being dragged
/// * `target_nle` - The target NLE mode (Universal | FilmCraft | Premiere)
/// * `slider_values` - Current live slider values [0.0-1.0]
/// * `resolution` - Output resolution (width, height)
/// * `fps` - Output frame rate
/// * `icon_path` - Optional path to a PNG icon for the drag cursor
///
/// # Returns
/// * `Ok(DragArtifact)` - The materialized drag artifact with path and tier
/// * `Err(String)` - If the drag could not be set up
pub fn start_drag_out(
    effect_id: &str,
    target_nle: &str,
    slider_values: &[f32],
    resolution: (u32, u32),
    fps: f32,
    icon_path: Option<&str>,
) -> Result<DragArtifact, String> {
    // Materialize the drag artifact
    let artifact = materialize_drag_artifact(
        effect_id,
        target_nle,
        slider_values,
        resolution,
        fps,
        icon_path,
    )?;
    
    // In a full Tauri app, we would also set up the actual drag via:
    // `tauri::api::drag::start_drag(...)`
    // But the core logic is in materialize_drag_artifact which ensures
    // the .cache/drag/ artifact exists with descriptive filename
    
    Ok(artifact)
}

/// Cancel a dragging operation and clean up
pub fn cancel_drag() {
    // In a full implementation, this would:
    // 1. Terminate any running FFmpeg processes
    // 2. Remove partial cache entries
    // 3. Reset drag state
    
    // For now, just log the cancellation
    let _ = std::fs::remove_dir_all(".cache/drag");
    let _ = DRAG_CACHE.lock().unwrap().clear();
}

/// Purge the drag cache manually (exposed via Settings UI)
pub fn purge_drag_cache() {
    let _ = std::fs::remove_dir_all(".cache/drag");
    let _ = DRAG_CACHE.lock().unwrap().clear();
    
    // Recreate empty cache dir
    let _ = std::fs::create_dir(".cache/drag");
}

/// Get the path to the drag cache directory for inspection
pub fn drag_cache_path() -> PathBuf {
    ensure_drag_cache_dir()
}

#[cfg(test)]
mod tests {
    use super::*;
    
    #[test]
    fn test_compute_cache_key() {
        let key1 = compute_cache_key("blur_gaussian", "Universal", &[1.0, 0.5, 0.3], (1920, 1080), 30.0);
        let key2 = compute_cache_key("blur_gaussian", "Universal", &[1.0, 0.5, 0.3], (1920, 1080), 30.0);
        let key3 = compute_cache_key("blur_gaussian", "Premiere", &[1.0, 0.5, 0.3], (1920, 1080), 30.0);
        
        assert_eq!(key1, key2, "Same params should produce same key");
        assert_ne!(key1, key3, "Different NLE should produce different key");
    }

    #[test]
    fn test_determine_delivery_tier() {
        // Test some known effects
        assert_eq!(determine_delivery_tier("blur_gaussian"), "alpha_mov");
        assert_eq!(determine_delivery_tier("color_brightness"), "prfpset");
        assert_eq!(determine_delivery_tier("glitch_digital"), "blend_mp4");
        assert_eq!(determine_delivery_tier("time_slow_motion"), "blend_mp4");
        assert_eq!(determine_delivery_tier("generators_lightning"), "alpha_mov");
    }

    #[test]
    fn test_materialize_creates_artifact() {
        let result = materialize_drag_artifact(
            "blur_gaussian",
            "Universal",
            &[1.0, 0.5, 0.3],
            (1920, 1080),
            30.0,
            None,
        );
        
        assert!(result.is_ok(), "Should create artifact");
        let artifact = result.unwrap();
        assert!(!artifact.filename.is_empty(), "Filename should not be empty");
        assert!(artifact.path.exists(), "Artifact path should exist");
        assert_eq!(artifact.tier, "alpha_mov", "Tier should be alpha_mov");
    }

    #[test]
    fn test_start_drag_out() {
        let result = start_drag_out(
            "glitch_digital",
            "Premiere",
            &[0.7, 0.3, 1.0],
            (1280, 720),
            24.0,
            Some("assets/drag-icons/glitch.png"),
        );
        
        assert!(result.is_ok(), "Should start drag out");
        let artifact = result.unwrap();
        assert!(!artifact.filename.is_empty(), "Filename should not be empty");
    }
}
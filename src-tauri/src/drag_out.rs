use crate::{app_log, filmcraft_bridge, nle_matrix, overlay_gen};
use serde_json;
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

/// Ensure the drag cache directory exists under the caller-provided base
/// (the Tauri app-cache dir resolved in main.rs) and return its path.
/// No `$HOME` / cwd dependence: $HOME is unset on Windows.
fn ensure_drag_cache_dir(base_dir: &Path) -> PathBuf {
    let cache_dir = base_dir.join("drag");
    let _ = std::fs::create_dir_all(&cache_dir);
    cache_dir
}

/// Verify a file exists, has non-zero size, and is completely flushed and
/// unlocked before handing its path to `tauri-plugin-drag` or `CF_HDROP`.
pub fn verify_file_ready(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("artifact does not exist: {}", path.display()));
    }
    let mut last_err = String::new();
    for attempt in 0..5 {
        match fs::metadata(path) {
            Ok(md) if md.is_file() && md.len() > 0 => {
                match fs::OpenOptions::new().read(true).write(true).open(path) {
                    Ok(file) => {
                        let _ = file.sync_all();
                        return Ok(());
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                        if let Ok(ro) = fs::OpenOptions::new().read(true).open(path) {
                            let _ = ro.sync_data();
                            return Ok(());
                        }
                        last_err = format!("cannot open artifact '{}': {}", path.display(), e);
                    }
                    Err(e) => {
                        last_err = format!("artifact '{}' locked/unavailable: {}", path.display(), e);
                    }
                }
            }
            Ok(md) if md.len() == 0 => {
                last_err = format!("artifact '{}' is empty (0 bytes)", path.display());
            }
            Ok(_) => {
                return Err(format!("artifact '{}' is not a regular file", path.display()));
            }
            Err(e) => {
                last_err = format!("metadata error for '{}': {}", path.display(), e);
            }
        }
        if attempt < 4 {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    crate::app_log::error("drag_out", &last_err);
    Err(last_err)
}

/// Materialize a drag artifact for an effect using the NLE capability matrix.
///
/// This function:
/// 1. Computes a cache key from all parameters
/// 2. Checks if a pre-rendered artifact exists on disk & in cache
/// 3. Otherwise delegates to `nle_matrix::materialize_matrix_artifact`
/// 4. Verifies the file is flushed, non-zero, and unlocked via `verify_file_ready`
/// 5. Returns the absolute path to the artifact and its tier designation
pub fn materialize_drag_artifact(
    base_dir: &Path,
    effect_id: &str,
    target_nle: &str,
    slider_values: &[f32],
    resolution: (u32, u32),
    fps: f32,
    _icon_path: Option<&str>,
) -> Result<DragArtifact, String> {
    let cache_dir = ensure_drag_cache_dir(base_dir);
    let cache_key = compute_cache_key(effect_id, target_nle, slider_values, resolution, fps);

    // Check cache first and verify file still exists & is ready
    {
        if let Ok(cache) = DRAG_CACHE.lock() {
            if let Some(artifact) = cache.get(&cache_key) {
                if verify_file_ready(&artifact.path).is_ok() {
                    crate::app_log::info("drag_out", format!("cache hit {} -> {}", effect_id, artifact.path.display()));
                    return Ok(DragArtifact {
                        needs_render: false,
                        ..artifact.clone()
                    });
                }
            }
        }
    }

    let tier = determine_delivery_tier(effect_id);
    let nle = crate::nle_matrix::TargetNle::parse(Some(target_nle));

    // Route pixel-modifying filters to FilmCraft native `effects.apply`
    // when FilmCraft is live on :9886, instead of generating an empty
    // R=G=B=A=0 .mov overlay (drag-out path). Only the alpha_mov overlay
    // tier actually renders via FFmpeg alpha_exprs (which returns R=G=B=A=0
    // for blur_/color_/keying_/etc.); LUT/prfpset/cube tiers never produce
    // blank overlays, so they pass through unaffected. When FilmCraft is
    // offline, refuse to emit a blank overlay so the UI shows a hint instead.
    // Hard Rule (Bug B): Never emit an invisible R=G=B=A=0 blank overlay.
    // Route clip-modifying effects/transitions natively into Concat or FilmCraft
    // instead of falling back to an empty overlay video.
    if tier.eq_ignore_ascii_case("alpha_mov") && !overlay_gen::has_alpha_content(effect_id) {
        if matches!(nle, nle_matrix::TargetNle::Concat) {
            if crate::concat_bridge::is_concat_live() {
                let res = crate::concat_bridge::concat_apply_effect(
                    effect_id.to_string(),
                    None,
                    Some(1.5),
                    None,
                    None,
                )?;
                let marker = cache_dir.join(format!("concat_delivered_{}.json", nle_matrix::sanitize_id(effect_id)));
                fs::write(
                    &marker,
                    serde_json::to_string(&res).unwrap_or_default(),
                )
                .map_err(|e| e.to_string())?;
                return Ok(DragArtifact {
                    filename: marker
                        .file_name()
                        .map(|s| s.to_string_lossy().into_owned())
                        .unwrap_or_else(|| format!("{}.json", effect_id)),
                    path: marker,
                    tier: "concat_native".to_string(),
                    needs_render: false,
                    ffmpeg_pid: None,
                    created_at: std::time::SystemTime::now(),
                });
            }
            return Err("Open Concat or FilmCraft to apply native transitions, or drop a Visual Overlay card".to_string());
        }
        if filmcraft_bridge::is_filmcraft_live() {
            let mapped = filmcraft_bridge::map_to_filmcraft_effect(effect_id).ok_or_else(|| {
                format!(
                    "{} has no native FilmCraft equivalent (use Apply to Clip mode instead)",
                    effect_id
                )
            })?;
            let mut bridge = filmcraft_bridge::default_bridge();
            bridge.effects_apply(effect_id, None)?;
            app_log::info(
                "drag_out",
                format!(
                    "[OK] effects.apply {} ({}) -> FilmCraft native (drag-out, no empty .mov)",
                    effect_id, mapped
                ),
            );
            let marker = cache_dir.join(format!("filmcraft_delivered_{}.json", nle_matrix::sanitize_id(effect_id)));
            fs::write(
                &marker,
                serde_json::to_string(&serde_json::json!({
                    "delivered_to": "filmcraft",
                    "effect": effect_id,
                    "filmcraft_effect": mapped,
                    "via": "effects.apply",
                }))
                .unwrap_or_default(),
            )
            .map_err(|e| e.to_string())?;
            return Ok(DragArtifact {
                filename: marker
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| format!("{}.bin", effect_id)),
                path: marker,
                tier: "filmcraft_native".to_string(),
                needs_render: false,
                ffmpeg_pid: None,
                created_at: std::time::SystemTime::now(),
            });
        }
        return Err(
            "Open Concat or FilmCraft to apply native transitions, or drop a Visual Overlay card".to_string()
        );
    }

    let mut sliders = HashMap::new();
    if let Some(v) = slider_values.first() {
        sliders.insert("intensity".to_string(), *v as f64);
    }
    if let Some(v) = slider_values.get(1) {
        sliders.insert("radius".to_string(), (*v as f64) * 30.0);
    }
    if let Some(v) = slider_values.get(2) {
        sliders.insert("speed".to_string(), *v as f64);
    }
    sliders.insert("duration".to_string(), 1.5);

    let fps_u32 = (fps.round() as u32).max(1);
    let (output_path, _kind) = crate::nle_matrix::materialize_matrix_artifact(
        &cache_dir,
        nle,
        effect_id,
        &tier,
        None,
        &sliders,
        None,
        resolution,
        fps_u32,
    )?;

    verify_file_ready(&output_path)?;

    let filename = output_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("{}.bin", effect_id));

    let artifact = DragArtifact {
        filename,
        path: output_path,
        tier,
        needs_render: true,
        ffmpeg_pid: None,
        created_at: std::time::SystemTime::now(),
    };

    if let Ok(mut cache) = DRAG_CACHE.lock() {
        cache.insert(cache_key, artifact.clone());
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
/// The artifact will be materialized under the caller-provided app-cache base
/// (`<base>/drag/`) and a PNG icon will be used for the drag cursor.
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
    base_dir: &Path,
    effect_id: &str,
    target_nle: &str,
    slider_values: &[f32],
    resolution: (u32, u32),
    fps: f32,
    icon_path: Option<&str>,
) -> Result<DragArtifact, String> {
    // Materialize the drag artifact
    let artifact = materialize_drag_artifact(
        base_dir,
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
pub fn cancel_drag(base_dir: &Path) {
    // In a full implementation, this would:
    // 1. Terminate any running FFmpeg processes
    // 2. Remove partial cache entries
    // 3. Reset drag state

    let _ = std::fs::remove_dir_all(ensure_drag_cache_dir(base_dir));
    let _ = DRAG_CACHE.lock().unwrap().clear();
}

/// Purge the drag cache manually (exposed via Settings UI)
pub fn purge_drag_cache(base_dir: &Path) {
    let cache_dir = ensure_drag_cache_dir(base_dir);
    let _ = std::fs::remove_dir_all(&cache_dir);
    let _ = DRAG_CACHE.lock().unwrap().clear();

    // Recreate empty cache dir
    let _ = std::fs::create_dir_all(&cache_dir);
}

/// Get the path to the drag cache directory for inspection
pub fn drag_cache_path(base_dir: &Path) -> PathBuf {
    ensure_drag_cache_dir(base_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ffprobe the first video stream's pixel format with the default decoder
    /// (what a host NLE sees). Returns None when ffprobe is unavailable.
    fn ffprobe_pix_fmt(path: &Path) -> Option<String> {
        let out = std::process::Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=pix_fmt",
                "-of",
                "default=nw=1:nk=1",
                &path.to_string_lossy(),
            ])
            .stdin(std::process::Stdio::null())
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }
    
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
        let base = std::env::temp_dir().join("insane_fx_drag_test_materialize");
        let _ = std::fs::remove_dir_all(&base);
        // Test LUT/preset materialization unconditionally + media if FFmpeg is installed.
        let lut_res = materialize_drag_artifact(
            &base,
            "color_brightness",
            "Universal",
            &[1.0, 0.5, 0.3],
            (1920, 1080),
            30.0,
            None,
        );
        assert!(lut_res.is_ok(), "Should create color LUT artifact: {:?}", lut_res.err());
        let lut_art = lut_res.unwrap();
        assert_eq!(lut_art.filename, "color_brightness_30fps_LUT.cube");
        assert!(verify_file_ready(&lut_art.path).is_ok());

        if !crate::overlay_gen::FFmpegModule::probe().available {
            return;
        }
        // Use a visible-pixel effect so FFmpeg rendering actually produces
        // content (pixel-modifying filters like blur_gaussian now require
        // live FilmCraft and are not rendered as standalone overlays).
        let result = materialize_drag_artifact(
            &base,
            "glow_standard",
            "Universal",
            &[1.0, 0.5, 0.3],
            (320, 180),
            30.0,
            None,
        );

        assert!(result.is_ok(), "Should create artifact: {:?}", result.err());
        let artifact = result.unwrap();
        // Universal drag-out must ship ProRes 4444, not VP9 WebM: hosts that
        // do not force libvpx decode VP9 alpha as an opaque black box.
        assert_eq!(artifact.filename, "glow_standard_30fps_ALPHA.mov");
        assert!(artifact.path.exists(), "Artifact path should exist");
        assert_eq!(artifact.tier, "alpha_mov", "Tier should be alpha_mov");
        let pix = ffprobe_pix_fmt(&artifact.path).unwrap_or_default();
        assert!(
            pix.starts_with("yuva444p"),
            "drag artifact must decode with alpha, got {}",
            pix
        );
        assert!(verify_file_ready(&artifact.path).is_ok());

        // Unmapped pixel-modifying filter must return an error, never a blank overlay
        // or a live timeline mutation during unit tests.
        let blur_res = materialize_drag_artifact(
            &base,
            "blur_box",
            "Universal",
            &[1.0, 0.5, 0.3],
            (320, 180),
            30.0,
            None,
        );
        assert!(
            blur_res.is_err(),
            "blur_box must be rejected instead of generating an empty overlay, got {:?}",
            blur_res.as_ref().ok()
        );
    }

    #[test]
    fn test_start_drag_out() {
        let base = std::env::temp_dir().join("insane_fx_drag_test_start");
        let _ = std::fs::remove_dir_all(&base);
        if !crate::overlay_gen::FFmpegModule::probe().available {
            let res = start_drag_out(
                &base,
                "color_contrast",
                "Premiere",
                &[0.7, 0.3, 1.0],
                (1280, 720),
                24.0,
                None,
            );
            assert!(res.is_ok());
            return;
        }
        let result = start_drag_out(
            &base,
            "glitch_digital",
            "Premiere",
            &[0.7, 0.3, 1.0],
            (320, 180),
            24.0,
            Some("assets/drag-icons/glitch.png"),
        );

        assert!(result.is_ok(), "Should start drag out: {:?}", result.err());
        let artifact = result.unwrap();
        assert_eq!(artifact.filename, "glitch_digital_24fps_SCREEN.mp4");
        assert!(verify_file_ready(&artifact.path).is_ok());
    }

    #[test]
    fn test_is_filmcraft_process_match() {
        assert!(is_filmcraft_process_name(
            "D:\\Artcraft\\FilmCraft\\filmcraft.exe",
            "edit 5 - FilmCraft"
        ));
        assert!(is_filmcraft_process_name(
            "C:\\Program Files\\FilmCraft\\FilmCraft.exe",
            "Timeline"
        ));
        assert!(!is_filmcraft_process_name(
            "D:\\INSANE-APPS\\DESKTOP-READY\\INSANE-EFFECTS.exe",
            "INSANE-EFFECTS — FilmCraft Live"
        ));
        assert!(!is_filmcraft_process_name(
            "C:\\Windows\\System32\\notepad.exe",
            "filmcraft notes.txt"
        ));
    }
}

pub fn is_filmcraft_process_name(exe_path: &str, _window_title: &str) -> bool {
    let file_name = Path::new(exe_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    file_name == "filmcraft.exe"
}

pub fn is_concat_process_name(exe_path: &str, window_title: &str) -> bool {
    let file_name = Path::new(exe_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if file_name == "insane-effects.exe" || file_name == "insane-fx.exe" {
        return false;
    }
    file_name == "concat.exe"
        || file_name == "concat-studio.exe"
        || (window_title.to_ascii_lowercase().contains("concat") && !file_name.is_empty())
}

#[cfg(target_os = "windows")]
fn probe_cursor_window() -> Option<(i32, i32, String, String)> {
    use windows_sys::Win32::Foundation::{CloseHandle, POINT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetCursorPos, GetWindowTextW, GetWindowThreadProcessId, WindowFromPoint,
        GA_ROOT,
    };

    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut pt) == 0 {
            return None;
        }
        let hwnd = WindowFromPoint(pt);
        if hwnd.is_null() {
            return Some((pt.x, pt.y, String::new(), String::new()));
        }
        let root = {
            let anc = GetAncestor(hwnd, GA_ROOT);
            if anc.is_null() { hwnd } else { anc }
        };
        let mut title_buf = [0u16; 256];
        let title_len = GetWindowTextW(root, title_buf.as_mut_ptr(), title_buf.len() as i32);
        let window_title = if title_len > 0 {
            String::from_utf16_lossy(&title_buf[..title_len as usize])
        } else {
            String::new()
        };
        let mut pid: u32 = 0;
        let _ = GetWindowThreadProcessId(root, &mut pid);
        let mut exe_path = String::new();
        if pid != 0 {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if !handle.is_null() {
                let mut path_buf = [0u16; 512];
                let mut len = path_buf.len() as u32;
                if QueryFullProcessImageNameW(handle, 0, path_buf.as_mut_ptr(), &mut len) != 0 && len > 0 {
                    exe_path = String::from_utf16_lossy(&path_buf[..len as usize]);
                }
                let _ = CloseHandle(handle);
            }
        }
        Some((pt.x, pt.y, window_title, exe_path))
    }
}

#[cfg(target_os = "windows")]
pub fn check_cursor_over_filmcraft() -> serde_json::Value {
    let Some((x, y, window_title, exe_path)) = probe_cursor_window() else {
        return serde_json::json!({ "overFilmCraft": false, "x": 0, "y": 0, "windowTitle": "", "processName": "" });
    };
    let proc_name = Path::new(&exe_path).file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
    serde_json::json!({
        "overFilmCraft": is_filmcraft_process_name(&exe_path, &window_title),
        "x": x,
        "y": y,
        "windowTitle": window_title,
        "processName": proc_name
    })
}

#[cfg(target_os = "windows")]
pub fn check_cursor_over_concat() -> serde_json::Value {
    let Some((x, y, window_title, exe_path)) = probe_cursor_window() else {
        return serde_json::json!({ "overConcat": false, "x": 0, "y": 0, "windowTitle": "", "processName": "" });
    };
    let proc_name = Path::new(&exe_path).file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
    serde_json::json!({
        "overConcat": is_concat_process_name(&exe_path, &window_title),
        "x": x,
        "y": y,
        "windowTitle": window_title,
        "processName": proc_name
    })
}

#[cfg(not(target_os = "windows"))]
pub fn check_cursor_over_filmcraft() -> serde_json::Value {
    serde_json::json!({
        "overFilmCraft": false,
        "x": 0,
        "y": 0,
        "windowTitle": "",
        "processName": ""
    })
}

#[cfg(not(target_os = "windows"))]
pub fn check_cursor_over_concat() -> serde_json::Value {
    serde_json::json!({
        "overConcat": false,
        "x": 0,
        "y": 0,
        "windowTitle": "",
        "processName": ""
    })
}

/// Enumerate running Windows processes via CreateToolhelp32Snapshot to distinguish
/// "editor closed" from "editor open with automation/bridge disabled".
#[cfg(target_os = "windows")]
pub fn find_running_process_pid(target_names: &[&str]) -> Option<u32> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    let targets: Vec<String> = target_names.iter().map(|s| s.to_ascii_lowercase()).collect();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return None;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = None;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let exe = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                if targets.iter().any(|t| exe == *t) {
                    found = Some(entry.th32ProcessID);
                    break;
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        found
    }
}

#[cfg(not(target_os = "windows"))]
pub fn find_running_process_pid(_target_names: &[&str]) -> Option<u32> {
    None
}

pub fn classify_window_target(exe_path: &str, window_title: &str) -> &'static str {
    let file_name = Path::new(exe_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if file_name == "insane-effects.exe" || file_name == "insane-fx.exe" {
        return "over_self";
    }
    if is_concat_process_name(exe_path, window_title) {
        return "over_concat";
    }
    if is_filmcraft_process_name(exe_path, window_title) {
        return "over_filmcraft";
    }
    "outside"
}

fn sfx_kind_for_effect(effect_id: &str) -> &'static str {
    let id = effect_id.to_ascii_lowercase();
    if id.contains("glitch") || id.contains("rgb") || id.contains("crt") || id.contains("vhs") {
        "glitch"
    } else if id.contains("hit") || id.contains("impact") || id.contains("slam") || id.contains("shake") || id.contains("quake") {
        "impact"
    } else if id.contains("zoom_in") || id.contains("riser") || id.contains("build") {
        "riser"
    } else {
        "whoosh"
    }
}

static NATIVE_DRAG_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Path 2 Win32 cross-window drag tracker (`GetAsyncKeyState(VK_LBUTTON)` +
/// `GetCursorPos` + `WindowFromPoint` + `GetWindowThreadProcessId` every 16ms,
/// max 15s timeout). Emits live `"native-drag-hover"` updates and executes native
/// Concat / FilmCraft RPC apply on release over an editor window.
pub fn start_cross_window_drag_tracker(
    app: tauri::AppHandle,
    sfx_dir: PathBuf,
    effect_id: String,
    sliders: HashMap<String, f64>,
    duration_sec: Option<f64>,
    include_sfx: bool,
) {
    use std::sync::atomic::Ordering;
    use tauri::Emitter;

    let my_seq = NATIVE_DRAG_SEQ.fetch_add(1, Ordering::SeqCst) + 1;

    std::thread::spawn(move || {
        #[cfg(target_os = "windows")]
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};

        let concat_live = crate::concat_bridge::is_concat_live();
        let fc_live = filmcraft_bridge::is_filmcraft_live();
        let mut last_status = String::new();
        let mut saw_button_down = false;

        for tick in 0..937u32 {
            if NATIVE_DRAG_SEQ.load(Ordering::SeqCst) != my_seq {
                return;
            }

            #[cfg(target_os = "windows")]
            let (lbutton_down, x, y, status_str) = {
                let down = unsafe { (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0 };
                let (cx, cy, title, exe) = probe_cursor_window().unwrap_or((0, 0, String::new(), String::new()));
                let st = classify_window_target(&exe, &title).to_string();
                (down, cx, cy, st)
            };

            #[cfg(not(target_os = "windows"))]
            let (lbutton_down, x, y, status_str) = (false, 0i32, 0i32, "outside".to_string());

            if lbutton_down {
                saw_button_down = true;
            }

            let (target_label, bridge_live, reason) = match status_str.as_str() {
                "over_concat" => (
                    "Concat",
                    concat_live,
                    if concat_live {
                        "Release to apply in Concat"
                    } else {
                        "Enable Automation in Concat Settings to drop directly"
                    },
                ),
                "over_filmcraft" => (
                    "FilmCraft",
                    fc_live,
                    if fc_live {
                        "Release to apply in FilmCraft"
                    } else {
                        "Start FilmCraft with --control 9886 to drop directly"
                    },
                ),
                "over_self" => ("Panel", true, "Drag onto Concat or FilmCraft window"),
                _ => ("Desktop", false, "Move over Concat or FilmCraft window…"),
            };

            if status_str != last_status || tick % 3 == 0 {
                last_status = status_str.clone();
                let _ = app.emit(
                    "native-drag-hover",
                    serde_json::json!({
                        "status": status_str,
                        "x": x,
                        "y": y,
                        "targetLabel": target_label,
                        "bridgeLive": bridge_live,
                        "reason": reason,
                        "effectId": effect_id,
                    }),
                );
            }

            // Wait up to 32ms at start in case synthetic pointer press released rapidly;
            // if already up over an editor window, drop immediately!
            let released = !lbutton_down && (saw_button_down || tick >= 2 || status_str == "over_concat" || status_str == "over_filmcraft");
            if released {
                if status_str == "over_concat" {
                    let is_live = concat_live || crate::concat_bridge::is_concat_live();
                    if is_live {
                        match crate::concat_bridge::concat_apply_effect(
                            effect_id.clone(),
                            Some(sliders.clone()),
                            duration_sec,
                            None,
                            None,
                        ) {
                            Ok(res) => {
                                let mut sfx_note = String::new();
                                if include_sfx {
                                    if let Ok(wav) = crate::generate_transition_sfx_at(&sfx_dir, sfx_kind_for_effect(&effect_id)) {
                                        if let Ok(imp) = crate::concat_bridge::concat_import_media(wav.to_string_lossy().into_owned(), res.project_path.clone()) {
                                            if imp.imported {
                                                sfx_note = " + SFX".to_string();
                                            }
                                        }
                                    }
                                }
                                let _ = app.emit(
                                    "native-drag-result",
                                    serde_json::json!({
                                        "ok": true,
                                        "offline": false,
                                        "cancelled": false,
                                        "target": "Concat",
                                        "effectId": effect_id,
                                        "message": format!("{} ({}){}", res.message, res.concat_id, sfx_note),
                                    }),
                                );
                            }
                            Err(err) => {
                                let _ = app.emit(
                                    "native-drag-result",
                                    serde_json::json!({
                                        "ok": false,
                                        "offline": false,
                                        "cancelled": false,
                                        "target": "Concat",
                                        "effectId": effect_id,
                                        "message": err,
                                    }),
                                );
                            }
                        }
                    } else {
                        let _ = app.emit(
                            "native-drag-result",
                            serde_json::json!({
                                "ok": false,
                                "offline": true,
                                "cancelled": false,
                                "target": "Concat",
                                "effectId": effect_id,
                                "message": "Enable Automation in Concat Settings (Settings > Automation > Scripts and apps) to drop transitions directly",
                            }),
                        );
                    }
                } else if status_str == "over_filmcraft" {
                    let is_live = fc_live || filmcraft_bridge::is_filmcraft_live();
                    if is_live {
                        let mut bridge = filmcraft_bridge::default_bridge();
                        let dur = duration_sec.unwrap_or(0.45);
                        let apply_res = bridge
                            .apply_filmcraft_recipe(&effect_id, None, dur, "bezier", 1.0, false, "playhead", &sliders)
                            .or_else(|_| {
                                if filmcraft_bridge::map_to_filmcraft_transition(&effect_id).is_some() {
                                    bridge.apply_filmcraft_transition(&effect_id, None, dur, "in")
                                } else {
                                    bridge.effects_apply_with_sliders(&effect_id, None, &sliders)
                                }
                            });
                        match apply_res {
                            Ok(_) => {
                                let mut sfx_note = String::new();
                                if include_sfx {
                                    if let Ok(wav) = crate::generate_transition_sfx_at(&sfx_dir, sfx_kind_for_effect(&effect_id)) {
                                        if bridge.file_import(vec![wav.to_string_lossy().into_owned()]).is_ok() {
                                            sfx_note = " + SFX".to_string();
                                        }
                                    }
                                }
                                let _ = app.emit(
                                    "native-drag-result",
                                    serde_json::json!({
                                        "ok": true,
                                        "offline": false,
                                        "cancelled": false,
                                        "target": "FilmCraft",
                                        "effectId": effect_id,
                                        "message": format!("✓ Dropped {} onto FilmCraft{}", effect_id, sfx_note),
                                    }),
                                );
                            }
                            Err(err) => {
                                let _ = app.emit(
                                    "native-drag-result",
                                    serde_json::json!({
                                        "ok": false,
                                        "offline": false,
                                        "cancelled": false,
                                        "target": "FilmCraft",
                                        "effectId": effect_id,
                                        "message": err,
                                    }),
                                );
                            }
                        }
                    } else {
                        let _ = app.emit(
                            "native-drag-result",
                            serde_json::json!({
                                "ok": false,
                                "offline": true,
                                "cancelled": false,
                                "target": "FilmCraft",
                                "effectId": effect_id,
                                "message": "Start FilmCraft with --control 9886 to drop transitions directly",
                            }),
                        );
                    }
                } else {
                    let _ = app.emit(
                        "native-drag-result",
                        serde_json::json!({
                            "ok": false,
                            "offline": false,
                            "cancelled": true,
                            "target": status_str,
                            "effectId": effect_id,
                            "message": "",
                        }),
                    );
                }
                return;
            }

            std::thread::sleep(std::time::Duration::from_millis(16));
        }

        let _ = app.emit(
            "native-drag-result",
            serde_json::json!({
                "ok": false,
                "offline": false,
                "cancelled": true,
                "target": "timeout",
                "effectId": effect_id,
                "message": "Drag timed out",
            }),
        );
    });
}

#[cfg(test)]
mod fc_concat_tests {
    use super::*;

    #[test]
    fn test_is_concat_process_match() {
        assert!(is_concat_process_name("C:\\Program Files\\Concat\\concat.exe", "Concat"));
        assert!(!is_concat_process_name("D:\\INSANE-APPS\\DESKTOP-READY\\INSANE-EFFECTS.exe", "INSANE-EFFECTS"));
    }

    #[test]
    fn cross_window_drag_classifier_and_process_probe_work() {
        assert_eq!(classify_window_target("C:\\Concat\\concat.exe", "Concat"), "over_concat");
        assert_eq!(classify_window_target("D:\\ArtCraft\\filmcraft.exe", "FilmCraft"), "over_filmcraft");
        assert_eq!(classify_window_target("D:\\INSANE-APPS\\INSANE-EFFECTS.exe", "INSANE-EFFECTS"), "over_self");
        assert_eq!(classify_window_target("C:\\Windows\\explorer.exe", "Desktop"), "outside");
        assert!(find_running_process_pid(&["definitely_missing_process_99999.exe"]).is_none());
    }

    #[test]
    fn drag_materialize_produces_valid_files_for_filmcraft_and_concat() {
        let base = std::env::temp_dir().join(format!("insane-fx-drag-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);

        // Color LUT materialization works cleanly for both FilmCraft & Concat without external binaries
        for target in ["FilmCraft", "Concat"] {
            let art = materialize_drag_artifact(
                &base,
                "color_contrast",
                target,
                &[0.65],
                (1920, 1080),
                30.0,
                None,
            )
            .unwrap_or_else(|e| panic!("{} drag materialize failed: {}", target, e));
            assert!(art.path.is_file(), "{} drag path missing", target);
            assert!(std::fs::metadata(&art.path).unwrap().len() > 1000, "{} drag file too small", target);
            assert!(art.filename.ends_with(".cube"), "{} expected .cube, got {}", target, art.filename);
        }

        let _ = std::fs::remove_dir_all(&base);
    }
}
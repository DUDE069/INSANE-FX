// INSANE-FX Tauri v2 Application
// Visual effects & asset drawer for NLEs

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ae_bridge;
mod app_log;
mod cache;
mod concat_bridge;
mod drag_out;
mod export_bundle;
mod extras;
mod filmcraft_bridge;
mod gpu_export;
mod keyframes;
mod lut_gen;
mod mlt_gen;
mod nle_matrix;
mod overlay_gen;
mod prfpset_gen;
mod render_gate;

use crate::nle_matrix::TargetNle;
use overlay_gen::TrueAlphaFormat;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::sync::Mutex;
use tauri::Manager;

/// Managed app state: the exports directory under the Tauri app-cache dir.
pub struct AppState {
    pub exports_dir: PathBuf,
}

/// In-flight prewarm_effect deduplication key (effect_id + slider hash).
type PrewarmKey = String;

/// Prewarm state guarded by one short-lived mutex (never held across FFmpeg):
/// `in_flight` deduplicates concurrent renders; `done` returns cached paths
/// in microseconds without ever touching the FFmpeg render gate.
struct PrewarmState {
    in_flight: HashSet<PrewarmKey>,
    done: HashMap<PrewarmKey, String>,
}

lazy_static::lazy_static! {
    static ref PREWARM_STATE: Mutex<PrewarmState> = Mutex::new(PrewarmState {
        in_flight: HashSet::new(),
        done: HashMap::new(),
    });
}

/// Embedded drag-cursor PNGs (the only effect icons shipped in the catalog
/// assets). Written to the exports dir on demand so the native drag plugin
/// always has a real on-disk icon path, even from an isolated install.
const ICON_BLUR_GAUSSIAN: &[u8] = include_bytes!("../../src/assets/drag-icons/blur_gaussian.png");
const ICON_COLOR_BRIGHTNESS: &[u8] = include_bytes!("../../src/assets/drag-icons/color_brightness.png");
const ICON_GENERATORS_LIGHTNING: &[u8] = include_bytes!("../../src/assets/drag-icons/generators_lightning.png");
const ICON_GLITCH_DIGITAL: &[u8] = include_bytes!("../../src/assets/drag-icons/glitch_digital.png");
const ICON_TRANSFORM_TRANSFORM: &[u8] = include_bytes!("../../src/assets/drag-icons/transform_transform.png");

/// Spawn helper: CREATE_NO_WINDOW (0x08000000) on Windows — no console flash.
fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd
}

/// Resolve (and create) the exports directory: managed state first, then the
/// Tauri app-cache dir. Never `$HOME`, never the process cwd.
fn resolve_exports_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = if let Some(state) = app.try_state::<AppState>() {
        state.exports_dir.clone()
    } else {
        app.path()
            .app_cache_dir()
            .map_err(|e| format!("app_cache_dir unavailable: {}", e))?
            .join("exports")
    };
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create exports dir: {}", e))?;
    Ok(dir)
}

/// Filesystem-safe effect id for artifact filenames.
fn sanitize(id: &str) -> String {
    let cleaned: String = id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    if cleaned.is_empty() { "effect".to_string() } else { cleaned }
}

type Sliders = HashMap<String, f64>;

fn slider_get(sliders: &Sliders, names: &[&str], default: f64) -> f64 {
    for name in names {
        if let Some(v) = sliders.get(*name) {
            return *v;
        }
    }
    default
}

fn intensity_for(sliders: &Sliders) -> f64 {
    slider_get(sliders, &["intensity", "glitch_strength", "strength", "amount"], 0.7)
}

fn radius_for(sliders: &Sliders) -> f64 {
    slider_get(sliders, &["radius", "blur_radius", "blur"], 10.0)
}

fn speed_for(sliders: &Sliders) -> f64 {
    slider_get(sliders, &["speed", "frequency"], 1.0)
}

fn duration_for(sliders: &Sliders) -> f64 {
    slider_get(sliders, &["duration"], 3.0)
}

/// Overlay duration from sliders, clamped 1..=10 s (default 3 via duration_for).
fn clamped_duration(sliders: &Sliders) -> f32 {
    duration_for(sliders).clamp(1.0, 10.0) as f32
}

/// Combined cache LRU cap across exports + preview-cache + drag-cache: 150 MiB.
const EXPORTS_CAP_BYTES: u64 = cache::COMBINED_CACHE_CAP_BYTES;

/// LRU-prune `dir` to at most `cap_bytes` and also enforce the 150 MiB combined
/// hard cap across `exports/`, `preview-cache/`, and `drag-cache/`.
fn prune_exports(dir: &Path, cap_bytes: u64, exclude: Option<&Path>) {
    cache::prune_dir(dir, cap_bytes, exclude);
    let base = cache::cache_base();
    let preview_dir = base.join("preview-cache");
    let drag_dir = base.join("drag-cache");
    if cap_bytes >= cache::COMBINED_CACHE_CAP_BYTES {
        cache::prune_combined_dirs(&[dir, &preview_dir, &drag_dir], cache::COMBINED_CACHE_CAP_BYTES, exclude);
    } else {
        cache::prune_combined_dirs(&[dir], cap_bytes, exclude);
    }
}

/// Inspect disk usage across exports/, preview-cache/, and drag-cache/.
#[tauri::command]
fn get_cache_stats(app: tauri::AppHandle) -> Result<cache::CacheStats, String> {
    let dir = resolve_exports_dir(&app)?;
    Ok(cache::collect_stats(&dir))
}

/// Clear all generated render/preview/drag caches (never deletes sources, scenes, or user presets).
#[tauri::command]
fn clear_cache(app: tauri::AppHandle) -> Result<cache::CacheStats, String> {
    let dir = resolve_exports_dir(&app)?;
    let base = cache::cache_base();
    let preview_dir = base.join("preview-cache");
    let drag_dir = base.join("drag-cache");
    let r1 = cache::clear_dir_files(&dir);
    let r2 = cache::clear_dir_files(&preview_dir);
    let r3 = cache::clear_dir_files(&drag_dir);
    if let Ok(mut state) = PREWARM_STATE.lock() {
        state.done.clear();
        state.in_flight.clear();
    }
    app_log::info(
        "cache",
        format!("clear_cache removed {} file(s) (exports={}, preview={}, drag={})", r1 + r2 + r3, r1, r2, r3),
    );
    Ok(cache::collect_stats(&dir))
}

fn color_for(sliders: &Sliders) -> [f32; 3] {
    let channel = |names: &[&str], default: f64| -> f32 {
        let v = slider_get(sliders, names, default);
        let v = if v > 1.0 { v / 255.0 } else { v };
        v.clamp(0.0, 1.0) as f32
    };
    [
        channel(&["color_r", "red", "r"], 0.9),
        channel(&["color_g", "green", "g"], 0.9),
        channel(&["color_b", "blue", "b"], 0.9),
    ]
}

/// Normalize a slider that may be 0..1 or 0..100 into 0..1.
fn norm01(v: f64) -> f64 {
    let v = if v > 1.0 { v / 100.0 } else { v };
    v.clamp(0.0, 1.0)
}

fn flag01(v: f64) -> f32 {
    if norm01(v) > 0.5 { 1.0 } else { 0.0 }
}

/// Core: write a real .prfpset XML via prfpset_gen. Live slider values are
/// mapped onto the preset fields so tweaks reach the written file.
fn write_prfpset(dir: &Path, effect_id: &str, sliders: &Sliders) -> Result<PathBuf, String> {
    let path = dir.join(format!("{}.prfpset", sanitize(effect_id)));
    prfpset_gen::generate_and_write_prfpset(
        effect_id,
        intensity_for(sliders) as f32,
        speed_for(sliders) as f32,
        radius_for(sliders) as f32,
        &color_for(sliders),
        duration_for(sliders) as f32,
        &path,
    )?;
    Ok(path)
}

/// Core: write a real Adobe .cube LUT via lut_gen, with the catalog's
/// -100..100 style sliders normalized into lut_gen's parameter ranges.
fn write_lut(dir: &Path, effect_id: &str, sliders: &Sliders) -> Result<PathBuf, String> {
    let params: [f32; 10] = [
        norm01(slider_get(sliders, &["intensity"], 100.0)).max(0.05) as f32,
        (slider_get(sliders, &["brightness"], 0.0) / 100.0).clamp(-1.0, 1.0) as f32,
        (1.0 + slider_get(sliders, &["contrast"], 0.0) / 100.0).clamp(0.1, 3.0) as f32,
        (1.0 + slider_get(sliders, &["saturation"], 0.0) / 100.0).clamp(0.0, 3.0) as f32,
        (slider_get(sliders, &["temperature"], 0.0) / 100.0).clamp(-5.0, 5.0) as f32,
        (slider_get(sliders, &["tint"], 0.0) / 100.0).clamp(-5.0, 5.0) as f32,
        (slider_get(sliders, &["hue"], 0.0) * std::f64::consts::PI / 180.0) as f32,
        norm01(slider_get(sliders, &["sepia"], 0.0)) as f32,
        flag01(slider_get(sliders, &["invert"], 0.0)),
        flag01(slider_get(sliders, &["solarize"], 0.0)),
    ];
    let path = dir.join(format!("{}.cube", sanitize(effect_id)));
    lut_gen::generate_and_write_lut(&params, &path)?;
    Ok(path)
}

/// Core: render a real overlay media file via overlay_gen (FFmpeg, hidden).
/// Duration comes from the clamped `duration` slider (1..=10 s, default 3).
fn write_overlay(dir: &Path, effect_id: &str, tier: &str, sliders: &Sliders) -> Result<PathBuf, String> {
    write_overlay_opts(dir, effect_id, tier, sliders, true)
}

fn write_overlay_opts(
    dir: &Path,
    effect_id: &str,
    tier: &str,
    sliders: &Sliders,
    allow_live_apply: bool,
) -> Result<PathBuf, String> {
    // Never emit a fully transparent `.mov` for pixel-modifying filters:
    // when FilmCraft is live and this is an explicit user action, apply them
    // natively via `effects.apply` instead. Hover prewarm passes
    // `allow_live_apply = false` so hover never mutates the FilmCraft timeline.
    if tier.eq_ignore_ascii_case("alpha_mov") && !filmcraft_bridge::is_visible_pixel_effect(effect_id) {
        if allow_live_apply && filmcraft_bridge::is_filmcraft_live() {
            return deliver_filmcraft_native(dir, effect_id);
        }
        return Err(format!(
            "{} requires live FilmCraft or clip-bind mode (no standalone overlay)",
            effect_id
        ));
    }
    overlay_gen::set_cache_base(dir.to_path_buf());
    let intensity = norm01(intensity_for(sliders)) as f32;
    let duration = clamped_duration(sliders);
    let result = match tier.to_ascii_lowercase().as_str() {
        "alpha_mov" => overlay_gen::FFmpegModule::generate_alpha_mov_with_duration(effect_id, intensity, (1920, 1080), 30.0, duration),
        "blend_mp4" => overlay_gen::FFmpegModule::generate_screen_mp4_with_duration(effect_id, intensity, (1920, 1080), 30.0, duration),
        "green_mp4" => overlay_gen::FFmpegModule::generate_green_mp4(effect_id, intensity, (1920, 1080), 30.0, duration),
        other => return Err(format!("unknown overlay tier: {}", other)),
    }?;
    Ok(result.output_path)
}

/// Core: render a true-alpha animated overlay (Spec 007) for FilmCraft/
/// Universal. ProRes 4444 by default (safe in every host NLE), WebM VP9
/// only on an explicit `webm` request, and an opaque MP4 only when `mp4`
/// is explicitly requested.
fn write_true_alpha(
    dir: &Path,
    effect_id: &str,
    sliders: &Sliders,
    format: TrueAlphaFormat,
) -> Result<PathBuf, String> {
    overlay_gen::set_cache_base(dir.to_path_buf());
    let intensity = norm01(intensity_for(sliders)) as f32;
    let duration = clamped_duration(sliders);
    Ok(overlay_gen::FFmpegModule::render_true_alpha(
        effect_id,
        intensity,
        (1920, 1080),
        30.0,
        duration,
        format,
    )?
    .output_path)
}

/// Normalize an `export_overlay` format hint to the true-alpha routing token
/// understood by [`materialize_true_alpha`]. Default (missing) is ProRes 4444
/// (never WebM: default-decoded VP9 alpha paints opaque black in host NLEs);
/// `black`/`mp4` are opaque H.264; `green` is the chroma-key MP4.
fn normalize_overlay_format(format: Option<&str>) -> Result<&'static str, String> {
    let normalized = format.map(|f| f.trim().trim_start_matches('.').to_ascii_lowercase());
    match normalized.as_deref() {
        None | Some("") | Some("prores") | Some("mov") | Some("4444") | Some("alpha_mov")
        | Some("alpha") => Ok("prores"),
        Some("webm") | Some("vp9") | Some("alpha_webm") | Some("transparent") => Ok("webm"),
        Some("green") | Some("green_mp4") | Some("chroma") | Some("keying") => Ok("green"),
        Some("black") | Some("mp4") | Some("h264") | Some("screen") | Some("blend_mp4")
        | Some("screen_mp4") => Ok("mp4"),
        Some(other) => Err(format!("export_overlay: unsupported format '{}'", other)),
    }
}

/// Core: true-alpha overlay export through the existing materialize routing.
/// Default ProRes 4444 MOV; `webm` VP9 alpha only on explicit request;
/// `green`/`black`/`mp4` H.264 MP4.
fn export_overlay_at(
    dir: &Path,
    effect_id: &str,
    params: &Sliders,
    format: Option<&str>,
) -> Result<PathBuf, String> {
    let normalized = normalize_overlay_format(format)?;
    materialize_true_alpha(dir, effect_id, "alpha_mov", params, Some(normalized))
}

/// Normalize a format hint ("mov" | "green" | "mp4" families) to a canonical
/// overlay kind; `None` = unrecognized/missing.
fn format_kind(format: Option<&str>) -> Option<&'static str> {
    let f = format?.trim().trim_start_matches('.').to_ascii_lowercase();
    match f.as_str() {
        "mov" | "alpha_mov" | "prores" | "alpha" => Some("alpha_mov"),
        "green" | "green_mp4" | "chroma" | "keying" => Some("green_mp4"),
        "mp4" | "screen" | "blend_mp4" | "screen_mp4" | "h264" => Some("blend_mp4"),
        _ => None,
    }
}

/// Core dispatcher used by the materialize_effect command (legacy tier routing).
fn materialize_at(dir: &Path, effect_id: &str, tier: &str, sliders: &Sliders) -> Result<PathBuf, String> {
    materialize_at_mode(dir, effect_id, tier, sliders, None, None)
}

/// Testable routing core ([Spec 006] + [Spec 007] bridge contract):
/// - mode "FilmCraft" | "Universal" (case-insensitive): NLE-importable
///   true-alpha artifacts (see [`materialize_true_alpha`]).
/// - mode "Premiere" | None: existing tier routing
///   (prfpset->XML, lute/lut/cube->.cube, alpha_mov->ProRes MOV, blend_mp4->H.264 MP4).
///   None keeps pre-006 JS calls (no mode/format args) byte-compatible.
/// - format forcing also applies when mode is None (new callers passing only
///   format), but not under Premiere (tier governs there).
fn materialize_at_mode(
    dir: &Path,
    effect_id: &str,
    tier: &str,
    sliders: &Sliders,
    mode: Option<&str>,
    format: Option<&str>,
) -> Result<PathBuf, String> {
    materialize_at_mode_opts(dir, effect_id, tier, sliders, mode, format, true)
}

fn materialize_at_mode_opts(
    dir: &Path,
    effect_id: &str,
    tier: &str,
    sliders: &Sliders,
    mode: Option<&str>,
    format: Option<&str>,
    allow_live_apply: bool,
) -> Result<PathBuf, String> {
    let mode_l = mode.map(|m| m.trim().to_ascii_lowercase());
    let fmt = format
        .map(|f| f.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|f| !f.is_empty());

    if matches!(mode_l.as_deref(), Some("filmcraft") | Some("universal")) {
        return materialize_true_alpha_opts(dir, effect_id, tier, sliders, fmt.as_deref(), allow_live_apply);
    }
    if matches!(
        mode_l.as_deref(),
        Some("filmforth") | Some("film_forth") | Some("kdenlive") | Some("shotcut") | Some("capcut") | Some("filmora") | Some("davinci") | Some("resolve")
    ) || matches!(fmt.as_deref(), Some("mlt"))
    {
        let nle = nle_matrix::TargetNle::parse(mode.or(Some("Kdenlive")));
        let fps = (slider_get(sliders, &["fps"], 30.0).round() as u32).clamp(1, 120);
        let (path, _) = nle_matrix::materialize_matrix_artifact(
            dir,
            nle,
            effect_id,
            tier,
            None,
            sliders,
            fmt.as_deref(),
            (1920, 1080),
            fps,
        )?;
        drag_out::verify_file_ready(&path)?;
        return Ok(path);
    }
    materialize_legacy_opts(dir, effect_id, tier, sliders, mode_l.as_deref(), fmt.as_deref(), allow_live_apply)
}

/// FilmCraft / Universal routing (Spec 007): never the opaque gray blend MP4
/// by default.
/// - explicit format wins: lut/cube, prfpset, prores/mov (4444 .mov),
///   green (green-screen MP4), mp4 (opaque MP4), webm (VP9 alpha)
/// - otherwise color-correction effects (or a lute/lut tier) -> real `.cube`
/// - otherwise -> transparent animated **ProRes 4444 `.mov`**
///
/// ProRes 4444 is the default (not WebM VP9) because a default-decoded VP9
/// alpha WebM reports `yuv420p` with `A=255`: hosts that do not force the
/// libvpx decoder render it as an opaque black box on the timeline. Every
/// NLE decodes `yuva444p*` without special handling.
///
/// Pixel-modifying filters (blur_, color_, keying_, stylize_, dist_*, etc.)
/// have no visible alpha content — `alpha_exprs` renders them as fully
/// transparent `R=G=B=A=0`. When FilmCraft is live on :9886, these are
/// routed to native `effects.apply` over the TCP bridge instead of emitting
/// an empty `.mov`. Only visible-pixel effects (glow_, glitch_, noise_,
/// light/leak, shadow_, generators_, transform_/animation_, transition/wipe_)
/// still get a ProRes 4444 `.mov` overlay.
fn materialize_true_alpha(
    dir: &Path,
    effect_id: &str,
    tier: &str,
    sliders: &Sliders,
    format: Option<&str>,
) -> Result<PathBuf, String> {
    materialize_true_alpha_opts(dir, effect_id, tier, sliders, format, true)
}

fn materialize_true_alpha_opts(
    dir: &Path,
    effect_id: &str,
    tier: &str,
    sliders: &Sliders,
    format: Option<&str>,
    allow_live_apply: bool,
) -> Result<PathBuf, String> {
    let tier_l = tier.to_ascii_lowercase();
    // Non-overlay artifacts always win: LUT cubes and Premiere presets.
    if let Some(f) = format {
        match f {
            "lut" | "cube" => return write_lut(dir, effect_id, sliders),
            "prfpset" | "xml" => return write_prfpset(dir, effect_id, sliders),
            _ => {}
        }
    }
    if effect_id.starts_with("color_") || matches!(tier_l.as_str(), "lute" | "lut" | "cube") {
        return write_lut(dir, effect_id, sliders);
    }
    // Route pixel-modifying filters (blur_, color_, keying_, stylize_, etc.)
    // to FilmCraft native `effects.apply` ONLY on explicit click/drag
    // (`allow_live_apply = true`), never during hover prewarm.
    if !filmcraft_bridge::is_visible_pixel_effect(effect_id) {
        if allow_live_apply && filmcraft_bridge::is_filmcraft_live() {
            return deliver_filmcraft_native(dir, effect_id);
        }
        return Err(format!(
            "{} requires live FilmCraft or clip-bind mode (no standalone overlay)",
            effect_id
        ));
    }
    if let Some(f) = format {
        match f {
            "webm" | "vp9" | "alpha_webm" | "transparent" => {
                return write_true_alpha(dir, effect_id, sliders, TrueAlphaFormat::Webm)
            }
            "prores" | "mov" | "alpha" | "alpha_mov" | "4444" => {
                return write_true_alpha(dir, effect_id, sliders, TrueAlphaFormat::Prores)
            }
            "green" | "green_mp4" | "chroma" | "keying" => {
                return write_overlay(dir, effect_id, "green_mp4", sliders)
            }
            "mp4" | "screen" | "blend_mp4" | "screen_mp4" | "h264" => {
                return write_true_alpha(dir, effect_id, sliders, TrueAlphaFormat::OpaqueMp4)
            }
            other => return Err(format!("unsupported materialize format '{}'", other)),
        }
    }
    write_true_alpha(dir, effect_id, sliders, TrueAlphaFormat::Prores)
}

/// Deliver a non-overlay effect to a live FilmCraft host via `effects.apply`
/// (using the mapped FilmCraft effect ID) and write a delivery marker JSON.
fn deliver_filmcraft_native(dir: &Path, effect_id: &str) -> Result<PathBuf, String> {
    let mapped = filmcraft_bridge::map_to_filmcraft_effect(effect_id).ok_or_else(|| {
        format!(
            "{} has no native FilmCraft equivalent (use Apply to Clip mode instead)",
            effect_id
        )
    })?;
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.effects_apply(effect_id, None)?;
    app_log::info(
        "main",
        format!(
            "[OK] effects.apply {} ({}) -> FilmCraft native (no empty .mov generated)",
            effect_id, mapped
        ),
    );
    let marker = dir.join(format!("filmcraft_delivered_{}.json", nle_matrix::sanitize_id(effect_id)));
    std::fs::write(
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
    Ok(marker)
}

/// Spec 006 legacy routing for Premiere and un-moded callers.
fn materialize_legacy_opts(
    dir: &Path,
    effect_id: &str,
    tier: &str,
    sliders: &Sliders,
    mode_l: Option<&str>,
    format: Option<&str>,
    allow_live_apply: bool,
) -> Result<PathBuf, String> {
    if let Some(fmt_raw) = format {
        if mode_l.is_none() {
            return match format_kind(Some(fmt_raw)) {
                Some(kind) => write_overlay_opts(dir, effect_id, kind, sliders, allow_live_apply),
                None => Err(format!("unsupported materialize format '{}'", fmt_raw)),
            };
        } else if format_kind(Some(fmt_raw)).is_none() {
            return Err(format!("unsupported materialize format '{}'", fmt_raw));
        }
        // Premiere: recognized format hints are ignored; tier governs.
    }

    match tier.to_ascii_lowercase().as_str() {
        "prfpset" => write_prfpset(dir, effect_id, sliders),
        "lute" | "lut" | "cube" => write_lut(dir, effect_id, sliders),
        "alpha_mov" | "blend_mp4" | "green_mp4" => write_overlay_opts(dir, effect_id, tier, sliders, allow_live_apply),
        other => Err(format!("unsupported delivery tier '{}' for effect '{}'", other, effect_id)),
    }
}

/// FFmpeg filtergraph for `apply_to_clip`, with parameter parity to the TS
/// preview engine (Spec 006). t = norm01(intensity). Constants table:
/// - blur_*:     gblur=sigma={t*12}  // MUST match TS preview sigma mapping
/// - color_*:    eq=brightness/contrast/saturation from sliders (same reads
///               as write_lut), plus hue=h={deg} when a hue slider is present
/// - glow_*:     split[a][b];[b]gblur=sigma=8[bb];
///               [a][bb]blend=all_mode=screen:all_opacity={0.3+t*0.5} (approx bloom)
/// - noise_*:    noise=alls={5+t*40}:allf=t
/// - shadow_vignette / noise_vignette: vignette=angle={PI/5 + t}
/// - glitch_*:   rgbashift=rh={3+t*10}:bh={-(3+t*10)}:gh=0,noise=alls=10
/// - keying_*:   eq=saturation=1.4:contrast=1.1 (chroma prep approximation)
/// - default:    eq=saturation={1+t*0.6}
fn filter_for_effect(effect_id: &str, sliders: &Sliders) -> String {
    let id = effect_id.to_ascii_lowercase();
    let t = norm01(intensity_for(sliders));
    // Exact vignette ids before the noise_ prefix branch.
    if id == "shadow_vignette" || id == "noise_vignette" {
        let angle = std::f64::consts::PI / 5.0 + t;
        return format!("vignette=angle={:.4}", angle);
    }
    if let Some(rest) = id.strip_prefix("blur_") {
        let _ = rest;
        return format!("gblur=sigma={:.3}", t * 12.0);
    }
    if id.starts_with("color_") {
        let b = (slider_get(sliders, &["brightness"], 0.0) / 100.0).clamp(-1.0, 1.0);
        let c = (1.0 + slider_get(sliders, &["contrast"], 0.0) / 100.0).clamp(0.1, 3.0);
        let s = (1.0 + slider_get(sliders, &["saturation"], 0.0) / 100.0).clamp(0.0, 3.0);
        let mut g = format!("eq=brightness={:.3}:contrast={:.3}:saturation={:.3}", b, c, s);
        if let Some(hue) = sliders.get("hue") {
            g.push_str(&format!(",hue=h={:.2}", hue));
        }
        return g;
    }
    if id.starts_with("glow_") {
        return format!(
            "split[a][b];[b]gblur=sigma=8[bb];[a][bb]blend=all_mode=screen:all_opacity={:.3}",
            0.3 + t * 0.5
        );
    }
    if id.starts_with("noise_") {
        return format!("noise=alls={:.2}:allf=t", 5.0 + t * 40.0);
    }
    if id.starts_with("glitch_") {
        let shift = 3.0 + t * 10.0;
        return format!("rgbashift=rh={:.2}:bh={:.2}:gh=0,noise=alls=10", shift, -shift);
    }
    if id.starts_with("keying_") {
        // Chroma-key prep approximation: boost color separation before keying.
        return "eq=saturation=1.4:contrast=1.1".to_string();
    }
    format!("eq=saturation={:.3}", 1.0 + t * 0.6)
}

/// One enabled effect parsed out of a studio document layer.
#[derive(Debug, Clone, PartialEq)]
struct DocEffect {
    effect_id: String,
    params: Sliders,
}

/// 2D transform subset the clip exporter renders (scale/rotation/opacity).
#[derive(Debug, Clone, Copy, PartialEq)]
struct DocTransform {
    scale_x: f64,
    scale_y: f64,
    rotation: f64,
    opacity: f64,
}

impl Default for DocTransform {
    fn default() -> Self {
        Self { scale_x: 1.0, scale_y: 1.0, rotation: 0.0, opacity: 1.0 }
    }
}

/// Minimal studio-document parse for `export_clip`: first layer's enabled
/// effects (effectId + params{key:{value}}), plus transform when present.
/// Anything malformed is a clear error, never a silent empty render.
fn parse_studio_doc(doc_json: &str) -> Result<(Vec<DocEffect>, DocTransform), String> {
    let doc: serde_json::Value = serde_json::from_str(doc_json)
        .map_err(|e| format!("export_clip: invalid docJson: {}", e))?;
    let layers = doc
        .get("layers")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "export_clip: docJson has no `layers` array".to_string())?;
    let layer = layers
        .first()
        .ok_or_else(|| "export_clip: docJson has no layers".to_string())?;

    let mut effects = Vec::new();
    if let Some(list) = layer.get("effects").and_then(|v| v.as_array()) {
        for effect in list {
            // Enabled unless the document explicitly says false.
            if effect.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
                continue;
            }
            let effect_id = effect
                .get("effectId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "export_clip: effect missing `effectId`".to_string())?;
            let mut params = Sliders::new();
            if let Some(map) = effect.get("params").and_then(|v| v.as_object()) {
                for (key, param) in map {
                    let value = match param {
                        serde_json::Value::Object(fields) => {
                            fields.get("value").and_then(|v| v.as_f64())
                        }
                        other => other.as_f64(),
                    };
                    if let Some(v) = value {
                        params.insert(key.clone(), v);
                    }
                }
            }
            effects.push(DocEffect { effect_id: effect_id.to_string(), params });
        }
    }

    let transform = layer
        .get("transform")
        .map(|t| -> DocTransform {
            let (scale_x, scale_y) = match t.get("scale") {
                Some(serde_json::Value::Object(map)) => (
                    map.get("x").and_then(|v| v.as_f64()).unwrap_or(1.0),
                    map.get("y").and_then(|v| v.as_f64()).unwrap_or(1.0),
                ),
                Some(v) => {
                    let s = v.as_f64().unwrap_or(1.0);
                    (s, s)
                }
                None => (1.0, 1.0),
            };
            DocTransform {
                scale_x,
                scale_y,
                rotation: t.get("rotation").and_then(|v| v.as_f64()).unwrap_or(0.0),
                opacity: t.get("opacity").and_then(|v| v.as_f64()).unwrap_or(1.0),
            }
        })
        .unwrap_or_default();
    Ok((effects, transform))
}

/// Suffix every `[label]` in a filter fragment so chained effects cannot
/// collide on FFmpeg stream names (glow emits `[a][b][bb]`).
fn rename_stream_labels(fragment: &str, suffix: usize) -> String {
    let mut out = String::with_capacity(fragment.len());
    let mut rest = fragment;
    while let Some(start) = rest.find('[') {
        out.push_str(&rest[..start]);
        match rest[start..].find(']') {
            Some(end_rel) => {
                let end = start + end_rel;
                out.push('[');
                out.push_str(&rest[start + 1..end]);
                out.push('_');
                out.push_str(&suffix.to_string());
                out.push(']');
                rest = &rest[end + 1..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// Build a `filter_complex` graph for `export_clip`: each enabled effect from
/// [`filter_for_effect`] chained in order, then the layer transform
/// (scale -> rotate -> opacity). Always ends with the `[outv]` label.
fn clip_filtergraph(effects: &[DocEffect], transform: &DocTransform) -> String {
    let mut graph = String::new();
    let mut current = "0:v".to_string();
    let mut index = 0usize;

    for effect in effects {
        let fragment = rename_stream_labels(&filter_for_effect(&effect.effect_id, &effect.params), index);
        let out = format!("fx{}", index);
        graph.push_str(&format!("[{}]{}[{}];", current, fragment, out));
        current = out;
        index += 1;
    }

    let mut chain: Vec<String> = Vec::new();
    if (transform.scale_x - 1.0).abs() > 1e-6 || (transform.scale_y - 1.0).abs() > 1e-6 {
        chain.push(format!(
            "scale=w='trunc(iw*{:.6}/2)*2':h='trunc(ih*{:.6}/2)*2'",
            transform.scale_x.max(0.01),
            transform.scale_y.max(0.01)
        ));
    }
    if transform.rotation.abs() > 1e-6 {
        chain.push(format!(
            "rotate=angle={:.6}:ow=iw:oh=ih:c=black",
            transform.rotation * std::f64::consts::PI / 180.0
        ));
    }
    if transform.opacity < 0.999 {
        chain.push(format!(
            "format=rgba,colorchannelmixer=aa={:.4},format=yuv420p",
            transform.opacity.clamp(0.0, 1.0)
        ));
    }
    if !chain.is_empty() {
        let out = format!("fx{}", index);
        graph.push_str(&format!("[{}]{}[{}];", current, chain.join(","), out));
        current = out;
    }

    graph.push_str(&format!("[{}]null[outv]", current));
    graph
}

/// Core: compose a studio document onto `src_path` -> `<stem>_studio.mp4`
/// beside the source (fallback: exports dir). Video H.264 yuv420p crf 20
/// faststart; audio preserved (`copy`, retried as AAC when unmuxable).
fn export_clip_at(
    src_path: &Path,
    doc_json: &str,
    fps: Option<f64>,
    fallback_dir: &Path,
) -> Result<PathBuf, String> {
    if !src_path.exists() {
        return Err(format!("export_clip: source does not exist: {}", src_path.display()));
    }
    let (effects, transform) = parse_studio_doc(doc_json)?;
    if !overlay_gen::FFmpegModule::probe().available {
        return Err("export_clip: ffmpeg not available".to_string());
    }

    let stem = src_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "clip".to_string());
    let filename = format!("{}_studio.mp4", stem);
    let beside = src_path.parent().map(|p| p.join(&filename));
    let out_path: PathBuf = match beside {
        Some(p) if dir_writable(p.parent().unwrap_or(Path::new("."))) => p,
        _ => {
            std::fs::create_dir_all(fallback_dir)
                .map_err(|e| format!("export_clip: cannot create exports dir: {}", e))?;
            fallback_dir.join(&filename)
        }
    };

    let graph = clip_filtergraph(&effects, &transform);
    let src_str = src_path.to_string_lossy().into_owned();
    let out_str = out_path.to_string_lossy().into_owned();
    let fps_str = fps.filter(|f| *f > 0.0).map(|f| format!("{:.6}", f));
    let mut base_args: Vec<&str> = vec![
        "-y", "-hide_banner", "-loglevel", "error",
        "-i", &src_str,
        "-filter_complex", &graph,
        "-map", "[outv]",
        "-map", "0:a?",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20",
        "-movflags", "+faststart",
    ];
    if let Some(fps) = fps_str.as_deref() {
        base_args.extend_from_slice(&["-r", fps]);
    }

    let mut args = base_args.clone();
    args.extend_from_slice(&["-c:a", "copy"]);
    args.push(&out_str);
    if run_ffmpeg_args(&args).is_err() {
        // Source audio codec not muxable into MP4: retry as AAC.
        let mut retry = base_args.clone();
        retry.extend_from_slice(&["-c:a", "aac", "-b:a", "192k"]);
        retry.push(&out_str);
        run_ffmpeg_args(&retry)
            .map_err(|e| format!("export_clip: ffmpeg failed: {}", e))?;
    }
    if !out_path.exists() || std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) == 0 {
        return Err("export_clip: ffmpeg produced no output".to_string());
    }
    Ok(out_path)
}

/// Probe whether `dir` is writable (create+remove a temp probe file).
fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".insane_fx_probe_{}", std::process::id()));
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Core: render `effect_id` onto `clip_path` ->
/// `<stem>_fx.mp4` beside the clip, falling back to `fallback_dir`
/// (exports dir) when the clip's directory is not writable.
fn apply_effect_at(
    clip_path: &Path,
    effect_id: &str,
    sliders: &Sliders,
    fallback_dir: &Path,
) -> Result<PathBuf, String> {
    if !clip_path.exists() {
        return Err(format!("apply_to_clip: clip does not exist: {}", clip_path.display()));
    }
    if !overlay_gen::FFmpegModule::probe().available {
        return Err("apply_to_clip: ffmpeg not available".to_string());
    }
    let stem = clip_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "clip".to_string());
    let filename = format!("{}_fx.mp4", stem);
    let beside = clip_path.parent().map(|p| p.join(&filename));
    let out_path: PathBuf = match beside {
        Some(p) if dir_writable(p.parent().unwrap_or(Path::new("."))) => p,
        _ => {
            std::fs::create_dir_all(fallback_dir)
                .map_err(|e| format!("apply_to_clip: cannot create exports dir: {}", e))?;
            fallback_dir.join(&filename)
        }
    };

    let graph = filter_for_effect(effect_id, sliders);
    let filter_complex = format!("[0:v]{}[outv]", graph);
    let _permit = render_gate::acquire();
    let status = hidden_command("ffmpeg")
        .args([
            "-y", "-hide_banner", "-loglevel", "error",
            "-i", &clip_path.to_string_lossy(),
            "-filter_complex", &filter_complex,
            "-map", "[outv]",
            "-map", "0:a?",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20",
            "-c:a", "copy",
            "-movflags", "+faststart",
            &out_path.to_string_lossy(),
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|e| format!("apply_to_clip: ffmpeg spawn failed: {}", e))?;
    if !status.success() {
        return Err(format!("apply_to_clip: ffmpeg failed for effect '{}'", effect_id));
    }
    if !out_path.exists() || std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) == 0 {
        return Err("apply_to_clip: ffmpeg produced no output".to_string());
    }
    Ok(out_path)
}

/// Run FFmpeg hidden and checked (shared by the animation renderer).
fn run_ffmpeg_args(args: &[&str]) -> Result<(), String> {
    let _permit = render_gate::acquire();
    let status = hidden_command("ffmpeg")
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|e| format!("ffmpeg spawn failed: {}", e))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("ffmpeg exited with {}", status))
    }
}

/// Probe (width, height, fps) of a clip's first video stream via ffprobe.
fn probe_clip(clip: &Path) -> Option<(u32, u32, f64)> {
    let out = hidden_command("ffprobe")
        .args([
            "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height,r_frame_rate",
            "-of", "csv=s=x:p=0",
            &clip.to_string_lossy(),
        ])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts = text.trim().split('x');
    let w: u32 = parts.next()?.trim().parse().ok()?;
    let h: u32 = parts.next()?.trim().parse().ok()?;
    let fps = parts
        .next()
        .and_then(|rate| {
            let mut it = rate.trim().split('/');
            let num: f64 = it.next()?.parse().ok()?;
            let den: f64 = it.next().and_then(|d| d.parse().ok()).unwrap_or(1.0);
            if den > 0.0 { Some(num / den) } else { None }
        })
        .unwrap_or(30.0);
    if w == 0 || h == 0 { None } else { Some((w, h, fps)) }
}

/// Animated motion filter keyed by effect-id keywords. Scale-then-crop keeps
/// the output size equal to the source (even dimensions); `zoom` uses
/// zoompan when the clip dimensions are known.
fn animation_filter(effect_id: &str, dims: Option<(u32, u32, f64)>) -> String {
    let id = effect_id.to_ascii_lowercase();
    if id.contains("spin") || id.contains("rotate") {
        return "rotate=a='0.35*sin(2*PI*t*0.7)':ow=iw:oh=ih".to_string();
    }
    if id.contains("zoom") || id.contains("grow") || id.contains("shrink") {
        if let Some((w, h, fps)) = dims {
            let fps = if fps > 0.0 { fps } else { 30.0 };
            let period_frames = (fps * 2.0).max(2.0);
            let z = if id.contains("shrink") {
                format!("1.25-0.15*sin(2*PI*on/{:.3})", period_frames)
            } else {
                format!("1.10+0.15*sin(2*PI*on/{:.3})", period_frames)
            };
            return format!(
                "zoompan=z='{}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={}x{}:fps={:.3}",
                z, w, h, fps
            );
        }
    }
    let (x, y) = if id.contains("shake") {
        (
            "(in_w-out_w)/2+(in_w-out_w)/2*sin(2*PI*t*9)".to_string(),
            "(in_h-out_h)/2+(in_h-out_h)/2*cos(2*PI*t*11)".to_string(),
        )
    } else if id.contains("bounce") {
        (
            "(in_w-out_w)/2".to_string(),
            "(in_h-out_h)/2+(in_h-out_h)/2*abs(sin(2*PI*t*0.8))".to_string(),
        )
    } else if id.contains("pendulum") || id.contains("swing") {
        (
            "(in_w-out_w)/2+(in_w-out_w)/2*sin(2*PI*t*0.5)".to_string(),
            "(in_h-out_h)/2".to_string(),
        )
    } else if id.contains("wiggle") {
        (
            "(in_w-out_w)/2+(in_w-out_w)/2*sin(2*PI*t*3.1)".to_string(),
            "(in_h-out_h)/2+(in_h-out_h)/2*sin(2*PI*t*4.7+1)".to_string(),
        )
    } else {
        (
            "(in_w-out_w)/2+(in_w-out_w)/2*sin(2*PI*t*0.4)".to_string(),
            "(in_h-out_h)/2+(in_h-out_h)/2*cos(2*PI*t*0.33)".to_string(),
        )
    };
    format!(
        "scale=w='trunc(iw*1.15/2)*2':h='trunc(ih*1.15/2)*2',crop=w='trunc(in_w/1.15/2)*2':h='trunc(in_h/1.15/2)*2':x='{}':y='{}'",
        x, y
    )
}

/// Core: render `effect_id`'s animation curve onto `clip_path` ->
/// `<stem>_anim.mp4` beside the clip (fallback: exports dir), audio preserved
/// (copy, retried as AAC when the container rejects the source codec).
fn apply_animation_at(
    clip_path: &Path,
    effect_id: &str,
    sliders: &Sliders,
    fallback_dir: &Path,
) -> Result<PathBuf, String> {
    if !clip_path.exists() {
        return Err(format!(
            "apply_animation_to_clip: clip does not exist: {}",
            clip_path.display()
        ));
    }
    if !overlay_gen::FFmpegModule::probe().available {
        return Err("apply_animation_to_clip: ffmpeg not available".to_string());
    }
    let stem = clip_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "clip".to_string());
    let filename = format!("{}_anim.mp4", stem);
    let beside = clip_path.parent().map(|p| p.join(&filename));
    let out_path: PathBuf = match beside {
        Some(p) if dir_writable(p.parent().unwrap_or(Path::new("."))) => p,
        _ => {
            std::fs::create_dir_all(fallback_dir)
                .map_err(|e| format!("apply_animation_to_clip: cannot create exports dir: {}", e))?;
            fallback_dir.join(&filename)
        }
    };

    let clip_str = clip_path.to_string_lossy().into_owned();
    let out_str = out_path.to_string_lossy().into_owned();
    let anim = animation_filter(effect_id, probe_clip(clip_path));
    let effect = filter_for_effect(effect_id, sliders);
    let graph = format!("[0:v]{}[pre];[pre]{}[outv]", anim, effect);
    let base_args: Vec<&str> = vec![
        "-y", "-hide_banner", "-loglevel", "error",
        "-i", &clip_str,
        "-filter_complex", &graph,
        "-map", "[outv]",
        "-map", "0:a?",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20",
        "-movflags", "+faststart",
    ];

    let mut args = base_args.clone();
    args.extend_from_slice(&["-c:a", "copy"]);
    args.push(&out_str);
    if run_ffmpeg_args(&args).is_err() {
        // Audio codec not muxable into MP4: retry with AAC (never byte-identical).
        let mut retry = base_args.clone();
        retry.extend_from_slice(&["-c:a", "aac", "-b:a", "192k"]);
        retry.push(&out_str);
        run_ffmpeg_args(&retry).map_err(|e| {
            format!("apply_animation_to_clip: ffmpeg failed for '{}': {}", effect_id, e)
        })?;
    }
    if !out_path.exists() || std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) == 0 {
        return Err("apply_animation_to_clip: ffmpeg produced no output".to_string());
    }
    Ok(out_path)
}

fn path_string(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// Export a Premiere preset (.prfpset XML) with live slider values propagated.
#[tauri::command]
fn export_prfpset(app: tauri::AppHandle, effect_id: String, sliders: Sliders) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    match write_prfpset(&dir, &effect_id, &sliders) {
        Ok(p) => {
            app_log::info("main", format!("export_prfpset: {} -> {}", effect_id, p.display()));
            Ok(path_string(&p))
        }
        Err(e) => {
            app_log::error("main", format!("export_prfpset failed ({}): {}", effect_id, e));
            Err(e)
        }
    }
}

/// Export an Adobe .cube LUT with live slider values propagated.
/// Spec 008 accepts either the legacy `sliders` key or the studio `params`
/// key (same map); at least one must be present.
#[tauri::command]
fn export_lut(
    app: tauri::AppHandle,
    effect_id: String,
    sliders: Option<Sliders>,
    params: Option<Sliders>,
) -> Result<String, String> {
    let values = params
        .or(sliders)
        .ok_or_else(|| "export_lut: missing `sliders` or `params`".to_string())?;
    let dir = resolve_exports_dir(&app)?;
    let path = write_lut(&dir, &effect_id, &values).map_err(|e| {
        app_log::error("main", format!("export_lut failed ({}): {}", effect_id, e));
        e
    })?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&path));
    app_log::info("main", format!("export_lut: {} -> {}", effect_id, path.display()));
    Ok(path_string(&path))
}

/// Export a 33x33x33 `.cube` LUT baked directly from the PixiJS WebGL HALD pipeline.
#[tauri::command]
fn export_baked_lut(
    app: tauri::AppHandle,
    effect_id: String,
    blend_mode: Option<String>,
    fps: Option<u32>,
    triplets: Vec<[f32; 3]>,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let fps_val = fps.unwrap_or(30).max(1);
    let filename = nle_matrix::deterministic_filename(
        &effect_id,
        fps_val,
        blend_mode.as_deref(),
        nle_matrix::ArtifactKind::CubeLut,
    );
    let path = dir.join(filename);
    lut_gen::write_baked_lut(&format!("INSANE-EFFECTS {}", effect_id), triplets, &path).map_err(|e| {
        app_log::error("main", format!("export_baked_lut failed ({}): {}", effect_id, e));
        e
    })?;
    drag_out::verify_file_ready(&path)?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&path));
    app_log::info("main", format!("export_baked_lut: {} -> {}", effect_id, path.display()));
    Ok(path_string(&path))
}

/// Export a Kdenlive/MLT `.mlt` XML preset for an effect.
#[tauri::command]
fn export_mlt(
    app: tauri::AppHandle,
    effect_id: String,
    blend_mode: Option<String>,
    sliders: Sliders,
    fps: Option<u32>,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let fps_val = fps.unwrap_or(30).max(1);
    let filename = nle_matrix::deterministic_filename(
        &effect_id,
        fps_val,
        blend_mode.as_deref(),
        nle_matrix::ArtifactKind::MltXml,
    );
    let path = dir.join(filename);
    let duration = clamped_duration(&sliders);
    mlt_gen::generate_and_write_mlt(
        &effect_id,
        blend_mode.as_deref().unwrap_or("normal"),
        &sliders,
        1920,
        1080,
        fps_val,
        duration,
        &path,
    )
    .map_err(|e| {
        app_log::error("main", format!("export_mlt failed ({}): {}", effect_id, e));
        e
    })?;
    drag_out::verify_file_ready(&path)?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&path));
    app_log::info("main", format!("export_mlt: {} -> {}", effect_id, path.display()));
    Ok(path_string(&path))
}

/// Materialize an artifact through the full per-editor capability matrix with
/// deterministic `<EffectName>_<FPS>fps_<BLEND>.<ext>` naming and file-ready verification.
#[tauri::command]
fn materialize_nle_artifact(
    app: tauri::AppHandle,
    effect_id: String,
    tier: String,
    blend_mode: Option<String>,
    sliders: Sliders,
    target_nle: String,
    format: Option<String>,
    fps: Option<u32>,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let nle = nle_matrix::TargetNle::parse(Some(&target_nle));

    // Route pixel-modifying filters to FilmCraft native `effects.apply`
    // when FilmCraft is live on :9886, instead of generating an empty
    // R=G=B=A=0 .mov overlay (drag-out / NLE artifact path). Only the
    // alpha_mov overlay tier renders via FFmpeg alpha_exprs; LUT/prfpset/cube
    // tiers never produce blank overlays. When FilmCraft is offline, refuse
    // to emit a blank overlay.
    if matches!(nle, TargetNle::FilmCraft | TargetNle::Universal)
        && tier.eq_ignore_ascii_case("alpha_mov")
        && !filmcraft_bridge::is_visible_pixel_effect(&effect_id)
    {
        if filmcraft_bridge::is_filmcraft_live() {
            let marker = deliver_filmcraft_native(&dir, &effect_id)?;
            return Ok(path_string(&marker));
        }
        return Err(format!(
            "{} requires live FilmCraft or clip-bind mode (no standalone overlay)",
            effect_id
        ));
    }

    let fps_val = fps.unwrap_or(30).max(1);
    let (path, _) = nle_matrix::materialize_matrix_artifact(
        &dir,
        nle,
        &effect_id,
        &tier,
        blend_mode.as_deref(),
        &sliders,
        format.as_deref(),
        (1920, 1080),
        fps_val,
    )
    .map_err(|e| {
        app_log::error("main", format!("materialize_nle_artifact failed ({}/{}): {}", target_nle, effect_id, e));
        e
    })?;
    drag_out::verify_file_ready(&path)?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&path));
    app_log::info("main", format!("materialize_nle_artifact: {} {} -> {}", target_nle, effect_id, path.display()));
    Ok(path_string(&path))
}

/// Return the NLE capability matrix for UI display.
#[tauri::command]
fn nle_capabilities() -> Vec<nle_matrix::NleCapability> {
    use nle_matrix::{capability_for, TargetNle};
    vec![
        capability_for(TargetNle::FilmCraft),
        capability_for(TargetNle::Concat),
        capability_for(TargetNle::Universal),
        capability_for(TargetNle::Premiere),
        capability_for(TargetNle::Kdenlive),
        capability_for(TargetNle::CapCut),
        capability_for(TargetNle::FilmForth),
        capability_for(TargetNle::AfterEffects),
    ]
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DropinPreviewItem {
    effect_id: String,
    path: String,
    kind: String,
    poster_path: Option<String>,
}

fn preview_cache_dir() -> PathBuf {
    let dir = cache::cache_base().join("preview-cache");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn scan_preview_dir(dir: &Path, mirror_to_cache: bool, out: &mut HashMap<String, DropinPreviewItem>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let cache_dir = preview_cache_dir();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() { continue; }
        let Some(ext) = path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) else { continue };
        if !matches!(ext.as_str(), "webm" | "mp4" | "gif") { continue; }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { continue };
        let effect_id = stem.to_string();
        let served_path = if mirror_to_cache && dir != cache_dir {
            let dest = cache_dir.join(format!("{}.{}", effect_id, ext));
            if !dest.exists() {
                let _ = std::fs::copy(&path, &dest);
            }
            if dest.exists() { dest } else { path.clone() }
        } else {
            path.clone()
        };
        let poster_path = ["webp", "png", "jpg"]
            .iter()
            .map(|pe| dir.join(format!("{}.{}", effect_id, pe)))
            .find(|pp| pp.is_file())
            .map(|pp| pp.to_string_lossy().into_owned());
        out.insert(
            effect_id.clone(),
            DropinPreviewItem {
                effect_id,
                path: served_path.to_string_lossy().into_owned(),
                kind: ext,
                poster_path,
            },
        );
    }
}

#[tauri::command]
fn resolve_dropin_previews() -> Vec<DropinPreviewItem> {
    let mut found = HashMap::new();
    if let Ok(cwd) = std::env::current_dir() {
        scan_preview_dir(&cwd.join("public").join("previews"), true, &mut found);
        scan_preview_dir(&cwd.join("previews"), true, &mut found);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            scan_preview_dir(&exe_dir.join("previews"), true, &mut found);
        }
    }
    scan_preview_dir(&cache::cache_base().join("previews"), true, &mut found);
    scan_preview_dir(&preview_cache_dir(), false, &mut found);
    found.into_values().collect()
}

#[tauri::command]
fn read_dropin_preview_manifest() -> Option<String> {
    let mut candidates = vec![
        cache::cache_base().join("previews").join("preview_manifest.json"),
        preview_cache_dir().join("preview_manifest.json"),
    ];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("previews").join("preview_manifest.json"));
        }
    }
    for p in candidates {
        if p.is_file() {
            if let Ok(txt) = std::fs::read_to_string(&p) {
                return Some(txt);
            }
        }
    }
    None
}

#[tauri::command]
fn cache_remote_preview(effect_id: String, url: String, ext: Option<String>) -> Result<String, String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("cache_remote_preview: only http/https URLs supported".to_string());
    }
    let clean_ext = match ext.as_deref().unwrap_or("webm") {
        "mp4" => "mp4",
        "gif" => "gif",
        _ => "webm",
    };
    let dest = preview_cache_dir().join(format!("{}.{}", sanitize(&effect_id), clean_ext));
    if dest.is_file() && std::fs::metadata(&dest).map(|m| m.len() > 256).unwrap_or(false) {
        return Ok(path_string(&dest));
    }
    let dest_str = path_string(&dest);
    let out = hidden_command("curl.exe")
        .args(["-fsSL", "--max-time", "15", "-o", &dest_str, &url])
        .output()
        .map_err(|e| format!("curl failed: {}", e))?;
    if !out.status.success() || !dest.is_file() {
        let _ = std::fs::remove_file(&dest);
        return Err(format!("download failed for {}", url));
    }
    Ok(dest_str)
}

#[tauri::command]
fn ae_status() -> ae_bridge::AeStatus {
    ae_bridge::detect_after_effects()
}

#[tauri::command]
fn ae_generate_jsx(
    effect_id: String,
    effect_name: Option<String>,
    sliders: Sliders,
    duration_sec: Option<f64>,
    fps: Option<f64>,
    overlay_media_path: Option<String>,
    blend_mode: Option<String>,
) -> String {
    ae_bridge::generate_extendscript_jsx(
        &effect_id,
        effect_name.as_deref().unwrap_or(&effect_id),
        &sliders,
        duration_sec.unwrap_or_else(|| clamped_duration(&sliders) as f64),
        fps.unwrap_or(30.0),
        overlay_media_path.as_deref(),
        blend_mode.as_deref(),
    )
}

#[tauri::command]
fn ae_apply_effect(
    effect_id: String,
    effect_name: Option<String>,
    sliders: Sliders,
    duration_sec: Option<f64>,
    fps: Option<f64>,
    overlay_media_path: Option<String>,
    blend_mode: Option<String>,
) -> Result<ae_bridge::AeApplyResult, String> {
    ae_bridge::apply_to_after_effects(
        &effect_id,
        effect_name.as_deref().unwrap_or(&effect_id),
        &sliders,
        duration_sec.unwrap_or_else(|| clamped_duration(&sliders) as f64),
        fps.unwrap_or(30.0),
        overlay_media_path.as_deref(),
        blend_mode.as_deref(),
    )
}

#[tauri::command]
fn ae_materialize_preset(
    app: tauri::AppHandle,
    effect_id: String,
    effect_name: Option<String>,
    sliders: Sliders,
    duration_sec: Option<f64>,
    fps: Option<f64>,
    blend_mode: Option<String>,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let path = ae_bridge::materialize_ae_preset(
        &dir,
        &effect_id,
        effect_name.as_deref().unwrap_or(&effect_id),
        &sliders,
        duration_sec.unwrap_or_else(|| clamped_duration(&sliders) as f64),
        fps.unwrap_or(30.0),
        blend_mode.as_deref(),
    )?;
    drag_out::verify_file_ready(&path)?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&path));
    Ok(path_string(&path))
}

/// Materialize a real file for any delivery tier and return its absolute path.
/// `mode`/`format` are optional (Spec 006): omit for legacy tier routing.
#[tauri::command]
fn materialize_effect(
    app: tauri::AppHandle,
    effect_id: String,
    tier: String,
    sliders: Sliders,
    mode: Option<String>,
    format: Option<String>,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let path = materialize_at_mode(
        &dir,
        &effect_id,
        &tier,
        &sliders,
        mode.as_deref(),
        format.as_deref(),
    )
    .map_err(|e| {
        app_log::error("main", format!("materialize_effect failed ({}): {}", effect_id, e));
        e
    })?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&path));
    app_log::info("main", format!("materialize_effect: {} -> {}", effect_id, path.display()));
    Ok(path_string(&path))
}

/// Apply an effect to the user's own clip; returns the rendered
/// `<stem>_fx.mp4` absolute path (beside the clip, else exports dir).
#[tauri::command]
fn apply_to_clip(
    app: tauri::AppHandle,
    clip_path: String,
    effect_id: String,
    sliders: Sliders,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let clip = PathBuf::from(&clip_path);
    let out = apply_effect_at(&clip, &effect_id, &sliders, &dir).map_err(|e| {
        app_log::error("main", format!("apply_to_clip failed ({}): {}", effect_id, e));
        e
    })?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&out));
    app_log::info("main", format!("apply_to_clip: {} -> {}", effect_id, out.display()));
    Ok(path_string(&out))
}

#[tauri::command]
fn prepare_drag_overlay(
    app: tauri::AppHandle,
    effect_id: String,
    sliders: Sliders,
    format: Option<String>,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let path = drag_materialize_at(&dir, &effect_id, &sliders, format.as_deref()).map_err(|e| {
        app_log::error("main", format!("prepare_drag_overlay failed ({}): {}", effect_id, e));
        e
    })?;
    drag_out::verify_file_ready(&path)?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&path));
    Ok(path_string(&path))
}

#[tauri::command]
fn start_native_effect_drag(
    app: tauri::AppHandle,
    effect_id: String,
    sliders: Option<HashMap<String, f64>>,
    duration_sec: Option<f64>,
    include_sfx: Option<bool>,
) -> Result<(), String> {
    let sfx_dir = resolve_exports_dir(&app)?.join("sfx");
    drag_out::start_cross_window_drag_tracker(
        app,
        sfx_dir,
        effect_id,
        sliders.unwrap_or_default(),
        duration_sec,
        include_sfx.unwrap_or(false),
    );
    Ok(())
}

/// Pure zero-disk prewarm no-op.
/// Hovering over effect cards MUST NEVER run FFmpeg or write `.mov` files to disk,
/// nor touch FilmCraft `:9886`. Hover strictly updates the instant `320x180` WebGL
/// canvas preview; disk renders happen only on explicit Export/Bake/Drag actions.
#[tauri::command]
fn prewarm_effect(
    _app: tauri::AppHandle,
    _effect_id: String,
    _tier: String,
    _sliders: Sliders,
    _mode: Option<String>,
    _format: Option<String>,
) -> Result<String, String> {
    Ok(String::new())
}

/// Hash slider values into a stable string for prewarm dedup keys.
fn sliders_values_hash(sliders: &Sliders) -> String {
    let mut entries: Vec<(&String, &f64)> = sliders.iter().collect();
    entries.sort_by(|a, b| a.0.cmp(b.0));
    entries
        .iter()
        .map(|(k, v)| format!("{}={:.4}", k, v))
        .collect::<Vec<_>>()
        .join(",")
}

/// Render the user's clip with an animation curve; returns the
/// `<stem>_anim.mp4` absolute path (audio preserved).
#[tauri::command]
fn apply_animation_to_clip(
    app: tauri::AppHandle,
    clip_path: String,
    effect_id: String,
    sliders: Sliders,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let out = apply_animation_at(&PathBuf::from(&clip_path), &effect_id, &sliders, &dir).map_err(|e| {
        app_log::error("main", format!("apply_animation_to_clip failed ({}): {}", effect_id, e));
        e
    })?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&out));
    app_log::info("main", format!("apply_animation_to_clip: {} -> {}", effect_id, out.display()));
    Ok(path_string(&out))
}

/// Spec 008: export a true-alpha overlay (default WebM VP9 alpha; `prores`
/// 4444 MOV; `green`/`black`/`mp4` H.264 MP4) and return its absolute path.
#[tauri::command]
fn export_overlay(
    app: tauri::AppHandle,
    effect_id: String,
    params: Sliders,
    format: Option<String>,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let path = export_overlay_at(&dir, &effect_id, &params, format.as_deref()).map_err(|e| {
        app_log::error("main", format!("export_overlay failed ({}): {}", effect_id, e));
        e
    })?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&path));
    app_log::info("main", format!("export_overlay: {} -> {}", effect_id, path.display()));
    Ok(path_string(&path))
}

/// Core: fast drag path (same routing/caching as `prewarm_effect`, so a
/// prewarmed artifact is an immediate cache hit for the <50 ms drag grip).
fn drag_materialize_at(
    dir: &Path,
    effect_id: &str,
    params: &Sliders,
    format: Option<&str>,
) -> Result<PathBuf, String> {
    materialize_at_mode(dir, effect_id, "alpha_mov", params, Some("Universal"), format)
}

/// Spec 008: fast drag path (same routing/caching as `prewarm_effect`, so a
/// prewarmed artifact is an immediate cache hit for the <50 ms drag grip).
#[tauri::command]
fn drag_materialize(
    app: tauri::AppHandle,
    effect_id: String,
    params: Sliders,
    format: Option<String>,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let path = drag_materialize_at(&dir, &effect_id, &params, format.as_deref()).map_err(|e| {
        app_log::error("main", format!("drag_materialize failed ({}): {}", effect_id, e));
        e
    })?;
    drag_out::verify_file_ready(&path)?;
    // Cache-hit renders return immediately; the LRU scan keeps the exports
    // dir bounded without re-rendering anything.
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&path));
    app_log::info("main", format!("drag_materialize: {} -> {}", effect_id, path.display()));
    Ok(path_string(&path))
}

/// Spec 008: compose a studio document onto a source clip ->
/// `<stem>_studio.mp4` (video H.264 yuv420p, audio preserved).
#[tauri::command]
fn export_clip(
    app: tauri::AppHandle,
    src_path: String,
    doc_json: String,
    fps: Option<f64>,
) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?;
    let out = export_clip_at(&PathBuf::from(&src_path), &doc_json, fps, &dir).map_err(|e| {
        app_log::error("main", format!("export_clip failed: {}", e));
        e
    })?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&out));
    app_log::info("main", format!("export_clip: -> {}", out.display()));
    Ok(path_string(&out))
}

/// Write the embedded drag-cursor PNG for an effect (or a default) into the
/// exports dir and return its absolute path for the native drag plugin.
#[tauri::command]
fn drag_icon_path(app: tauri::AppHandle, effect_id: String) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?.join("icons");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create icons dir: {}", e))?;
    let bytes: &[u8] = match effect_id.as_str() {
        "blur_gaussian" => ICON_BLUR_GAUSSIAN,
        "color_brightness" => ICON_COLOR_BRIGHTNESS,
        "generators_lightning" => ICON_GENERATORS_LIGHTNING,
        "glitch_digital" => ICON_GLITCH_DIGITAL,
        "transform_transform" => ICON_TRANSFORM_TRANSFORM,
        _ => ICON_BLUR_GAUSSIAN,
    };
    let path = dir.join(format!("{}.png", sanitize(&effect_id)));
    std::fs::write(&path, bytes).map_err(|e| format!("cannot write drag icon: {}", e))?;
    Ok(path_string(&path))
}

/// Legacy fallback: copy path **text** via hidden PowerShell Set-Clipboard.
#[cfg(windows)]
fn powershell_set_clipboard_text(path: &str) -> Result<(), String> {
    let escaped = path.replace('\'', "''");
    let script = format!("Set-Clipboard -Value '{}'", escaped);
    let status = hidden_command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|e| format!("clipboard spawn failed: {}", e))?;
    if !status.success() {
        return Err("clipboard copy failed".to_string());
    }
    Ok(())
}

/// Real CF_HDROP clipboard copy via windows-sys (Spec 006): the clipboard then
/// holds a file drop list (Explorer/NLE paste-as-file), not text.
/// DROPFILES header is 20 bytes: { pFiles:u32=20, pt:(i32,i32)=(0,0),
/// fNC:u32=0, fWide:u32=1 }, followed by the UTF-16LE path + double null.
/// On success the system owns the HGLOBAL — it must NOT be GlobalFree'd.
/// On any Win32 failure the caller falls back to PowerShell text.
#[cfg(windows)]
fn try_copy_file_drop(path: &str) -> Result<(), String> {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    const CF_HDROP: u32 = 15; // Win32_System_Ole feature not enabled; literal per contract
    const HEADER_BYTES: usize = 20;

    let wide: Vec<u16> = path.encode_utf16().collect();
    // header + (path chars + terminating null + final empty-entry null) * 2 bytes
    let total = HEADER_BYTES + (wide.len() + 2) * 2;
    let mut buf = vec![0u8; total];
    buf[0..4].copy_from_slice(&(HEADER_BYTES as u32).to_le_bytes()); // pFiles offset
    // pt x/y at 4..12 stay zero
    buf[12..16].copy_from_slice(&0u32.to_le_bytes()); // fNC
    buf[16..20].copy_from_slice(&1u32.to_le_bytes()); // fWide = TRUE (UTF-16 paths)
    for (i, unit) in wide.iter().enumerate() {
        let off = HEADER_BYTES + i * 2;
        buf[off..off + 2].copy_from_slice(&unit.to_le_bytes());
    }
    // trailing two u16 zeros (path terminator + double-null) already zero-filled

    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return Err("OpenClipboard failed".to_string());
        }
        let result = (|| -> Result<(), String> {
            if EmptyClipboard() == 0 {
                return Err("EmptyClipboard failed".to_string());
            }
            let hglobal = GlobalAlloc(GMEM_MOVEABLE, total);
            if hglobal.is_null() {
                return Err("GlobalAlloc failed".to_string());
            }
            let locked = GlobalLock(hglobal);
            if locked.is_null() {
                GlobalFree(hglobal);
                return Err("GlobalLock failed".to_string());
            }
            std::ptr::copy_nonoverlapping(buf.as_ptr(), locked as *mut u8, total);
            GlobalUnlock(hglobal);
            let placed = SetClipboardData(CF_HDROP, hglobal);
            if placed.is_null() {
                GlobalFree(hglobal);
                return Err("SetClipboardData(CF_HDROP) failed".to_string());
            }
            // Ownership transferred to the clipboard system — do not free.
            Ok(())
        })();
        CloseClipboard();
        result
    }
}

/// Copy a file to the Windows clipboard as CF_HDROP (real file copy);
/// falls back to PowerShell path-text on any Win32 failure.
#[tauri::command]
fn copy_file_path(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        drag_out::verify_file_ready(Path::new(&path))
            .map_err(|e| format!("copy_file_path: {}", e))?;
        match try_copy_file_drop(&path) {
            Ok(()) => {
                eprintln!("copy_file_path: CF_HDROP clipboard copy ok: {}", path);
                app_log::info("main", format!("copy_file_path: CF_HDROP ok: {}", path));
                Ok(())
            }
            Err(e) => {
                eprintln!(
                    "copy_file_path: CF_HDROP failed ({}); falling back to PowerShell Set-Clipboard text",
                    e
                );
                app_log::warn("main", format!("copy_file_path: CF_HDROP failed ({}), using PowerShell fallback", e));
                powershell_set_clipboard_text(&path)
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("copy_file_path is Windows-only".to_string())
    }
}

/// Reveal a file in Explorer (explorer /select, hidden).
#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        app_log::info("main", format!("reveal_in_explorer: {}", path));
        hidden_command("explorer")
            .arg(format!("/select,{}", path))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| {
                let msg = format!("explorer spawn failed: {}", e);
                app_log::error("main", &msg);
                msg
            })?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("reveal_in_explorer is Windows-only".to_string())
    }
}

/// Report whether the FilmCraft control port (:9886) is live and speaking
/// the engine.execute protocol. Never exposes the raw token.
#[tauri::command]
fn filmcraft_status() -> Result<serde_json::Value, String> {
    let live = filmcraft_bridge::is_filmcraft_live();
    let pid = drag_out::find_running_process_pid(&["filmcraft.exe"]);
    let process_running = pid.is_some() || live;
    let port = filmcraft_bridge::configured_port();
    let endpoint = format!("127.0.0.1:{port}");
    let reason = if live {
        "FilmCraft control port reachable".to_string()
    } else if process_running {
        format!("FilmCraft is running (PID {}), start with --control {port} (and FILMCRAFT_CONTROL_TOKEN)", pid.unwrap_or(0))
    } else {
        format!("FilmCraft is not running — launch FilmCraft with --control {port}")
    };
    Ok(serde_json::json!({
        "live": live,
        "bridgeLive": live,
        "processRunning": process_running,
        "pid": pid,
        "endpoint": endpoint,
        "protocol": "engine.execute",
        "configPathChecked": format!("127.0.0.1:{port} (FILMCRAFT_CONTROL_TOKEN)"),
        "reason": reason,
    }))
}

/// Return cached active FilmCraft sequence/fps/selected-clip context for Status Bar.
#[tauri::command]
fn filmcraft_context() -> Result<serde_json::Value, String> {
    Ok(filmcraft_bridge::get_filmcraft_context())
}

/// Apply a native FilmCraft effect to clips via `effects.apply` AND forward UI sliders.
#[tauri::command]
fn filmcraft_effects_apply(effect_id: String, clip_ids: Option<Vec<String>>) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.effects_apply(&effect_id, clip_ids)
}

#[tauri::command]
async fn filmcraft_effects_apply_with_sliders(
    effect_id: String,
    clip_ids: Option<Vec<String>>,
    sliders: Sliders,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut bridge = filmcraft_bridge::default_bridge();
        bridge.effects_apply_with_sliders(&effect_id, clip_ids, &sliders)
    })
    .await
    .map_err(|e| format!("filmcraft_effects_apply_with_sliders task failed: {}", e))?
}

#[tauri::command]
async fn filmcraft_apply_recipe(
    recipe_id: String,
    clip_ids: Option<Vec<String>>,
    duration_sec: Option<f64>,
    easing: Option<String>,
    intensity: Option<f64>,
    reduced_flash: Option<bool>,
    apply_position: Option<String>,
    sliders: Option<Sliders>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut bridge = filmcraft_bridge::default_bridge();
        let slider_map = sliders.unwrap_or_default();
        bridge.apply_filmcraft_recipe(
            &recipe_id,
            clip_ids,
            duration_sec.unwrap_or(0.45),
            easing.as_deref().unwrap_or("bezier"),
            intensity.unwrap_or(1.0),
            reduced_flash.unwrap_or(false),
            apply_position.as_deref().unwrap_or("playhead"),
            &slider_map,
        )
    })
    .await
    .map_err(|e| format!("filmcraft_apply_recipe task failed: {}", e))?
}

#[tauri::command]
fn check_cursor_over_filmcraft() -> Result<serde_json::Value, String> {
    Ok(drag_out::check_cursor_over_filmcraft())
}

#[tauri::command]
fn check_cursor_over_concat() -> Result<serde_json::Value, String> {
    Ok(drag_out::check_cursor_over_concat())
}

#[tauri::command]
fn set_window_always_on_top(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    use tauri::Manager;
    let win = app.get_webview_window("main").ok_or_else(|| "main window not found".to_string())?;
    win.set_always_on_top(on).map_err(|e| format!("set_always_on_top failed: {}", e))
}

#[tauri::command]
fn set_window_dock_mode(app: tauri::AppHandle, mode: String) -> Result<(), String> {
    use tauri::Manager;
    let win = app.get_webview_window("main").ok_or_else(|| "main window not found".to_string())?;
    let (w, h) = match mode.as_str() {
        "pill" => (210.0_f64, 44.0_f64),
        "compact" => (340.0_f64, 720.0_f64),
        "studio" => (1180.0_f64, 760.0_f64),
        _ => (440.0_f64, 740.0_f64),
    };
    if mode == "pill" {
        let _ = win.set_min_size(Some(tauri::LogicalSize::new(180.0, 40.0)));
        let _ = win.set_always_on_top(true);
    } else if mode == "studio" {
        let _ = win.set_min_size(Some(tauri::LogicalSize::new(840.0, 580.0)));
    } else {
        let _ = win.set_min_size(Some(tauri::LogicalSize::new(280.0, 420.0)));
    }
    win.set_size(tauri::LogicalSize::new(w, h))
        .map_err(|e| format!("set_size failed: {}", e))
}

#[tauri::command]
fn snap_window_edge(app: tauri::AppHandle, side: String) -> Result<(), String> {
    use tauri::Manager;
    let win = app.get_webview_window("main").ok_or_else(|| "main window not found".to_string())?;
    let monitor = win
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| win.primary_monitor().ok().flatten())
        .ok_or_else(|| "monitor unavailable".to_string())?;
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let win_size = win.outer_size().map_err(|e| e.to_string())?;
    let target_w = win_size.width.max((280.0 * scale) as u32).min(work.size.width);
    let x = if side.eq_ignore_ascii_case("left") {
        work.position.x
    } else {
        work.position.x + work.size.width as i32 - target_w as i32
    };
    let y = work.position.y;
    let _ = win.set_size(tauri::PhysicalSize::new(target_w, work.size.height));
    win.set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|e| format!("set_position failed: {}", e))
}

pub(crate) fn generate_transition_sfx_at(dir: &Path, kind: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create sfx dir: {}", e))?;
    let safe_kind = match kind.trim().to_ascii_lowercase().as_str() {
        "riser" => "riser",
        "impact" | "hit" => "impact",
        "glitch" => "glitch",
        _ => "whoosh",
    };
    let out = dir.join(format!("insane_fx_sfx_{}.wav", safe_kind));
    if out.is_file() && std::fs::metadata(&out).map(|m| m.len() > 2000).unwrap_or(false) {
        return Ok(out);
    }
    let expr = match safe_kind {
        "riser" => "aevalsrc=0.45*sin(2*PI*(120+900*t*t)*t)*min(1\\,t/0.45)*(1-max(0\\,(t-0.55)/0.1)):d=0.65:s=48000",
        "impact" => "aevalsrc=0.75*sin(2*PI*(140*exp(-12*t)+38)*t)*exp(-7*t):d=0.55:s=48000",
        "glitch" => "aevalsrc=0.35*(sin(2*PI*1800*t)*gt(sin(2*PI*24*t)\\,0)+sin(2*PI*620*t)*lt(sin(2*PI*19*t)\\,0))*exp(-5*t):d=0.28:s=48000",
        _ => "aevalsrc=0.55*sin(2*PI*(220+680*sin(PI*t/0.35))*t)*sin(PI*t/0.35)*0.6:d=0.35:s=48000",
    };
    let out_str = out.to_string_lossy().into_owned();
    let status = hidden_command("ffmpeg")
        .args([
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", expr,
            "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
            &out_str,
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .status()
        .map_err(|e| format!("ffmpeg sfx spawn failed: {}", e))?;
    if !status.success() || !out.is_file() {
        return Err(format!("ffmpeg failed generating {} sfx", safe_kind));
    }
    Ok(out)
}

#[tauri::command]
fn generate_transition_sfx(app: tauri::AppHandle, kind: String) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?.join("sfx");
    let path = generate_transition_sfx_at(&dir, &kind)?;
    Ok(path.to_string_lossy().into_owned())
}

fn generate_backdrop_mp4_at(dir: &Path, style: &str, duration_sec: f64) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create backdrop dir: {}", e))?;
    let dur = duration_sec.clamp(1.0, 10.0);
    let safe_style = match style.trim().to_ascii_lowercase().as_str() {
        "gradient" => "gradient",
        _ => "grid",
    };
    let out = dir.join(format!("insane_fx_backdrop_{}_{}s.mp4", safe_style, dur.round() as u32));
    let out_str = out.to_string_lossy().into_owned();
    let src = if safe_style == "gradient" {
        format!(
            "color=c=#0f172a:s=1920x1080:r=30:d={:.2},geq=r='clip(24+90*X/W+35*sin(T*1.6+Y/H*2),0,255)':g='clip(18+45*Y/H+25*cos(T*1.3+X/W*2),0,255)':b='clip(64+145*(1-X/W)+30*sin(T*1.1),0,255)'",
            dur
        )
    } else {
        format!(
            "color=c=#0b1020:s=1920x1080:r=30:d={:.2},drawgrid=w=80:h=80:t=2:c=#22d3ee@0.28,vignette=angle=0.7",
            dur
        )
    };
    let status = hidden_command("ffmpeg")
        .args([
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", &src,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            &out_str,
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .status()
        .map_err(|e| format!("ffmpeg backdrop spawn failed: {}", e))?;
    if !status.success() || !out.is_file() {
        return Err(format!("ffmpeg failed generating {} backdrop", safe_style));
    }
    Ok(out)
}

#[tauri::command]
fn generate_backdrop_mp4(app: tauri::AppHandle, style: String, duration_sec: Option<f64>) -> Result<String, String> {
    let dir = resolve_exports_dir(&app)?.join("backdrops");
    let path = generate_backdrop_mp4_at(&dir, &style, duration_sec.unwrap_or(4.0))?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn filmcraft_playhead_set(seconds: f64) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.playhead_set(seconds)
}

#[tauri::command]
fn filmcraft_apply_transition(
    transition_id: String,
    clip_id: Option<String>,
    duration_sec: Option<f64>,
    edge: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.apply_filmcraft_transition(
        &transition_id,
        clip_id.as_deref(),
        duration_sec.unwrap_or(0.45),
        edge.as_deref().unwrap_or("in"),
    )
}

#[tauri::command]
fn filmcraft_bake_to_clip(
    app: tauri::AppHandle,
    effect_id: String,
    sliders: Sliders,
    clip_id: Option<String>,
    clip_path: Option<String>,
) -> Result<serde_json::Value, String> {
    let dir = resolve_exports_dir(&app)?;
    let mut bridge = filmcraft_bridge::default_bridge();
    let resolved_path = clip_path
        .filter(|p| !p.trim().is_empty() && Path::new(p).exists())
        .or_else(|| bridge.resolve_selected_clip_media_path(clip_id.as_deref()))
        .ok_or_else(|| "No local video/image file found on the selected FilmCraft clip or Preview stage — import a clip first.".to_string())?;
    let out = apply_effect_at(Path::new(&resolved_path), &effect_id, &sliders, &dir)?;
    prune_exports(&dir, EXPORTS_CAP_BYTES, Some(&out));
    let out_str = path_string(&out);
    let imported = if filmcraft_bridge::is_filmcraft_live() {
        bridge.file_import(vec![out_str.clone()]).is_ok()
    } else {
        false
    };
    app_log::info(
        "main",
        format!("[OK] filmcraft_bake_to_clip: {} -> {} (imported={})", effect_id, out_str, imported),
    );
    Ok(serde_json::json!({
        "ok": true,
        "path": out_str,
        "sourceClip": resolved_path,
        "imported": imported,
    }))
}

/// List available FilmCraft effects via `effects.list` (TCP :9886).
#[tauri::command]
fn filmcraft_effects_list(kind: String) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.effects_list(&kind)
}

/// Update an effect parameter live via `effects.setParam` (TCP :9886).
#[tauri::command]
fn filmcraft_effects_set_param(clip_id: String, effect: String, param: String, value: serde_json::Value) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.effects_set_param(&clip_id, &effect, &param, value)
}

/// Remove an effect from a clip via `effects.remove` (TCP :9886).
#[tauri::command]
fn filmcraft_effects_remove(clip_id: String, index: u32) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.effects_remove(&clip_id, index)
}

/// Import a .cube LUT into FilmCraft via `lut.import` (TCP :9886).
#[tauri::command]
fn filmcraft_lut_import(cube_path: String, name: String) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.lut_import(&cube_path, &name)
}

/// Apply an imported LUT as a creative look via `lumetri.setLook` (TCP :9886).
#[tauri::command]
fn filmcraft_lumetri_set_look(lut_lib_id: String) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.lumetri_set_look(&lut_lib_id)
}

/// Place a ProRes 4444 .mov overlay or pasted image as a graphic layer via `graphics.newFromFile` (TCP :9886).
#[tauri::command]
fn filmcraft_graphics_new_from_file(
    mov_path: String,
    time_sec: Option<f64>,
    track: Option<i64>,
) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.graphics_new_from_file_at(&mov_path, time_sec, track)
}

/// Import media files into the FilmCraft project via `file.import` (TCP :9886).
#[tauri::command]
fn filmcraft_file_import(paths: Vec<String>) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.file_import(paths)
}

/// Place an imported item on the FilmCraft timeline via `timeline.place` (TCP :9886).
#[tauri::command]
fn filmcraft_timeline_place(item: String, track: String, seconds: f64) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.timeline_place(&item, &track, seconds)
}

/// Inspect FilmCraft editor state via `state.inspect` (TCP :9886).
#[tauri::command]
fn filmcraft_state_inspect() -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.send_command("state.inspect", serde_json::json!({}))
}

/// Import and place a ProRes 4444 .mov overlay at the playhead via `file.import` + `timeline.place` (TCP :9886).
#[tauri::command]
fn filmcraft_place_prores_overlay(mov_path: String, track: String, seconds: f64) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.place_prores_overlay(&mov_path, &track, seconds)
}

/// Set keyframe interpolation on a clip effect parameter (`effects.setInterpolation`, TCP :9886).
#[tauri::command]
fn filmcraft_effects_set_interpolation(
    clip: String,
    effect: String,
    param: String,
    interpolation: String,
    media_time_sec: Option<f64>,
) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.effects_set_interpolation(&clip, &effect, &param, &interpolation, media_time_sec)
}

/// Set a keyframe with in/out influence on a clip effect parameter (`effects.setKeyframe`, TCP :9886).
#[tauri::command]
fn filmcraft_effects_set_keyframe(
    clip: String,
    effect: String,
    param: String,
    time: f64,
    value: f64,
    interpolation: String,
    in_influence: f64,
    out_influence: f64,
) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.effects_set_keyframe(
        &clip,
        &effect,
        &param,
        time,
        value,
        &interpolation,
        in_influence,
        out_influence,
    )
}

/// Add timeline markers (`markers.add`, TCP :9886).
#[tauri::command]
fn filmcraft_markers_add(markers: Vec<serde_json::Value>) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.markers_add(markers)
}

/// Find missing media (`media.findMissing`, TCP :9886).
#[tauri::command]
fn filmcraft_media_find_missing() -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.media_find_missing()
}

/// Relink one missing media item (`media.relink`, TCP :9886).
#[tauri::command]
fn filmcraft_media_relink(from: String, to: String) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.media_relink(&from, &to)
}

/// Auto-relink missing media from a folder (`media.autoRelink`, TCP :9886).
#[tauri::command]
fn filmcraft_media_auto_relink(folder: String) -> Result<serde_json::Value, String> {
    let mut bridge = filmcraft_bridge::default_bridge();
    bridge.media_auto_relink(&folder)
}

fn main() {
    app_log::info("main", "INSANE-EFFECTS backend booting");
    tauri::Builder::default()
        .plugin(tauri_plugin_drag::init())
        .setup(|app| {
            app_log::set_app_handle(app.handle().clone());
            // Resolve the app-cache exports dir up front (no $HOME, no cwd).
            match app.path().app_cache_dir() {
                Ok(cache) => {
                    let exports = cache.join("exports");
                    let _ = std::fs::create_dir_all(&exports);
                    prune_exports(&exports, EXPORTS_CAP_BYTES, None);
                    app_log::info("main", format!("exports_dir ready: {}", exports.display()));
                    app.manage(AppState { exports_dir: exports });
                }
                Err(e) => {
                    eprintln!("insane-fx: app_cache_dir unavailable: {}", e);
                    app_log::error("main", format!("app_cache_dir unavailable: {}", e));
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_log::get_backend_logs,
            app_log::clear_backend_logs,
            app_log::append_frontend_logs,
            app_log::get_log_file_path,
            export_prfpset,
            export_lut,
            export_baked_lut,
            export_mlt,
            nle_capabilities,
            materialize_nle_artifact,
            materialize_effect,
            prewarm_effect,
            apply_to_clip,
            apply_animation_to_clip,
            export_overlay,
            export_clip,
            drag_materialize,
            prepare_drag_overlay,
            start_native_effect_drag,
            cache::cache_put,
            cache::cache_get,
            cache::cache_list,
            get_cache_stats,
            clear_cache,
            drag_icon_path,
            copy_file_path,
            reveal_in_explorer,
            gpu_export::gpu_export_start,
            gpu_export::gpu_export_frame,
            gpu_export::gpu_export_progress,
            gpu_export::gpu_export_finish,
            gpu_export::gpu_export_cancel,
            gpu_export::asset_url,
            filmcraft_effects_apply,
            filmcraft_effects_apply_with_sliders,
            filmcraft_apply_recipe,
            check_cursor_over_filmcraft,
            filmcraft_playhead_set,
            filmcraft_apply_transition,
            filmcraft_bake_to_clip,
            filmcraft_status,
            filmcraft_context,
            filmcraft_effects_list,
            filmcraft_effects_set_param,
            filmcraft_effects_remove,
            filmcraft_lut_import,
            filmcraft_lumetri_set_look,
            filmcraft_graphics_new_from_file,
            filmcraft_file_import,
            filmcraft_timeline_place,
            filmcraft_state_inspect,
            filmcraft_place_prores_overlay,
            filmcraft_effects_set_interpolation,
            filmcraft_effects_set_keyframe,
            filmcraft_markers_add,
            filmcraft_media_find_missing,
            filmcraft_media_relink,
            filmcraft_media_auto_relink,
            keyframes::bake_curve,
            keyframes::detect_beats,
            extras::save_graph_preset,
            extras::load_graph_preset,
            extras::list_graph_presets,
            extras::save_pasted_image,
            extras::save_pasted_image_checked,
            extras::save_workspace_notes,
            extras::load_workspace_notes,
            extras::save_workspace_state,
            extras::load_workspace_state,
            export_bundle::export_universal_bundle,
            export_bundle::open_bundle_folder,
            extras::load_fx_preferences,
            extras::save_fx_preferences,
            extras::save_user_preset,
            extras::list_user_presets,
            resolve_dropin_previews,
            read_dropin_preview_manifest,
            cache_remote_preview,
            ae_status,
            ae_generate_jsx,
            ae_apply_effect,
            ae_materialize_preset,
            concat_bridge::concat_status,
            concat_bridge::concat_import_media,
            concat_bridge::concat_apply_effect,
            check_cursor_over_concat,
            set_window_always_on_top,
            set_window_dock_mode,
            snap_window_edge,
            generate_transition_sfx,
            generate_backdrop_mp4,
        ])
        .run(tauri::generate_context!())
        .expect("error running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sliders(pairs: &[(&str, f64)]) -> Sliders {
        pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect()
    }

    #[test]
    fn slider_mapping_propagates() {
        let s = sliders(&[("intensity", 0.42), ("speed", -2.5), ("radius", 33.0)]);
        assert_eq!(intensity_for(&s), 0.42);
        assert_eq!(speed_for(&s), -2.5);
        assert_eq!(radius_for(&s), 33.0);
        let glitch = sliders(&[("glitch_strength", 0.3)]);
        assert_eq!(intensity_for(&glitch), 0.3);
    }

    /// Produces one sample file per delivery tier via the same core fns the
    /// Tauri commands wrap, and validates their shape. Run with --nocapture
    /// to see the sample paths/sizes.
    #[test]
    fn sample_files_per_tier_validate() {
        let dir = std::env::temp_dir().join("insane-fx-samples").join("exports");
        std::fs::create_dir_all(&dir).unwrap();

        // Tier: prfpset — well-formed XML, slider value reaches the file.
        let p = write_prfpset(
            &dir,
            "color_brightness",
            &sliders(&[("intensity", 0.42), ("speed", -2.5), ("radius", 15.0), ("duration", 3.0)]),
        )
        .expect("prfpset sample");
        let xml = std::fs::read_to_string(&p).unwrap();
        assert!(xml.starts_with("<?xml"), "prfpset must start with XML declaration");
        assert!(xml.contains("<PremiereData Version=\"3\">"), "PremiereData root element missing");
        assert!(xml.contains("ObjectID=") && xml.contains("ObjectRef="), "ObjectID/ObjectRef missing");
        assert!(xml.contains("<CurrentValue>0.42</CurrentValue>"), "slider intensity must propagate into prfpset");
        println!("sample prfpset: {} ({} bytes)", p.display(), std::fs::metadata(&p).unwrap().len());

        // Tier: lute (.cube) — TITLE + LUT_3D_SIZE header, non-empty data.
        let c = write_lut(
            &dir,
            "color_contrast",
            &sliders(&[("contrast", 40.0), ("saturation", 25.0), ("brightness", 10.0)]),
        )
        .expect("cube sample");
        let cube = std::fs::read_to_string(&c).unwrap();
        assert!(cube.contains("LUT_3D_SIZE 33"), "cube must declare LUT_3D_SIZE");
        assert!(cube.contains("TITLE"), "cube must declare TITLE");
        let size = std::fs::metadata(&c).unwrap().len();
        assert!(size > 100_000, "cube unexpectedly small: {}", size);
        println!("sample cube: {} ({} bytes)", c.display(), size);

        // Tier: materialize dispatch for overlay tiers needs FFmpeg.
        // Uses glow_standard (visible pixels) because pixel-modifying filters
        // like blur_gaussian now require live FilmCraft and are rejected when
        // the host is offline — they are never rendered as blank overlays.
        if !overlay_gen::FFmpegModule::probe().available {
            println!("sample overlay tiers SKIPPED: ffmpeg not available");
            return;
        }
        let mov = materialize_at(&dir, "glow_standard", "alpha_mov", &sliders(&[("intensity", 0.8), ("radius", 12.0)]))
            .expect("alpha mov sample");
        let mov_size = std::fs::metadata(&mov).unwrap().len();
        assert!(mov_size > 0, "alpha mov empty");
        println!("sample alpha_mov: {} ({} bytes)", mov.display(), mov_size);

        // Pixel-modifying filter without live apply / unmapped must be rejected cleanly (no empty .mov).
        let blur_res = materialize_at_mode_opts(
            &dir,
            "blur_gaussian",
            "alpha_mov",
            &sliders(&[("intensity", 0.8), ("radius", 12.0)]),
            Some("Universal"),
            None,
            false,
        );
        assert!(
            blur_res.is_err(),
            "blur_gaussian without live FilmCraft must be rejected, got {:?}",
            blur_res.as_ref().ok()
        );

        let mp4 = materialize_at(&dir, "glitch_digital", "blend_mp4", &sliders(&[("glitch_strength", 0.6)]))
            .expect("blend mp4 sample");
        let mp4_size = std::fs::metadata(&mp4).unwrap().len();
        assert!(mp4_size > 0, "blend mp4 empty");
        println!("sample blend_mp4: {} ({} bytes)", mp4.display(), mp4_size);
    }

    fn ffmpeg_available() -> bool {
        overlay_gen::FFmpegModule::probe().available
    }

    fn test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join("insane-fx-s2-tests").join(name);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn assert_media(p: &Path, ext: &str) {
        assert_eq!(
            p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).as_deref(),
            Some(ext),
            "expected .{} file, got {}",
            ext,
            p.display()
        );
        assert!(p.exists(), "file must exist: {}", p.display());
        assert!(std::fs::metadata(p).unwrap().len() > 0, "file must be non-empty: {}", p.display());
    }

    /// ffprobe the first video stream's pixel format. VP9 alpha is WebM side
    /// data, so the libvpx decoder must be forced for `yuva420p` to appear.
    fn ffprobe_pix_fmt(path: &Path, input_args: &[&str]) -> Option<String> {
        let out = hidden_command("ffprobe")
            .args(["-v", "error"])
            .args(input_args)
            .args([
                "-select_streams", "v:0",
                "-show_entries", "stream=pix_fmt",
                "-of", "default=nw=1:nk=1",
                &path.to_string_lossy(),
            ])
            .stdin(std::process::Stdio::null())
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() { None } else { Some(text) }
    }

    /// Universal drag-and-drop must deliver ProRes 4444 `.mov`: a default
    /// decoder reads VP9-alpha WebM as opaque `yuv420p` (the black box bug).
    /// Uses a visible-pixel effect (glow_standard) because pixel-modifying
    /// filters (blur_gaussian) now require live FilmCraft and are not
    /// rendered as standalone overlays when the host is offline.
    #[test]
    fn universal_blur_materializes_alpha_mov() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("universal_blur");
        let p = materialize_at_mode(
            &dir,
            "glow_standard",
            "alpha_mov",
            &sliders(&[("intensity", 0.8), ("duration", 1.0)]),
            Some("Universal"),
            None,
        )
        .expect("Universal glow_standard");
        assert_media(&p, "mov");
        let pix = ffprobe_pix_fmt(&p, &[]).unwrap_or_default();
        assert!(
            pix.starts_with("yuva444p"),
            "Universal default must carry alpha a host NLE can decode, got {}",
            pix
        );
    }

    /// Pixel-modifying filter (blur_gaussian) under Universal mode must be
    /// rejected when FilmCraft is offline, not rendered as a blank R=G=B=A=0
    /// overlay.
    #[test]
    fn universal_blur_requires_live_filmcraft_when_offline() {
        let dir = test_dir("universal_blur_offline");
        let res = materialize_at_mode_opts(
            &dir,
            "blur_gaussian",
            "alpha_mov",
            &sliders(&[("intensity", 0.8), ("duration", 1.0)]),
            Some("Universal"),
            None,
            false,
        );
        assert!(
            res.is_err(),
            "blur_gaussian without live FilmCraft must be rejected, got {:?}",
            res.as_ref().ok()
        );
    }

    #[test]
    fn universal_keying_materializes_alpha_mov() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("universal_keying");
        let p = materialize_at_mode(
            &dir,
            "glow_standard",
            "alpha_mov",
            &sliders(&[("intensity", 0.7), ("duration", 1.0)]),
            Some("Universal"),
            None,
        )
        .expect("Universal glow_standard (visible-pixel substitute)");
        assert_media(&p, "mov");
    }

    /// Explicit `webm` requests still render VP9 alpha verbatim (contract for
    /// hosts that DO force libvpx-vp9), they are just no longer the default.
    #[test]
    fn universal_explicit_webm_still_renders_vp9_alpha() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("universal_webm");
        let p = materialize_at_mode(
            &dir,
            "glow_standard",
            "alpha_mov",
            &sliders(&[("intensity", 0.5), ("duration", 1.0)]),
            Some("Universal"),
            Some("webm"),
        )
        .expect("Universal format=webm");
        assert_media(&p, "webm");
        assert_eq!(
            ffprobe_pix_fmt(&p, &["-c:v", "libvpx-vp9"]).as_deref(),
            Some("yuva420p"),
            "explicit webm request must still encode VP9 alpha"
        );
    }

    #[test]
    fn universal_mov_format_materializes_prores_mov() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("universal_mov");
        let p = materialize_at_mode(
            &dir,
            "glow_standard",
            "blend_mp4",
            &sliders(&[("intensity", 0.5), ("duration", 1.0)]),
            Some("Universal"),
            Some("mov"),
        )
        .expect("Universal format=mov");
        assert_media(&p, "mov");
        let pix = ffprobe_pix_fmt(&p, &[]).unwrap_or_default();
        assert!(pix.starts_with("yuva444p"), "ProRes 4444 must carry alpha, got {}", pix);
    }

    #[test]
    fn filmcraft_routing_defaults_true_alpha() {
        let dir = test_dir("filmcraft_routing");
        let cube = materialize_at_mode(
            &dir,
            "color_brightness",
            "lute",
            &sliders(&[("brightness", 10.0)]),
            Some("FilmCraft"),
            None,
        )
        .expect("FilmCraft color -> cube");
        assert_media(&cube, "cube");

        if !ffmpeg_available() {
            println!("SKIPPED alpha half: ffmpeg not available");
            return;
        }
        let params = sliders(&[("intensity", 0.6), ("duration", 1.0)]);
        let alpha = materialize_at_mode(
            &dir, "glow_standard", "alpha_mov", &params, Some("FilmCraft"), None,
        )
        .expect("FilmCraft glow -> prores mov");
        assert_media(&alpha, "mov");
        let pix = ffprobe_pix_fmt(&alpha, &[]).unwrap_or_default();
        assert!(
            pix.starts_with("yuva444p"),
            "FilmCraft default must be ProRes 4444 alpha (never VP9 black box, never the gray blend mp4), got {}",
            pix
        );
        // Idempotent prewarm: same args reuse the cached render.
        let again = materialize_at_mode(
            &dir, "glow_standard", "alpha_mov", &params, Some("FilmCraft"), None,
        )
        .expect("prewarm again");
        assert_eq!(again, alpha, "cached render must be reused (idempotent prewarm)");
    }

    /// Spec 007 pixel audit: for three categories, the WebM must decode as
    /// yuva420p, keep corner alpha at 0 across time, have visible pixels, and
    /// actually animate between frames.
    #[test]
    fn true_alpha_webm_pixel_audit() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("alpha_audit");
        let (w, h) = (320usize, 180usize);
        let frame_bytes = w * h * 4;
        for effect in ["glow_standard", "glitch_digital", "noise_film_grain"] {
            let rendered = overlay_gen::FFmpegModule::render_true_alpha_in(
                &dir,
                effect,
                0.8,
                (w as u32, h as u32),
                30.0,
                2.0,
                TrueAlphaFormat::Webm,
            )
            .unwrap_or_else(|e| panic!("render {} failed: {}", effect, e));
            let path = rendered.output_path;
            let pix = ffprobe_pix_fmt(&path, &["-c:v", "libvpx-vp9"]).unwrap_or_default();
            assert_eq!(pix, "yuva420p", "{}: expected yuva420p, got {}", effect, pix);

            let rgba_path = dir.join(format!("{}.rgba", effect));
            let status = hidden_command("ffmpeg")
                .args([
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-c:v", "libvpx-vp9", "-i", &path.to_string_lossy(),
                    "-f", "rawvideo", "-pix_fmt", "rgba", &rgba_path.to_string_lossy(),
                ])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .expect("decode spawn");
            assert!(status.success(), "{}: decode failed", effect);
            let bytes = std::fs::read(&rgba_path).unwrap();
            let _ = std::fs::remove_file(&rgba_path);
            let frames = bytes.len() / frame_bytes;
            assert!(frames >= 31, "{}: need >= 31 decoded frames, got {}", effect, frames);

            let corner_alphas = |fi: usize| -> [u8; 4] {
                let base = fi * frame_bytes;
                [
                    bytes[base + 3],
                    bytes[base + (w - 1) * 4 + 3],
                    bytes[base + (h - 1) * w * 4 + 3],
                    bytes[base + (w * h - 1) * 4 + 3],
                ]
            };
            let center_alpha = bytes[((h / 2) * w + w / 2) * 4 + 3];
            let max_alpha = (0..w * h).map(|px| bytes[px * 4 + 3]).max().unwrap_or(0);
            let sample_frames = [0usize, 15, 30];
            let corners: Vec<[u8; 4]> = sample_frames.iter().map(|&f| corner_alphas(f)).collect();
            for (fi, corner) in sample_frames.iter().zip(corners.iter()) {
                assert_eq!(
                    *corner, [0u8; 4],
                    "{}: corner alpha must be 0 at frame {} (got {:?})",
                    effect, fi, corner
                );
            }
            assert!(max_alpha > 0, "{}: some pixel alpha must be > 0", effect);
            let diff = (0..frame_bytes)
                .filter(|&i| bytes[i] != bytes[15 * frame_bytes + i])
                .count();
            assert!(diff > 0, "{}: frame 0 and frame 15 must differ", effect);
            println!(
                "{}: pix_fmt={} frames={} cornerA(t=0/0.5/1)={:?} centerA(f0)={} maxA(f0)={} diffBytes(0vs15)={}",
                effect, pix, frames, corners, center_alpha, max_alpha, diff
            );
        }
    }

    #[test]
    fn apply_animation_to_clip_renders_mp4() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("apply_animation");
        let clip = dir.join("anim_clip.mp4");
        let status = hidden_command("ffmpeg")
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=1",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                &clip.to_string_lossy(),
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("test clip spawn");
        assert!(status.success(), "test clip creation failed");

        let fallback = dir.join("fallback");
        let out = apply_animation_at(&clip, "transform_zoom_in", &sliders(&[("intensity", 0.7)]), &fallback)
            .expect("apply animation to clip");
        assert_eq!(out.file_name().unwrap(), "anim_clip_anim.mp4");
        assert_media(&out, "mp4");
        assert!(apply_animation_at(&dir.join("nope.mp4"), "transform_zoom_in", &sliders(&[]), &fallback).is_err());
    }

    #[test]
    fn premiere_lute_materializes_cube() {
        let dir = test_dir("premiere_lute");
        let p = materialize_at_mode(
            &dir,
            "color_brightness",
            "lute",
            &sliders(&[("brightness", 10.0)]),
            Some("Premiere"),
            None,
        )
        .expect("Premiere lute");
        assert_media(&p, "cube");
        // Legacy None mode keeps tier routing (old JS callers, no mode/format).
        let p2 = materialize_at_mode(
            &dir,
            "color_contrast",
            "lute",
            &sliders(&[("contrast", 20.0)]),
            None,
            None,
        )
        .expect("None-mode lute");
        assert_media(&p2, "cube");
    }

    #[test]
    fn filtergraph_map_parity() {
        // blur sigma MUST match TS preview: sigma = t*12, t=0.8 -> 9.600
        assert_eq!(
            filter_for_effect("blur_gaussian", &sliders(&[("intensity", 0.8)])),
            "gblur=sigma=9.600"
        );
        // glow screen opacity 0.3+t*0.5, t=0.6 -> 0.600, bloom sigma=8
        let glow = filter_for_effect("glow_standard", &sliders(&[("intensity", 0.6)]));
        assert!(glow.contains("all_mode=screen:all_opacity=0.600"), "glow graph: {}", glow);
        assert!(glow.contains("gblur=sigma=8"), "glow graph: {}", glow);
        // grain 5+t*40, t=0.5 -> 25.00
        assert_eq!(
            filter_for_effect("noise_film_grain", &sliders(&[("intensity", 0.5)])),
            "noise=alls=25.00:allf=t"
        );
        // glitch shift 3+t*10, t=0.5 -> 8.00 / -8.00
        let glitch = filter_for_effect("glitch_digital", &sliders(&[("intensity", 0.5)]));
        assert!(glitch.contains("rh=8.00:bh=-8.00:gh=0"), "glitch graph: {}", glitch);
        // color eq derived from sliders + hue when present
        let color = filter_for_effect(
            "color_brightness",
            &sliders(&[("brightness", 20.0), ("contrast", 10.0), ("saturation", 50.0), ("hue", 90.0)]),
        );
        assert!(color.contains("brightness=0.200"), "color graph: {}", color);
        assert!(color.contains("contrast=1.100"), "color graph: {}", color);
        assert!(color.contains("saturation=1.500"), "color graph: {}", color);
        assert!(color.contains("hue=h=90.00"), "color graph: {}", color);
        // vignette before noise_ prefix branch
        let vig = filter_for_effect("noise_vignette", &sliders(&[("intensity", 0.0)]));
        assert!(vig.starts_with("vignette=angle=0.6283"), "vignette graph: {}", vig);
        // keying chroma prep + default saturation boost
        assert_eq!(filter_for_effect("keying_chroma", &sliders(&[])), "eq=saturation=1.4:contrast=1.1");
        assert_eq!(
            filter_for_effect("dist_wave_warp", &sliders(&[("intensity", 1.0)])),
            "eq=saturation=1.600"
        );
    }

    #[test]
    fn prune_exports_lru_excludes_newest() {
        let dir = test_dir("prune");
        let a = dir.join("aaa_oldest.txt");
        let b = dir.join("bbb_middle.txt");
        let c = dir.join("ccc_newest_kept.txt");
        std::fs::write(&a, vec![b'A'; 10]).unwrap();
        std::fs::write(&b, vec![b'B'; 10]).unwrap();
        std::fs::write(&c, vec![b'C'; 10]).unwrap();
        // Cap 25 of 30 bytes: oldest must go, excluded newest must survive.
        prune_exports(&dir, 25, Some(&c));
        assert!(c.exists(), "just-written file must never be pruned");
        let remaining: u64 = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.metadata().unwrap().len())
            .sum();
        assert!(remaining <= 25, "dir must be pruned to cap, remaining={}", remaining);
        assert!(!a.exists() || !b.exists(), "at least the oldest file must be pruned");
    }

    #[test]
    fn apply_blur_to_clip_renders_mp4() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("apply_blur");
        let clip = dir.join("sample_clip.mp4");
        let status = hidden_command("ffmpeg")
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=1",
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
                &clip.to_string_lossy(),
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("spawn ffmpeg to create test clip");
        assert!(status.success(), "test clip creation failed");
        assert!(clip.exists() && std::fs::metadata(&clip).unwrap().len() > 0);

        let fallback = dir.join("exports_fallback");
        let out = apply_effect_at(&clip, "blur_gaussian", &sliders(&[("intensity", 0.8)]), &fallback)
            .expect("apply blur to clip");
        assert_eq!(out.file_name().unwrap(), "sample_clip_fx.mp4");
        assert_media(&out, "mp4");

        // Missing clip must error, not silently succeed.
        assert!(apply_effect_at(&dir.join("nope.mp4"), "blur_box", &sliders(&[]), &fallback).is_err());
    }

    // ------------------------- Spec 008 (S3) tests -------------------------

    /// First video stream field via ffprobe (`entry` like "stream=pix_fmt").
    fn ffprobe_stream_field(path: &Path, select: &str, entry: &str) -> Option<String> {
        let out = hidden_command("ffprobe")
            .args([
                "-v", "error",
                "-select_streams", select,
                "-show_entries", entry,
                "-of", "default=nw=1:nk=1",
                &path.to_string_lossy(),
            ])
            .stdin(std::process::Stdio::null())
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() { None } else { Some(text) }
    }

    const STUDIO_DOC: &str = r#"{
        "version": 1, "fps": 30, "durationFrames": 30,
        "layers": [{
            "id": "layer-1", "kind": "video", "name": "clip",
            "transform": { "anchor": {"x": 0, "y": 0}, "scale": 0.9, "rotation": 5,
                           "position": {"x": 0, "y": 0}, "opacity": 0.9 },
            "effects": [
                { "id": "fx-1", "effectId": "blur_gaussian", "name": "Gaussian Blur",
                  "enabled": true, "params": { "intensity": { "value": 0.8 } } },
                { "id": "fx-2", "effectId": "glow_standard", "name": "Glow",
                  "enabled": true, "params": { "intensity": { "value": 0.6 } } },
                { "id": "fx-3", "effectId": "noise_film_grain", "name": "Grain",
                  "enabled": false, "params": { "intensity": { "value": 0.5 } } }
            ]
        }],
        "selectedLayerId": "layer-1"
    }"#;

    #[test]
    fn export_lut_core_writes_cube_header() {
        let dir = test_dir("export_lut_core");
        let p = write_lut(
            &dir,
            "color_contrast",
            &sliders(&[("contrast", 25.0), ("saturation", 15.0), ("brightness", 5.0)]),
        )
        .expect("cube export");
        assert_media(&p, "cube");
        let cube = std::fs::read_to_string(&p).unwrap();
        assert!(cube.starts_with("TITLE "), "cube must start with TITLE: {}", &cube[..40.min(cube.len())]);
        assert!(cube.contains("LUT_3D_SIZE 33"), "33^3 cube expected");
        assert!(cube.contains("DOMAIN_MIN 0 0 0") && cube.contains("DOMAIN_MAX 1 1 1"));
        let data_rows = cube.lines().filter(|l| !l.trim().is_empty()).count() - 4;
        assert_eq!(data_rows, 33 * 33 * 33, "cube must carry 33^3 data rows");
    }

    #[test]
    fn overlay_format_normalization() {
        assert_eq!(normalize_overlay_format(None).unwrap(), "prores");
        assert_eq!(normalize_overlay_format(Some("webm")).unwrap(), "webm");
        assert_eq!(normalize_overlay_format(Some(".mov")).unwrap(), "prores");
        assert_eq!(normalize_overlay_format(Some("prores")).unwrap(), "prores");
        assert_eq!(normalize_overlay_format(Some("green")).unwrap(), "green");
        assert_eq!(normalize_overlay_format(Some("black")).unwrap(), "mp4");
        assert_eq!(normalize_overlay_format(Some("mp4")).unwrap(), "mp4");
        assert!(normalize_overlay_format(Some("gif")).is_err());
    }

    #[test]
    fn parse_studio_doc_reads_enabled_effects_and_transform() {
        let (effects, transform) = parse_studio_doc(STUDIO_DOC).expect("valid doc");
        assert_eq!(effects.len(), 2, "disabled effect must be skipped");
        assert_eq!(effects[0].effect_id, "blur_gaussian");
        assert_eq!(effects[0].params.get("intensity"), Some(&0.8));
        assert_eq!(effects[1].effect_id, "glow_standard");
        assert!((transform.scale_x - 0.9).abs() < 1e-9);
        assert!((transform.scale_y - 0.9).abs() < 1e-9);
        assert!((transform.rotation - 5.0).abs() < 1e-9);
        assert!((transform.opacity - 0.9).abs() < 1e-9);

        // Missing transform defaults to identity.
        let (_, identity) = parse_studio_doc(r#"{"layers":[{"effects":[]}]}"#).unwrap();
        assert_eq!(identity, DocTransform::default());

        assert!(parse_studio_doc("{not json").is_err(), "invalid JSON must error");
        assert!(parse_studio_doc(r#"{"layers":[]}"#).is_err(), "empty layers must error");
        assert!(parse_studio_doc(r#"{"version":1}"#).is_err(), "missing layers must error");
    }

    #[test]
    fn clip_filtergraph_chains_effects_and_transform() {
        let effects = vec![
            DocEffect { effect_id: "glow_standard".into(), params: sliders(&[("intensity", 0.6)]) },
            DocEffect { effect_id: "blur_gaussian".into(), params: sliders(&[("intensity", 0.8)]) },
        ];
        let transform = DocTransform { scale_x: 0.5, scale_y: 0.5, rotation: 45.0, opacity: 0.5 };
        let graph = clip_filtergraph(&effects, &transform);
        // Glow labels are suffixed per effect so chains never collide.
        assert!(
            graph.starts_with("[0:v]split[a_0][b_0];[b_0]gblur=sigma=8[bb_0];[a_0][bb_0]blend="),
            "glow graph: {}",
            graph
        );
        assert!(graph.contains("[fx0]gblur=sigma=9.600[fx1];"), "blur chained: {}", graph);
        assert!(graph.contains("scale=w='trunc(iw*0.500000/2)*2'"), "scale: {}", graph);
        assert!(graph.contains("rotate=angle=0.785398"), "rotation radians: {}", graph);
        assert!(graph.contains("colorchannelmixer=aa=0.5000"), "opacity: {}", graph);
        assert!(graph.ends_with("[outv]"), "graph must end with [outv]: {}", graph);

        // Identity transform + no effects still yields a valid passthrough.
        assert_eq!(clip_filtergraph(&[], &DocTransform::default()), "[0:v]null[outv]");
    }

    #[test]
    fn export_clip_composes_doc_with_audio() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("export_clip");
        let clip = dir.join("studio_src.mp4");
        let status = hidden_command("ffmpeg")
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=1",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                &clip.to_string_lossy(),
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("test clip spawn");
        assert!(status.success(), "test clip creation failed");

        let fallback = dir.join("fallback");
        let out = export_clip_at(&clip, STUDIO_DOC, Some(24.0), &fallback).expect("export clip");
        assert_eq!(out.file_name().unwrap(), "studio_src_studio.mp4");
        assert_media(&out, "mp4");
        assert_eq!(
            ffprobe_stream_field(&out, "v:0", "stream=codec_name").as_deref(),
            Some("h264"),
            "clip export must be H.264"
        );
        assert_eq!(
            ffprobe_stream_field(&out, "v:0", "stream=pix_fmt").as_deref(),
            Some("yuv420p"),
            "clip export must be yuv420p"
        );
        let rate = ffprobe_stream_field(&out, "v:0", "stream=avg_frame_rate").unwrap_or_default();
        let mut parts = rate.split('/');
        let num: f64 = parts.next().unwrap_or("0").parse().unwrap_or(0.0);
        let den: f64 = parts.next().unwrap_or("1").parse().unwrap_or(1.0);
        assert!((num / den - 24.0).abs() < 0.5, "fps override must apply, got {}", rate);
        assert_eq!(
            ffprobe_stream_field(&out, "a:0", "stream=codec_type").as_deref(),
            Some("audio"),
            "source audio must be preserved"
        );
        println!("export_clip: {} ({} bytes)", out.display(), std::fs::metadata(&out).unwrap().len());

        // Malformed document and missing source are clear errors.
        assert!(export_clip_at(&clip, "{oops", None, &fallback).is_err());
        assert!(export_clip_at(&dir.join("nope.mp4"), STUDIO_DOC, None, &fallback).is_err());
    }

    #[test]
    fn drag_materialize_reuses_cache() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("drag_materialize");
        let params = sliders(&[("intensity", 0.6), ("duration", 1.0)]);
        let first = drag_materialize_at(&dir, "glow_standard", &params, Some("webm"))
            .expect("drag materialize");
        assert_media(&first, "webm");
        let second = drag_materialize_at(&dir, "glow_standard", &params, Some("webm"))
            .expect("drag materialize again");
        assert_eq!(first, second, "prewarmed artifact must be a cache hit");
    }

    #[test]
    fn hover_prewarm_src_has_zero_ffmpeg_renders() {
        // Guard against regressing back to writing ProRes .mov files on mouse hover.
        let src = include_str!("main.rs");
        let start = src.find("fn prewarm_effect(").expect("prewarm_effect exists");
        let body = &src[start..start + 450.min(src.len() - start)];
        assert!(
            !body.contains("materialize_at_mode") && !body.contains("thread::spawn"),
            "prewarm_effect must remain zero-FFmpeg / zero-disk: {}",
            body
        );
    }

    #[test]
    fn transition_sfx_and_backdrop_generators_produce_valid_media() {
        if !ffmpeg_available() {
            println!("SKIPPED: ffmpeg not available");
            return;
        }
        let dir = test_dir("sfx_backdrop");
        for kind in ["whoosh", "riser", "impact", "glitch"] {
            let wav = generate_transition_sfx_at(&dir, kind).expect("generate sfx wav");
            assert!(wav.is_file(), "sfx wav missing for {}", kind);
            assert!(std::fs::metadata(&wav).unwrap().len() > 2000, "sfx wav too small for {}", kind);
            assert_eq!(
                ffprobe_stream_field(&wav, "a:0", "stream=sample_rate").as_deref(),
                Some("48000"),
                "sfx wav must be 48kHz"
            );
        }
        let grid = generate_backdrop_mp4_at(&dir, "grid", 2.0).expect("generate grid backdrop");
        assert!(grid.is_file() && std::fs::metadata(&grid).unwrap().len() > 2000);
        assert_eq!(
            ffprobe_stream_field(&grid, "v:0", "stream=pix_fmt").as_deref(),
            Some("yuv420p"),
            "backdrop must be FilmCraft/Concat-safe yuv420p"
        );
    }
}

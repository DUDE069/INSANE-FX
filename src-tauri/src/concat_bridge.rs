//! Concat desktop editor JSON-RPC bridge (verified against `jub0t/Concat`).
//!
//! Discovers a running Concat instance via `%APPDATA%\concat\automation.json`
//! (or `%LOCALAPPDATA%\concat\automation.json` / `CONCAT_AUTOMATION_JSON`),
//! authenticates with `{"jsonrpc":"2.0","id":1,"method":"auth","params":{"token":...}}`,
//! and invokes `project.list`, `project.get`, `media.import`, and `edit.apply`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationListing {
    pub version: u32,
    pub address: String,
    pub token: String,
    #[serde(default)]
    pub pid: u32,
    #[serde(default)]
    pub concat: String,
    #[serde(default)]
    pub api_version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcatStatus {
    pub live: bool,
    pub bridge_live: bool,
    pub process_running: bool,
    pub pid: Option<u32>,
    pub address: Option<String>,
    pub version: Option<String>,
    pub api_version: Option<String>,
    pub active_project: Option<String>,
    pub discovery_path: Option<String>,
    pub config_path_checked: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcatImportResult {
    pub imported: bool,
    pub project_path: Option<String>,
    pub file_path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcatApplyResult {
    pub applied: bool,
    pub offline: bool,
    pub effect_id: String,
    pub concat_id: String,
    pub kind: String,
    pub project_path: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcatImportPayload {
    pub file_path: String,
    #[serde(default)]
    pub project_path: Option<String>,
}

pub enum ConcatMappedOp {
    Transition { id: &'static str, name: &'static str, default_dur: f64 },
    EffectLayer { id: &'static str, name: &'static str, default_dur: f64 },
}

/// Map INSANE-EFFECTS catalog/preset IDs to real `concat.*` package IDs from `jub0t/Concat`.
pub fn map_to_concat_op(effect_id: &str) -> Option<ConcatMappedOp> {
    let id = effect_id.trim().to_ascii_lowercase();
    match id.as_str() {
        // Native Transitions (addTransitionClip)
        "viral_whip_pan_left" | "viral_whip_pan_right" | "viral_whip_pan_up" | "viral_whip_pan_down"
        | "p1_whip_pan_left" | "p1_whip_pan_right" => {
            Some(ConcatMappedOp::Transition { id: "concat.whip-pan", name: "Whip Pan", default_dur: 0.35 })
        }
        "fc_smooth_zoom_in" | "fc_smooth_zoom_out" | "viral_cross_zoom" | "p1_cross_zoom" => {
            Some(ConcatMappedOp::Transition { id: "concat.zoom-transition", name: "Cross Zoom", default_dur: 0.35 })
        }
        "viral_zoom_blur" | "p1_zoom_blur" => {
            Some(ConcatMappedOp::Transition { id: "concat.zoom-blur-transition", name: "Zoom Blur", default_dur: 0.35 })
        }
        "fc_swish_rotation" | "viral_spin_zoom" => {
            Some(ConcatMappedOp::Transition { id: "concat.spin", name: "Spin", default_dur: 0.4 })
        }
        "fc_exposure_dip" | "viral_white_flash" | "p1_flash" | "p0_dip_white" => {
            Some(ConcatMappedOp::Transition { id: "concat.flash-transition", name: "Flash", default_dur: 0.25 })
        }
        "p0_dip_black" => {
            Some(ConcatMappedOp::Transition { id: "concat.fade-black", name: "Fade Black", default_dur: 0.6 })
        }
        "p0_cross_dissolve" => {
            Some(ConcatMappedOp::Transition { id: "concat.dissolve", name: "Dissolve", default_dur: 0.5 })
        }
        "viral_luma_fade" => {
            Some(ConcatMappedOp::Transition { id: "concat.luma-wipe", name: "Luma Fade", default_dur: 0.6 })
        }
        "viral_film_burn" | "p1_light_leak" => {
            Some(ConcatMappedOp::Transition { id: "concat.light-leak-transition", name: "Light Leak", default_dur: 0.5 })
        }
        "fc_match_cut_slide" | "viral_smooth_slide" | "p0_slide_left" | "p0_slide_right" | "p0_slide_up" | "p0_slide_down" => {
            Some(ConcatMappedOp::Transition { id: "concat.slide", name: "Slide", default_dur: 0.4 })
        }
        "p0_push" => {
            Some(ConcatMappedOp::Transition { id: "concat.push", name: "Push", default_dur: 0.45 })
        }
        "p0_wipe_linear" => {
            Some(ConcatMappedOp::Transition { id: "concat.linear-wipe", name: "Linear Wipe", default_dur: 0.5 })
        }
        "p0_wipe_radial" => {
            Some(ConcatMappedOp::Transition { id: "concat.clock-wipe", name: "Clock Wipe", default_dur: 0.5 })
        }
        "viral_rgb_glitch" | "p1_glitch_rgb_split" => {
            Some(ConcatMappedOp::Transition { id: "concat.rgb-split-wipe", name: "RGB Glitch", default_dur: 0.3 })
        }
        "fc_lens_distortion_warp" | "viral_prism_warp" => {
            Some(ConcatMappedOp::Transition { id: "concat.glitch-warp", name: "Distortion Warp", default_dur: 0.4 })
        }
        "viral_shake_cut" => {
            Some(ConcatMappedOp::Transition { id: "concat.prism-shake", name: "Shake Cut", default_dur: 0.35 })
        }

        // Native Clip / Adjustment Layer Effects (addLayerClip)
        "fc_beat_camera_shake" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.beat-shake", name: "Beat Shake", default_dur: 1.5 })
        }
        "viral_impact_shake" | "viral_spin_impact" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.impact", name: "Impact Hit", default_dur: 0.8 })
        }
        "viral_earthquake" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.prism-shake", name: "Earthquake", default_dur: 1.2 })
        }
        "p1_shake" | "transform_camera_shake" | "transform_wiggle" | "viral_handheld_drift" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.shake", name: "Camera Shake", default_dur: 2.0 })
        }
        "viral_punch_zoom" | "viral_zoom_in" | "viral_zoom_out" | "p0_scale" | "viral_bounce_pop"
        | "viral_elastic_pop" | "fc_speed_ramp_expo_out" | "fc_speed_ramp_overshoot" | "fc_speed_ramp_snappy"
        | "viral_velocity_ramp" | "fc_parallax_zoom" | "viral_ken_burns" | "transform_zoom_in" | "transform_zoom_out" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.zoom-pulse", name: "Motion Zoom", default_dur: 1.0 })
        }
        "p0_rotation" | "transform_spin" | "transform_3d_rotate" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.spin", name: "Spin Motion", default_dur: 0.6 })
        }
        "fc_deep_glow" | "glow_standard" | "glow_edge" | "glow_halo" | "glow_light_burst" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.glow", name: "Glow", default_dur: 2.0 })
        }
        "viral_pro_mist" | "glow_neon" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.luminous", name: "Pro-Mist / Neon", default_dur: 2.0 })
        }
        "viral_chromatic" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.chromatic-aberration", name: "Chromatic Aberration", default_dur: 1.5 })
        }
        "fc_halation" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.halation", name: "Halation", default_dur: 2.0 })
        }
        "viral_vhs" | "glitch_vhs" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.vhs", name: "VHS Retro", default_dur: 2.5 })
        }
        "viral_crt" | "glitch_scanlines" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.crt", name: "CRT Scanlines", default_dur: 2.5 })
        }
        "viral_digital_glitch" | "glitch_digital" | "glitch_rgb" | "glitch_distortion" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.glitch", name: "Digital Glitch", default_dur: 0.8 })
        }
        "viral_35mm_grain" | "noise_film_grain" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.film-grain", name: "35mm Grain", default_dur: 3.0 })
        }
        "fc_film_grain_vignette" | "viral_cine_vignette" | "noise_vignette" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.vignette", name: "Cinematic Vignette", default_dur: 3.0 })
        }
        "fc_focus_pull" | "viral_dreamy_focus" | "blur_gaussian" | "blur_bokeh" | "blur_lens" | "blur_focus_" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.gaussian-blur", name: "Focus Blur", default_dur: 1.5 })
        }
        "p1_motion_blur" | "blur_motion" | "blur_direction" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.motion-blur", name: "Motion Blur", default_dur: 1.5 })
        }
        "fc_twitch_strobe" | "time_strobe" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.strobe", name: "Strobe", default_dur: 1.0 })
        }
        "viral_flicker" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.flicker", name: "Flicker", default_dur: 1.0 })
        }
        "fc_turbulent_heat_displace" | "dist_wave_warp" | "dist_turbulent" | "dist_ripple" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.displace", name: "Heat Displace", default_dur: 1.5 })
        }
        "dist_fisheye" | "dist_barrel" | "dist_spherize" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.fisheye", name: "Fisheye Lens", default_dur: 2.0 })
        }
        "viral_neon_edge" => {
            Some(ConcatMappedOp::EffectLayer { id: "concat.neon", name: "Neon Edge", default_dur: 2.0 })
        }
        _ => {
            if id.contains("whip") {
                Some(ConcatMappedOp::Transition { id: "concat.whip-pan", name: "Whip Pan", default_dur: 0.35 })
            } else if id.contains("zoom") {
                Some(ConcatMappedOp::EffectLayer { id: "concat.zoom-pulse", name: "Zoom", default_dur: 1.0 })
            } else if id.contains("shake") {
                Some(ConcatMappedOp::EffectLayer { id: "concat.shake", name: "Shake", default_dur: 1.5 })
            } else if id.contains("glitch") {
                Some(ConcatMappedOp::EffectLayer { id: "concat.glitch", name: "Glitch", default_dur: 0.8 })
            } else if id.contains("blur") {
                Some(ConcatMappedOp::EffectLayer { id: "concat.gaussian-blur", name: "Blur", default_dur: 1.5 })
            } else if id.contains("glow") {
                Some(ConcatMappedOp::EffectLayer { id: "concat.glow", name: "Glow", default_dur: 2.0 })
            } else if id.contains("flash") {
                Some(ConcatMappedOp::Transition { id: "concat.flash-transition", name: "Flash", default_dur: 0.25 })
            } else {
                None
            }
        }
    }
}

pub fn candidate_discovery_paths() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(explicit) = std::env::var("CONCAT_AUTOMATION_JSON") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            out.push(PathBuf::from(trimmed));
        }
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let base = PathBuf::from(appdata);
        // Official Windows AppDirs::locate() path in jub0t/Concat (`IDENTIFIER = "app.concat.editor"`)
        out.push(base.join("app.concat.editor").join("automation.json"));
        out.push(base.join("org.standalones.concat").join("automation.json"));
        out.push(base.join("concat").join("automation.json"));
        out.push(base.join("Concat").join("automation.json"));
        out.push(base.join("concat").join("config").join("automation.json"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let base = PathBuf::from(local);
        out.push(base.join("app.concat.editor").join("automation.json"));
        out.push(base.join("concat").join("automation.json"));
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let cfg = PathBuf::from(&home).join(".config");
        out.push(cfg.join("app.concat.editor").join("automation.json"));
        out.push(cfg.join("concat").join("automation.json"));
    }
    out
}

pub fn format_checked_paths(paths: &[PathBuf]) -> String {
    paths
        .iter()
        .take(4)
        .map(|p| p.to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("; ")
}

pub fn read_discovery_listing_from(paths: &[PathBuf]) -> Option<(PathBuf, AutomationListing)> {
    if let (Ok(addr), Ok(token)) = (std::env::var("CONCAT_API_ADDRESS"), std::env::var("CONCAT_API_TOKEN")) {
        let a = addr.trim();
        let t = token.trim();
        if !a.is_empty() && !t.is_empty() {
            return Some((
                PathBuf::from("env:CONCAT_API_ADDRESS"),
                AutomationListing {
                    version: 1,
                    address: a.to_string(),
                    token: t.to_string(),
                    pid: 0,
                    concat: String::new(),
                    api_version: String::new(),
                },
            ));
        }
    }
    for path in paths {
        if !path.is_file() {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(listing) = serde_json::from_str::<AutomationListing>(&raw) else {
            continue;
        };
        if listing.version == 1 && !listing.address.trim().is_empty() {
            return Some((path.clone(), listing));
        }
    }
    None
}

pub fn read_discovery_listing() -> Option<(PathBuf, AutomationListing)> {
    read_discovery_listing_from(&candidate_discovery_paths())
}

pub fn is_concat_live() -> bool {
    let Some((_p, listing)) = read_discovery_listing() else {
        return false;
    };
    connect_authenticated(&listing).is_ok()
}

fn rpc_exchange(
    reader: &mut BufReader<TcpStream>,
    writer: &mut TcpStream,
    id: u64,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });
    let mut line = serde_json::to_string(&req).map_err(|e| e.to_string())?;
    line.push('\n');
    writer
        .write_all(line.as_bytes())
        .map_err(|e| format!("Concat write error: {}", e))?;
    writer.flush().map_err(|e| format!("Concat flush error: {}", e))?;

    loop {
        let mut resp_line = String::new();
        let n = reader
            .read_line(&mut resp_line)
            .map_err(|e| format!("Concat read error: {}", e))?;
        if n == 0 {
            return Err("Concat closed connection".to_string());
        }
        let trimmed = resp_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let val: Value = serde_json::from_str(trimmed)
            .map_err(|e| format!("Invalid Concat JSON-RPC reply: {}", e))?;
        if val.get("id").is_none() {
            continue;
        }
        if let Some(err) = val.get("error") {
            let msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("Concat RPC error");
            return Err(msg.to_string());
        }
        return Ok(val.get("result").cloned().unwrap_or(Value::Null));
    }
}

fn connect_authenticated(listing: &AutomationListing) -> Result<(BufReader<TcpStream>, TcpStream), String> {
    let addr: SocketAddr = listing
        .address
        .parse()
        .map_err(|e| format!("Invalid Concat address '{}': {}", listing.address, e))?;
    if !addr.ip().is_loopback() {
        return Err(format!("Refusing non-loopback Concat address: {}", addr));
    }
    let stream = TcpStream::connect_timeout(&addr, Duration::from_millis(80))
        .map_err(|e| format!("Concat offline at {}: {}", addr, e))?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(4)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(4)));
    let mut writer = stream.try_clone().map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(stream);
    let _ = rpc_exchange(&mut reader, &mut writer, 1, "auth", json!({ "token": listing.token }))?;
    Ok((reader, writer))
}

fn resolve_target_project(
    reader: &mut BufReader<TcpStream>,
    writer: &mut TcpStream,
    explicit: Option<String>,
) -> Result<String, String> {
    match explicit {
        Some(p) if !p.trim().is_empty() => Ok(p),
        _ => {
            let projects = rpc_exchange(reader, writer, 2, "project.list", json!({}))?;
            projects
                .as_array()
                .and_then(|arr| arr.first())
                .and_then(|item| item.get("path").and_then(|p| p.as_str()))
                .map(|s| s.to_string())
                .ok_or_else(|| "No open/recent project found in Concat (`project.list` empty)".to_string())
        }
    }
}

/// Extract the best start/cut time from `project.get` (`EditorView`), defaulting cleanly to 0.0.
fn find_timeline_target_seconds(project_view: &Value, is_transition: bool, dur: f64) -> f64 {
    let timelines = project_view
        .get("project")
        .and_then(|p| p.get("timelines"))
        .and_then(|t| t.as_array());
    let active_id = project_view
        .get("project")
        .and_then(|p| p.get("activeTimelineId"))
        .and_then(|v| v.as_str());
    let tl = timelines.and_then(|arr| {
        if let Some(id) = active_id {
            arr.iter().find(|t| t.get("id").and_then(|v| v.as_str()) == Some(id))
        } else {
            arr.first()
        }
    });
    if let Some(tl) = tl {
        if let Some(clips) = tl.get("clips").and_then(|c| c.as_array()) {
            let video_clips: Vec<&Value> = clips
                .iter()
                .filter(|c| c.get("kind").and_then(|k| k.as_str()).unwrap_or("video") == "video")
                .collect();
            if is_transition && video_clips.len() >= 2 {
                if let Some(cut_start) = video_clips[1].get("start").and_then(|s| s.as_f64()) {
                    return (cut_start - dur * 0.5).max(0.0);
                }
            }
            if let Some(first_start) = video_clips.first().and_then(|c| c.get("start")).and_then(|s| s.as_f64()) {
                return first_start.max(0.0);
            }
        }
    }
    0.0
}

pub fn build_edit_apply_command(
    effect_id: &str,
    start_sec: f64,
    duration_sec: Option<f64>,
    _sliders: &HashMap<String, f64>,
) -> Option<(Value, &'static str, &'static str)> {
    let mapped = map_to_concat_op(effect_id)?;
    match mapped {
        ConcatMappedOp::Transition { id, name, default_dur } => {
            let dur = duration_sec.unwrap_or(default_dur).clamp(0.15, 2.5);
            Some((
                json!({
                    "op": "addTransitionClip",
                    "start": start_sec.max(0.0),
                    "transitionId": id,
                    "name": name,
                    "duration": dur
                }),
                id,
                "transition",
            ))
        }
        ConcatMappedOp::EffectLayer { id, name, default_dur } => {
            let dur = duration_sec.unwrap_or(default_dur).clamp(0.2, 10.0);
            Some((
                json!({
                    "op": "addLayerClip",
                    "start": start_sec.max(0.0),
                    "effectId": id,
                    "name": name,
                    "duration": dur
                }),
                id,
                "effect_layer",
            ))
        }
    }
}

#[tauri::command]
pub fn concat_status() -> ConcatStatus {
    let candidates = candidate_discovery_paths();
    let checked = format_checked_paths(&candidates);
    let detected_pid = crate::drag_out::find_running_process_pid(&["concat.exe", "concat-studio.exe"]);
    let Some((path, listing)) = read_discovery_listing_from(&candidates) else {
        let proc_running = detected_pid.is_some();
        let reason = if proc_running {
            "Concat is running, but automation.json was not found — enable Settings > Automation > Scripts and apps in Concat".to_string()
        } else {
            "Concat is not running — open Concat or drop a Visual Overlay card".to_string()
        };
        return ConcatStatus {
            live: false,
            bridge_live: false,
            process_running: proc_running,
            pid: detected_pid,
            address: None,
            version: None,
            api_version: None,
            active_project: None,
            discovery_path: None,
            config_path_checked: checked,
            reason,
        };
    };
    let disc_str = path.to_string_lossy().into_owned();
    let listing_pid = if listing.pid > 0 { Some(listing.pid) } else { detected_pid };
    match connect_authenticated(&listing) {
        Ok((mut reader, mut writer)) => {
            let projects = rpc_exchange(&mut reader, &mut writer, 2, "project.list", json!({})).ok();
            let active_project = projects
                .as_ref()
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|item| item.get("path").and_then(|p| p.as_str()))
                .map(|s| s.to_string());
            ConcatStatus {
                live: true,
                bridge_live: true,
                process_running: true,
                pid: listing_pid,
                address: Some(listing.address),
                version: if listing.concat.is_empty() { None } else { Some(listing.concat) },
                api_version: if listing.api_version.is_empty() { None } else { Some(listing.api_version) },
                active_project,
                discovery_path: Some(disc_str.clone()),
                config_path_checked: disc_str,
                reason: "Concat JSON-RPC bridge connected".to_string(),
            }
        }
        Err(reason) => {
            let msg = if detected_pid.is_some() {
                format!("Concat is running (PID {}), bridge unreachable ({}) — enable Automation Server in Concat Settings", detected_pid.unwrap(), reason)
            } else {
                format!("Stale automation.json ({}); open Concat to reconnect", reason)
            };
            ConcatStatus {
                live: false,
                bridge_live: false,
                process_running: detected_pid.is_some(),
                pid: detected_pid.or(listing_pid),
                address: Some(listing.address),
                version: if listing.concat.is_empty() { None } else { Some(listing.concat) },
                api_version: if listing.api_version.is_empty() { None } else { Some(listing.api_version) },
                active_project: None,
                discovery_path: Some(disc_str.clone()),
                config_path_checked: disc_str,
                reason: msg,
            }
        }
    }
}

#[tauri::command]
pub fn concat_import_media(file_path: String, project_path: Option<String>) -> Result<ConcatImportResult, String> {
    if !Path::new(&file_path).is_file() {
        return Err(format!("Media file does not exist: {}", file_path));
    }
    let Some((_disc, listing)) = read_discovery_listing() else {
        return Ok(ConcatImportResult {
            imported: false,
            project_path: None,
            file_path: file_path.clone(),
            message: format!("Concat offline — file ready to drag into Concat: {}", file_path),
        });
    };
    let (mut reader, mut writer) = connect_authenticated(&listing)?;
    let target_project = resolve_target_project(&mut reader, &mut writer, project_path)?;
    let _ = rpc_exchange(
        &mut reader,
        &mut writer,
        3,
        "media.import",
        json!({ "path": target_project, "file": file_path }),
    )?;
    Ok(ConcatImportResult {
        imported: true,
        project_path: Some(target_project.clone()),
        file_path: file_path.clone(),
        message: format!("Imported into Concat project ({})", target_project),
    })
}

#[tauri::command]
pub fn concat_apply_effect(
    effect_id: String,
    sliders: Option<HashMap<String, f64>>,
    duration_sec: Option<f64>,
    position_sec: Option<f64>,
    project_path: Option<String>,
) -> Result<ConcatApplyResult, String> {
    let Some(mapped) = map_to_concat_op(&effect_id) else {
        return Err(format!(
            "'{}' has no native Concat preset — drag a Visual Overlay card or use FilmCraft",
            effect_id
        ));
    };
    let is_transition = matches!(mapped, ConcatMappedOp::Transition { .. });
    let preview_dur = duration_sec.unwrap_or(match mapped {
        ConcatMappedOp::Transition { default_dur, .. } => default_dur,
        ConcatMappedOp::EffectLayer { default_dur, .. } => default_dur,
    });

    let Some((_disc, listing)) = read_discovery_listing() else {
        return Ok(ConcatApplyResult {
            applied: false,
            offline: true,
            effect_id,
            concat_id: match mapped {
                ConcatMappedOp::Transition { id, .. } | ConcatMappedOp::EffectLayer { id, .. } => id.to_string(),
            },
            kind: if is_transition { "transition".into() } else { "effect_layer".into() },
            project_path: None,
            message: "Open Concat or FilmCraft to apply native transitions, or drop a Visual Overlay card".to_string(),
        });
    };

    let (mut reader, mut writer) = connect_authenticated(&listing)?;
    let target_project = resolve_target_project(&mut reader, &mut writer, project_path)?;
    let start_sec = match position_sec {
        Some(pos) if pos >= 0.0 => pos,
        _ => {
            let view = rpc_exchange(&mut reader, &mut writer, 3, "project.get", json!({ "path": target_project }))
                .unwrap_or(Value::Null);
            find_timeline_target_seconds(&view, is_transition, preview_dur)
        }
    };

    let slider_map = sliders.unwrap_or_default();
    let (cmd, concat_id, kind) = build_edit_apply_command(&effect_id, start_sec, duration_sec, &slider_map)
        .ok_or_else(|| format!("Unsupported Concat mapping for {}", effect_id))?;

    let _ = rpc_exchange(
        &mut reader,
        &mut writer,
        4,
        "edit.apply",
        json!({ "path": target_project, "command": cmd }),
    )?;

    Ok(ConcatApplyResult {
        applied: true,
        offline: false,
        effect_id,
        concat_id: concat_id.to_string(),
        kind: kind.to_string(),
        project_path: Some(target_project.clone()),
        message: format!("✓ Applied {} ({}) in Concat at {:.2}s", concat_id, kind, start_sec),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn concat_import_payload_uses_camel_case_file_path() {
        let raw = r#"{"filePath":"D:\\tmp\\glow.mov","projectPath":"D:\\Proj"}"#;
        let parsed: ConcatImportPayload = serde_json::from_str(raw).expect("camelCase filePath must deserialize");
        assert_eq!(parsed.file_path, "D:\\tmp\\glow.mov");
        assert_eq!(parsed.project_path.as_deref(), Some("D:\\Proj"));
    }

    #[test]
    fn concat_edit_apply_builds_valid_transition_and_effect_commands() {
        let (tr_cmd, tr_id, tr_kind) = build_edit_apply_command(
            "viral_whip_pan_left",
            2.5,
            Some(0.35),
            &HashMap::new(),
        )
        .expect("whip pan maps to Concat");
        assert_eq!(tr_id, "concat.whip-pan");
        assert_eq!(tr_kind, "transition");
        assert_eq!(tr_cmd["op"], "addTransitionClip");
        assert_eq!(tr_cmd["transitionId"], "concat.whip-pan");
        assert_eq!(tr_cmd["start"], 2.5);

        let (fx_cmd, fx_id, fx_kind) = build_edit_apply_command(
            "fc_beat_camera_shake",
            1.0,
            Some(1.5),
            &HashMap::new(),
        )
        .expect("beat shake maps to Concat");
        assert_eq!(fx_id, "concat.beat-shake");
        assert_eq!(fx_kind, "effect_layer");
        assert_eq!(fx_cmd["op"], "addLayerClip");
        assert_eq!(fx_cmd["effectId"], "concat.beat-shake");
    }

    #[test]
    fn concat_candidate_paths_include_app_concat_editor_appdata() {
        let paths = candidate_discovery_paths();
        let joined: Vec<String> = paths.iter().map(|p| p.to_string_lossy().to_ascii_lowercase()).collect();
        if std::env::var_os("APPDATA").is_some() {
            assert!(
                joined.iter().any(|p| p.ends_with("app.concat.editor\\automation.json") || p.ends_with("app.concat.editor/automation.json")),
                "Must inspect %APPDATA%\\app.concat.editor\\automation.json, got: {:?}",
                joined
            );
        }
    }

    #[test]
    fn concat_status_offline_completes_under_150ms() {
        // Bind & close an ephemeral loopback port so we have a guaranteed closed address
        let closed_port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let tmp = std::env::temp_dir().join(format!("insane-fx-concat-closed-{}.json", std::process::id()));
        let _ = std::fs::write(
            &tmp,
            format!(r#"{{"version":1,"address":"127.0.0.1:{}","token":"x","pid":999999}}"#, closed_port),
        );
        let listing: AutomationListing = serde_json::from_str(&std::fs::read_to_string(&tmp).unwrap()).unwrap();
        let t0 = std::time::Instant::now();
        let res = connect_authenticated(&listing);
        let elapsed_ms = t0.elapsed().as_millis();
        let _ = std::fs::remove_file(&tmp);
        assert!(res.is_err());
        assert!(elapsed_ms < 150, "Offline Concat probe took {}ms (>= 150ms)", elapsed_ms);
    }

    #[test]
    fn concat_json_rpc_auth_media_import_and_edit_apply_roundtrip() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();

        let srv = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut writer = stream.try_clone().unwrap();
            let mut reader = BufReader::new(stream);
            for expected in ["auth", "project.list", "media.import", "edit.apply"] {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let req: Value = serde_json::from_str(line.trim()).unwrap();
                assert_eq!(req["method"], expected);
                if expected == "edit.apply" {
                    assert_eq!(req["params"]["command"]["op"], "addTransitionClip");
                    assert_eq!(req["params"]["command"]["transitionId"], "concat.whip-pan");
                }
                let result = match expected {
                    "auth" => json!({ "ok": true }),
                    "project.list" => json!([{ "path": "D:\\Projects\\DemoConcat" }]),
                    "media.import" => json!({ "ok": true }),
                    "edit.apply" => json!({ "canUndo": true }),
                    _ => Value::Null,
                };
                let reply = json!({ "jsonrpc": "2.0", "id": req["id"], "result": result });
                writeln!(writer, "{}", reply).unwrap();
                writer.flush().unwrap();
            }
        });

        let listing = AutomationListing {
            version: 1,
            address: addr.to_string(),
            token: "test-token".to_string(),
            pid: 1234,
            concat: "0.2.7".to_string(),
            api_version: "0.2".to_string(),
        };
        let (mut reader, mut writer) = connect_authenticated(&listing).expect("connect & auth");
        let projects = rpc_exchange(&mut reader, &mut writer, 2, "project.list", json!({})).unwrap();
        let proj_path = projects[0]["path"].as_str().unwrap().to_string();
        assert_eq!(proj_path, "D:\\Projects\\DemoConcat");
        let imported = rpc_exchange(
            &mut reader,
            &mut writer,
            3,
            "media.import",
            json!({ "path": proj_path, "file": "C:\\tmp\\glow.mov" }),
        )
        .unwrap();
        assert_eq!(imported["ok"], true);
        let (cmd, _, _) = build_edit_apply_command("viral_whip_pan_left", 1.2, Some(0.35), &HashMap::new()).unwrap();
        let applied = rpc_exchange(
            &mut reader,
            &mut writer,
            4,
            "edit.apply",
            json!({ "path": proj_path, "command": cmd }),
        )
        .unwrap();
        assert_eq!(applied["canUndo"], true);
        srv.join().unwrap();
    }
}

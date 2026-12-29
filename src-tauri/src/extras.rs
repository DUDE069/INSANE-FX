//! User-data helpers for INSANE-FX (clean-room extension).
//!
//! - Graph presets (`.insanegraph`) under `%LOCALAPPDATA%\INSANE-FX\presets\`
//!   with DEF / BASE / MINE layers.
//! - Clipboard image paste target `%LOCALAPPDATA%\INSANE-FX\pasted\*.png`.
//! - Workspace notes / todos under `%LOCALAPPDATA%\INSANE-APPS\`.
//!
//! Everything is plain JSON/markdown on disk; no telemetry, no network.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

fn local_app_data() -> PathBuf {
    std::env::var("LOCALAPPDATA")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir())
}

pub fn fx_root_dir() -> PathBuf {
    local_app_data().join("INSANE-FX")
}

pub fn fx_curves_dir() -> PathBuf {
    fx_root_dir().join("curves")
}

pub fn fx_presets_dir() -> PathBuf {
    fx_root_dir().join("presets")
}

pub fn fx_user_presets_dir() -> PathBuf {
    fx_presets_dir().join("user")
}

pub fn fx_pasted_dir() -> PathBuf {
    local_app_data().join("INSANE-FX").join("pasted-images")
}

pub fn workspace_dir() -> PathBuf {
    local_app_data().join("INSANE-APPS")
}

fn sanitize_file_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned
        .trim_matches(|c| c == '.' || c == '_' || c == ' ')
        .to_string();
    if trimmed.is_empty() {
        "untitled".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

/* ------------------------------ graph presets ----------------------------- */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphPresetEntry {
    pub name: String,
    pub path: String,
    pub layer: String,
    pub size: u64,
}

#[tauri::command]
pub fn save_graph_preset(
    name: String,
    layer: Option<String>,
    content: String,
) -> Result<String, String> {
    if content.len() > 2_000_000 {
        return Err("graph preset too large (max 2 MB)".to_string());
    }
    let layer = layer.unwrap_or_else(|| "mine".to_string());
    let layer_dir = fx_curves_dir().join(sanitize_file_stem(&layer.to_ascii_lowercase()));
    std::fs::create_dir_all(&layer_dir).map_err(|e| format!("create curves dir: {}", e))?;
    let stem = sanitize_file_stem(&name);
    let file_name = if stem.ends_with(".insanegraph") {
        stem
    } else {
        format!("{}.insanegraph", stem)
    };
    let path = layer_dir.join(file_name);
    std::fs::write(&path, content).map_err(|e| format!("write graph preset: {}", e))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn load_graph_preset(path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    let canonical = p
        .canonicalize()
        .map_err(|e| format!("preset not found: {}", e))?;
    let under_curves = fx_curves_dir()
        .canonicalize()
        .map(|r| canonical.starts_with(&r))
        .unwrap_or(false);
    let under_legacy = fx_presets_dir()
        .canonicalize()
        .map(|r| canonical.starts_with(&r))
        .unwrap_or(false);
    if !under_curves && !under_legacy {
        return Err("preset path must live under INSANE-FX curves or presets dir".to_string());
    }
    let meta = std::fs::metadata(&canonical).map_err(|e| e.to_string())?;
    if meta.len() > 2_000_000 {
        return Err("graph preset too large".to_string());
    }
    std::fs::read_to_string(&canonical).map_err(|e| format!("read graph preset: {}", e))
}

#[tauri::command]
pub fn list_graph_presets() -> Result<Vec<GraphPresetEntry>, String> {
    let mut out = Vec::new();
    for root in [fx_curves_dir(), fx_presets_dir()] {
        if !root.exists() {
            continue;
        }
        if let Ok(layers) = std::fs::read_dir(&root) {
            for layer_entry in layers.flatten() {
                let layer_path = layer_entry.path();
                if !layer_path.is_dir() {
                    continue;
                }
                let layer = layer_entry.file_name().to_string_lossy().to_string();
                if layer == "user" {
                    continue;
                }
                if let Ok(files) = std::fs::read_dir(&layer_path) {
                    for f in files.flatten() {
                        let path = f.path();
                        if path.extension().and_then(|e| e.to_str()) == Some("insanegraph") {
                            let size = f.metadata().map(|m| m.len()).unwrap_or(0);
                            let name = path
                                .file_stem()
                                .map(|s| s.to_string_lossy().to_string())
                                .unwrap_or_default();
                            out.push(GraphPresetEntry {
                                name,
                                path: path.to_string_lossy().to_string(),
                                layer: layer.clone(),
                                size,
                            });
                        }
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| a.layer.cmp(&b.layer).then(a.name.cmp(&b.name)));
    Ok(out)
}

/* ------------------------------ pasted images ----------------------------- */

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    // Strip a data URL prefix if present.
    let body: &[u8] = if let Some(pos) = clean.windows(7).position(|w| w == b"base64,") {
        let start = pos + 7;
        // Re-filter because the prefix contains non-base64 chars like ':' '/'.
        return decode_base64(&String::from_utf8_lossy(&clean[start..]));
    } else {
        &clean
    };
    let val = |c: u8| -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let mut out = Vec::with_capacity(body.len() * 3 / 4);
    let mut acc: u32 = 0;
    let mut bits = 0u32;
    for &c in body {
        if c == b'=' {
            break;
        }
        let Some(v) = val(c) else { continue };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((acc >> bits) & 0xFF) as u8);
        }
    }
    if out.is_empty() {
        return Err("empty image payload".to_string());
    }
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PastedImageInfo {
    pub path: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub bytes: usize,
}

/// Inspect image container magic header & dimensions (PNG / JPEG / WebP).
pub fn inspect_image_bytes(bytes: &[u8]) -> Result<(&'static str, u32, u32), String> {
    if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" && &bytes[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w == 0 || h == 0 {
            return Err("invalid PNG dimensions (0)".to_string());
        }
        return Ok(("png", w, h));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        if bytes.len() >= 30 && &bytes[12..16] == b"VP8X" {
            let w = 1 + (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
            let h = 1 + (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
            return Ok(("webp", w, h));
        }
        if bytes.len() >= 30 && &bytes[12..16] == b"VP8 " && &bytes[23..26] == b"\x9d\x01\x2a" {
            let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
            let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
            return Ok(("webp", w.max(1), h.max(1)));
        }
        if bytes.len() >= 25 && &bytes[12..16] == b"VP8L" {
            let b0 = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
            let w = (b0 & 0x3FFF) + 1;
            let h = ((b0 >> 14) & 0x3FFF) + 1;
            return Ok(("webp", w, h));
        }
        return Err("unsupported or truncated WebP header".to_string());
    }
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            let marker = bytes[i + 1];
            if marker == 0xD8 || marker == 0xD9 || marker == 0x00 || (0xD0..=0xD7).contains(&marker) {
                i += 2;
                continue;
            }
            let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
            if len < 2 || i + 2 + len > bytes.len() {
                break;
            }
            if matches!(marker, 0xC0 | 0xC1 | 0xC2 | 0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB) {
                let h = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 7], bytes[i + 8]]) as u32;
                if w == 0 || h == 0 {
                    return Err("invalid JPEG dimensions (0)".to_string());
                }
                return Ok(("jpg", w, h));
            }
            i += 2 + len;
        }
        return Err("JPEG missing frame dimensions".to_string());
    }
    Err("unsupported or corrupt image format (expected PNG, JPEG, or WebP)".to_string())
}

#[tauri::command]
pub fn save_pasted_image_checked(
    data_base64: String,
    ext: Option<String>,
) -> Result<PastedImageInfo, String> {
    let bytes = decode_base64(&data_base64)?;
    if bytes.len() > 64 * 1024 * 1024 {
        return Err("pasted image too large (max 64 MB)".to_string());
    }
    let (detected_fmt, width, height) = inspect_image_bytes(&bytes)?;
    let chosen_ext = ext
        .map(|e| sanitize_file_stem(&e.to_ascii_lowercase()))
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp"))
        .unwrap_or_else(|| detected_fmt.to_string());
    let dir = fx_pasted_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create pasted-images dir: {}", e))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("paste-{}.{}", stamp, chosen_ext));
    std::fs::write(&path, &bytes).map_err(|e| format!("write pasted image: {}", e))?;
    Ok(PastedImageInfo {
        path: path.to_string_lossy().to_string(),
        format: detected_fmt.to_string(),
        width,
        height,
        bytes: bytes.len(),
    })
}

/// Persist a pasted clipboard image (validated PNG/JPEG/WebP) to
/// `%LOCALAPPDATA%\INSANE-FX\pasted-images\paste-<timestamp>.<ext>`.
#[tauri::command]
pub fn save_pasted_image(data_base64: String, ext: Option<String>) -> Result<String, String> {
    Ok(save_pasted_image_checked(data_base64, ext)?.path)
}

/* --------------------- workspace notes & atomic state --------------------- */

fn atomic_write_string(path: &std::path::Path, content: &str) -> Result<(), String> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, content).map_err(|e| format!("write temp state: {}", e))?;
    #[cfg(windows)]
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    std::fs::rename(&tmp, path).map_err(|e| format!("commit atomic state: {}", e))
}

#[tauri::command]
pub fn save_workspace_state(state: serde_json::Value) -> Result<String, String> {
    let text = serde_json::to_string_pretty(&state).map_err(|e| e.to_string())?;
    if text.len() > 2_000_000 {
        return Err("workspace state too large (max 2 MB)".to_string());
    }
    let dir = workspace_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create workspace dir: {}", e))?;
    let path = dir.join("workspace-state.json");
    atomic_write_string(&path, &text)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn load_workspace_state() -> Result<serde_json::Value, String> {
    let path = workspace_dir().join("workspace-state.json");
    if !path.exists() {
        return Ok(serde_json::json!({}));
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("read workspace state: {}", e))?;
    Ok(serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({})))
}

#[tauri::command]
pub fn save_workspace_notes(content: String) -> Result<String, String> {
    if content.len() > 1_000_000 {
        return Err("notes too large (max 1 MB)".to_string());
    }
    let dir = workspace_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create workspace dir: {}", e))?;
    let path = dir.join("fx-notes.json");
    atomic_write_string(&path, &content)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn load_workspace_notes() -> Result<String, String> {
    let path = workspace_dir().join("fx-notes.json");
    if !path.exists() {
        return Ok("{}".to_string());
    }
    std::fs::read_to_string(&path).map_err(|e| format!("read notes: {}", e))
}

/* --------------------- user preferences & versioned presets ---------------- */

fn migrate_user_preset_value(mut val: serde_json::Value) -> Result<serde_json::Value, String> {
    let obj = val
        .as_object_mut()
        .ok_or_else(|| "user preset must be a JSON object".to_string())?;
    let id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "user preset missing 'id'".to_string())?
        .to_string();
    obj.insert("id".to_string(), serde_json::Value::String(id));
    if !obj.get("version").and_then(|v| v.as_u64()).is_some() {
        obj.insert("version".to_string(), serde_json::json!(1));
    }
    if !obj.get("requires").map(|v| v.is_array()).unwrap_or(false) {
        obj.insert("requires".to_string(), serde_json::json!([]));
    }
    if !obj.get("license").and_then(|v| v.as_str()).is_some() {
        obj.insert("license".to_string(), serde_json::json!("user-custom"));
    }
    Ok(val)
}

#[tauri::command]
pub fn load_fx_preferences() -> Result<serde_json::Value, String> {
    let path = fx_root_dir().join("preferences.json");
    if !path.exists() {
        return Ok(serde_json::json!({ "favorites": [], "recents": [], "reducedFlash": false }));
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("read preferences: {}", e))?;
    Ok(serde_json::from_str(&raw).unwrap_or_else(|_| {
        serde_json::json!({ "favorites": [], "recents": [], "reducedFlash": false })
    }))
}

#[tauri::command]
pub fn save_fx_preferences(prefs: serde_json::Value) -> Result<(), String> {
    let dir = fx_root_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create fx root dir: {}", e))?;
    let path = dir.join("preferences.json");
    let text = serde_json::to_string_pretty(&prefs).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("write preferences: {}", e))
}

#[tauri::command]
pub fn save_user_preset(preset: serde_json::Value) -> Result<String, String> {
    let migrated = migrate_user_preset_value(preset)?;
    let id = migrated["id"].as_str().unwrap_or("custom").to_string();
    let dir = fx_user_presets_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create user presets dir: {}", e))?;
    let path = dir.join(format!("{}.json", sanitize_file_stem(&id)));
    let text = serde_json::to_string_pretty(&migrated).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("write user preset: {}", e))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn list_user_presets() -> Result<Vec<serde_json::Value>, String> {
    let dir = fx_user_presets_dir();
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let entries = std::fs::read_dir(&dir).map_err(|e| format!("read user presets: {}", e))?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) == Some("json") {
            if let Ok(raw) = std::fs::read_to_string(&p) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Ok(migrated) = migrate_user_preset_value(val) {
                        out.push(migrated);
                    }
                }
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_path_traversal() {
        assert_eq!(sanitize_file_stem("../../evil"), "evil");
        assert_eq!(sanitize_file_stem("..\\..\\evil"), "evil");
        assert_eq!(sanitize_file_stem("My Curve 01"), "My_Curve_01");
        assert_eq!(sanitize_file_stem(""), "untitled");
    }

    #[test]
    fn base64_decodes_known_bytes() {
        let bytes = decode_base64("SGVsbG8=").unwrap();
        assert_eq!(bytes, b"Hello");
    }

    #[test]
    fn base64_strips_data_url_prefix() {
        let bytes = decode_base64("data:image/png;base64,SGVsbG8=").unwrap();
        assert_eq!(bytes, b"Hello");
    }

    #[test]
    fn base64_rejects_garbage() {
        assert!(decode_base64("====").is_err());
    }

    #[test]
    fn presets_and_paste_dirs_stay_under_local_app_data() {
        let root = local_app_data().join("INSANE-FX");
        assert!(fx_presets_dir().starts_with(&root));
        assert!(fx_curves_dir().starts_with(&root));
        assert!(fx_user_presets_dir().starts_with(&fx_presets_dir()));
        assert!(fx_pasted_dir().starts_with(&root));
        assert!(workspace_dir().ends_with("INSANE-APPS"));
    }

    #[test]
    fn pasted_image_validates_png_dimensions_and_rejects_corrupt() {
        // Minimal valid 16x12 PNG header + IHDR chunk
        let mut hdr = Vec::from(&b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"[..]);
        hdr.extend_from_slice(&16u32.to_be_bytes());
        hdr.extend_from_slice(&12u32.to_be_bytes());
        hdr.extend_from_slice(&[8, 6, 0, 0]);
        let (fmt, w, h) = inspect_image_bytes(&hdr).expect("valid PNG header");
        assert_eq!((fmt, w, h), ("png", 16, 12));
        assert!(inspect_image_bytes(b"not-an-image").is_err());
    }

    #[test]
    fn curve_preset_and_workspace_state_roundtrip() {
        let saved_curve = save_graph_preset(
            "phase3_test_curve".to_string(),
            Some("mine".to_string()),
            r#"{"schema":1,"curve":{"id":"phase3_test_curve"}}"#.to_string(),
        )
        .expect("save curve preset");
        assert!(saved_curve.contains("curves"));
        let loaded = load_graph_preset(saved_curve.clone()).expect("load curve preset");
        assert!(loaded.contains("phase3_test_curve"));
        let _ = std::fs::remove_file(&saved_curve);

        let payload = serde_json::json!({
            "activeTab": "extras",
            "notes": "Phase 3 smoke note",
            "checklist": [{ "id": "c1", "text": "Verify ticks", "done": true }]
        });
        let state_path = save_workspace_state(payload.clone()).expect("save workspace state");
        assert!(state_path.ends_with("workspace-state.json"));
        let loaded_state = load_workspace_state().expect("load workspace state");
        assert_eq!(loaded_state["notes"], "Phase 3 smoke note");
        assert_eq!(loaded_state["checklist"][0]["done"], true);
    }

    #[test]
    fn user_preset_migration_and_roundtrip() {
        let migrated = migrate_user_preset_value(serde_json::json!({
            "id": "custom_whip",
            "name": "Custom Whip",
            "durationSeconds": 0.35
        }))
        .expect("migrate preset");
        assert_eq!(migrated["version"], 1);
        assert!(migrated["requires"].is_array());
        assert_eq!(migrated["license"], "user-custom");
    }
}

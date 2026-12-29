//! Frame-exact GPU -> FFmpeg export bridge (Spec 010 Phase B).
//!
//! The renderer in the webview is the single shared PixiJS canvas from
//! `src/engine/kernels/render.ts`. Each rendered RGBA frame is sent here over
//! Tauri IPC and appended to one raw RGBA stream, which FFmpeg consumes with
//! `-f rawvideo -pix_fmt rgba`. There is no second renderer and no re-derivation
//! of thelook in Rust, so exports are pixel-identical to the live preview.
//!
//! Sessions are kept in one bounded registry and auto-cancelled on overwrite
//! of a finished session; `gpu_export_cancel` removes the raw stream.
use crate::cache;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{LazyLock, Mutex};
use tauri::Manager;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const WINDOWS_CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(WINDOWS_CREATE_NO_WINDOW);
    cmd
}

#[derive(Debug, Clone, Serialize)]
pub struct GpuExportSession {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub frames: u32,
    pub rgba_path: String,
}

struct SessionState {
    width: u32,
    height: u32,
    fps: u32,
    frames: u32,
    rgba: PathBuf,
    done: bool,
}

static SESSIONS: LazyLock<Mutex<HashMap<String, SessionState>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn lock() -> std::sync::MutexGuard<'static, HashMap<String, SessionState>> {
    // Poisoning is impossible in practice; recover rather than crash the app.
    SESSIONS.lock().unwrap_or_else(|e| e.into_inner())
}

fn exports_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("gpu_export: app_cache_dir: {}", e))?
        .join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("gpu_export: mkdir: {}", e))?;
    Ok(dir)
}

fn safe_name(name: &str) -> String {
    let out: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if out.is_empty() {
        "composition".to_string()
    } else {
        out
    }
}

fn ffmpeg(args: &[String]) -> Result<(), String> {
    let output = hidden_command("ffmpeg")
        .args(args)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("gpu_export: ffmpeg spawn failed: {}", e))?;
    if output.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&output.stderr);
        Err(format!(
            "gpu_export: ffmpeg failed ({}): {}",
            output.status,
            err.chars().rev().take(900).collect::<String>().chars().rev().collect::<String>()
        ))
    }
}

fn pix_fmt_for(format: &str) -> Result<&'static str, String> {
    match format.trim().to_ascii_lowercase().as_str() {
        "mp4" | "png" | "cube" => Ok("yuv420p"),
        "webm" => Ok("yuva420p"),
        "mov" | "prores" => Ok("yuva444p10le"),
        other => Err(format!("gpu_export: unsupported format '{}'", other)),
    }
}

fn quality_crf(quality: &str) -> &'static str {
    match quality.trim().to_ascii_lowercase().as_str() {
        "best" => "16",
        "better" => "20",
        _ => "24", // Good
    }
}

/// Begin an RGBA frame session. The raw stream lives under preview-cache so
/// the existing 80 MiB LRU owns its lifetime.
#[tauri::command]
pub fn gpu_export_start(
    _app: tauri::AppHandle,
    width: u32,
    height: u32,
    fps: u32,
    _name: String,
) -> Result<GpuExportSession, String> {
    if !(16..=3840).contains(&width) || !(16..=2160).contains(&height) {
        return Err("gpu_export: dimensions must be 16..=3840 x 16..=2160".into());
    }
    if !(1..=60).contains(&fps) {
        return Err("gpu_export: fps must be 1..=60".into());
    }
    let id = format!("gxp_{}_{}", std::process::id(), uuid::Uuid::new_v4().simple());
    let dir = cache::namespace_dir(&cache::cache_base(), "preview")?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("gpu_export: mkdir: {}", e))?;
    let rgba = dir.join(format!("{}.rgba", id));
    std::fs::write(&rgba, [] as [u8; 0]).map_err(|e| format!("gpu_export: create stream: {}", e))?;
    let mut map = lock();
    // Bound the session registry: abandon any session that never finished.
    while map.len() >= 4 {
        let oldest = map.keys().next().cloned();
        match oldest {
            Some(k) => {
                if let Some(s) = map.remove(&k) {
                    let _ = std::fs::remove_file(&s.rgba);
                }
            }
            None => break,
        }
    }
    map.insert(
        id.clone(),
        SessionState {
            width,
            height,
            fps,
            frames: 0,
            rgba: rgba.clone(),
            done: false,
        },
    );
    crate::app_log::info(
        "gpu_export",
        format!("start session={} {}x{} @{}fps", id, width, height, fps),
    );
    Ok(GpuExportSession {
        id,
        width,
        height,
        fps,
        frames: 0,
        rgba_path: rgba.to_string_lossy().into_owned(),
    })
}

/// Append one RGBA frame (base64, w*h*4 bytes).
#[tauri::command]
pub fn gpu_export_frame(id: String, rgba_base64: String) -> Result<u32, String> {
    let bytes = cache::base64_decode(&rgba_base64)?;
    let (w, h) = {
        let map = lock();
        let s = map.get(&id).ok_or_else(|| format!("gpu_export: unknown session '{}'", id))?;
        if s.done {
            return Err("gpu_export: session already finished".into());
        }
        (s.width, s.height)
    };
    let expected = (w as usize) * (h as usize) * 4;
    if bytes.len() != expected {
        return Err(format!(
            "gpu_export: frame was {} bytes, expected {} ({}x{} rgba)",
            bytes.len(),
            expected,
            w,
            h
        ));
    }
    let path = {
        let map = lock();
        map.get(&id)
            .ok_or_else(|| format!("gpu_export: unknown session '{}'", id))?
            .rgba
            .clone()
    };
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .map_err(|e| format!("gpu_export: append: {}", e))?;
    file.write_all(&bytes)
        .map_err(|e| format!("gpu_export: write frame: {}", e))?;
    let mut map = lock();
    let s = map.get_mut(&id).ok_or_else(|| "gpu_export: session lost".to_string())?;
    s.frames += 1;
    Ok(s.frames)
}

#[tauri::command]
pub fn gpu_export_progress(id: String) -> Result<u32, String> {
    let map = lock();
    Ok(map.get(&id).map(|s| s.frames).unwrap_or(0))
}

/// Convert premultiplied RGBA bytes to straight RGBA in-place so FFmpeg
/// alpha encoders (`yuva420p`, `yuva444p10le`, `png`) produce zero black fringe.
pub fn unpremultiply_rgba_in_place(buf: &mut [u8]) {
    for px in buf.chunks_exact_mut(4) {
        let a = px[3] as u32;
        if a == 0 {
            px[0] = 0;
            px[1] = 0;
            px[2] = 0;
        } else if a < 255 {
            px[0] = (((px[0] as u32) * 255 + (a / 2)) / a).min(255) as u8;
            px[1] = (((px[1] as u32) * 255 + (a / 2)) / a).min(255) as u8;
            px[2] = (((px[2] as u32) * 255 + (a / 2)) / a).min(255) as u8;
        }
    }
}

fn unpremultiply_rgba_file(path: &Path) -> Result<(), String> {
    let mut bytes = std::fs::read(path)
        .map_err(|e| format!("gpu_export: read raw rgba for unpremultiply: {}", e))?;
    unpremultiply_rgba_in_place(&mut bytes);
    std::fs::write(path, &bytes)
        .map_err(|e| format!("gpu_export: write straight rgba: {}", e))?;
    Ok(())
}

/// Finish the session: run FFmpeg over the raw RGBA stream and return the
/// exported artifact path (a directory for `png` sequences).
#[tauri::command]
pub fn gpu_export_finish(
    app: tauri::AppHandle,
    id: String,
    format: String,
    name: String,
    quality: String,
    premultiplied: Option<bool>,
) -> Result<String, String> {
    let pix_fmt = pix_fmt_for(&format)?;
    let (w, h, fps, frames, rgba) = {
        let map = lock();
        let s = map.get(&id).ok_or_else(|| format!("gpu_export: unknown session '{}'", id))?;
        (s.width, s.height, s.fps, s.frames, s.rgba.clone())
    };
    if frames == 0 {
        return Err("gpu_export: no frames were submitted".into());
    }
    let fmt_l = format.trim().to_ascii_lowercase();
    let should_unpremultiply = premultiplied
        .unwrap_or_else(|| matches!(fmt_l.as_str(), "webm" | "mov" | "prores"));
    if should_unpremultiply && matches!(fmt_l.as_str(), "webm" | "mov" | "prores" | "png") {
        unpremultiply_rgba_file(&rgba)?;
    }

    let dir = exports_dir(&app)?;
    let stem = safe_name(&name);
    let args: Vec<String> = match fmt_l.as_str() {
        "png" => {
            let out_dir = dir.join(format!("{}_png", stem));
            std::fs::create_dir_all(&out_dir).map_err(|e| format!("gpu_export: mkdir: {}", e))?;
            vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "error".into(),
                "-f".into(), "rawvideo".into(),
                "-pix_fmt".into(), "rgba".into(),
                "-s".into(), format!("{}x{}", w, h),
                "-r".into(), fps.to_string(),
                "-i".into(), rgba.to_string_lossy().into_owned(),
                "-frames:v".into(), frames.to_string(),
                "-f".into(), "image2".into(),
                "-c:v".into(), "png".into(),
                out_dir.join("frame_%04d.png").to_string_lossy().into_owned(),
            ]
        }
        "webm" => vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "error".into(),
            "-f".into(), "rawvideo".into(),
            "-pix_fmt".into(), "rgba".into(),
            "-s".into(), format!("{}x{}", w, h),
            "-r".into(), fps.to_string(),
            "-i".into(), rgba.to_string_lossy().into_owned(),
            "-vf".into(), "format=yuva420p".into(),
            "-c:v".into(), "libvpx-vp9".into(),
            "-pix_fmt".into(), pix_fmt.into(),
            "-metadata:s:v:0".into(), "alpha_mode=1".into(),
            "-crf".into(), quality_crf(&quality).into(),
            "-b:v".into(), "0".into(),
            "-deadline".into(), "good".into(),
            "-cpu-used".into(), "2".into(),
            // VP9 alpha needs alt-reference frames + lookahead enabled.
            "-auto-alt-ref".into(), "1".into(),
            "-lag-in-frames".into(), "25".into(),
            "-slices".into(), "4".into(),
            "-row-mt".into(), "1".into(),
            dir.join(format!("{}.webm", stem)).to_string_lossy().into_owned(),
        ],
        "mov" | "prores" => vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "error".into(),
            "-f".into(), "rawvideo".into(),
            "-pix_fmt".into(), "rgba".into(),
            "-s".into(), format!("{}x{}", w, h),
            "-r".into(), fps.to_string(),
            "-i".into(), rgba.to_string_lossy().into_owned(),
            "-vf".into(), "format=yuva444p10le".into(),
            "-c:v".into(), "prores_ks".into(),
            "-profile:v".into(), "4444".into(),
            "-pix_fmt".into(), pix_fmt.into(),
            dir.join(format!("{}.mov", stem)).to_string_lossy().into_owned(),
        ],
        _ => vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "error".into(),
            "-f".into(), "rawvideo".into(),
            "-pix_fmt".into(), "rgba".into(),
            "-s".into(), format!("{}x{}", w, h),
            "-r".into(), fps.to_string(),
            "-i".into(), rgba.to_string_lossy().into_owned(),
            "-vf".into(), "format=yuv420p".into(),
            "-c:v".into(), "libx264".into(),
            "-preset".into(), "veryfast".into(),
            "-crf".into(), quality_crf(&quality).into(),
            "-pix_fmt".into(), pix_fmt.into(),
            "-movflags".into(), "+faststart".into(),
            dir.join(format!("{}.mp4", stem)).to_string_lossy().into_owned(),
        ],
    };
    ffmpeg(&args).map_err(|e| {
        crate::app_log::error("gpu_export", &e);
        e
    })?;
    // PNG sequences are addressed by their directory, not the literal
    // `frame_%04d.png` pattern passed to FFmpeg.
    let out = if format.trim().eq_ignore_ascii_case("png") {
        dir.join(format!("{}_png", stem)).to_string_lossy().into_owned()
    } else {
        args.last().cloned().unwrap_or_default()
    };
    if !Path::new(&out).exists() {
        let msg = format!("gpu_export: ffmpeg produced no output at {}", out);
        crate::app_log::error("gpu_export", &msg);
        return Err(msg);
    }
    {
        let mut map = lock();
        if let Some(s) = map.get_mut(&id) {
            s.done = true;
        }
    }
    let _ = std::fs::remove_file(&rgba);
    crate::prune_exports(&dir, crate::EXPORTS_CAP_BYTES, Some(Path::new(&out)));
    crate::app_log::info(
        "gpu_export",
        format!("finish session={} fmt={} frames={} -> {}", id, fmt_l, frames, out),
    );
    Ok(out)
}

#[tauri::command]
pub fn gpu_export_cancel(id: String) -> Result<(), String> {
    let mut map = lock();
    if let Some(s) = map.remove(&id) {
        let _ = std::fs::remove_file(&s.rgba);
        crate::app_log::warn("gpu_export", format!("cancelled session={}", id));
    }
    Ok(())
}

/// Resolve an absolute cache path to the `asset://` URL WebView2 uses.
#[tauri::command]
pub fn asset_url(path: String) -> String {
    let p = Path::new(&path);
    let forward = p.to_string_lossy().replace('\\', "/");
    format!("asset://localhost/{}", forward.trim_start_matches('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_pix_fmt_and_quality() {
        assert_eq!(pix_fmt_for("mp4").unwrap(), "yuv420p");
        assert_eq!(pix_fmt_for("webm").unwrap(), "yuva420p");
        assert_eq!(pix_fmt_for("mov").unwrap(), "yuva444p10le");
        assert!(pix_fmt_for("gif").is_err());
        assert_eq!(quality_crf("Good"), "24");
        assert_eq!(quality_crf("better"), "20");
        assert_eq!(quality_crf("best"), "16");
    }

    #[test]
    fn names_are_safe() {
        assert_eq!(safe_name("Text + Glow"), "Text___Glow");
        assert_eq!(safe_name(""), "composition");
    }

    #[test]
    fn unpremultiply_restores_straight_rgb_without_black_fringe() {
        // Premultiplied (128, 64, 0, 128) -> straight (255, 128, 0, 128).
        // Zero alpha (99, 42, 10, 0) -> (0, 0, 0, 0).
        let mut buf = vec![128, 64, 0, 128, 99, 42, 10, 0, 200, 100, 50, 255];
        unpremultiply_rgba_in_place(&mut buf);
        assert_eq!(&buf[0..4], &[255, 128, 0, 128]);
        assert_eq!(&buf[4..8], &[0, 0, 0, 0]);
        assert_eq!(&buf[8..12], &[200, 100, 50, 255]);
    }
}

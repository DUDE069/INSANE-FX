//! Universal Export Bundle generator (clean-room Phase 4).
//!
//! Produces a self-contained NLE handoff folder under `%LOCALAPPDATA%\INSANE-APPS\bundles\`
//! (or a caller-specified folder) obeying the shared cross-app contract:
//!   - bundle-manifest.json (Schema v1, SHA-256 checksums, items, markers, fallback notes)
//!   - timeline.otio (OpenTimelineIO Timeline.1 -> Stack.1 -> Track.1 -> Clip.2 + ExternalReference.1 + Marker.2)
//!   - timeline.edl (CMX 3600 NON-DROP FRAME with * FROM CLIP NAME and * LOC markers)
//!   - timeline.fcpxml (FCPXML v1.10 with exact reduced rational frameDuration/offsets across 24/25/29.97/30/60 fps)
//!   - README-IMPORT.txt (honest per-editor import steps; never labels offline bundles as live sync)
//!   - media\ (ProRes 4444 .mov yuva444p12le overlays, Screen .mp4, or baked clips; obeys Blank-Overlay Rule)
//!   - luts\ (*.cube 3D LUT files)
//!   - captions\ (optional captions.srt + captions.ass)
//!   - bundle.zip (optional stored ZIP archive)

use crate::{app_log, filmcraft_bridge, nle_matrix};
use nle_matrix::TargetNle;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleEffectItemInput {
    pub effect_id: String,
    pub name: Option<String>,
    #[serde(default)]
    pub tier: Option<String>,
    #[serde(default)]
    pub blend_mode: Option<String>,
    #[serde(default)]
    pub sliders: HashMap<String, f64>,
    #[serde(default)]
    pub start_sec: f64,
    #[serde(default = "default_dur")]
    pub duration_sec: f64,
    #[serde(default)]
    pub track: Option<String>,
    #[serde(default)]
    pub existing_media_path: Option<String>,
}

fn default_dur() -> f64 {
    3.0
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleMarkerInput {
    pub seconds: f64,
    pub name: String,
    #[serde(default)]
    pub comment: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleCaptionCueInput {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBundleRequest {
    pub name: String,
    #[serde(default = "default_fps")]
    pub fps: f64,
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default)]
    pub target_nle: Option<String>,
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default)]
    pub source_clip_path: Option<String>,
    #[serde(default)]
    pub items: Vec<BundleEffectItemInput>,
    #[serde(default)]
    pub markers: Vec<BundleMarkerInput>,
    #[serde(default)]
    pub captions: Vec<BundleCaptionCueInput>,
    #[serde(default = "default_true")]
    pub include_otio: bool,
    #[serde(default = "default_true")]
    pub include_edl: bool,
    #[serde(default = "default_true")]
    pub include_fcpxml: bool,
    #[serde(default = "default_true")]
    pub include_prores: bool,
    #[serde(default = "default_true")]
    pub include_luts: bool,
    #[serde(default = "default_true")]
    pub include_captions: bool,
    #[serde(default = "default_true")]
    pub include_markers: bool,
    #[serde(default)]
    pub include_zip: bool,
}

fn default_fps() -> f64 {
    30.0
}
fn default_width() -> u32 {
    1920
}
fn default_height() -> u32 {
    1080
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleFileEntry {
    pub relative_path: String,
    pub kind: String,
    pub size_bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleItemRecord {
    pub effect_id: String,
    pub name: String,
    pub start_sec: f64,
    pub duration_sec: f64,
    pub status: String,
    pub relative_path: Option<String>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UniversalBundleResult {
    pub bundle_dir: String,
    pub manifest_path: String,
    pub otio_path: Option<String>,
    pub edl_path: Option<String>,
    pub fcpxml_path: Option<String>,
    pub readme_path: String,
    pub zip_path: Option<String>,
    pub fps: f64,
    pub file_count: usize,
    pub files: Vec<BundleFileEntry>,
    pub items: Vec<BundleItemRecord>,
    pub fallback_notes: Vec<String>,
}

/* ----------------------------- SHA-256 (FIPS 180-4) ----------------------------- */

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256_bytes(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(data.len() + 72);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0x00);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    h.iter().map(|v| format!("{:08x}", v)).collect()
}

fn sha256_file(path: &Path) -> Result<(u64, String), String> {
    let bytes = std::fs::read(path).map_err(|e| format!("hash {}: {}", path.display(), e))?;
    Ok((bytes.len() as u64, sha256_bytes(&bytes)))
}

/* ----------------------------- CRC32 + Stored ZIP ----------------------------- */

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = if (crc & 1) != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn write_stored_zip(zip_path: &Path, entries: &[(String, PathBuf)]) -> Result<(), String> {
    let mut out = Vec::<u8>::new();
    let mut central = Vec::<u8>::new();
    let mut count = 0u16;

    for (rel, abs_path) in entries {
        let data = std::fs::read(abs_path).map_err(|e| format!("zip read {}: {}", abs_path.display(), e))?;
        let name_bytes = rel.replace('\\', "/").into_bytes();
        let sum = crc32(&data);
        let len32 = u32::try_from(data.len()).map_err(|_| "file > 4GB not supported in stored zip")?;
        let local_offset = out.len() as u32;

        // Local file header
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&0u16.to_le_bytes()); // method 0 = store
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0x5421u16.to_le_bytes()); // mod date
        out.extend_from_slice(&sum.to_le_bytes());
        out.extend_from_slice(&len32.to_le_bytes());
        out.extend_from_slice(&len32.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(&name_bytes);
        out.extend_from_slice(&data);

        // Central directory header
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0x5421u16.to_le_bytes());
        central.extend_from_slice(&sum.to_le_bytes());
        central.extend_from_slice(&len32.to_le_bytes());
        central.extend_from_slice(&len32.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&local_offset.to_le_bytes());
        central.extend_from_slice(&name_bytes);
        count = count.saturating_add(1);
    }

    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);

    // End of central directory
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());

    std::fs::write(zip_path, out).map_err(|e| format!("write zip: {}", e))
}

/* ----------------------------- timing & sanitization ----------------------------- */

fn gcd(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        let r = a % b;
        a = b;
        b = r;
    }
    a.max(1)
}

/// Sanitize a filename / bundle title cleanly for Windows paths (reserved names, spaces, invalid chars).
pub fn sanitize_windows_name(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '_' || c == '.');
    let base = if trimmed.is_empty() {
        "INSANE_Bundle".to_string()
    } else {
        trimmed.chars().take(60).collect()
    };
    let upper = base.to_ascii_uppercase();
    let reserved = matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    if reserved {
        format!("{}_bundle", base)
    } else {
        base
    }
}

/// Normalize FPS cleanly, preserving NTSC 29.97 (`30000/1001`), 23.976 (`24000/1001`), 59.94 (`60000/1001`),
/// and exact integers `24`, `25`, `30`, `50`, `60`. Guards NaN / <=0 inputs.
pub fn normalize_fps(raw_fps: f64) -> (f64, u64, u64, u32) {
    let fps = if raw_fps.is_finite() && raw_fps > 0.0 { raw_fps } else { 30.0 };
    if (fps - 24000.0 / 1001.0).abs() < 0.006 {
        (24000.0 / 1001.0, 1001, 24000, 24)
    } else if (fps - 30000.0 / 1001.0).abs() < 0.008 {
        (30000.0 / 1001.0, 1001, 30000, 30)
    } else if (fps - 60000.0 / 1001.0).abs() < 0.015 {
        (60000.0 / 1001.0, 1001, 60000, 60)
    } else {
        let rate = fps.round().clamp(1.0, 240.0) as u64;
        (rate as f64, 1, rate, rate as u32)
    }
}

pub fn seconds_to_frames(seconds: f64, fps: f64, min_frames: u64) -> u64 {
    let (exact_fps, _, _, _) = normalize_fps(fps);
    let safe_sec = if seconds.is_finite() && seconds > 0.0 { seconds } else { 0.0 };
    let frames = (safe_sec * exact_fps).round() as u64;
    frames.max(min_frames)
}

pub fn frames_to_seconds(frames: u64, fps: f64) -> f64 {
    let (exact_fps, _, _, _) = normalize_fps(fps);
    frames as f64 / exact_fps
}

/// SMPTE Non-Drop Frame timecode (`HH:MM:SS:FF`) computed from quantized integer frames.
pub fn format_smpte_ndf(seconds: f64, fps: f64) -> String {
    let (_, _, _, nominal) = normalize_fps(fps);
    let rate = nominal.max(1) as u64;
    let total_frames = seconds_to_frames(seconds, fps, 0);
    let ff = total_frames % rate;
    let total_sec = total_frames / rate;
    let ss = total_sec % 60;
    let mm = (total_sec / 60) % 60;
    let hh = total_sec / 3600;
    format!("{:02}:{:02}:{:02}:{:02}", hh, mm, ss, ff)
}

/// Exact reduced rational frameDuration string (`"1/24s"`, `"1/25s"`, `"1/30s"`, `"1/60s"`, `"1001/30000s"`).
pub fn fcpxml_frame_duration(fps: f64) -> (String, u64, u64) {
    let (_, num, den, _) = normalize_fps(fps);
    let g = gcd(num, den);
    let r_num = num / g;
    let r_den = den / g;
    (format!("{}/{}s", r_num, r_den), r_num, r_den)
}

pub fn fcpxml_rational_from_frames(frames: u64, fps: f64) -> String {
    if frames == 0 {
        return "0s".to_string();
    }
    let (_, r_num, r_den) = fcpxml_frame_duration(fps);
    let raw_num = frames.saturating_mul(r_num);
    let g = gcd(raw_num, r_den);
    let out_num = raw_num / g;
    let out_den = r_den / g;
    if out_den == 1 {
        format!("{}s", out_num)
    } else {
        format!("{}/{}s", out_num, out_den)
    }
}

pub fn fcpxml_rational_time(seconds: f64, fps: f64) -> String {
    fcpxml_rational_from_frames(seconds_to_frames(seconds, fps, 0), fps)
}

fn utc_datetime_parts() -> (i64, u32, u32, u32, u32, u32) {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hh = (rem / 3600) as u32;
    let mm = ((rem % 3600) / 60) as u32;
    let ss = (rem % 60) as u32;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32, hh, mm, ss)
}

fn default_bundles_root() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("INSANE-APPS").join("bundles")
}

fn xml_escape(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn percent_encode_uri_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~' | '/' | ':') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub fn file_uri(path: &Path) -> String {
    let norm = path.to_string_lossy().replace('\\', "/");
    let encoded = percent_encode_uri_segment(&norm);
    if encoded.starts_with('/') {
        format!("file://{}", encoded)
    } else {
        format!("file:///{}", encoded)
    }
}

fn format_srt_ts(sec: f64) -> String {
    let ms = (sec.max(0.0) * 1000.0).round() as u64;
    let s = (ms / 1000) % 60;
    let m = (ms / 60_000) % 60;
    let h = ms / 3_600_000;
    format!("{:02}:{:02}:{:02},{:03}", h, m, s, ms % 1000)
}

fn format_ass_ts(sec: f64) -> String {
    let cs = (sec.max(0.0) * 100.0).round() as u64;
    let s = (cs / 100) % 60;
    let m = (cs / 6_000) % 60;
    let h = cs / 360_000;
    format!("{}:{:02}:{:02}.{:02}", h, m, s, cs % 100)
}

fn audit_mov_alpha(mov_path: &Path) -> Result<(String, usize, usize), String> {
    let mut probe = Command::new("ffprobe");
    probe.args([
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=pix_fmt",
        "-of",
        "default=nk=1:nw=1",
        mov_path.to_str().unwrap_or(""),
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        probe.creation_flags(0x0800_0000);
    }
    let pout = probe.output().map_err(|e| format!("ffprobe spawn: {}", e))?;
    if !pout.status.success() {
        return Err(format!("ffprobe failed: {}", String::from_utf8_lossy(&pout.stderr).trim()));
    }
    let pix_fmt = String::from_utf8_lossy(&pout.stdout).trim().to_string();

    let mut dec = Command::new("ffmpeg");
    dec.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        mov_path.to_str().unwrap_or(""),
        "-vframes",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "pipe:1",
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        dec.creation_flags(0x0800_0000);
    }
    let dout = dec.output().map_err(|e| format!("ffmpeg alpha audit spawn: {}", e))?;
    if !dout.status.success() {
        return Err(format!("ffmpeg alpha audit failed: {}", String::from_utf8_lossy(&dout.stderr).trim()));
    }
    let total_px = dout.stdout.len() / 4;
    let non_zero = dout.stdout.chunks_exact(4).filter(|px| px[3] > 0).count();
    Ok((pix_fmt, non_zero, total_px))
}

fn bake_filter_onto_clip(src_clip: &Path, effect_id: &str, out_mp4: &Path) -> Result<(), String> {
    let vf = match effect_id {
        "blur_gaussian" => "gblur=sigma=8",
        "blur_box" => "boxblur=5:1",
        "blur_direction" => "avgblur=sizeX=16:sizeY=2",
        "color_contrast" => "eq=contrast=1.25",
        _ => "eq=contrast=1.08:saturation=1.1",
    };
    let mut cmd = Command::new("ffmpeg");
    cmd.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        src_clip.to_str().unwrap_or(""),
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        out_mp4.to_str().unwrap_or(""),
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("ffmpeg bake spawn: {}", e))?;
    if !out.status.success() {
        return Err(format!(
            "ffmpeg bake failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

/* ----------------------------- bundle core ----------------------------- */

pub fn build_universal_bundle(req: &ExportBundleRequest) -> Result<UniversalBundleResult, String> {
    let (exact_fps, _, _, nominal_fps) = normalize_fps(req.fps);
    let width = req.width.max(320);
    let height = req.height.max(180);
    let nle = TargetNle::parse(req.target_nle.as_deref());
    let (y, m, d, hh, mm, ss) = utc_datetime_parts();
    let stamp = format!("{:04}{:02}{:02}-{:02}{:02}{:02}", y, m, d, hh, mm, ss);
    let iso_now = format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", y, m, d, hh, mm, ss);
    let clean_title = sanitize_windows_name(&req.name);

    let bundle_dir = if let Some(custom) = req.output_dir.as_deref().filter(|s| !s.trim().is_empty()) {
        PathBuf::from(custom)
    } else {
        default_bundles_root().join(format!("{}-{}", clean_title, stamp))
    };

    let media_dir = bundle_dir.join("media");
    let captions_dir = bundle_dir.join("captions");
    let luts_dir = bundle_dir.join("luts");
    std::fs::create_dir_all(&media_dir).map_err(|e| format!("create media dir: {}", e))?;
    std::fs::create_dir_all(&captions_dir).map_err(|e| format!("create captions dir: {}", e))?;
    std::fs::create_dir_all(&luts_dir).map_err(|e| format!("create luts dir: {}", e))?;

    let mut fallback_notes: Vec<String> = Vec::new();
    let mut item_records: Vec<BundleItemRecord> = Vec::new();
    // (name, abs_path, start_frames, dur_frames)
    let mut materialized_clips: Vec<(String, PathBuf, u64, u64)> = Vec::new();
    let mut file_entries: Vec<(String, String, PathBuf)> = Vec::new();

    for (idx, item) in req.items.iter().enumerate() {
        let display_name = item
            .name
            .clone()
            .unwrap_or_else(|| item.effect_id.clone());
        let start_frames = seconds_to_frames(item.start_sec, exact_fps, 0);
        let dur_frames = seconds_to_frames(
            if item.duration_sec.is_finite() && item.duration_sec > 0.0 {
                item.duration_sec
            } else {
                1.0 / exact_fps
            },
            exact_fps,
            1,
        );
        let start_sec = frames_to_seconds(start_frames, exact_fps);
        let dur_sec = frames_to_seconds(dur_frames, exact_fps);
        let safe_id = sanitize_windows_name(&item.effect_id);

        let is_color = item.effect_id.starts_with("color_")
            || matches!(item.tier.as_deref(), Some("lute") | Some("lut") | Some("cube"));

        if let Some(existing) = item.existing_media_path.as_deref().filter(|p| Path::new(p).exists()) {
            let src = Path::new(existing);
            let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("mov");
            let fname = format!("{}_{}.{}", safe_id, idx + 1, ext);
            let dest = if ext.eq_ignore_ascii_case("cube") {
                luts_dir.join(&fname)
            } else {
                media_dir.join(&fname)
            };
            std::fs::copy(src, &dest).map_err(|e| format!("copy existing media: {}", e))?;
            let rel = dest
                .strip_prefix(&bundle_dir)
                .unwrap_or(&dest)
                .to_string_lossy()
                .replace('\\', "/");
            if !ext.eq_ignore_ascii_case("cube") {
                materialized_clips.push((display_name.clone(), dest.clone(), start_frames, dur_frames));
            }
            file_entries.push((rel.clone(), "existing_media".to_string(), dest));
            item_records.push(BundleItemRecord {
                effect_id: item.effect_id.clone(),
                name: display_name,
                start_sec,
                duration_sec: dur_sec,
                status: "copied".to_string(),
                relative_path: Some(rel),
                note: "Included pre-rendered media".to_string(),
            });
            continue;
        }

        if is_color {
            if !req.include_luts {
                continue;
            }
            let (lut_path, _) = nle_matrix::materialize_matrix_artifact(
                &luts_dir,
                nle,
                &safe_id,
                "lute",
                item.blend_mode.as_deref(),
                &item.sliders,
                Some("cube"),
                (width, height),
                nominal_fps,
            )?;
            let rel = format!(
                "luts/{}",
                lut_path.file_name().unwrap_or_default().to_string_lossy()
            );
            file_entries.push((rel.clone(), "cube_lut".to_string(), lut_path));
            item_records.push(BundleItemRecord {
                effect_id: item.effect_id.clone(),
                name: display_name,
                start_sec,
                duration_sec: dur_sec,
                status: "exported_lut".to_string(),
                relative_path: Some(rel),
                note: "33^3 .cube 3D LUT ready for Resolve/Premiere/FilmForth/FilmCraft".to_string(),
            });
            continue;
        }

        if !filmcraft_bridge::is_visible_pixel_effect(&item.effect_id) {
            if let Some(src_clip) = req
                .source_clip_path
                .as_deref()
                .map(Path::new)
                .filter(|p| p.exists())
            {
                let out_mp4 = media_dir.join(format!("{}_{}fps_BAKED.mp4", safe_id, nominal_fps));
                bake_filter_onto_clip(src_clip, &item.effect_id, &out_mp4)?;
                let rel = format!(
                    "media/{}",
                    out_mp4.file_name().unwrap_or_default().to_string_lossy()
                );
                materialized_clips.push((display_name.clone(), out_mp4.clone(), start_frames, dur_frames));
                file_entries.push((rel.clone(), "BakedClipMp4".to_string(), out_mp4));
                item_records.push(BundleItemRecord {
                    effect_id: item.effect_id.clone(),
                    name: display_name,
                    start_sec,
                    duration_sec: dur_sec,
                    status: "baked_clip".to_string(),
                    relative_path: Some(rel),
                    note: "Pixel-modifying filter baked onto bound source clip via FFmpeg".to_string(),
                });
            } else {
                // Blank-Overlay Rule: NEVER emit empty R=G=B=A=0 .mov for pixel-modifying filters.
                let note = format!(
                    "{} requires a bound source clip to bake (Blank-Overlay Rule: suppressed empty .mov). Bind a source clip or apply natively inside FilmCraft.",
                    item.effect_id
                );
                fallback_notes.push(note.clone());
                item_records.push(BundleItemRecord {
                    effect_id: item.effect_id.clone(),
                    name: display_name,
                    start_sec,
                    duration_sec: dur_sec,
                    status: "skipped_needs_bound_clip".to_string(),
                    relative_path: None,
                    note,
                });
            }
            continue;
        }

        if !req.include_prores && !matches!(nle, TargetNle::FilmForth) {
            continue;
        }
        let tier = item.tier.as_deref().unwrap_or("alpha_mov");
        let explicit_fmt = if matches!(nle, TargetNle::FilmForth) || !req.include_prores {
            Some("mp4")
        } else {
            Some("mov")
        };
        let mut sliders = item.sliders.clone();
        sliders.entry("duration".to_string()).or_insert(dur_sec.min(10.0));
        let (out_path, kind) = nle_matrix::materialize_matrix_artifact(
            &media_dir,
            nle,
            &safe_id,
            tier,
            item.blend_mode.as_deref(),
            &sliders,
            explicit_fmt,
            (width, height),
            nominal_fps,
        )?;
        // Verify non-zero media bytes before registering.
        let meta = std::fs::metadata(&out_path).map_err(|e| format!("verify media: {}", e))?;
        if meta.len() == 0 {
            return Err(format!("Rendered overlay {} is 0 bytes", out_path.display()));
        }
        if matches!(kind, nle_matrix::ArtifactKind::AlphaMov) {
            if let Ok((pix_fmt, non_zero, total_px)) = audit_mov_alpha(&out_path) {
                if !pix_fmt.starts_with("yuva444p") || (total_px > 0 && non_zero == 0) {
                    let _ = std::fs::remove_file(&out_path);
                    return Err(format!(
                        "Blank-Overlay Rule blocked invalid/empty alpha .mov for {} (pix_fmt={}, nz={}/{})",
                        item.effect_id, pix_fmt, non_zero, total_px
                    ));
                }
            }
        }
        let rel = format!(
            "media/{}",
            out_path.file_name().unwrap_or_default().to_string_lossy()
        );
        materialized_clips.push((display_name.clone(), out_path.clone(), start_frames, dur_frames));
        file_entries.push((rel.clone(), format!("{:?}", kind), out_path));
        item_records.push(BundleItemRecord {
            effect_id: item.effect_id.clone(),
            name: display_name,
            start_sec,
            duration_sec: dur_sec,
            status: "rendered".to_string(),
            relative_path: Some(rel),
            note: if matches!(nle, TargetNle::FilmForth) || !req.include_prores {
                "H.264 #000000 Screen-blend MP4".to_string()
            } else {
                "ProRes 4444 (yuva444p12le) straight-alpha MOV".to_string()
            },
        });
    }

    // Optional captions (.srt + .ass UTF-8)
    if req.include_captions && !req.captions.is_empty() {
        let mut srt = String::new();
        let mut ass = String::from(
            "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n\
            [V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\
            Style: Default,Arial,58,&H00FFFFFF,&H0000FFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,1,2,40,40,60,1\n\n\
            [Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
        );
        for (i, cue) in req.captions.iter().enumerate() {
            let s = if cue.start.is_finite() && cue.start >= 0.0 { cue.start } else { 0.0 };
            let e = if cue.end.is_finite() && cue.end > s + 0.06 { cue.end } else { s + 0.06 };
            srt.push_str(&format!(
                "{}\n{} --> {}\n{}\n\n",
                i + 1,
                format_srt_ts(s),
                format_srt_ts(e),
                cue.text.trim()
            ));
            ass.push_str(&format!(
                "Dialogue: 0,{},{},Default,,0,0,0,,{}\n",
                format_ass_ts(s),
                format_ass_ts(e),
                cue.text.trim().replace('\n', "\\N")
            ));
        }
        let srt_path = captions_dir.join("captions.srt");
        let ass_path = captions_dir.join("captions.ass");
        std::fs::write(&srt_path, format!("\u{FEFF}{}", srt)).map_err(|e| format!("write srt: {}", e))?;
        std::fs::write(&ass_path, format!("\u{FEFF}{}", ass)).map_err(|e| format!("write ass: {}", e))?;
        file_entries.push(("captions/captions.srt".to_string(), "subtitle_srt".to_string(), srt_path));
        file_entries.push(("captions/captions.ass".to_string(), "subtitle_ass".to_string(), ass_path));
    }

    let active_markers: Vec<&BundleMarkerInput> = if req.include_markers {
        req.markers
            .iter()
            .filter(|m| m.seconds.is_finite() && m.seconds >= 0.0)
            .collect()
    } else {
        Vec::new()
    };

    // 1. OpenTimelineIO (timeline.otio)
    let otio_path = if req.include_otio {
        let mut otio_clips: Vec<serde_json::Value> = Vec::new();
        for (idx, (name, path, start_f, dur_f)) in materialized_clips.iter().enumerate() {
            let mut clip_markers = Vec::new();
            if idx == 0 {
                for mk in &active_markers {
                    let mf = seconds_to_frames(mk.seconds, exact_fps, 0);
                    clip_markers.push(serde_json::json!({
                        "OTIO_SCHEMA": "Marker.2",
                        "name": mk.name,
                        "color": mk.color.clone().unwrap_or_else(|| "CYAN".to_string()),
                        "marked_range": {
                            "OTIO_SCHEMA": "TimeRange.1",
                            "start_time": { "OTIO_SCHEMA": "RationalTime.1", "value": mf as f64, "rate": exact_fps },
                            "duration": { "OTIO_SCHEMA": "RationalTime.1", "value": 1.0, "rate": exact_fps },
                        },
                        "metadata": {
                            "comment": mk.comment.clone().unwrap_or_default(),
                            "filmcraftTicks": filmcraft_bridge::seconds_to_ticks(mk.seconds),
                        }
                    }));
                }
            }
            let rel_posix = path
                .strip_prefix(&bundle_dir)
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/");
            otio_clips.push(serde_json::json!({
                "OTIO_SCHEMA": "Clip.2",
                "name": name,
                "source_range": {
                    "OTIO_SCHEMA": "TimeRange.1",
                    "start_time": { "OTIO_SCHEMA": "RationalTime.1", "value": *start_f as f64, "rate": exact_fps },
                    "duration": { "OTIO_SCHEMA": "RationalTime.1", "value": *dur_f as f64, "rate": exact_fps }
                },
                "media_reference": {
                    "OTIO_SCHEMA": "ExternalReference.1",
                    "target_url": rel_posix,
                    "available_range": {
                        "OTIO_SCHEMA": "TimeRange.1",
                        "start_time": { "OTIO_SCHEMA": "RationalTime.1", "value": 0.0, "rate": exact_fps },
                        "duration": { "OTIO_SCHEMA": "RationalTime.1", "value": *dur_f as f64, "rate": exact_fps }
                    }
                },
                "markers": clip_markers
            }));
        }
        let otio = serde_json::json!({
            "OTIO_SCHEMA": "Timeline.1",
            "name": req.name,
            "global_start_time": { "OTIO_SCHEMA": "RationalTime.1", "value": 0.0, "rate": exact_fps },
            "metadata": { "generator": "INSANE-EFFECTS Universal Bundle v1", "targetNle": nle.as_str() },
            "tracks": {
                "OTIO_SCHEMA": "Stack.1",
                "name": "tracks",
                "children": [
                    {
                        "OTIO_SCHEMA": "Track.1",
                        "name": "V1-Overlays",
                        "kind": "Video",
                        "children": otio_clips
                    }
                ]
            }
        });
        let p = bundle_dir.join("timeline.otio");
        std::fs::write(&p, serde_json::to_string_pretty(&otio).map_err(|e| e.to_string())?)
            .map_err(|e| format!("write timeline.otio: {}", e))?;
        file_entries.push(("timeline.otio".to_string(), "otio".to_string(), p.clone()));
        Some(p)
    } else {
        None
    };

    // 2. CMX 3600 EDL (timeline.edl)
    let edl_path = if req.include_edl {
        let mut edl = format!(
            "TITLE: {}\nFCM: NON-DROP FRAME\n\n",
            clean_title.to_uppercase()
        );
        for (idx, (name, path, start_f, dur_f)) in materialized_clips.iter().enumerate() {
            let start_s = frames_to_seconds(*start_f, exact_fps);
            let dur_s = frames_to_seconds(*dur_f, exact_fps);
            let end_s = frames_to_seconds(start_f.saturating_add(*dur_f), exact_fps);
            edl.push_str(&format!(
                "{:03}  AX       V     C        {} {} {} {}\n",
                idx + 1,
                format_smpte_ndf(0.0, exact_fps),
                format_smpte_ndf(dur_s, exact_fps),
                format_smpte_ndf(start_s, exact_fps),
                format_smpte_ndf(end_s, exact_fps),
            ));
            edl.push_str(&format!("* FROM CLIP NAME: {}\n", name));
            edl.push_str(&format!(
                "* SOURCE FILE: {}\n\n",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
        for mk in &active_markers {
            edl.push_str(&format!(
                "* LOC: {} CYAN    {} {}\n",
                format_smpte_ndf(mk.seconds, exact_fps),
                mk.name,
                mk.comment.as_deref().unwrap_or("")
            ));
        }
        let p = bundle_dir.join("timeline.edl");
        std::fs::write(&p, edl).map_err(|e| format!("write timeline.edl: {}", e))?;
        file_entries.push(("timeline.edl".to_string(), "edl".to_string(), p.clone()));
        Some(p)
    } else {
        None
    };

    // 3. FCPXML v1.10 (timeline.fcpxml)
    let fcpxml_path = if req.include_fcpxml {
        let (frame_dur, _, _) = fcpxml_frame_duration(exact_fps);
        let mut total_frames: u64 = active_markers
            .iter()
            .map(|m| seconds_to_frames(m.seconds, exact_fps, 0).saturating_add(1))
            .max()
            .unwrap_or(0);
        for (_, _, sf, df) in &materialized_clips {
            total_frames = total_frames.max(sf.saturating_add(*df));
        }
        total_frames = total_frames.max(nominal_fps as u64);

        let mut assets_xml = String::new();
        let mut spine_xml = String::new();
        for (idx, (name, path, start_f, dur_f)) in materialized_clips.iter().enumerate() {
            let asset_id = format!("r{}", idx + 2);
            let dur_rat = fcpxml_rational_from_frames(*dur_f, exact_fps);
            let off_rat = fcpxml_rational_from_frames(*start_f, exact_fps);
            assets_xml.push_str(&format!(
                "    <asset id=\"{}\" name=\"{}\" src=\"{}\" start=\"0s\" duration=\"{}\" hasVideo=\"1\" format=\"r1\"/>\n",
                asset_id,
                xml_escape(name),
                xml_escape(&file_uri(path)),
                dur_rat
            ));
            let mut markers_xml = String::new();
            if idx == 0 {
                for mk in &active_markers {
                    let mf = seconds_to_frames(mk.seconds, exact_fps, 0);
                    markers_xml.push_str(&format!(
                        "\n            <marker start=\"{}\" duration=\"{}\" value=\"{}\"/>",
                        fcpxml_rational_from_frames(mf, exact_fps),
                        frame_dur,
                        xml_escape(&mk.name)
                    ));
                }
            }
            if markers_xml.is_empty() {
                spine_xml.push_str(&format!(
                    "          <asset-clip ref=\"{}\" offset=\"{}\" name=\"{}\" start=\"0s\" duration=\"{}\"/>\n",
                    asset_id, off_rat, xml_escape(name), dur_rat
                ));
            } else {
                spine_xml.push_str(&format!(
                    "          <asset-clip ref=\"{}\" offset=\"{}\" name=\"{}\" start=\"0s\" duration=\"{}\">{}\n          </asset-clip>\n",
                    asset_id, off_rat, xml_escape(name), dur_rat, markers_xml
                ));
            }
        }
        let fcpxml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE fcpxml>\n<fcpxml version=\"1.10\">\n  <resources>\n    <format id=\"r1\" name=\"FFVideoFormat{}p{}\" frameDuration=\"{}\" width=\"{}\" height=\"{}\"/>\n{}  </resources>\n  <library>\n    <event name=\"INSANE-APPS Export\">\n      <project name=\"{}\">\n        <sequence format=\"r1\" duration=\"{}\" tcStart=\"0s\" tcFormat=\"NDF\">\n          <spine>\n{}          </spine>\n        </sequence>\n      </project>\n    </event>\n  </library>\n</fcpxml>\n",
            height,
            nominal_fps,
            frame_dur,
            width,
            height,
            assets_xml,
            xml_escape(&req.name),
            fcpxml_rational_from_frames(total_frames, exact_fps),
            spine_xml
        );
        let p = bundle_dir.join("timeline.fcpxml");
        std::fs::write(&p, fcpxml).map_err(|e| format!("write timeline.fcpxml: {}", e))?;
        file_entries.push(("timeline.fcpxml".to_string(), "fcpxml".to_string(), p.clone()));
        Some(p)
    } else {
        None
    };

    // 4. Honest per-editor README-IMPORT.txt
    let mut readme = format!(
        "INSANE-APPS Universal Export Bundle (Schema v1)\n\
         ==============================================\n\
         Bundle Name : {name}\n\
         Generated   : {iso_now}\n\
         Target Mode : {nle} (Export-Only Handoff — NOT live control sync)\n\
         Timing      : {fps:.3} fps ({width}x{height})\n\n\
         Per-Editor Import Steps:\n\
         1. FilmForth / Filmora Desktop / CapCut Desktop (export-only):\n\
            - Import rendered clips from media\\ (ProRes 4444 .mov or H.264 Screen .mp4) onto an overlay track.\n\
            - For Screen MP4 overlays on dark backgrounds, set track/clip blend mode to Screen or Add.\n\
            - Import captions\\captions.srt or captions\\captions.ass and luts\\*.cube if present.\n\
         2. DaVinci Resolve:\n\
            - File -> Import -> Timeline -> select timeline.otio, timeline.fcpxml, or timeline.edl.\n\
            - Link Color Page LUTs from luts\\*.cube and subtitles from captions\\captions.srt.\n\
         3. Adobe Premiere Pro:\n\
            - File -> Import -> select timeline.fcpxml or timeline.edl (media\\ ProRes 4444 .mov decodes with alpha).\n\
            - Apply luts\\*.cube in Lumetri Color -> Creative Look.\n\
         4. FilmCraft (optional live link):\n\
            - Start FilmCraft with `filmcraft.exe --control 9886` for direct TCP control, or import this bundle manually.\n",
        name = req.name,
        iso_now = iso_now,
        nle = nle.as_str(),
        fps = exact_fps,
        width = width,
        height = height
    );
    if !fallback_notes.is_empty() {
        readme.push_str("\nBlank-Overlay & Bound-Clip Notices:\n");
        for n in &fallback_notes {
            readme.push_str(&format!(" - {}\n", n));
        }
    }
    let readme_path = bundle_dir.join("README-IMPORT.txt");
    std::fs::write(&readme_path, readme).map_err(|e| format!("write README-IMPORT.txt: {}", e))?;
    file_entries.push(("README-IMPORT.txt".to_string(), "readme".to_string(), readme_path.clone()));

    let mut hashed_files: Vec<BundleFileEntry> = Vec::with_capacity(file_entries.len());
    for (rel, kind, p) in &file_entries {
        let (size_bytes, sha256) = sha256_file(p)?;
        hashed_files.push(BundleFileEntry {
            relative_path: rel.clone(),
            kind: kind.clone(),
            size_bytes,
            sha256,
        });
    }

    let manifest_path = bundle_dir.join("bundle-manifest.json");
    let empty_markers: Vec<BundleMarkerInput> = Vec::new();
    let manifest_markers = if req.include_markers { &req.markers } else { &empty_markers };
    let manifest_json = serde_json::json!({
        "schemaVersion": 1,
        "app": "INSANE-EFFECTS",
        "createdAt": iso_now,
        "name": req.name,
        "targetNle": nle.as_str(),
        "syncMode": "export_bundle_only",
        "fps": exact_fps,
        "nominalFps": nominal_fps,
        "resolution": { "width": width, "height": height },
        "items": item_records,
        "markers": manifest_markers,
        "fallbackNotes": fallback_notes,
        "files": hashed_files,
    });
    std::fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&manifest_json).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("write bundle-manifest.json: {}", e))?;

    let zip_path = if req.include_zip {
        let zp = bundle_dir.join("bundle.zip");
        let mut zip_inputs = file_entries.iter().map(|(r, _, p)| (r.clone(), p.clone())).collect::<Vec<_>>();
        zip_inputs.push(("bundle-manifest.json".to_string(), manifest_path.clone()));
        write_stored_zip(&zp, &zip_inputs)?;
        Some(zp)
    } else {
        None
    };

    app_log::info(
        "export_bundle",
        format!(
            "[OK] Universal export bundle ready ({} files, {:.3}fps) -> {}",
            hashed_files.len() + 1,
            exact_fps,
            bundle_dir.display()
        ),
    );

    Ok(UniversalBundleResult {
        bundle_dir: bundle_dir.to_string_lossy().to_string(),
        manifest_path: manifest_path.to_string_lossy().to_string(),
        otio_path: otio_path.map(|p| p.to_string_lossy().to_string()),
        edl_path: edl_path.map(|p| p.to_string_lossy().to_string()),
        fcpxml_path: fcpxml_path.map(|p| p.to_string_lossy().to_string()),
        readme_path: readme_path.to_string_lossy().to_string(),
        zip_path: zip_path.map(|p| p.to_string_lossy().to_string()),
        fps: exact_fps,
        file_count: hashed_files.len() + 1 + if req.include_zip { 1 } else { 0 },
        files: hashed_files,
        items: item_records,
        fallback_notes,
    })
}

#[tauri::command]
pub async fn export_universal_bundle(
    request: ExportBundleRequest,
) -> Result<UniversalBundleResult, String> {
    tauri::async_runtime::spawn_blocking(move || build_universal_bundle(&request))
        .await
        .map_err(|e| format!("export bundle task panicked: {}", e))?
}

#[tauri::command]
pub fn open_bundle_folder(dir_path: String) -> Result<(), String> {
    let p = Path::new(&dir_path);
    if !p.exists() {
        return Err(format!("bundle folder not found: {}", dir_path));
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("explorer");
        cmd.arg(&dir_path);
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
        cmd.spawn().map_err(|e| format!("explorer failed: {}", e))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = dir_path;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_known_vector() {
        assert_eq!(
            sha256_bytes(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn sanitize_handles_reserved_names_spaces_and_special_chars() {
        assert_eq!(sanitize_windows_name("CON"), "CON_bundle");
        assert_eq!(sanitize_windows_name("lpt1"), "lpt1_bundle");
        assert_eq!(sanitize_windows_name("My Edit & Clips?"), "My_Edit___Clips");
        assert_eq!(sanitize_windows_name(""), "INSANE_Bundle");
    }

    #[test]
    fn multi_fps_rational_time_and_roundtrip_accuracy() {
        for (fps, expected_fd) in [
            (24.0, "1/24s"),
            (25.0, "1/25s"),
            (30.0, "1/30s"),
            (60.0, "1/60s"),
            (29.97, "1001/30000s"),
        ] {
            let (fd, _, _) = fcpxml_frame_duration(fps);
            assert_eq!(fd, expected_fd);
            for input_sec in [0.5_f64, 1.25_f64, 3.7_f64] {
                let f = seconds_to_frames(input_sec, fps, 1);
                let roundtrip = frames_to_seconds(f, fps);
                assert!(
                    (roundtrip - input_sec).abs() <= 0.5 / fps + 1e-9,
                    "fps={} in={} roundtrip={}",
                    fps,
                    input_sec,
                    roundtrip
                );
            }
        }
        assert_eq!(format_smpte_ndf(1.5, 24.0), "00:00:01:12");
        assert_eq!(format_smpte_ndf(1.0, 25.0), "00:00:01:00");
        assert_eq!(format_smpte_ndf(2.5, 30.0), "00:00:02:15");
        assert_eq!(format_smpte_ndf(1.5, 60.0), "00:00:01:30");
        assert_eq!(fcpxml_rational_time(0.5, 24.0), "1/2s");
        assert_eq!(fcpxml_rational_time(1.0, 29.97), "1001/1000s");
        // Guards negative / NaN / zero fps
        assert_eq!(seconds_to_frames(f64::NAN, 0.0, 1), 1);
        assert_eq!(seconds_to_frames(-5.0, 30.0, 0), 0);
    }

    #[test]
    fn universal_bundle_writes_otio_edl_fcpxml_zip_manifest_and_obeys_blank_rule() {
        let out_dir = std::env::temp_dir().join(format!(
            "insane_fx_bundle & test {}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis()
        ));
        let req = ExportBundleRequest {
            name: "Phase4 Bundle & Test".to_string(),
            fps: 60.0,
            width: 1920,
            height: 1080,
            target_nle: Some("Universal".to_string()),
            output_dir: Some(out_dir.to_string_lossy().to_string()),
            source_clip_path: None,
            items: vec![
                BundleEffectItemInput {
                    effect_id: "glow_standard".to_string(),
                    name: Some("Standard & Glow".to_string()),
                    tier: Some("alpha_mov".to_string()),
                    blend_mode: Some("screen".to_string()),
                    sliders: HashMap::from([("intensity".to_string(), 0.7), ("duration".to_string(), 1.0)]),
                    start_sec: 0.0,
                    duration_sec: 1.0,
                    track: Some("V2".to_string()),
                    existing_media_path: None,
                },
                BundleEffectItemInput {
                    effect_id: "color_contrast".to_string(),
                    name: Some("Contrast LUT".to_string()),
                    tier: Some("lute".to_string()),
                    blend_mode: None,
                    sliders: HashMap::from([("contrast".to_string(), 25.0)]),
                    start_sec: 0.0,
                    duration_sec: 1.0,
                    track: None,
                    existing_media_path: None,
                },
                BundleEffectItemInput {
                    effect_id: "blur_box".to_string(),
                    name: Some("Box Blur".to_string()),
                    tier: Some("prfpset".to_string()),
                    blend_mode: None,
                    sliders: HashMap::new(),
                    start_sec: 0.0,
                    duration_sec: 1.0,
                    track: None,
                    existing_media_path: None,
                },
            ],
            markers: vec![BundleMarkerInput {
                seconds: 0.5,
                name: "Beat & Drop".to_string(),
                comment: Some("Drop".to_string()),
                color: Some("CYAN".to_string()),
            }],
            captions: vec![BundleCaptionCueInput {
                start: 0.0,
                end: 1.0,
                text: "Test caption".to_string(),
            }],
            include_otio: true,
            include_edl: true,
            include_fcpxml: true,
            include_prores: true,
            include_luts: true,
            include_captions: true,
            include_markers: true,
            include_zip: true,
        };

        let res = build_universal_bundle(&req).expect("build universal bundle");
        assert!(Path::new(&res.manifest_path).exists());
        assert!(Path::new(res.otio_path.as_ref().unwrap()).exists());
        assert!(Path::new(res.edl_path.as_ref().unwrap()).exists());
        assert!(Path::new(res.fcpxml_path.as_ref().unwrap()).exists());
        assert!(Path::new(&res.readme_path).exists());
        assert!(Path::new(res.zip_path.as_ref().unwrap()).exists());
        assert!(out_dir.join("captions").join("captions.srt").exists());
        assert!(out_dir.join("captions").join("captions.ass").exists());
        assert!(out_dir.join("luts").join("color_contrast_60fps_LUT.cube").exists());
        let mov_path = out_dir.join("media").join("glow_standard_60fps_ALPHA.mov");
        assert!(mov_path.exists());
        assert!(!out_dir.join("media").join("blur_box_60fps_ALPHA.mov").exists());

        let (pix_fmt, nz, total) = audit_mov_alpha(&mov_path).expect("audit ProRes alpha");
        assert!(pix_fmt.starts_with("yuva444p"), "expected yuva444p*, got {}", pix_fmt);
        assert!(nz > 0 && total > 0, "expected non-zero alpha pixels ({}/{})", nz, total);

        assert_eq!(res.items[2].status, "skipped_needs_bound_clip");
        assert_eq!(res.fallback_notes.len(), 1);
        assert!(res.fallback_notes[0].contains("Blank-Overlay Rule"));

        let otio_raw = std::fs::read_to_string(res.otio_path.as_ref().unwrap()).unwrap();
        let otio_val: serde_json::Value = serde_json::from_str(&otio_raw).unwrap();
        assert_eq!(otio_val["OTIO_SCHEMA"], "Timeline.1");
        assert_eq!(otio_val["tracks"]["children"][0]["children"][0]["media_reference"]["target_url"], "media/glow_standard_60fps_ALPHA.mov");

        let edl_raw = std::fs::read_to_string(res.edl_path.as_ref().unwrap()).unwrap();
        assert!(edl_raw.contains("FCM: NON-DROP FRAME"));
        assert!(edl_raw.contains("* FROM CLIP NAME: Standard & Glow"));
        assert!(edl_raw.contains("* LOC: 00:00:00:30 CYAN"));

        let fcpxml_raw = std::fs::read_to_string(res.fcpxml_path.as_ref().unwrap()).unwrap();
        assert!(fcpxml_raw.contains("frameDuration=\"1/60s\""));
        assert!(fcpxml_raw.contains("<marker start=\"1/2s\""));
        assert!(fcpxml_raw.contains("Standard &amp; Glow"));
        assert!(fcpxml_raw.contains("%20")); // percent-encoded space in file:/// URI

        let zip_bytes = std::fs::read(res.zip_path.as_ref().unwrap()).unwrap();
        assert!(zip_bytes.starts_with(b"PK\x03\x04"));

        let manifest_raw = std::fs::read_to_string(&res.manifest_path).unwrap();
        let manifest_val: serde_json::Value = serde_json::from_str(&manifest_raw).unwrap();
        assert_eq!(manifest_val["schemaVersion"], 1);
        assert_eq!(manifest_val["syncMode"], "export_bundle_only");
        for f in manifest_val["files"].as_array().unwrap() {
            let rel = f["relativePath"].as_str().unwrap();
            let expected_hash = f["sha256"].as_str().unwrap();
            let (_, actual_hash) = sha256_file(&out_dir.join(rel)).unwrap();
            assert_eq!(expected_hash, actual_hash, "sha256 mismatch for {}", rel);
        }

        let _ = std::fs::remove_dir_all(&out_dir);
    }
}

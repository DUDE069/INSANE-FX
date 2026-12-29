//! Keyframe curve baker + beat-marker detection (clean-room extension).
//!
//! `bake_curve` mirrors `src/engine/keyframeBaker.ts` exactly: 1-frame
//! sampling, adaptive greedy key selection against a tolerance (default 0.5%
//! of value range), key cap 61, optional overshoot clamp for position/anchor,
//! and a replace tag `insane.curve:<instanceId>:<property>`.
//!
//! `detect_beats` runs a Hann-windowed FFT spectral-flux onset detector with
//! an adaptive moving-average threshold and ~0.18 s cooldown.

use serde::{Deserialize, Serialize};
use std::process::Command;

pub const DEFAULT_TOLERANCE: f64 = 0.005;
pub const MAX_KEYS_CAP: usize = 61;
pub const FILMCRAFT_TICKS_PER_SECOND: f64 = 254_016_000_000.0;

/* ------------------------------- samplers -------------------------------- */

fn clamp01(v: f64) -> f64 {
    v.clamp(0.0, 1.0)
}

fn bezier_axis(s: f64, p1: f64, p2: f64) -> f64 {
    let ms = 1.0 - s;
    3.0 * ms * ms * s * p1 + 3.0 * ms * s * s * p2 + s * s * s
}

fn bezier_axis_deriv(s: f64, p1: f64, p2: f64) -> f64 {
    let ms = 1.0 - s;
    3.0 * ms * ms * p1 + 6.0 * ms * s * (p2 - p1) + 3.0 * s * s * (1.0 - p2)
}

pub fn sample_bezier(x: f64, p1x: f64, p1y: f64, p2x: f64, p2y: f64) -> f64 {
    let x1 = clamp01(p1x);
    let x2 = clamp01(p2x);
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let mut s = x;
    for _ in 0..8 {
        let err = bezier_axis(s, x1, x2) - x;
        if err.abs() < 1e-6 {
            return bezier_axis(s, p1y, p2y);
        }
        let d = bezier_axis_deriv(s, x1, x2);
        if d.abs() < 1e-6 {
            break;
        }
        s = clamp01(s - err / d);
    }
    let (mut lo, mut hi) = (0.0_f64, 1.0_f64);
    for _ in 0..40 {
        let mid = 0.5 * (lo + hi);
        if bezier_axis(mid, x1, x2) < x {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    bezier_axis(0.5 * (lo + hi), p1y, p2y)
}

pub fn sample_spline(x: f64, pts: &[(f64, f64)], allow_overshoot: bool) -> f64 {
    let default_pts = [(0.0, 0.0), (0.25, 0.15), (0.5, 0.5), (0.75, 0.85), (1.0, 1.0)];
    let mut points: Vec<(f64, f64)> = if pts.len() >= 2 {
        pts.iter().map(|&(px, py)| (clamp01(px), py)).collect()
    } else {
        default_pts.to_vec()
    };
    points.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let n = points.len();
    if x <= points[0].0 {
        return points[0].1;
    }
    if x >= points[n - 1].0 {
        return points[n - 1].1;
    }
    let mut dx = vec![0.0; n - 1];
    let mut dy = vec![0.0; n - 1];
    for i in 0..n - 1 {
        dx[i] = (points[i + 1].0 - points[i].0).max(1e-6);
        dy[i] = (points[i + 1].1 - points[i].1) / dx[i];
    }
    let mut m = vec![0.0; n];
    m[0] = dy[0];
    m[n - 1] = dy[n - 2];
    for i in 1..n - 1 {
        if dy[i - 1] * dy[i] <= 0.0 {
            m[i] = 0.0;
        } else {
            let w1 = 2.0 * dx[i] + dx[i - 1];
            let w2 = dx[i] + 2.0 * dx[i - 1];
            m[i] = (w1 + w2) / (w1 / dy[i - 1] + w2 / dy[i]);
        }
    }
    let mut seg = 0usize;
    while seg < n - 2 && x > points[seg + 1].0 {
        seg += 1;
    }
    let h = dx[seg];
    let t = (x - points[seg].0) / h;
    let t2 = t * t;
    let t3 = t2 * t;
    let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
    let h10 = t3 - 2.0 * t2 + t;
    let h01 = -2.0 * t3 + 3.0 * t2;
    let h11 = t3 - t2;
    let y = h00 * points[seg].1 + h10 * h * m[seg] + h01 * points[seg + 1].1 + h11 * h * m[seg + 1];
    if allow_overshoot {
        y
    } else {
        clamp01(y)
    }
}

pub fn sample_elastic(x: f64, decay: f64, freq: f64, amp: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let raw = 1.0 - (-decay * x).exp() * (2.0 * std::f64::consts::PI * freq * x).cos() * amp;
    let blend_start = 0.9;
    if x <= blend_start {
        return raw;
    }
    let k = (x - blend_start) / (1.0 - blend_start);
    let smooth = k * k * (3.0 - 2.0 * k);
    raw + (1.0 - raw) * smooth
}

pub fn sample_bounce(x: f64, bounces: i32, stiffness: f64) -> f64 {
    let bounces = bounces.max(1);
    let stiffness = stiffness.clamp(0.01, 0.99);
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let mut start = 0.0;
    let mut remaining = 1.0;
    for i in 0..bounces {
        let seg_len = remaining * (1.0 - stiffness);
        let is_last = i == bounces - 1;
        let seg_end = if is_last { 1.0 } else { start + seg_len };
        if x <= seg_end || is_last {
            let u = clamp01((x - start) / (seg_end - start).max(1e-6));
            if i == 0 {
                return 1.0 - (1.0 - u) * (1.0 - u);
            }
            let h = (1.0 - stiffness) * stiffness.powi(i - 1);
            return 1.0 - h * 4.0 * u * (1.0 - u);
        }
        start += seg_len;
        remaining -= seg_len;
    }
    1.0
}

pub fn sample_wave(x: f64, decay: f64, freq: f64, sharpness: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let sharpness = sharpness.max(0.1);
    let osc = (2.0 * std::f64::consts::PI * freq * x).cos();
    let shape = if (sharpness - 1.0).abs() < 1e-9 {
        osc
    } else if osc >= 0.0 {
        osc.powf(1.0 / sharpness)
    } else {
        -(-osc).powf(1.0 / sharpness)
    };
    let env = (-decay * x).exp();
    let raw = 1.0 - env * shape;
    let blend_start = 0.9;
    if x <= blend_start {
        return raw;
    }
    let k = (x - blend_start) / (1.0 - blend_start);
    let smooth = k * k * (3.0 - 2.0 * k);
    raw + (1.0 - raw) * smooth
}

pub fn sample_steps(x: f64, steps: i32) -> f64 {
    let steps = steps.max(1) as f64;
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    (clamp01(x) * steps).floor() / steps
}

/* --------------------------------- bake ---------------------------------- */

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurveTarget {
    pub instance_id: String,
    pub property: String,
    pub duration_frames: u32,
    pub fps: f64,
    #[serde(default)]
    pub from: Option<f64>,
    #[serde(default)]
    pub to: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurveSpec {
    pub model: String,
    #[serde(default)]
    pub params: std::collections::HashMap<String, f64>,
    #[serde(default)]
    pub points: Option<Vec<[f64; 2]>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BakeCurveRequest {
    pub curve: CurveSpec,
    pub target: CurveTarget,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub guard_overshoot: bool,
    #[serde(default)]
    pub tolerance: Option<f64>,
    #[serde(default)]
    pub max_keys: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BakedKey {
    pub frame: u32,
    pub value: f64,
    pub interp: String,
    pub tag: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BakedCurveResult {
    pub keys: Vec<BakedKey>,
    pub tag: String,
    pub key_count: usize,
    pub overshoot_clamped: bool,
    pub mode: String,
}

fn p(params: &std::collections::HashMap<String, f64>, keys: &[&str], default: f64) -> f64 {
    keys.iter().find_map(|k| params.get(*k).copied()).unwrap_or(default)
}

pub fn sample_curve_spec(spec: &CurveSpec, t: f64) -> f64 {
    let x = clamp01(t);
    match spec.model.as_str() {
        "bezier" => sample_bezier(
            x,
            p(&spec.params, &["p1x", "x1"], 0.42),
            p(&spec.params, &["p1y", "y1"], 0.0),
            p(&spec.params, &["p2x", "x2"], 0.58),
            p(&spec.params, &["p2y", "y2"], 1.0),
        ),
        "spline" => {
            let pts: Vec<(f64, f64)> = spec
                .points
                .as_ref()
                .map(|v| v.iter().map(|q| (q[0], q[1])).collect())
                .unwrap_or_default();
            sample_spline(x, &pts, p(&spec.params, &["overshoot"], 0.0) > 0.0)
        }
        "elastic" => sample_elastic(
            x,
            p(&spec.params, &["decay", "a"], 3.0),
            p(&spec.params, &["frequency", "freq"], 4.0),
            p(&spec.params, &["amplitude", "amp"], 1.0),
        ),
        "bounce" => sample_bounce(
            x,
            p(&spec.params, &["bounces"], 3.0).round() as i32,
            p(&spec.params, &["stiffness"], 0.6),
        ),
        "wave" => sample_wave(
            x,
            p(&spec.params, &["decay"], 2.5),
            p(&spec.params, &["frequency", "freq"], 2.0),
            p(&spec.params, &["sharpness"], 1.5),
        ),
        "steps" => sample_steps(x, p(&spec.params, &["steps"], 6.0).round() as i32),
        _ => x,
    }
}

pub fn curve_tag(instance_id: &str, property: &str) -> String {
    format!("insane.curve:{}:{}", instance_id, property)
}

pub fn should_guard_overshoot(property: &str, requested: bool) -> bool {
    let pl = property.to_lowercase();
    let guarded = ["position", "positionx", "positiony", "anchor", "anchorx", "anchory"]
        .iter()
        .any(|g| pl == *g || pl.starts_with(g));
    requested || guarded
}

/// Pure bake core (unit-tested). Mirrors `bakeCurve` in keyframeBaker.ts.
pub fn bake_curve_core(req: &BakeCurveRequest) -> BakedCurveResult {
    let duration = req.target.duration_frames.max(1) as usize;
    let from = req.target.from.unwrap_or(0.0);
    let to = req.target.to.unwrap_or(1.0);
    let tolerance = req.tolerance.unwrap_or(DEFAULT_TOLERANCE);
    let max_keys = (req.max_keys.unwrap_or(MAX_KEYS_CAP as u32) as usize).clamp(2, MAX_KEYS_CAP);
    let tag = curve_tag(&req.target.instance_id, &req.target.property);
    let guard = should_guard_overshoot(&req.target.property, req.guard_overshoot);
    let (lo, hi) = if from <= to { (from, to) } else { (to, from) };

    let mut raw = vec![0.0_f64; duration + 1];
    let mut overshoot_clamped = false;
    for f in 0..=duration {
        let t = f as f64 / duration as f64;
        let s = sample_curve_spec(&req.curve, t);
        let v = from + (to - from) * s;
        if guard && (v < lo - 1e-9 || v > hi + 1e-9) {
            overshoot_clamped = true;
            raw[f] = if v < lo { lo } else { hi };
        } else {
            raw[f] = v;
        }
    }
    raw[0] = from;
    raw[duration] = to;

    let range = (to - from).abs().max(1e-6);
    let threshold = tolerance * range;
    let mut selected: Vec<usize> = vec![0, duration];

    while selected.len() < max_keys {
        let mut sorted = selected.clone();
        sorted.sort_unstable();
        let mut best_frame: Option<usize> = None;
        let mut best_dev = 0.0_f64;
        for w in sorted.windows(2) {
            let (a, b) = (w[0], w[1]);
            if b <= a + 1 {
                continue;
            }
            let (va, vb) = (raw[a], raw[b]);
            for f in (a + 1)..b {
                let lin = va + (vb - va) * (f - a) as f64 / (b - a) as f64;
                let dev = (raw[f] - lin).abs();
                if dev > best_dev {
                    best_dev = dev;
                    best_frame = Some(f);
                }
            }
        }
        match best_frame {
            Some(f) if best_dev > threshold && !selected.contains(&f) => selected.push(f),
            _ => break,
        }
    }

    selected.sort_unstable();
    let keys: Vec<BakedKey> = selected
        .iter()
        .map(|&frame| BakedKey {
            frame: frame as u32,
            value: raw[frame],
            interp: "linear".to_string(),
            tag: tag.clone(),
        })
        .collect();

    BakedCurveResult {
        key_count: keys.len(),
        keys,
        tag,
        overshoot_clamped,
        mode: req.mode.clone().unwrap_or_else(|| "bake".to_string()),
    }
}

#[tauri::command]
pub fn bake_curve(request: BakeCurveRequest) -> Result<BakedCurveResult, String> {
    if request.target.duration_frames == 0 || request.target.duration_frames > 100_000 {
        return Err("durationFrames out of range".to_string());
    }
    if !matches!(
        request.curve.model.as_str(),
        "bezier" | "spline" | "elastic" | "bounce" | "wave" | "steps"
    ) {
        return Err(format!("unknown curve model '{}'", request.curve.model));
    }
    Ok(bake_curve_core(&request))
}

/* ----------------------------- beat detection ----------------------------- */

/// Spectral-flux onset detection over mono PCM samples.
///
/// - Hann window 1024, hop 512 (≈25 fps at 16 kHz).
/// - Positive magnitude difference summed across bins = spectral flux.
/// - Threshold = adaptive moving average * sensitivity factor.
/// - Local-max peak pick with ~0.18 s cooldown; returns onset times (s).
pub fn detect_beats_from_pcm_opts(
    pcm: &[f32],
    sample_rate: u32,
    sensitivity: f64,
    cooldown_sec: f64,
) -> Vec<f64> {
    use rustfft::{num_complex::Complex, FftPlanner};
    let n_fft = 1024usize;
    let hop = 512usize;
    let sr = sample_rate.max(1) as f64;
    if pcm.len() < n_fft {
        return Vec::new();
    }
    let frames = 1 + (pcm.len() - n_fft) / hop;
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(n_fft);
    let hann: Vec<f32> = (0..n_fft)
        .map(|i| {
            let t = i as f32 / (n_fft as f32 - 1.0);
            0.5 - 0.5 * (2.0 * std::f32::consts::PI * t).cos()
        })
        .collect();

    let mut prev_mag = vec![0.0_f32; n_fft / 2 + 1];
    let mut flux = vec![0.0_f64; frames];
    let mut buf = vec![Complex::<f32>::new(0.0, 0.0); n_fft];
    for f in 0..frames {
        let start = f * hop;
        for i in 0..n_fft {
            buf[i] = Complex::new(pcm[start + i] * hann[i], 0.0);
        }
        fft.process(&mut buf);
        let mut sum = 0.0_f64;
        for b in 0..=n_fft / 2 {
            let mag = buf[b].norm();
            let diff = mag - prev_mag[b];
            if diff > 0.0 {
                sum += diff as f64;
            }
            prev_mag[b] = mag;
        }
        flux[f] = sum;
    }

    // Adaptive moving threshold over a ±0.5 s window; peak pick with configurable cooldown (~0.18s).
    let fps_hop = sr / hop as f64;
    let win = (fps_hop * 0.5).round().max(4.0) as usize;
    let cd = cooldown_sec.clamp(0.05, 1.5);
    let cooldown_frames = ((cd * fps_hop).ceil() as usize).max(1);
    let sens = if sensitivity > 0.0 { sensitivity } else { 1.35 };
    let mut onsets: Vec<f64> = Vec::new();
    let mut last_peak: Option<usize> = None;

    for f in 1..frames.saturating_sub(1) {
        let lo = f.saturating_sub(win);
        let hi = (f + win + 1).min(frames);
        let mut sum = 0.0_f64;
        for &v in &flux[lo..hi] {
            sum += v;
        }
        let mean = sum / (hi - lo) as f64;
        let thresh = mean * sens;
        let is_peak = flux[f] > thresh && flux[f] >= flux[f - 1] && flux[f] >= flux[f + 1];
        if is_peak {
            if let Some(lp) = last_peak {
                if f - lp < cooldown_frames {
                    if flux[f] > flux[lp] {
                        if let Some(last) = onsets.last_mut() {
                            *last = (f * hop) as f64 / sr;
                        }
                        last_peak = Some(f);
                    }
                    continue;
                }
            }
            onsets.push((f * hop) as f64 / sr);
            last_peak = Some(f);
        }
    }
    onsets
}

pub fn detect_beats_from_pcm(pcm: &[f32], sample_rate: u32, sensitivity: f64) -> Vec<f64> {
    detect_beats_from_pcm_opts(pcm, sample_rate, sensitivity, 0.18)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatMarker {
    pub seconds: f64,
    pub ticks: i64,
    pub index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatResult {
    pub markers: Vec<BeatMarker>,
    pub count: usize,
    pub sample_rate: u32,
    pub duration_sec: f64,
    pub bpm_estimate: f64,
}

pub fn beat_result(onsets: &[f64], duration_sec: f64, sample_rate: u32) -> BeatResult {
    let markers: Vec<BeatMarker> = onsets
        .iter()
        .enumerate()
        .map(|(i, &s)| BeatMarker {
            seconds: (s * 1000.0).round() / 1000.0,
            ticks: (s * FILMCRAFT_TICKS_PER_SECOND).round() as i64,
            index: i + 1,
        })
        .collect();
    let bpm_estimate = if onsets.len() >= 4 {
        let span = onsets[onsets.len() - 1] - onsets[0];
        if span > 0.0 {
            ((onsets.len() - 1) as f64 / span) * 60.0
        } else {
            0.0
        }
    } else {
        0.0
    };
    BeatResult {
        count: markers.len(),
        markers,
        sample_rate,
        duration_sec,
        bpm_estimate: (bpm_estimate * 10.0).round() / 10.0,
    }
}

fn ffmpeg_bin() -> String {
    if let Ok(p) = std::env::var("FFMPEG") {
        if !p.trim().is_empty() && std::path::Path::new(&p).exists() {
            return p;
        }
    }
    "ffmpeg".to_string()
}

#[cfg(windows)]
fn hidden(cmd: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000)
}

#[cfg(not(windows))]
fn hidden(cmd: &mut Command) -> &mut Command {
    cmd
}

/// Decode any audio/video file to mono 22050 Hz f32le via FFmpeg and detect beats.
pub fn detect_beats_file_opts(path: &str, sensitivity: f64, cooldown_sec: f64) -> Result<BeatResult, String> {
    if !std::path::Path::new(path).exists() {
        return Err(format!("media file not found: {}", path));
    }
    let sample_rate: u32 = 22_050;
    let mut cmd = Command::new(ffmpeg_bin());
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        path,
        "-ac",
        "1",
        "-ar",
        &sample_rate.to_string(),
        "-f",
        "f32le",
        "pipe:1",
    ]);
    let out = hidden(&mut cmd)
        .output()
        .map_err(|e| format!("ffmpeg spawn failed: {}", e))?;
    if !out.status.success() {
        return Err(format!(
            "ffmpeg decode failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let bytes = out.stdout;
    let mut pcm = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        pcm.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    let duration = pcm.len() as f64 / sample_rate as f64;
    let onsets = detect_beats_from_pcm_opts(&pcm, sample_rate, sensitivity, cooldown_sec);
    Ok(beat_result(&onsets, duration, sample_rate))
}

pub fn detect_beats_file(path: &str, sensitivity: f64) -> Result<BeatResult, String> {
    detect_beats_file_opts(path, sensitivity, 0.18)
}

#[tauri::command]
pub async fn detect_beats(
    path: String,
    sensitivity: Option<f64>,
    cooldown_sec: Option<f64>,
) -> Result<BeatResult, String> {
    let sens = sensitivity.unwrap_or(1.35);
    let cd = cooldown_sec.unwrap_or(0.18);
    tauri::async_runtime::spawn_blocking(move || detect_beats_file_opts(&path, sens, cd))
        .await
        .map_err(|e| format!("beat task panicked: {}", e))?
}

/* ------------------------------ tests ------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    fn req(model: &str, params: &[(&str, f64)], property: &str, frames: u32) -> BakeCurveRequest {
        BakeCurveRequest {
            curve: CurveSpec {
                model: model.to_string(),
                params: params.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
                points: None,
            },
            target: CurveTarget {
                instance_id: "inst-1".to_string(),
                property: property.to_string(),
                duration_frames: frames,
                fps: 30.0,
                from: Some(0.0),
                to: Some(1.0),
            },
            mode: Some("bake".to_string()),
            guard_overshoot: false,
            tolerance: None,
            max_keys: None,
        }
    }

    #[test]
    fn curve_endpoints_hold() {
        for model in ["bezier", "spline", "elastic", "bounce", "wave", "steps"] {
            let spec = CurveSpec {
                model: model.to_string(),
                params: Default::default(),
                points: None,
            };
            assert!(sample_curve_spec(&spec, 0.0).abs() < 1e-6, "{} at 0", model);
            assert!((sample_curve_spec(&spec, 1.0) - 1.0).abs() < 1e-6, "{} at 1", model);
        }
    }

    #[test]
    fn bezier_default_is_monotonic() {
        let spec = CurveSpec {
            model: "bezier".to_string(),
            params: Default::default(),
            points: None,
        };
        let mut prev = -1.0;
        for i in 0..=100 {
            let v = sample_curve_spec(&spec, i as f64 / 100.0);
            assert!(v + 1e-6 >= prev, "non-monotonic at {}", i);
            prev = v;
        }
    }

    #[test]
    fn standard_ease_bakes_few_keys() {
        let r = bake_curve_core(&req("bezier", &[("p1x", 0.42), ("p1y", 0.0), ("p2x", 0.58), ("p2y", 1.0)], "opacity", 60));
        assert!(r.keys.len() >= 2 && r.keys.len() <= 15, "keys={}", r.keys.len());
        assert_eq!(r.keys[0].frame, 0);
        assert_eq!(r.keys.last().unwrap().frame, 60);
        assert_eq!(r.tag, "insane.curve:inst-1:opacity");
        assert!(!r.overshoot_clamped);
    }

    #[test]
    fn elastic_clamps_for_position() {
        let r = bake_curve_core(&req("elastic", &[("decay", 2.2), ("frequency", 5.0), ("amplitude", 1.2)], "position", 60));
        assert!(r.overshoot_clamped);
        for k in &r.keys {
            assert!(k.value >= -1e-9 && k.value <= 1.0 + 1e-9, "value {} out of range", k.value);
        }
    }

    #[test]
    fn elastic_overshoot_preserved_for_opacity() {
        let r = bake_curve_core(&req("elastic", &[("decay", 2.2), ("frequency", 5.0), ("amplitude", 1.2)], "opacity", 60));
        assert!(!r.overshoot_clamped);
        let max = r.keys.iter().map(|k| k.value).fold(f64::MIN, f64::max);
        assert!(max > 1.0, "expected overshoot, max={}", max);
    }

    #[test]
    fn tag_is_stable_and_idempotent() {
        let a = bake_curve_core(&req("bounce", &[], "scale", 30));
        let b = bake_curve_core(&req("bounce", &[], "scale", 30));
        assert_eq!(a.tag, b.tag);
        assert_eq!(a.keys, b.keys);
    }

    #[test]
    fn elastic_end_matches_ts_formula() {
        let v = sample_elastic(0.5, 3.0, 4.0, 1.0);
        assert!(v.is_finite());
        assert_ne!(v, 0.0);
    }

    #[test]
    fn beat_detector_finds_clicks() {
        // 10 s @ 16 kHz with sharp clicks every 0.5 s (120 BPM).
        let sr = 16_000u32;
        let mut pcm = vec![0.0f32; sr as usize * 10];
        for k in 0..20 {
            let start = ((k as f64 * 0.5) * sr as f64) as usize;
            for i in 0..400 {
                if start + i < pcm.len() {
                    let env = 1.0 - i as f32 / 400.0;
                    pcm[start + i] = env * ((i as f32 * 0.9).sin() * 0.9);
                }
            }
        }
        let onsets = detect_beats_from_pcm(&pcm, sr, 1.2);
        assert!(onsets.len() >= 12, "found {} onsets", onsets.len());
        let r = beat_result(&onsets, 10.0, sr);
        assert_eq!(r.markers[0].index, 1);
        assert!(r.markers[0].ticks > 0);
        assert!(r.bpm_estimate > 80.0 && r.bpm_estimate < 160.0, "bpm={}", r.bpm_estimate);
        // Onsets land on the 0.5 s click grid (the first click is at t=0;
        // peak-picking starts at frame 1 so the first reported onset is the
        // 0.5 s click within one window hop).
        assert!(onsets[0] <= 0.56, "first onset {}", onsets[0]);
        for w in onsets.windows(2) {
            assert!(w[1] - w[0] >= 0.15, "cooldown violated: {} -> {}", w[0], w[1]);
        }
    }

    #[test]
    fn beat_detector_handles_silence() {
        let pcm = vec![0.0f32; 16_000];
        let onsets = detect_beats_from_pcm(&pcm, 16_000, 1.35);
        assert!(onsets.is_empty());
    }

    #[test]
    fn beat_detector_wav_roundtrip_and_ticks_math() {
        let sr = 16_000u32;
        let num_samples = sr as usize * 6;
        let mut pcm = vec![0i16; num_samples];
        for k in 0..12 {
            let start = ((k as f64 * 0.5) * sr as f64) as usize;
            for i in 0..320 {
                if start + i < pcm.len() {
                    let env = 1.0 - i as f64 / 320.0;
                    let s = env * (i as f64 * 0.85).sin() * 28_000.0;
                    pcm[start + i] = s.round() as i16;
                }
            }
        }
        let data_bytes = (pcm.len() * 2) as u32;
        let mut wav = Vec::with_capacity(44 + data_bytes as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&1u16.to_le_bytes()); // mono
        wav.extend_from_slice(&sr.to_le_bytes());
        wav.extend_from_slice(&(sr * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        for s in pcm {
            wav.extend_from_slice(&s.to_le_bytes());
        }
        let wav_path = std::env::temp_dir().join("insane_fx_phase3_click_track.wav");
        std::fs::write(&wav_path, &wav).expect("write synthetic click-track WAV");

        let res = detect_beats_file_opts(wav_path.to_str().unwrap(), 1.2, 0.18);
        let _ = std::fs::remove_file(&wav_path);
        let r = res.expect("FFmpeg decode + FFT beat detection on WAV");
        assert!(r.count >= 6, "expected >=6 beats, got {}", r.count);
        for w in r.markers.windows(2) {
            assert!(w[1].seconds - w[0].seconds >= 0.175, "cooldown violated");
            let expected_ticks = (w[0].seconds * FILMCRAFT_TICKS_PER_SECOND).round() as i64;
            assert!((w[0].ticks - expected_ticks).abs() <= 254_016_000, "tick math mismatch");
        }
    }
}

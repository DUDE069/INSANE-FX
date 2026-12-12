//! FFmpeg overlay generation engine for INSANE-FX.
//! Probes the local FFmpeg install and generates ProRes 4444 alpha MOV,
//! H.264 Screen/Add blend MP4, audio-reactive MP4 and Clip Lab bakes.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// FFmpeg capability probe result
#[derive(Debug, Clone)]
pub struct FfmpegProbe {
    pub available: bool,
    pub alpha_codec: String,
    pub blend_codec: String,
    pub version: Option<String>,
}

/// Overlay generation result
#[derive(Debug, Clone)]
pub struct OverlayResult {
    pub output_path: PathBuf,
    pub output_tier: String,
    pub format: String,
    pub file_size: u64,
    pub ffmpeg_pid: Option<u32>,
}

/// Generator parameters for procedural categories
#[derive(Debug, Clone)]
pub struct GeneratorParams {
    pub intensity: f32,
    pub speed: f32,
    pub color: Option<[f32; 3]>,
    pub size: f32,
    pub frequency: f32,
}

/// All supported overlay types
#[derive(Debug, Clone)]
pub enum OverlayType {
    AlphaMov {
        effect_id: String,
        intensity: f32,
        generator_params: Option<GeneratorParams>,
    },
    ScreenMp4 {
        effect_id: String,
        intensity: f32,
        generator_params: Option<GeneratorParams>,
    },
    AudioSpectrum {
        effect_id: String,
        bands: u32,
        height: f32,
        audio_path: PathBuf,
    },
    ClipLab {
        effect_id: String,
        source_clip: PathBuf,
        filtergraph: String,
    },
}

/// FFmpeg module
pub struct FFmpegModule;

impl FFmpegModule {
    /// Probe FFmpeg availability and preferred codecs
    pub fn probe() -> FfmpegProbe {
        let mut alpha_codec = String::new();
        let mut version = None;
        let mut available = false;

        if Command::new("ffmpeg").arg("-version").output().is_ok() {
            available = true;
            alpha_codec = "prores_ks -profile:v 4 -pix_fmt yuva444p10le".to_string();
            if let Ok(out) = Command::new("ffmpeg").arg("-version").output() {
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    if line.contains("ffmpeg version") {
                        let parts: Vec<&str> = line.split_whitespace().collect();
                        if parts.len() > 3 {
                            version = Some(parts[3].to_string());
                        }
                        break;
                    }
                }
            }
        }

        FfmpegProbe {
            available,
            alpha_codec,
            blend_codec: "h264".to_string(),
            version,
        }
    }

    /// Ensure the cache directory exists and return its path
    fn cache_dir() -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap_or(Path::new("."))
            .join("cache")
            .join("drag");
        let _ = fs::create_dir_all(&dir);
        dir
    }

    /// Simple deterministic hash for cache keys (FNV-1a)
    fn hash(input: &str) -> String {
        let mut value: u64 = 0xcbf29ce484222325;
        for byte in input.as_bytes() {
            value ^= *byte as u64;
            value = value.wrapping_mul(0x100000001b3);
        }
        format!("{:x}", value)
    }

    /// Generate an alpha-channel ProRes 4444 MOV overlay
    pub fn generate_alpha_mov(
        effect_id: &str,
        intensity: f32,
        resolution: (u32, u32),
        fps: f32,
    ) -> Result<OverlayResult, String> {
        let key = Self::hash(&format!(
            "{}_{}_{}_{}_{}",
            effect_id, intensity, resolution.0, resolution.1, fps
        ));
        let out = Self::cache_dir().join(format!("{}_alpha_{}.mov", effect_id, key));
        if out.exists() {
            return Ok(Self::result(out, "alpha_mov", "mov"));
        }

        let vf = format!(
            "color=c=white:s={}x{}:d=1,format=yuva444p10le,geq=alpha='128'",
            resolution.0, resolution.1
        );
        let status = Command::new("ffmpeg")
            .args(&[
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", &vf,
                "-c:v", "prores_ks", "-profile:v", "4",
                "-pix_fmt", "yuva444p10le", "-r", &fps.to_string(),
                out.to_str().unwrap(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("ffmpeg spawn failed: {}", e))?;

        if !status.success() {
            return Err("ffmpeg failed to generate alpha MOV".to_string());
        }
        Ok(Self::result(out, "alpha_mov", "mov"))
    }

    /// Generate a Screen/Add blend H.264 MP4 overlay
    pub fn generate_screen_mp4(
        effect_id: &str,
        intensity: f32,
        resolution: (u32, u32),
        fps: f32,
    ) -> Result<OverlayResult, String> {
        let key = Self::hash(&format!(
            "{}_{}_{}_{}_{}",
            effect_id, intensity, resolution.0, resolution.1, fps
        ));
        let out = Self::cache_dir().join(format!("{}_blend_{}.mp4", effect_id, key));
        if out.exists() {
            return Ok(Self::result(out, "blend_mp4", "mp4"));
        }

        let vf = format!("color=c=black:s={}x{}:d=1", resolution.0, resolution.1);
        let status = Command::new("ffmpeg")
            .args(&[
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", &vf,
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-crf", "23", "-r", &fps.to_string(),
                out.to_str().unwrap(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("ffmpeg spawn failed: {}", e))?;

        if !status.success() {
            return Err("ffmpeg failed to generate blend MP4".to_string());
        }
        Ok(Self::result(out, "blend_mp4", "mp4"))
    }

    /// Generate an audio spectrum MP4 from an audio file
    pub fn generate_audio_spectrum(
        effect_id: &str,
        bands: u32,
        audio_path: &Path,
        resolution: (u32, u32),
    ) -> Result<OverlayResult, String> {
        if !audio_path.exists() {
            return Err(format!("Audio file not found: {:?}", audio_path));
        }
        let key = Self::hash(&format!(
            "{}_{}_{}_{}",
            effect_id, bands, audio_path.display(), resolution.0
        ));
        let out = Self::cache_dir().join(format!("{}_spectrum_{}.mp4", effect_id, key));
        if out.exists() {
            return Ok(Self::result(out, "blend_mp4", "mp4"));
        }

        let vf = format!(
            "showwavespic=s={}x{}:mode=cline:nb={},format=yuv420p",
            resolution.0, resolution.1, bands
        );
        let status = Command::new("ffmpeg")
            .args(&[
                "-y", "-hide_banner", "-loglevel", "error",
                "-i", audio_path.to_str().unwrap(),
                "-vf", &vf,
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-frames:v", "1",
                out.to_str().unwrap(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("ffmpeg spawn failed: {}", e))?;

        if !status.success() {
            return Err("ffmpeg failed to generate audio spectrum".to_string());
        }
        Ok(Self::result(out, "blend_mp4", "mp4"))
    }

    /// Generate a Clip Lab baked MP4 from a source clip with a filtergraph
    pub fn generate_clip_lab(
        effect_id: &str,
        source_clip: &Path,
        filtergraph: &str,
    ) -> Result<OverlayResult, String> {
        if !source_clip.exists() {
            return Err(format!("Source clip not found: {:?}", source_clip));
        }
        let key = Self::hash(&format!(
            "{}_{}_{}",
            effect_id, source_clip.display(), filtergraph
        ));
        let out = Self::cache_dir().join(format!("{}_clip_lab_{}.mp4", effect_id, key));
        if out.exists() {
            return Ok(Self::result(out, "blend_mp4", "mp4"));
        }

        let status = Command::new("ffmpeg")
            .args(&[
                "-y", "-hide_banner", "-loglevel", "error",
                "-i", source_clip.to_str().unwrap(),
                "-vf", filtergraph,
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23",
                out.to_str().unwrap(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("ffmpeg spawn failed: {}", e))?;

        if !status.success() {
            return Err("ffmpeg failed to bake Clip Lab effect".to_string());
        }
        Ok(Self::result(out, "blend_mp4", "mp4"))
    }

    /// Build an OverlayResult from an output path
    fn result(path: PathBuf, tier: &str, format: &str) -> OverlayResult {
        let file_size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        OverlayResult {
            output_path: path,
            output_tier: tier.to_string(),
            format: format.to_string(),
            file_size,
            ffmpeg_pid: None,
        }
    }
}

/// Generate an overlay based on type descriptor
pub fn generate_overlay(
    effect_id: &str,
    overlay_type: &str,
    intensity: f32,
    resolution: (u32, u32),
    fps: f32,
    source_audio: Option<&Path>,
) -> Result<OverlayResult, String> {
    if !FFmpegModule::probe().available {
        return Err("FFmpeg not available".to_string());
    }

    match overlay_type {
        "alpha_mov" => FFmpegModule::generate_alpha_mov(effect_id, intensity, resolution, fps),
        "blend_mp4" | "screen_mp4" | "add_mp4" => {
            FFmpegModule::generate_screen_mp4(effect_id, intensity, resolution, fps)
        }
        "spectrum" => {
            let audio = source_audio.ok_or("Audio path required for spectrum")?;
            FFmpegModule::generate_audio_spectrum(effect_id, 30, audio, resolution)
        }
        "clip_lab" => {
            let clip = source_audio.ok_or("Source clip path required for Clip Lab")?;
            FFmpegModule::generate_clip_lab(effect_id, clip, "eq=contrast=1.1")
        }
        other => Err(format!("Unknown overlay type: {}", other)),
    }
}

/// Write a small WAV file for a starter SFX using FFmpeg's synth filter
pub fn generate_sfx_wav(name: &str, frequency: u16, duration: f32) -> Result<PathBuf, String> {
    let out = FFmpegModule::cache_dir().join(format!("{}.wav", name));
    if out.exists() {
        return Ok(out);
    }
    let filter = format!("sine=frequency={}:duration={}", frequency, duration);
    let status = Command::new("ffmpeg")
        .args(&[
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", &filter,
            "-c:a", "pcm_s16le", "-ar", "44100", "-ac", "1",
            out.to_str().unwrap(),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("ffmpeg spawn failed: {}", e))?;
    if !status.success() {
        return Err(format!("ffmpeg failed to generate SFX {}", name));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_probe_runs() {
        let probe = FFmpegModule::probe();
        println!("FFmpeg available: {}", probe.available);
    }

    #[test]
    fn test_invalid_overlay_type() {
        let r = generate_overlay("x", "invalid", 0.5, (320, 240), 30.0, None);
        assert!(r.is_err());
    }

    #[test]
    fn test_hash_deterministic() {
        assert_eq!(FFmpegModule::hash("abc"), FFmpegModule::hash("abc"));
        assert_ne!(FFmpegModule::hash("abc"), FFmpegModule::hash("abd"));
    }
}
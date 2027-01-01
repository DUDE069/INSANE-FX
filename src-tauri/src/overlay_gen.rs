//! FFmpeg overlay generation engine for INSANE-FX.
//! Probes the local FFmpeg install and generates ProRes 4444 alpha MOV,
//! H.264 Screen/Add blend MP4, audio-reactive MP4 and Clip Lab bakes.
//!
//! Parameter parity with the TS preview engine (Spec 006, shared constants):
//! - blur:   preview Gaussian sigma = t*12  <->  apply gblur=sigma={t*12}
//! - glow:   preview screen-blend opacity = 0.3+t*0.5
//!           <->  blend=all_mode=screen:all_opacity={0.3+t*0.5} (sigma=8 bloom)
//! - grain:  preview noise amount = 5+t*40  <->  noise=alls={5+t*40}:allf=t
//! - glitch: preview RGB shift = 3+t*10 px  <->  rgbashift=rh={3+t*10}
//! - vignette angle = PI/5 + t
//! where t = norm01(intensity slider). See main.rs `filter_for_effect`.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Spawn helper: CREATE_NO_WINDOW (0x08000000) on Windows so FFmpeg never
/// flashes a console window from the GUI app.
fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd
}

/// Optional override for the render cache dir. Set once by main.rs to the
/// Tauri app-cache `exports/` dir so artifacts don't depend on the
/// compile-time manifest path or the process cwd.
static CACHE_BASE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Set the render cache base directory (first call wins).
pub fn set_cache_base(dir: PathBuf) {
    let _ = CACHE_BASE.set(dir);
}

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

/// Delivery format for true-alpha animated overlays (Spec 007).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrueAlphaFormat {
    /// WebM VP9 `yuva420p` — explicit request only. The default decoder
    /// reports plain `yuv420p`, so any host that does not force libvpx-vp9
    /// paints the frame opaque black (the "black timeline box" bug).
    Webm,
    /// ProRes 4444 `.mov` with alpha — the FilmCraft/Universal default,
    /// because every NLE decodes `yuva444p*` without special handling.
    Prores,
    /// H.264 MP4 with the animated content composited over black
    /// (only when `mp4` is explicitly requested).
    OpaqueMp4,
}

impl TrueAlphaFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Webm => "webm",
            Self::Prores => "mov",
            Self::OpaqueMp4 => "mp4",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Webm => "webm_alpha",
            Self::Prores => "prores4444",
            Self::OpaqueMp4 => "opaque_mp4",
        }
    }
}

/// Per-pixel geq channel expressions for one effect (Spec 007 true alpha).
#[derive(Debug, Clone)]
pub struct AlphaExprs {
    pub r: String,
    pub g: String,
    pub b: String,
    pub a: String,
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

        if hidden_command("ffmpeg").arg("-version").output().is_ok() {
            available = true;
            alpha_codec = "prores_ks -profile:v 4 -pix_fmt yuva444p10le".to_string();
            if let Ok(out) = hidden_command("ffmpeg").arg("-version").output() {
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
        if let Some(base) = CACHE_BASE.get() {
            let _ = fs::create_dir_all(base);
            return base.clone();
        }
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap_or(Path::new("."))
            .join("cache")
            .join("drag");
        let _ = fs::create_dir_all(&dir);
        dir
    }

    /// Cache version salt — bump this to invalidate all stale cached overlays
    /// baked with the old purple diagonal-stripe fallback (v1). v2 renders
    /// fully transparent frames for unrecognized effect IDs.
    const CACHE_VERSION: &str = "v2_clean_alpha";

    /// Simple deterministic hash for cache keys (FNV-1a).
    /// Includes CACHE_VERSION so old v1 cached files never collide.
    fn hash(input: &str) -> String {
        let mut value: u64 = 0xcbf29ce484222325;
        for byte in input.as_bytes() {
            value ^= *byte as u64;
            value = value.wrapping_mul(0x100000001b3);
        }
        format!("{:x}", value)
    }

    /// Versioned hash: prepends CACHE_VERSION so v1 cache keys are never reused.
    fn hash_v2(input: &str) -> String {
        Self::hash(&format!("{}_{}", Self::CACHE_VERSION, input))
    }

    /// Generate an alpha-channel ProRes 4444 MOV overlay (1 s, legacy wrapper)
    pub fn generate_alpha_mov(
        effect_id: &str,
        intensity: f32,
        resolution: (u32, u32),
        fps: f32,
    ) -> Result<OverlayResult, String> {
        Self::generate_alpha_mov_with_duration(effect_id, intensity, resolution, fps, 1.0)
    }

    /// Generate an alpha-channel ProRes 4444 MOV overlay with explicit duration (seconds)
    pub fn generate_alpha_mov_with_duration(
        effect_id: &str,
        intensity: f32,
        resolution: (u32, u32),
        fps: f32,
        duration: f32,
    ) -> Result<OverlayResult, String> {
        let duration = duration.max(0.1);
        let key = Self::hash_v2(&format!(
            "{}_{}_{}_{}_{}_{}",
            effect_id, intensity, resolution.0, resolution.1, fps, duration
        ));
        let out = Self::cache_dir().join(format!("{}_alpha_{}.mov", effect_id, key));
        if out.exists() {
            return Ok(Self::result(out, "alpha_mov", "mov"));
        }

        if !has_alpha_content(effect_id) {
            return Err(format!(
                "Open Concat or FilmCraft to apply native effect '{}', or choose a Visual Overlay card (glow, light leak, grain, glitch, flash)",
                effect_id
            ));
        }

        // Slider intensity propagates into the generated file as alpha level.
        // Render genuine visible pixels using alpha_lavfi_source instead of flat tint.
        let duration = duration.clamp(1.0, 10.0);
        let source = alpha_lavfi_source(effect_id, intensity, resolution, fps, duration);
        let _permit = crate::render_gate::acquire();
        let status = hidden_command("ffmpeg")
            .args(&[
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", &source,
                "-c:v", "prores_ks", "-profile:v", "4",
                "-pix_fmt", "yuva444p10le",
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

    /// Generate a Screen/Add blend H.264 MP4 overlay (1 s, legacy wrapper)
    pub fn generate_screen_mp4(
        effect_id: &str,
        intensity: f32,
        resolution: (u32, u32),
        fps: f32,
    ) -> Result<OverlayResult, String> {
        Self::generate_screen_mp4_with_duration(effect_id, intensity, resolution, fps, 1.0)
    }

    /// Generate a Screen/Add blend H.264 MP4 overlay with explicit duration (seconds).
    /// Solid gray at the intensity level (black at 0); `+faststart` for NLE import.
    pub fn generate_screen_mp4_with_duration(
        effect_id: &str,
        intensity: f32,
        resolution: (u32, u32),
        fps: f32,
        duration: f32,
    ) -> Result<OverlayResult, String> {
        let duration = duration.max(0.1);
        let key = Self::hash_v2(&format!(
            "{}_{}_{}_{}_{}_{}",
            effect_id, intensity, resolution.0, resolution.1, fps, duration
        ));
        let out = Self::cache_dir().join(format!("{}_blend_{}.mp4", effect_id, key));
        if out.exists() {
            return Ok(Self::result(out, "blend_mp4", "mp4"));
        }

        // Slider intensity propagates into the generated file as base gray level.
        let v = (intensity.clamp(0.0, 1.0) * 255.0).round() as u32;
        let vf = format!(
            "color=c=0x{:02x}{:02x}{:02x}:s={}x{}:d={}",
            v, v, v, resolution.0, resolution.1, duration
        );
        let _permit = crate::render_gate::acquire();
        let status = hidden_command("ffmpeg")
            .args(&[
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", &vf,
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-crf", "23", "-movflags", "+faststart", "-r", &fps.to_string(),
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

    /// Generate a green-screen H.264 MP4 overlay: solid canonical chroma green
    /// #00B140 (fixed — editors key this exact color; intensity does not tint it).
    /// `intensity` is accepted for signature symmetry and included in the cache key.
    pub fn generate_green_mp4(
        effect_id: &str,
        _intensity: f32,
        resolution: (u32, u32),
        fps: f32,
        duration: f32,
    ) -> Result<OverlayResult, String> {
        let duration = duration.max(0.1);
        let key = Self::hash_v2(&format!(
            "{}_green_{}_{}_{}_{}_{}",
            effect_id, _intensity, resolution.0, resolution.1, fps, duration
        ));
        let out = Self::cache_dir().join(format!("{}_green_{}.mp4", effect_id, key));
        if out.exists() {
            return Ok(Self::result(out, "green_mp4", "mp4"));
        }
        let vf = format!(
            "color=c=0x00B140:s={}x{}:d={}",
            resolution.0, resolution.1, duration
        );
        let _permit = crate::render_gate::acquire();
        let status = hidden_command("ffmpeg")
            .args(&[
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", &vf,
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-crf", "23", "-movflags", "+faststart", "-r", &fps.to_string(),
                out.to_str().unwrap(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("ffmpeg spawn failed: {}", e))?;
        if !status.success() {
            return Err("ffmpeg failed to generate green-screen MP4".to_string());
        }
        Ok(Self::result(out, "green_mp4", "mp4"))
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
        let key = Self::hash_v2(&format!(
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
        let _permit = crate::render_gate::acquire();
        let status = hidden_command("ffmpeg")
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
        let key = Self::hash_v2(&format!(
            "{}_{}_{}",
            effect_id, source_clip.display(), filtergraph
        ));
        let out = Self::cache_dir().join(format!("{}_clip_lab_{}.mp4", effect_id, key));
        if out.exists() {
            return Ok(Self::result(out, "blend_mp4", "mp4"));
        }

        let _permit = crate::render_gate::acquire();
        let status = hidden_command("ffmpeg")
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

    /// True-alpha animated overlay (Spec 007): transparent lavfi source with
    /// category-driven, time-dependent geq expressions. WebM VP9 alpha by
    /// default; ProRes 4444 or opaque MP4 only on explicit request.
    pub fn render_true_alpha(
        effect_id: &str,
        intensity: f32,
        resolution: (u32, u32),
        fps: f32,
        duration: f32,
        format: TrueAlphaFormat,
    ) -> Result<OverlayResult, String> {
        Self::render_true_alpha_in(
            &Self::cache_dir(),
            effect_id,
            intensity,
            resolution,
            fps,
            duration,
            format,
        )
    }

    /// Testable core of [`render_true_alpha`] with an explicit output dir.
    pub fn render_true_alpha_in(
        dir: &Path,
        effect_id: &str,
        intensity: f32,
        resolution: (u32, u32),
        fps: f32,
        duration: f32,
        format: TrueAlphaFormat,
    ) -> Result<OverlayResult, String> {
        let duration = duration.clamp(1.0, 10.0);
        let fps = if fps > 0.0 { fps } else { 30.0 };
        let source = alpha_lavfi_source_checked(effect_id, intensity, resolution, fps, duration)?;
        let key = Self::hash_v2(&format!(
            "truealpha_v1_{}_{}_{}_{}_{}_{}_{:?}",
            effect_id, intensity, resolution.0, resolution.1, fps, duration, format
        ));
        let out = dir.join(format!("{}_alpha_{}.{}", effect_id, key, format.extension()));
        if out.exists() {
            crate::app_log::info(
                "overlay_gen",
                format!("cache hit true_alpha {} ({}) -> {}", effect_id, format.label(), out.display()),
            );
            return Ok(Self::result(out, format.label(), format.extension()));
        }
        crate::app_log::info(
            "overlay_gen",
            format!("render true_alpha {} ({} {}x{} @{}fps {}s)", effect_id, format.label(), resolution.0, resolution.1, fps, duration),
        );
        std::fs::create_dir_all(dir).map_err(|e| format!("cannot create render dir: {}", e))?;
        let out_str = out.to_string_lossy().into_owned();

        match format {
            TrueAlphaFormat::Webm => run_hidden_ffmpeg(&[
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", &source,
                "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p",
                "-metadata:s:v:0", "alpha_mode=1",
                "-auto-alt-ref", "0", "-deadline", "realtime", "-cpu-used", "6",
                "-b:v", "0", "-crf", "18",
                &out_str,
            ])?,
            TrueAlphaFormat::Prores => run_hidden_ffmpeg(&[
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", &source,
                "-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le",
                &out_str,
            ])?,
            TrueAlphaFormat::OpaqueMp4 => {
                // Composite the alpha content over black before dropping alpha.
                let opaque = format!("{},premultiply=inplace=1,format=yuv420p", source);
                run_hidden_ffmpeg(&[
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", &opaque,
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23",
                    "-movflags", "+faststart",
                    &out_str,
                ])?
            }
        }

        if !out.exists() || fs::metadata(&out).map(|m| m.len()).unwrap_or(0) == 0 {
            let msg = format!("ffmpeg produced no true-alpha output for '{}'", effect_id);
            crate::app_log::error("overlay_gen", &msg);
            return Err(msg);
        }

        // Export receipt: path, exact size and the pixel format a host NLE
        // decodes. A WebM whose default decoder reports no alpha is the
        // "black timeline box" bug, so it is called out loudly, never silent.
        let size = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
        let pix_fmt = probe_pix_fmt(&out);
        crate::app_log::info(
            "overlay_gen",
            format!(
                "[OK] export {} -> {} ({} bytes, {}x{} @{}fps {:.1}s, pix_fmt={})",
                effect_id,
                out.display(),
                size,
                resolution.0,
                resolution.1,
                fps,
                duration,
                pix_fmt.as_deref().unwrap_or("unknown")
            ),
        );
        if format == TrueAlphaFormat::Webm && !pix_fmt.as_deref().unwrap_or("").starts_with("yuva") {
            crate::app_log::warn(
                "overlay_gen",
                format!(
                    "[WARN] {} WebM alpha is invisible to the default decoder (pix_fmt={}) — editors that do not force libvpx-vp9 paint it as an opaque black box. Deliver ProRes 4444 (.mov) for universal compatibility.",
                    effect_id,
                    pix_fmt.as_deref().unwrap_or("unknown")
                ),
            );
        }

        Ok(Self::result(out, format.label(), format.extension()))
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

/// Render an argv as a single reproducible command line for the Console.
/// Long lavfi `geq` graphs are kept intact on purpose: an export must be
/// replayable byte-for-byte from its log line.
fn args_display(args: &[&str]) -> String {
    args.iter()
        .map(|a| {
            if a.chars().any(char::is_whitespace) {
                format!("\"{}\"", a)
            } else {
                (*a).to_string()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Run FFmpeg hidden; log the exact command, exit code and duration, and
/// error with the exit status when it fails. Never silent: every export
/// leaves a full `[ACTION]` / `[OK]` / `[ERROR]` trace in the Console.
fn run_hidden_ffmpeg(args: &[&str]) -> Result<(), String> {
    let _permit = crate::render_gate::acquire();
    let rendered = args_display(args);
    crate::app_log::info("ffmpeg", format!("[ACTION] ffmpeg {}", rendered));
    let started = std::time::Instant::now();
    let status = hidden_command("ffmpeg")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| {
            let msg = format!("ffmpeg spawn failed: {}", e);
            crate::app_log::error("ffmpeg", &msg);
            msg
        })?;
    let dt = started.elapsed().as_millis();
    let code = status
        .code()
        .map(|c| c.to_string())
        .unwrap_or_else(|| "signal".to_string());
    if status.success() {
        crate::app_log::info("ffmpeg", format!("[OK] ffmpeg exit={} ({}ms)", code, dt));
        Ok(())
    } else {
        let msg = format!("ffmpeg exited with {}", status);
        crate::app_log::error(
            "ffmpeg",
            format!("[ERROR] {} :: ffmpeg {} ({}ms)", msg, rendered, dt),
        );
        Err(msg)
    }
}

/// ffprobe the first video stream's pixel format with the DEFAULT decoder —
/// the exact path a host NLE takes. VP9 alpha only surfaces when the libvpx
/// decoder is forced, so a result without `yuva` means "the editor sees no
/// alpha and will paint the frame opaque".
fn probe_pix_fmt(path: &Path) -> Option<String> {
    let out = hidden_command("ffprobe")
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
        .stdin(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// Transparent-border mask: 16 px of exact zero, then an 8 px ramp. Keeping
/// the outer 8x8 blocks flat-zero is what makes the encoded corner alpha
/// decode to exactly 0 after lossy VP9 quantization.
fn edge_mask() -> &'static str {
    "clip((min(min(X,W-1-X),min(Y,H-1-Y))-16)/8,0,1)"
}

/// Category-driven, time-dependent geq expressions (Spec 007). Every
/// expression is 0 on the frame border (transparent background) and the
/// visible pixels animate with `T`.
pub fn alpha_exprs(effect_id: &str, intensity: f32, resolution: (u32, u32)) -> AlphaExprs {
    let id = effect_id.to_ascii_lowercase();
    let (wf, hf) = (resolution.0 as f64, resolution.1 as f64);
    let t = (intensity as f64).clamp(0.0, 1.0);
    let gain = 0.4 + 0.6 * t;
    let edge = edge_mask();
    let (cx, cy) = (wf / 2.0, hf / 2.0);
    let short = wf.min(hf);
    let mk = |r: &str, g: &str, b: &str, a: String| AlphaExprs {
        r: r.to_string(),
        g: g.to_string(),
        b: b.to_string(),
        a,
    };

    if id.contains("flare") || id.contains("glint") || id.contains("aperture") || id.contains("reflection") {
        // Horizontal anamorphic streak + central optical core + secondary ring
        let streak_y = format!("exp(-abs(Y-{cy:.3})/{:.3})", (short * 0.035).max(4.0));
        let streak_x = format!("exp(-abs(X-{cx:.3})/{:.3})", (wf * 0.36).max(30.0));
        let dist = format!("sqrt((X-{cx:.3})*(X-{cx:.3})+(Y-{cy:.3})*(Y-{cy:.3}))");
        let core = format!("exp(-({dist}*{dist})/(2*{:.3}))", (short * 0.11).powi(2));
        let ring = format!("0.55*exp(-pow({dist}-{:.3},2)/(2*{:.3}))", short * 0.24, (short * 0.04).powi(2));
        let a = format!("255*clip(({streak_y}*{streak_x}+0.75*{core}+{ring})*(0.65+0.35*sin(T*2.2)),0,1)*{edge}*{gain:.3}");
        return mk("190", "232", "255", a);
    }

    if id.starts_with("light") || id.contains("leak") || id.contains("burn") {
        // Multi-color diagonal sweeping light leak (amber-orange to magenta-warm)
        let sweep = "st(0,mod((X*0.8+Y*0.4)/W-T*0.38+2,1))";
        let a = format!("255*{sweep}*ld(0)*ld(0)*(3-2*ld(0))*(0.55+0.3*sin(Y*0.012+T*3.1))*{edge}*{gain:.3}");
        return mk(
            "255",
            "clip(110+120*sin((X/W)*PI+T*1.8),60,235)",
            "clip(40+150*cos((Y/H)*PI-T*1.4),20,210)",
            a,
        );
    }

    if id.contains("pro_mist") || id.contains("bloom") {
        let dist = format!("sqrt((X-{cx:.3})*(X-{cx:.3})+(Y-{cy:.3})*(Y-{cy:.3}))");
        let rad = short * 0.34;
        let a = format!(
            "180*exp(-({dist}*{dist})/(2*{:.3}))*(0.75+0.25*sin(T*2.0))*{edge}*{gain:.3}",
            rad * rad
        );
        return mk("255", "238", "225", a);
    }

    if id.contains("vignette") {
        let dx = format!("(X-{cx:.3})/{wf:.3}");
        let dy = format!("(Y-{cy:.3})/{hf:.3}");
        let r2 = format!("({dx}*{dx}+{dy}*{dy})");
        let a = format!("225*clip(({r2}-0.14)*2.4,0,1)*{edge}*{gain:.3}");
        return mk("8", "10", "14", a);
    }

    if id.contains("flash") || id.contains("exposure") || id.contains("strobe") || id.contains("flicker") || id.contains("dip_white") {
        let pulse = "clip(pow(0.5+0.5*sin(T*10.5),3),0,1)";
        let a = format!("235*{pulse}*{edge}*{gain:.3}");
        return mk("255", "250", "240", a);
    }

    if id.contains("kinetic") || id.contains("typewriter") || id.contains("tracking") || id.contains("glow_flicker") {
        let pulse = "0.75+0.25*sin(T*6.0)";
        let bar = format!(
            "clip((1.0-abs(Y-{cy:.3})/{:.3}),0,1)*clip((1.0-abs(X-{cx:.3})/{:.3}),0,1)",
            (short * 0.14).max(16.0),
            (wf * 0.34).max(40.0)
        );
        let a = format!("240*{bar}*{pulse}*{edge}*{gain:.3}");
        return mk("255", "255", "255", a);
    }

    if id.contains("halo") || id.contains("halation") || id.contains("echo") {
        // Atmospheric rose-amber radial halo ring (distinct from flat center dot)
        let dist = format!("sqrt((X-{cx:.3})*(X-{cx:.3})+(Y-{cy:.3})*(Y-{cy:.3}))");
        let ring_r = short * 0.25;
        let ring_w = (short * 0.09).max(12.0);
        let a = format!(
            "255*exp(-pow({dist}-{ring_r:.3},2)/(2*{:.3}))*(0.6+0.4*sin(2*PI*T))*{edge}*{gain:.3}",
            ring_w * ring_w
        );
        return mk("255", "145", "110", a);
    }

    if id.starts_with("glow_") || id.contains("deep_glow") || id.contains("neon_edge") {
        // Crisp distinct specular bloom + corner vignette glow (not generic yellow circle)
        let dist = format!("sqrt((X-{cx:.3})*(X-{cx:.3})+(Y-{cy:.3})*(Y-{cy:.3}))");
        let radius = short * 0.28;
        let spread = (short * 0.08).max(10.0);
        let cross = format!("0.45*exp(-abs((X-{cx:.3})*(Y-{cy:.3}))/{:.3})", (short * short * 0.015).max(80.0));
        let ring = format!("exp(-pow({dist}-{radius:.3},2)/(2*{:.3}))", spread * spread);
        let a = format!("255*clip(({ring}+{cross})*(0.65+0.35*sin(2*PI*T)),0,1)*{edge}*{gain:.3}");
        if id.contains("edge") || id.contains("neon") || id.contains("cyber") {
            return mk("110", "225", "255", a);
        }
        return mk("255", "210", "175", a);
    }

    if id.starts_with("glitch_") || id.contains("rgb_glitch") || id.contains("digital_glitch") || id.contains("rgb_split") || id.contains("vhs") || id.contains("crt") || id.contains("scanline") {
        let band = "floor(Y/12)";
        let scan = if id.contains("crt") || id.contains("scanline") || id.contains("vhs") {
            "gt(mod(Y,4),1)*0.45"
        } else {
            "0.0"
        };
        let n = format!("mod(abs(sin({band}*7.3+T*3.7))*43758.5,1)");
        let a = format!("220*clip(gt({n},0.38)*(0.5+0.5*sin(T*9+{band}))+{scan},0,1)*{edge}*{gain:.3}");
        return mk(
            &format!("255*gt({n},0.45)"),
            &format!("255*lt({n},0.55)"),
            "255",
            a,
        );
    }

    if id.starts_with("noise_") || id.contains("grain") || id.contains("dust") || id.contains("scratch") {
        let amp = 0.16 + 0.28 * t;
        let grain_noise = "mod(abs(sin(X*12.9898+Y*78.233+T*43.17))*43758.5453,1)";
        let a = format!("255*{amp:.3}*{grain_noise}*{edge}");
        return mk("245", "242", "236", a);
    }

    if id.starts_with("shadow_") {
        if id.contains("outline") || id.contains("stroke") || id.contains("bevel") {
            // Inset border frame: outermost pixels stay 0 by geometry.
            let a = format!("255*lt(abs(min(min(X,W-1-X),min(Y,H-1-Y))-8),4)");
            return mk("255", "240", "220", a);
        }
        let px = "W/2+W*0.15*sin(T*1.3)";
        let py = "H/2+H*0.15*cos(T*1.1)";
        let sigma = short * 0.25;
        let a = format!(
            "200*exp(-((X-({px}))*(X-({px}))+(Y-({py}))*(Y-({py})))/(2*{sigma:.3}*{sigma:.3}))*{edge}"
        );
        return mk("0", "0", "0", a);
    }

    if id.starts_with("generators_") {
        let px = "W/2+W*0.3*sin(T*2)";
        let py = "H/2+H*0.3*cos(T*1.7)";
        let dist = format!("sqrt((X-({px}))*(X-({px}))+(Y-({py}))*(Y-({py})))");
        let core = short * 0.10;
        let ring = core * 1.8;
        let a = format!(
            "255*(clip(({core:.3}-{dist})/6,0,1)+0.7*exp(-pow({dist}-{ring:.3},2)/40))*{edge}"
        );
        return mk("120", "255", "220", a);
    }

    if id.contains("luma") || id.contains("dissolve") || id.contains("fade") || id.contains("wipe") {
        let a = format!("220*clip((W*mod(T*0.5+0.2,1)-X)/80+0.5,0,1)*{edge}*{gain:.3}");
        return mk("245", "245", "255", a);
    }

    // Hard Rule (Bug B): Never return a silent R=G=B=A=0 expression as a
    // renderable overlay. Callers must check `has_alpha_content` or use
    // `alpha_lavfi_source_checked`.
    crate::app_log::warn(
        "overlay_gen",
        format!(
            "[BLOCKED] '{}' is a native clip effect/transition, not a visual overlay (zero blank R=G=B=A=0 output permitted).",
            effect_id
        ),
    );
    mk("0", "0", "0", "0".to_string())
}

/// True ONLY when `effect_id` renders genuine non-zero visible overlay pixels.
/// Clip transforms, shakes, blurs, and native transitions return `false`.
pub fn has_alpha_content(effect_id: &str) -> bool {
    let id = effect_id.to_ascii_lowercase();
    id.contains("flare")
        || id.contains("glint")
        || id.contains("aperture")
        || id.contains("reflection")
        || id.starts_with("light")
        || id.contains("leak")
        || id.contains("burn")
        || id.contains("halo")
        || id.contains("halation")
        || id.contains("pro_mist")
        || id.contains("bloom")
        || id.contains("echo")
        || id.starts_with("glow_")
        || id.contains("deep_glow")
        || id.contains("neon_edge")
        || id.starts_with("glitch_")
        || id.contains("rgb_glitch")
        || id.contains("digital_glitch")
        || id.contains("rgb_split")
        || id.contains("vhs")
        || id.contains("crt")
        || id.contains("scanline")
        || id.starts_with("noise_")
        || id.contains("grain")
        || id.contains("dust")
        || id.contains("scratch")
        || id.contains("vignette")
        || id.contains("flash")
        || id.contains("exposure")
        || id.contains("strobe")
        || id.contains("flicker")
        || id.contains("dip_white")
        || id.starts_with("p0_fade")
        || id.contains("luma")
        || id.contains("wipe")
        || id.contains("kinetic")
        || id.contains("typewriter")
        || id.contains("tracking")
        || id.contains("glow_flicker")
        || id.starts_with("shadow_")
        || id.starts_with("generators_")
}

/// Lavfi source string with strict zero-blank-overlay enforcement.
pub fn alpha_lavfi_source_checked(
    effect_id: &str,
    intensity: f32,
    resolution: (u32, u32),
    fps: f32,
    duration: f32,
) -> Result<String, String> {
    if !has_alpha_content(effect_id) {
        let msg = format!(
            "Open Concat or FilmCraft to apply native effect '{}', or drop a Visual Overlay card",
            effect_id
        );
        crate::app_log::warn("overlay_gen", &msg);
        return Err(msg);
    }
    Ok(alpha_lavfi_source(effect_id, intensity, resolution, fps, duration))
}

/// Lavfi source string: transparent RGBA color source + per-category geq.
pub fn alpha_lavfi_source(
    effect_id: &str,
    intensity: f32,
    resolution: (u32, u32),
    fps: f32,
    duration: f32,
) -> String {
    let e = alpha_exprs(effect_id, intensity, resolution);
    format!(
        "color=c=black@0:s={}x{}:d={:.3}:r={:.3},format=rgba,geq=r='{}':g='{}':b='{}':a='{}'",
        resolution.0, resolution.1, duration, fps, e.r, e.g, e.b, e.a
    )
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
        "green_mp4" | "green" => {
            FFmpegModule::generate_green_mp4(effect_id, intensity, resolution, fps, 1.0)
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
    let _permit = crate::render_gate::acquire();
    let status = hidden_command("ffmpeg")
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
    fn overlay_gen_never_emits_blank_transparent_video() {
        let dir = std::env::temp_dir().join("insane-fx-no-blank-test");
        let _ = std::fs::remove_dir_all(&dir);
        for clip_only in [
            "viral_whip_pan_left",
            "blur_gaussian",
            "fc_beat_camera_shake",
            "fc_speed_ramp_expo_out",
            "fc_match_cut_slide",
        ] {
            assert!(!has_alpha_content(clip_only), "{} should not be a blank overlay", clip_only);
            let res = FFmpegModule::render_true_alpha_in(
                &dir,
                clip_only,
                0.7,
                (320, 180),
                30.0,
                1.0,
                TrueAlphaFormat::Prores,
            );
            assert!(res.is_err(), "{} must error instead of producing R=G=B=A=0 video", clip_only);
        }
        for visual in ["glow_standard", "viral_white_flash", "viral_film_burn", "viral_cine_vignette", "fc_deep_glow", "viral_35mm_grain"] {
            assert!(has_alpha_content(visual), "{} should have visible overlay pixels", visual);
            let e = alpha_exprs(visual, 0.8, (320, 180));
            assert_ne!(e.a, "0", "{} must have non-zero alpha expression", visual);
        }
    }

    #[test]
    fn test_hash_deterministic() {
        assert_eq!(FFmpegModule::hash("abc"), FFmpegModule::hash("abc"));
        assert_ne!(FFmpegModule::hash("abc"), FFmpegModule::hash("abd"));
    }
}
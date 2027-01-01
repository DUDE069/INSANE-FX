//! Per-editor NLE capability matrix & deterministic artifact materialization.
//!
//! Maps `(TargetNle, effect_id, delivery_tier, blend_mode, fps)` to primary and
//! fallback formats and deterministic filenames:
//!   `<EffectName>_<FPS>fps_<BLEND>.<ext>`
//! Examples:
//!   - `glow_standard_30fps_SCREEN.mp4`
//!   - `glow_standard_30fps_ALPHA.mov`
//!   - `color_contrast_30fps_LUT.cube`
//!   - `blur_gaussian_30fps_NORMAL.prfpset`
//!   - `blur_gaussian_30fps_NORMAL.mlt`

use crate::{ae_bridge, lut_gen, mlt_gen, overlay_gen, prfpset_gen};
use overlay_gen::TrueAlphaFormat;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum TargetNle {
    FilmCraft,
    Concat,
    Universal,
    Premiere,
    Kdenlive,
    CapCut,
    FilmForth,
    AfterEffects,
}

impl TargetNle {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.unwrap_or("FilmCraft").trim().to_ascii_lowercase().as_str() {
            "filmcraft" | "film_craft" | "artcraft" => Self::FilmCraft,
            "concat" | "concatapp" => Self::Concat,
            "aftereffects" | "after_effects" | "after effects" | "ae" => Self::AfterEffects,
            "filmforth" | "film_forth" => Self::FilmForth,
            "kdenlive" | "shotcut" | "mlt" => Self::Kdenlive,
            "premiere" | "premiere_pro" | "premierepro" => Self::Premiere,
            "capcut" | "filmora" | "davinci" | "resolve" => Self::CapCut,
            _ => Self::Universal,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::FilmCraft => "FilmCraft",
            Self::Concat => "Concat",
            Self::Universal => "Universal",
            Self::Premiere => "Premiere",
            Self::Kdenlive => "Kdenlive",
            Self::CapCut => "CapCut",
            Self::FilmForth => "FilmForth",
            Self::AfterEffects => "AfterEffects",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum ArtifactKind {
    BlackBlendMp4,
    ChromaGreenMp4,
    AlphaMov,
    AlphaWebm,
    CubeLut,
    PrfpsetXml,
    MltXml,
    ExtendScriptJsx,
}

impl ArtifactKind {
    pub fn extension(self) -> &'static str {
        match self {
            Self::BlackBlendMp4 | Self::ChromaGreenMp4 => "mp4",
            Self::AlphaMov => "mov",
            Self::AlphaWebm => "webm",
            Self::CubeLut => "cube",
            Self::PrfpsetXml => "prfpset",
            Self::MltXml => "mlt",
            Self::ExtendScriptJsx => "jsx",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct NleCapability {
    pub nle: &'static str,
    pub primary: Vec<&'static str>,
    pub fallback: Vec<&'static str>,
    pub supports_straight_alpha: bool,
    pub preferred_alpha_container: &'static str,
}

pub fn capability_for(nle: TargetNle) -> NleCapability {
    match nle {
        TargetNle::FilmCraft => NleCapability {
            nle: "FilmCraft",
            primary: vec!["mov", "webm"],
            fallback: vec!["cube", "mp4"],
            supports_straight_alpha: true,
            preferred_alpha_container: "mov",
        },
        TargetNle::Concat => NleCapability {
            nle: "Concat",
            primary: vec!["mov", "webm", "mp4"],
            fallback: vec!["cube"],
            supports_straight_alpha: true,
            preferred_alpha_container: "mov",
        },
        TargetNle::AfterEffects => NleCapability {
            nle: "AfterEffects",
            primary: vec!["jsx", "ffx", "mov"],
            fallback: vec!["mp4", "cube"],
            supports_straight_alpha: true,
            preferred_alpha_container: "mov",
        },
        TargetNle::FilmForth => NleCapability {
            nle: "FilmForth",
            primary: vec!["mp4", "green"],
            fallback: vec!["cube", "prfpset"],
            supports_straight_alpha: false,
            preferred_alpha_container: "mp4",
        },
        TargetNle::Kdenlive => NleCapability {
            nle: "Kdenlive",
            primary: vec!["mlt", "mov", "webm"],
            fallback: vec!["cube", "mp4"],
            supports_straight_alpha: true,
            preferred_alpha_container: "mov",
        },
        TargetNle::Premiere => NleCapability {
            nle: "Premiere",
            primary: vec!["prfpset", "mov"],
            fallback: vec!["cube", "mp4"],
            supports_straight_alpha: true,
            preferred_alpha_container: "mov",
        },
        TargetNle::CapCut => NleCapability {
            nle: "CapCut",
            primary: vec!["mov", "webm"],
            fallback: vec!["mp4", "cube"],
            supports_straight_alpha: true,
            preferred_alpha_container: "mov",
        },
        TargetNle::Universal => NleCapability {
            nle: "Universal",
            primary: vec!["mov", "webm", "cube"],
            fallback: vec!["mp4", "green"],
            supports_straight_alpha: true,
            preferred_alpha_container: "mov",
        },
    }
}

pub fn sanitize_id(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    if cleaned.is_empty() {
        "effect".to_string()
    } else {
        cleaned
    }
}

pub fn normalize_blend_tag(blend_mode: Option<&str>, effect_id: &str) -> String {
    if let Some(m) = blend_mode {
        let up = m.trim().to_ascii_uppercase().replace('-', "_").replace(' ', "_");
        if matches!(
            up.as_str(),
            "NORMAL" | "ADD" | "SCREEN" | "MULTIPLY" | "OVERLAY" | "HARD_LIGHT" | "COLOR_DODGE"
        ) {
            return up;
        }
    }
    let id = effect_id.to_ascii_lowercase();
    if id.starts_with("glow_") || id.contains("light_") || id.contains("flare") {
        "SCREEN".to_string()
    } else if id.starts_with("shadow_") && !id.contains("outer") && !id.contains("glow") {
        "MULTIPLY".to_string()
    } else if id.starts_with("noise_") && !id.contains("vignette") {
        "OVERLAY".to_string()
    } else {
        "NORMAL".to_string()
    }
}

/// Deterministic filename convention: `<EffectName>_<FPS>fps_<BLEND>.<ext>`.
pub fn deterministic_filename(
    effect_id: &str,
    fps: u32,
    blend_mode: Option<&str>,
    kind: ArtifactKind,
) -> String {
    let safe = sanitize_id(effect_id);
    let fps = fps.max(1);
    let blend_tag = match kind {
        ArtifactKind::AlphaMov | ArtifactKind::AlphaWebm => "ALPHA".to_string(),
        ArtifactKind::CubeLut => "LUT".to_string(),
        ArtifactKind::ChromaGreenMp4 => "CHROMA".to_string(),
        ArtifactKind::BlackBlendMp4 => {
            let tag = normalize_blend_tag(blend_mode, effect_id);
            if tag == "NORMAL" { "SCREEN".to_string() } else { tag }
        }
        ArtifactKind::PrfpsetXml | ArtifactKind::MltXml | ArtifactKind::ExtendScriptJsx => {
            normalize_blend_tag(blend_mode, effect_id)
        }
    };
    format!("{}_{}fps_{}.{}", safe, fps, blend_tag, kind.extension())
}

/// Resolve the best artifact kind for `(target_nle, effect_id, delivery_tier, explicit_format)`.
pub fn resolve_artifact_kind(
    nle: TargetNle,
    effect_id: &str,
    tier: &str,
    explicit_format: Option<&str>,
) -> Result<ArtifactKind, String> {
    if let Some(raw) = explicit_format {
        let fmt = raw.trim().trim_start_matches('.').to_ascii_lowercase();
        if !fmt.is_empty() {
            return match fmt.as_str() {
                "webm" | "vp9" | "alpha_webm" | "transparent" => Ok(ArtifactKind::AlphaWebm),
                "mov" | "prores" | "alpha" | "alpha_mov" | "4444" => Ok(ArtifactKind::AlphaMov),
                "mp4" | "black" | "screen" | "blend_mp4" | "screen_mp4" | "h264" => {
                    Ok(ArtifactKind::BlackBlendMp4)
                }
                "green" | "green_mp4" | "chroma" | "keying" => Ok(ArtifactKind::ChromaGreenMp4),
                "lut" | "cube" => Ok(ArtifactKind::CubeLut),
                "prfpset" | "xml" => Ok(ArtifactKind::PrfpsetXml),
                "mlt" => Ok(ArtifactKind::MltXml),
                "jsx" | "extendscript" => Ok(ArtifactKind::ExtendScriptJsx),
                other => Err(format!("unsupported materialize format '{}'", other)),
            };
        }
    }

    let tier_l = tier.trim().to_ascii_lowercase();
    let is_color = effect_id.starts_with("color_") || matches!(tier_l.as_str(), "lute" | "lut" | "cube");

    match nle {
        TargetNle::AfterEffects => {
            if is_color {
                Ok(ArtifactKind::CubeLut)
            } else if tier_l == "blend_mp4" {
                Ok(ArtifactKind::BlackBlendMp4)
            } else if tier_l == "alpha_mov" {
                Ok(ArtifactKind::AlphaMov)
            } else {
                Ok(ArtifactKind::ExtendScriptJsx)
            }
        }
        TargetNle::FilmForth => {
            if is_color {
                Ok(ArtifactKind::CubeLut)
            } else if effect_id.starts_with("keying_") {
                Ok(ArtifactKind::ChromaGreenMp4)
            } else {
                Ok(ArtifactKind::BlackBlendMp4)
            }
        }
        TargetNle::Kdenlive => {
            if is_color {
                Ok(ArtifactKind::CubeLut)
            } else if tier_l == "prfpset" {
                Ok(ArtifactKind::MltXml)
            } else {
                Ok(ArtifactKind::AlphaMov)
            }
        }
        TargetNle::Premiere => match tier_l.as_str() {
            "prfpset" => Ok(ArtifactKind::PrfpsetXml),
            "lute" | "lut" | "cube" => Ok(ArtifactKind::CubeLut),
            "alpha_mov" => Ok(ArtifactKind::AlphaMov),
            "blend_mp4" => Ok(ArtifactKind::BlackBlendMp4),
            "green_mp4" => Ok(ArtifactKind::ChromaGreenMp4),
            _ => Ok(ArtifactKind::AlphaMov),
        },
        TargetNle::CapCut => {
            if is_color {
                Ok(ArtifactKind::CubeLut)
            } else {
                Ok(ArtifactKind::AlphaMov)
            }
        }
        TargetNle::FilmCraft | TargetNle::Concat | TargetNle::Universal => {
            if is_color {
                Ok(ArtifactKind::CubeLut)
            } else if tier_l == "blend_mp4" && nle == TargetNle::Concat {
                Ok(ArtifactKind::BlackBlendMp4)
            } else {
                // ProRes 4444 .mov decodes cleanly with alpha in both FilmCraft & Concat.
                Ok(ArtifactKind::AlphaMov)
            }
        }
    }
}

/// Materialize an artifact to `<dir>/<EffectName>_<FPS>fps_<BLEND>.<ext>` using the
/// real generator for its resolved `ArtifactKind`.
pub fn materialize_matrix_artifact(
    dir: &Path,
    nle: TargetNle,
    effect_id: &str,
    tier: &str,
    blend_mode: Option<&str>,
    sliders: &HashMap<String, f64>,
    explicit_format: Option<&str>,
    resolution: (u32, u32),
    fps: u32,
) -> Result<(PathBuf, ArtifactKind), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create output dir: {}", e))?;
    let kind = resolve_artifact_kind(nle, effect_id, tier, explicit_format).map_err(|e| {
        crate::app_log::error("nle_matrix", &e);
        e
    })?;
    let filename = deterministic_filename(effect_id, fps, blend_mode, kind);
    let out_path = dir.join(&filename);
    crate::app_log::info(
        "nle_matrix",
        format!("materialize nle={} effect={} kind={:?} -> {}", nle.as_str(), effect_id, kind, out_path.display()),
    );

    let get_slider = |names: &[&str], def: f64| -> f64 {
        for n in names {
            if let Some(v) = sliders.get(*n) {
                return *v;
            }
        }
        def
    };
    let norm01 = |v: f64| -> f64 { (if v > 1.0 { v / 100.0 } else { v }).clamp(0.0, 1.0) };
    let intensity = norm01(get_slider(&["intensity", "glitch_strength", "strength", "amount"], 0.7)) as f32;
    let duration = get_slider(&["duration"], 3.0).clamp(1.0, 10.0) as f32;

    match kind {
        ArtifactKind::CubeLut => {
            let flag01 = |v: f64| -> f32 { if norm01(v) > 0.5 { 1.0 } else { 0.0 } };
            let params: [f32; 10] = [
                norm01(get_slider(&["intensity"], 100.0)).max(0.05) as f32,
                (get_slider(&["brightness"], 0.0) / 100.0).clamp(-1.0, 1.0) as f32,
                (1.0 + get_slider(&["contrast"], 0.0) / 100.0).clamp(0.1, 3.0) as f32,
                (1.0 + get_slider(&["saturation"], 0.0) / 100.0).clamp(0.0, 3.0) as f32,
                (get_slider(&["temperature"], 0.0) / 100.0).clamp(-5.0, 5.0) as f32,
                (get_slider(&["tint"], 0.0) / 100.0).clamp(-5.0, 5.0) as f32,
                (get_slider(&["hue"], 0.0) * std::f64::consts::PI / 180.0) as f32,
                norm01(get_slider(&["sepia"], 0.0)) as f32,
                flag01(get_slider(&["invert"], 0.0)),
                flag01(get_slider(&["solarize"], 0.0)),
            ];
            lut_gen::generate_and_write_lut(&params, &out_path)?;
        }
        ArtifactKind::PrfpsetXml => {
            let speed = get_slider(&["speed", "frequency"], 1.0) as f32;
            let radius = get_slider(&["radius", "blur_radius", "blur"], 10.0) as f32;
            let ch = |names: &[&str], def: f64| -> f32 {
                let v = get_slider(names, def);
                (if v > 1.0 { v / 255.0 } else { v }).clamp(0.0, 1.0) as f32
            };
            let color = [ch(&["color_r", "red", "r"], 0.9), ch(&["color_g", "green", "g"], 0.9), ch(&["color_b", "blue", "b"], 0.9)];
            prfpset_gen::generate_and_write_prfpset(effect_id, intensity, speed, radius, &color, duration, &out_path)?;
        }
        ArtifactKind::MltXml => {
            let blend = blend_mode.unwrap_or("normal");
            mlt_gen::generate_and_write_mlt(effect_id, blend, sliders, resolution.0, resolution.1, fps, duration, &out_path)?;
        }
        ArtifactKind::AlphaWebm => {
            let res = overlay_gen::FFmpegModule::render_true_alpha_in(
                dir, effect_id, intensity, resolution, fps as f32, duration, TrueAlphaFormat::Webm,
            )?;
            if res.output_path != out_path {
                std::fs::copy(&res.output_path, &out_path)
                    .map_err(|e| format!("matrix copy webm failed: {}", e))?;
            }
        }
        ArtifactKind::AlphaMov => {
            let res = overlay_gen::FFmpegModule::render_true_alpha_in(
                dir, effect_id, intensity, resolution, fps as f32, duration, TrueAlphaFormat::Prores,
            )?;
            if res.output_path != out_path {
                std::fs::copy(&res.output_path, &out_path)
                    .map_err(|e| format!("matrix copy mov failed: {}", e))?;
            }
        }
        ArtifactKind::BlackBlendMp4 => {
            let res = overlay_gen::FFmpegModule::render_true_alpha_in(
                dir, effect_id, intensity, resolution, fps as f32, duration, TrueAlphaFormat::OpaqueMp4,
            )?;
            if res.output_path != out_path {
                std::fs::copy(&res.output_path, &out_path)
                    .map_err(|e| format!("matrix copy mp4 failed: {}", e))?;
            }
        }
        ArtifactKind::ChromaGreenMp4 => {
            overlay_gen::set_cache_base(dir.to_path_buf());
            let res = overlay_gen::FFmpegModule::generate_green_mp4(
                effect_id, intensity, resolution, fps as f32, duration,
            )?;
            if res.output_path != out_path {
                std::fs::copy(&res.output_path, &out_path)
                    .map_err(|e| format!("matrix copy green mp4 failed: {}", e))?;
            }
        }
        ArtifactKind::ExtendScriptJsx => {
            let jsx = ae_bridge::generate_extendscript_jsx(
                effect_id,
                effect_id,
                sliders,
                duration as f64,
                fps as f64,
                None,
                blend_mode,
            );
            std::fs::write(&out_path, jsx.as_bytes())
                .map_err(|e| format!("matrix write jsx failed: {}", e))?;
        }
    }

    Ok((out_path, kind))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_naming_convention_matches_spec() {
        assert_eq!(
            deterministic_filename("glow_standard", 30, Some("screen"), ArtifactKind::BlackBlendMp4),
            "glow_standard_30fps_SCREEN.mp4"
        );
        assert_eq!(
            deterministic_filename("glow_standard", 30, Some("screen"), ArtifactKind::AlphaMov),
            "glow_standard_30fps_ALPHA.mov"
        );
        assert_eq!(
            deterministic_filename("color_contrast", 30, Some("normal"), ArtifactKind::CubeLut),
            "color_contrast_30fps_LUT.cube"
        );
        assert_eq!(
            deterministic_filename("blur_gaussian", 60, Some("normal"), ArtifactKind::MltXml),
            "blur_gaussian_60fps_NORMAL.mlt"
        );
        assert_eq!(
            deterministic_filename("blur_gaussian", 24, Some("normal"), ArtifactKind::PrfpsetXml),
            "blur_gaussian_24fps_NORMAL.prfpset"
        );
    }

    #[test]
    fn matrix_routing_per_editor() {
        assert_eq!(resolve_artifact_kind(TargetNle::FilmForth, "glow_standard", "alpha_mov", None).unwrap(), ArtifactKind::BlackBlendMp4);
        assert_eq!(resolve_artifact_kind(TargetNle::FilmForth, "keying_chroma", "alpha_mov", None).unwrap(), ArtifactKind::ChromaGreenMp4);
        assert_eq!(resolve_artifact_kind(TargetNle::Kdenlive, "blur_gaussian", "prfpset", None).unwrap(), ArtifactKind::MltXml);
        assert_eq!(resolve_artifact_kind(TargetNle::Kdenlive, "glow_standard", "alpha_mov", None).unwrap(), ArtifactKind::AlphaMov);
        assert_eq!(resolve_artifact_kind(TargetNle::Premiere, "color_brightness", "prfpset", None).unwrap(), ArtifactKind::PrfpsetXml);
        assert_eq!(resolve_artifact_kind(TargetNle::CapCut, "glow_standard", "alpha_mov", None).unwrap(), ArtifactKind::AlphaMov);
        assert_eq!(resolve_artifact_kind(TargetNle::Universal, "glow_standard", "alpha_mov", None).unwrap(), ArtifactKind::AlphaMov);
        assert_eq!(resolve_artifact_kind(TargetNle::Universal, "color_contrast", "lute", None).unwrap(), ArtifactKind::CubeLut);
    }
}

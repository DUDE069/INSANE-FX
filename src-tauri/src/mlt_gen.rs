//! Kdenlive / MLT XML preset generator (`mlt_gen.rs`).
//!
//! Emits valid `<mlt>` XML documents with `<profile>`, `<producer>`,
//! `<filter mlt_service="frei0r.*"|"avfilter.*">`, and `<transition mlt_service="qtblend">`
//! so effects can be imported directly into Kdenlive / Shotcut / MLT timelines.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

/// Map normalized INSANE-FX blend_mode to MLT `qtblend` QPainter::CompositionMode integer.
pub fn qtblend_compositing_code(blend_mode: &str) -> u32 {
    match blend_mode.trim().to_ascii_lowercase().as_str() {
        "add" => 12,         // QPainter::CompositionMode_Plus
        "multiply" => 13,    // QPainter::CompositionMode_Multiply
        "screen" => 14,      // QPainter::CompositionMode_Screen
        "overlay" => 15,     // QPainter::CompositionMode_Overlay
        "color_dodge" => 18, // QPainter::CompositionMode_ColorDodge
        "hard_light" => 20,  // QPainter::CompositionMode_HardLight
        _ => 0,              // QPainter::CompositionMode_SourceOver
    }
}

fn xml_escape(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn slider_value(sliders: &HashMap<String, f64>, names: &[&str], default: f64) -> f64 {
    for name in names {
        if let Some(v) = sliders.get(*name) {
            return *v;
        }
    }
    default
}

/// Resolve the MLT filter service (`avfilter.*` or `frei0r.*`) and parameter properties
/// for a given effect ID and slider values.
fn resolve_mlt_filter(effect_id: &str, sliders: &HashMap<String, f64>) -> (&'static str, Vec<(String, String)>) {
    let id = effect_id.to_ascii_lowercase();
    let raw_int = slider_value(sliders, &["intensity", "strength", "amount", "glitch_strength"], 0.7);
    let t = if raw_int > 1.0 { (raw_int / 100.0).clamp(0.0, 1.0) } else { raw_int.clamp(0.0, 1.0) };

    if id.starts_with("blur_") {
        let radius = slider_value(sliders, &["radius", "blur_radius", "blur"], t * 12.0).max(0.5);
        return (
            "avfilter.gblur",
            vec![("av.sigma".into(), format!("{:.3}", radius))],
        );
    }
    if id.starts_with("glow_") {
        let sigma = (slider_value(sliders, &["radius"], 12.0) * 0.5).clamp(1.0, 40.0);
        return (
            "frei0r.glow",
            vec![("Blur".into(), format!("{:.3}", (sigma / 40.0).clamp(0.05, 1.0)))],
        );
    }
    if id.starts_with("color_") {
        let brightness = (slider_value(sliders, &["brightness"], 0.0) / 100.0).clamp(-1.0, 1.0);
        let contrast = (1.0 + slider_value(sliders, &["contrast"], 0.0) / 100.0).clamp(0.1, 3.0);
        let saturation = (1.0 + slider_value(sliders, &["saturation"], 0.0) / 100.0).clamp(0.0, 3.0);
        return (
            "avfilter.eq",
            vec![
                ("av.brightness".into(), format!("{:.3}", brightness)),
                ("av.contrast".into(), format!("{:.3}", contrast)),
                ("av.saturation".into(), format!("{:.3}", saturation)),
            ],
        );
    }
    if id.starts_with("glitch_") {
        let shift = (3.0 + t * 10.0).round();
        return (
            "avfilter.rgbashift",
            vec![
                ("av.rh".into(), format!("{:.1}", shift)),
                ("av.bh".into(), format!("{:.1}", -shift)),
            ],
        );
    }
    if id.starts_with("noise_") {
        let alls = (5.0 + t * 40.0).round();
        return (
            "avfilter.noise",
            vec![
                ("av.alls".into(), format!("{:.0}", alls)),
                ("av.allf".into(), "t".into()),
            ],
        );
    }
    if id.starts_with("dist_") {
        return (
            "frei0r.distort0r",
            vec![
                ("Amplitude".into(), format!("{:.3}", t * 0.5)),
                ("Frequency".into(), format!("{:.3}", 0.25 + t * 0.5)),
            ],
        );
    }
    if id.starts_with("keying_") {
        return (
            "frei0r.select0r",
            vec![("Delta R".into(), format!("{:.3}", 0.15 + t * 0.35))],
        );
    }
    if id.starts_with("shadow_") {
        return (
            "avfilter.vignette",
            vec![("av.angle".into(), format!("{:.4}", std::f64::consts::PI / 5.0 + t))],
        );
    }
    (
        "frei0r.saturat0r",
        vec![("Saturation".into(), format!("{:.3}", (0.5 + t * 0.5).clamp(0.0, 1.0)))],
    )
}

fn format_mlt_time(seconds: f32) -> String {
    let clamped = seconds.max(0.1);
    let total_ms = (clamped * 1000.0).round() as u64;
    let ms = total_ms % 1000;
    let total_s = total_ms / 1000;
    let s = total_s % 60;
    let m = (total_s / 60) % 60;
    let h = total_s / 3600;
    format!("{:02}:{:02}:{:02}.{:03}", h, m, s, ms)
}

/// Build an MLT XML string for Kdenlive / MLT.
pub fn build_mlt_xml(
    effect_id: &str,
    blend_mode: &str,
    sliders: &HashMap<String, f64>,
    width: u32,
    height: u32,
    fps: u32,
    duration_secs: f32,
) -> String {
    let fps = fps.max(1);
    let duration_secs = duration_secs.clamp(0.1, 60.0);
    let length_frames = ((duration_secs * fps as f32).round() as u32).max(1);
    let out_tc = format_mlt_time(duration_secs);
    let (service, props) = resolve_mlt_filter(effect_id, sliders);
    let compositing = qtblend_compositing_code(blend_mode);

    let mut xml = String::new();
    xml.push_str("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n");
    xml.push_str(&format!(
        "<mlt LC_NUMERIC=\"C\" version=\"7.0.0\" title=\"{}\" producer=\"main_bin\">\n",
        xml_escape(&format!("INSANE-FX {}", effect_id))
    ));
    xml.push_str(&format!(
        "  <profile description=\"HD {}p {} fps\" width=\"{}\" height=\"{}\" progressive=\"1\" sample_aspect_num=\"1\" sample_aspect_den=\"1\" display_aspect_num=\"16\" display_aspect_den=\"9\" frame_rate_num=\"{}\" frame_rate_den=\"1\" colorspace=\"709\"/>\n",
        height, fps, width, height, fps
    ));
    xml.push_str(&format!(
        "  <producer id=\"producer0\" in=\"00:00:00.000\" out=\"{}\">\n",
        out_tc
    ));
    xml.push_str("    <property name=\"mlt_service\">color</property>\n");
    xml.push_str("    <property name=\"resource\">0x00000000</property>\n");
    xml.push_str(&format!("    <property name=\"length\">{}</property>\n", length_frames));
    xml.push_str(&format!(
        "    <property name=\"kdenlive:clipname\">{}</property>\n",
        xml_escape(effect_id)
    ));
    xml.push_str(&format!(
        "    <filter id=\"filter0\" in=\"00:00:00.000\" out=\"{}\">\n",
        out_tc
    ));
    xml.push_str(&format!("      <property name=\"mlt_service\">{}</property>\n", service));
    for (k, v) in props {
        xml.push_str(&format!(
            "      <property name=\"{}\">{}</property>\n",
            xml_escape(&k),
            xml_escape(&v)
        ));
    }
    xml.push_str("    </filter>\n");
    xml.push_str("  </producer>\n");
    xml.push_str("  <playlist id=\"playlist0\">\n");
    xml.push_str(&format!(
        "    <entry producer=\"producer0\" in=\"00:00:00.000\" out=\"{}\"/>\n",
        out_tc
    ));
    xml.push_str("  </playlist>\n");
    xml.push_str(&format!(
        "  <tractor id=\"tractor0\" in=\"00:00:00.000\" out=\"{}\">\n",
        out_tc
    ));
    xml.push_str("    <track producer=\"playlist0\"/>\n");
    xml.push_str("    <transition id=\"transition0\">\n");
    xml.push_str("      <property name=\"mlt_service\">qtblend</property>\n");
    xml.push_str(&format!("      <property name=\"compositing\">{}</property>\n", compositing));
    xml.push_str("      <property name=\"distort\">0</property>\n");
    xml.push_str("      <property name=\"rotate_center\">1</property>\n");
    xml.push_str("    </transition>\n");
    xml.push_str("  </tractor>\n");
    xml.push_str("</mlt>\n");
    xml
}

/// Write a Kdenlive `.mlt` preset file to `output_path`.
pub fn generate_and_write_mlt(
    effect_id: &str,
    blend_mode: &str,
    sliders: &HashMap<String, f64>,
    width: u32,
    height: u32,
    fps: u32,
    duration_secs: f32,
    output_path: &Path,
) -> Result<(), String> {
    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create MLT parent dir: {}", e))?;
    }
    let xml = build_mlt_xml(effect_id, blend_mode, sliders, width, height, fps, duration_secs);
    fs::write(output_path, xml).map_err(|e| format!("Failed to write .mlt file: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_mlt_xml_for_glow_and_blur() {
        let mut sliders = HashMap::new();
        sliders.insert("intensity".into(), 0.8);
        sliders.insert("radius".into(), 14.0);

        let xml = build_mlt_xml("glow_standard", "screen", &sliders, 1920, 1080, 30, 3.0);
        assert!(xml.contains("<mlt "));
        assert!(xml.contains("<producer id=\"producer0\""));
        assert!(xml.contains("mlt_service\">frei0r.glow<"));
        assert!(xml.contains("mlt_service\">qtblend<"));
        assert!(xml.contains("<property name=\"compositing\">14</property>"));

        let blur_xml = build_mlt_xml("blur_gaussian", "normal", &sliders, 1920, 1080, 60, 2.0);
        assert!(blur_xml.contains("avfilter.gblur"));
        assert!(blur_xml.contains("frame_rate_num=\"60\""));
        assert!(blur_xml.contains("<property name=\"compositing\">0</property>"));
    }
}

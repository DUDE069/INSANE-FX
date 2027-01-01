//! Adobe After Effects delivery bridge (Phase 1.3).
//!
//! Supports:
//!  1. Headless `AfterFX.exe -r <script.jsx>` discovery & execution
//!  2. ES3-strict ExtendScript `.jsx` generation wrapped in `app.beginUndoGroup("INSANE-FX")`
//!  3. `.ffx` / `.jsx` / blend-tagged `.mp4`/`.mov` preset materialization for drag-out

use crate::{app_log, cache, nle_matrix};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AeStatus {
    pub installed: bool,
    pub exe_path: Option<String>,
    pub version: Option<String>,
    pub scripts_dir: String,
    pub ffx_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AeApplyResult {
    pub executed: bool,
    pub script_path: String,
    pub exe_path: Option<String>,
    pub blend_mode: String,
    pub message: String,
}

fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd
}

pub fn ae_scripts_dir() -> PathBuf {
    let dir = cache::cache_base().join("ae-scripts");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn ae_ffx_dir() -> PathBuf {
    let dir = cache::cache_base().join("ffx");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Discover `AfterFX.exe` on Windows via `AFTERFX_EXE`, Registry, or standard Program Files paths.
pub fn detect_after_effects() -> AeStatus {
    let scripts_dir = ae_scripts_dir().to_string_lossy().into_owned();
    let ffx_dir = ae_ffx_dir().to_string_lossy().into_owned();

    if let Ok(env_path) = std::env::var("AFTERFX_EXE") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return AeStatus {
                installed: true,
                exe_path: Some(p.to_string_lossy().into_owned()),
                version: Some("custom".to_string()),
                scripts_dir,
                ffx_dir,
            };
        }
    }

    #[cfg(windows)]
    {
        if let Ok(out) = hidden_command("reg")
            .args(["query", r"HKLM\SOFTWARE\Adobe\After Effects", "/s", "/v", "InstallPath"])
            .output()
        {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                let mut current_ver: Option<String> = None;
                for line in text.lines() {
                    let trimmed = line.trim();
                    if trimmed.starts_with("HKEY_LOCAL_MACHINE\\SOFTWARE\\Adobe\\After Effects\\") {
                        current_ver = trimmed.rsplit('\\').next().map(|s| s.to_string());
                    } else if trimmed.starts_with("InstallPath") {
                        if let Some(idx) = trimmed.find("REG_SZ") {
                            let val = trimmed[idx + 6..].trim();
                            let candidate = PathBuf::from(val).join("AfterFX.exe");
                            if candidate.is_file() {
                                return AeStatus {
                                    installed: true,
                                    exe_path: Some(candidate.to_string_lossy().into_owned()),
                                    version: current_ver,
                                    scripts_dir,
                                    ffx_dir,
                                };
                            }
                        }
                    }
                }
            }
        }

        for root in [r"C:\Program Files\Adobe", r"D:\Program Files\Adobe"] {
            if let Ok(entries) = std::fs::read_dir(root) {
                let mut dirs: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.is_dir()
                            && p.file_name()
                                .and_then(|n| n.to_str())
                                .map(|n| n.to_ascii_lowercase().contains("after effects"))
                                .unwrap_or(false)
                    })
                    .collect();
                dirs.sort();
                dirs.reverse();
                for dir in dirs {
                    for rel in ["Support Files\\AfterFX.exe", "AfterFX.exe"] {
                        let exe = dir.join(rel);
                        if exe.is_file() {
                            let ver = dir.file_name().and_then(|n| n.to_str()).map(|s| s.to_string());
                            return AeStatus {
                                installed: true,
                                exe_path: Some(exe.to_string_lossy().into_owned()),
                                version: ver,
                                scripts_dir,
                                ffx_dir,
                            };
                        }
                    }
                }
            }
        }
    }

    AeStatus {
        installed: false,
        exe_path: None,
        version: None,
        scripts_dir,
        ffx_dir,
    }
}

fn es3_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 8);
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            _ => out.push(ch),
        }
    }
    out
}

fn slider_val(sliders: &HashMap<String, f64>, keys: &[&str], def: f64) -> f64 {
    for k in keys {
        if let Some(v) = sliders.get(*k) {
            if v.is_finite() {
                return *v;
            }
        }
    }
    def
}

pub fn recommended_blend_mode(effect_id: &str, explicit: Option<&str>) -> &'static str {
    if let Some(m) = explicit {
        let low = m.trim().to_ascii_lowercase();
        if low == "add" {
            return "Add";
        }
        if low == "screen" {
            return "Screen";
        }
        if low == "overlay" {
            return "Overlay";
        }
        if low == "multiply" {
            return "Multiply";
        }
    }
    let id = effect_id.to_ascii_lowercase();
    if id.contains("glow") || id.contains("flare") || id.contains("leak") || id.contains("burn") || id.contains("halation") || id.contains("flash") {
        "Screen"
    } else if id.contains("grain") || id.contains("noise") || id.contains("vhs") || id.contains("crt") {
        "Overlay"
    } else if id.contains("shadow") || id.contains("vignette") {
        "Multiply"
    } else {
        "Normal"
    }
}

/// Generate a strictly ES3-compatible ExtendScript `.jsx` for Adobe After Effects.
/// Never uses `const`, `let`, arrow functions, template literals, or spread syntax.
pub fn generate_extendscript_jsx(
    effect_id: &str,
    effect_name: &str,
    sliders: &HashMap<String, f64>,
    duration_sec: f64,
    fps: f64,
    overlay_media_path: Option<&str>,
    blend_mode: Option<&str>,
) -> String {
    let dur = duration_sec.clamp(0.15, 10.0);
    let _safe_fps = fps.clamp(12.0, 120.0);
    let intensity = slider_val(sliders, &["intensity", "blurStrength", "strength", "amount"], 0.72);
    let intensity_norm = if intensity > 1.0 { (intensity / 100.0).clamp(0.0, 1.0) } else { intensity.clamp(0.0, 1.0) };
    let zoom_pct = slider_val(sliders, &["zoomPct", "scalePct", "overscanPct"], 165.0).clamp(105.0, 400.0);
    let angle_deg = slider_val(sliders, &["angleDeg", "angle"], 180.0);
    let amp_px = slider_val(sliders, &["amplitude", "rgbSplitPx", "spreadPx"], 32.0).clamp(1.0, 200.0);
    let freq_hz = slider_val(sliders, &["frequency", "speed"], 14.0).clamp(1.0, 50.0);
    let blur_px = slider_val(sliders, &["blurriness", "radius", "blur_radius"], 32.0).clamp(1.0, 200.0);
    let blend = recommended_blend_mode(effect_id, blend_mode);

    let safe_id = es3_escape(effect_id);
    let safe_name = es3_escape(effect_name);
    let id_l = effect_id.to_ascii_lowercase();

    let mut body = String::new();

    if let Some(media) = overlay_media_path {
        let safe_media = es3_escape(media);
        let ae_blend = match blend {
            "Add" => "BlendingMode.ADD",
            "Screen" => "BlendingMode.SCREEN",
            "Overlay" => "BlendingMode.OVERLAY",
            "Multiply" => "BlendingMode.MULTIPLY",
            _ => "BlendingMode.NORMAL",
        };
        body.push_str(&format!(
            "    var overlayFile = new File(\"{safe_media}\");\n\
             \x20   if (!overlayFile.exists) {{ throw new Error(\"Overlay file not found: {safe_media}\"); }}\n\
             \x20   var io = new ImportOptions(overlayFile);\n\
             \x20   var footage = app.project.importFile(io);\n\
             \x20   var ovLayer = comp.layers.add(footage);\n\
             \x20   ovLayer.name = \"INSANE-FX: {safe_name}\";\n\
             \x20   ovLayer.startTime = t0;\n\
             \x20   ovLayer.blendingMode = {ae_blend};\n"
        ));
    } else if id_l.contains("kinetic_slam") || id_l.contains("typewriter_glitch") || id_l.contains("tracking_expand") || id_l.contains("glow_flicker") {
        // Native AE Text Layer preset
        body.push_str(&format!(
            "    var textLayer = comp.layers.addText(\"{safe_name}\");\n\
             \x20   textLayer.name = \"INSANE-FX: {safe_name}\";\n\
             \x20   textLayer.inPoint = t0;\n\
             \x20   textLayer.outPoint = t1;\n\
             \x20   var td = textLayer.property(\"ADBE Text Properties\").property(\"ADBE Text Document\");\n\
             \x20   var docVal = td.value;\n\
             \x20   docVal.fontSize = 96;\n\
             \x20   docVal.fillColor = [1, 1, 1];\n\
             \x20   docVal.justification = ParagraphJustification.CENTER_JUSTIFY;\n\
             \x20   td.setValue(docVal);\n\
             \x20   var xf = textLayer.property(\"ADBE Transform Group\");\n\
             \x20   var sc = xf.property(\"ADBE Scale\");\n\
             \x20   var op = xf.property(\"ADBE Opacity\");\n"
        ));
        if id_l.contains("kinetic_slam") {
            body.push_str(&format!(
                "    sc.setValueAtTime(t0, [{zoom_pct:.1}, {zoom_pct:.1}]);\n\
                 \x20   sc.setValueAtTime(t0 + dur * 0.45, [96, 96]);\n\
                 \x20   sc.setValueAtTime(t0 + dur * 0.75, [100, 100]);\n\
                 \x20   applyEase(sc, 80);\n\
                 \x20   op.setValueAtTime(t0, 0);\n\
                 \x20   op.setValueAtTime(t0 + dur * 0.25, 100);\n\
                 \x20   xf.property(\"ADBE Position\").expression = \"var p = value; if (time < \" + (t0 + dur * 0.6).toFixed(3) + \") {{ p + wiggle({freq_hz:.1}, {amp_px:.1}) - value; }} else {{ p; }}\";\n"
            ));
        } else if id_l.contains("tracking_expand") {
            body.push_str(&format!(
                "    var anims = textLayer.property(\"ADBE Text Properties\").property(\"ADBE Text Animators\");\n\
                 \x20   var anim = anims.addProperty(\"ADBE Text Animator\");\n\
                 \x20   var props = anim.property(\"ADBE Text Animator Properties\");\n\
                 \x20   var trk = props.addProperty(\"ADBE Text Tracking Amount\");\n\
                 \x20   trk.setValueAtTime(t0, 0);\n\
                 \x20   trk.setValueAtTime(t1, {amp_px:.1});\n\
                 \x20   applyEase(trk, 75);\n\
                 \x20   op.setValueAtTime(t0, 0);\n\
                 \x20   op.setValueAtTime(t0 + dur * 0.35, 100);\n"
            ));
        } else if id_l.contains("glow_flicker") {
            body.push_str(&format!(
                "    var fx = textLayer.property(\"ADBE Effect Parade\");\n\
                 \x20   var glow = fx.addProperty(\"ADBE Glo2\");\n\
                 \x20   glow.property(\"ADBE Glo2-0002\").setValue({:.1});\n\
                 \x20   glow.property(\"ADBE Glo2-0003\").setValue({:.2});\n\
                 \x20   op.expression = \"posterizeTime(14); random(100) < 22 ? 35 : 100;\";\n",
                blur_px,
                1.2 + intensity_norm * 1.5
            ));
        } else {
            // typewriter_glitch
            body.push_str(
                "    var anims = textLayer.property(\"ADBE Text Properties\").property(\"ADBE Text Animators\");\n\
                 \x20   var anim = anims.addProperty(\"ADBE Text Animator\");\n\
                 \x20   anim.property(\"ADBE Text Animator Properties\").addProperty(\"ADBE Text Opacity\").setValue(0);\n\
                 \x20   var sel = anim.property(\"ADBE Text Selectors\").addProperty(\"ADBE Text Selector\");\n\
                 \x20   var startProp = sel.property(\"ADBE Text Percent Start\");\n\
                 \x20   startProp.setValueAtTime(t0, 0);\n\
                 \x20   startProp.setValueAtTime(t1, 100);\n"
            );
        }
    } else {
        // Adjustment Layer or selected layer FX at playhead
        body.push_str(&format!(
            "    var target = comp.selectedLayers.length > 0 ? comp.selectedLayers[0] : null;\n\
             \x20   var useAdj = (target === null) || {force_adj};\n\
             \x20   var layer = useAdj ? comp.layers.addSolid([1, 1, 1], \"INSANE-FX: {safe_name}\", comp.width, comp.height, comp.pixelAspect, dur) : target;\n\
             \x20   if (useAdj) {{\n\
             \x20       layer.adjustmentLayer = true;\n\
             \x20       layer.startTime = t0;\n\
             \x20       layer.inPoint = t0;\n\
             \x20       layer.outPoint = t1;\n\
             \x20   }}\n\
             \x20   layer.motionBlur = true;\n\
             \x20   comp.motionBlur = true;\n\
             \x20   var fx = layer.property(\"ADBE Effect Parade\");\n\
             \x20   var xf = layer.property(\"ADBE Transform Group\");\n",
            force_adj = if id_l.contains("whip") || id_l.contains("zoom") || id_l.contains("spin") || id_l.contains("shake") || id_l.contains("slide") {
                "true"
            } else {
                "false"
            }
        ));

        if id_l.contains("whip_pan") || id_l.contains("match_cut_slide") || id_l.contains("smooth_slide") {
            let dir_x = if id_l.contains("right") { 1.0 } else if id_l.contains("left") || id_l.contains("slide") { -1.0 } else { 0.0 };
            let dir_y = if id_l.contains("down") { 1.0 } else if id_l.contains("up") { -1.0 } else { 0.0 };
            let blur_angle = if dir_x != 0.0 { 90.0 } else { 0.0 };
            body.push_str(&format!(
                "    var tile = fx.addProperty(\"ADBE Tile\");\n\
                 \x20   tile.property(\"ADBE Tile-0004\").setValue(200);\n\
                 \x20   tile.property(\"ADBE Tile-0005\").setValue(200);\n\
                 \x20   tile.property(\"ADBE Tile-0006\").setValue(1);\n\
                 \x20   var centerProp = tile.property(\"ADBE Tile-0001\");\n\
                 \x20   var cx = comp.width * 0.5;\n\
                 \x20   var cy = comp.height * 0.5;\n\
                 \x20   centerProp.setValueAtTime(t0, [cx, cy]);\n\
                 \x20   centerProp.setValueAtTime(t1, [cx + ({dir_x} * comp.width), cy + ({dir_y} * comp.height)]);\n\
                 \x20   applyEase(centerProp, 85);\n\
                 \x20   var dblur = fx.addProperty(\"ADBE Motion Blur\");\n\
                 \x20   dblur.property(\"ADBE Motion Blur-0001\").setValue({blur_angle});\n\
                 \x20   var bl = dblur.property(\"ADBE Motion Blur-0002\");\n\
                 \x20   bl.setValueAtTime(t0, 0);\n\
                 \x20   bl.setValueAtTime(tMid, {blur_amt:.1});\n\
                 \x20   bl.setValueAtTime(t1, 0);\n",
                blur_amt = 15.0 + intensity_norm * 85.0
            ));
        } else if id_l.contains("zoom") || id_l.contains("parallax") || id_l.contains("speed_ramp") || id_l.contains("bounce_pop") {
            let start_s = if id_l.contains("zoom_out") { zoom_pct } else { 100.0 };
            let mid_s = if id_l.contains("zoom_out") { 100.0 } else if id_l.contains("cross_zoom") { zoom_pct } else { (zoom_pct + 100.0) * 0.5 };
            let end_s = if id_l.contains("zoom_out") { 100.0 } else { zoom_pct };
            body.push_str(&format!(
                "    var tx = fx.addProperty(\"ADBE Geometry2\");\n\
                 \x20   var sc = tx.property(\"ADBE Geometry2-0004\");\n\
                 \x20   sc.setValueAtTime(t0, {start_s:.1});\n\
                 \x20   sc.setValueAtTime(tMid, {mid_s:.1});\n\
                 \x20   sc.setValueAtTime(t1, {end_s:.1});\n\
                 \x20   applyEase(sc, 82);\n\
                 \x20   var rblur = fx.addProperty(\"ADBE Radial Blur\");\n\
                 \x20   var rAmt = rblur.property(\"ADBE Radial Blur-0001\");\n\
                 \x20   rAmt.setValueAtTime(t0, 0);\n\
                 \x20   rAmt.setValueAtTime(tMid, {rblur_amt:.1});\n\
                 \x20   rAmt.setValueAtTime(t1, 0);\n",
                rblur_amt = 12.0 + intensity_norm * 45.0
            ));
        } else if id_l.contains("spin") || id_l.contains("swish") {
            body.push_str(&format!(
                "    var tile = fx.addProperty(\"ADBE Tile\");\n\
                 \x20   tile.property(\"ADBE Tile-0004\").setValue(200);\n\
                 \x20   tile.property(\"ADBE Tile-0005\").setValue(200);\n\
                 \x20   tile.property(\"ADBE Tile-0006\").setValue(1);\n\
                 \x20   var tx = fx.addProperty(\"ADBE Geometry2\");\n\
                 \x20   var rot = tx.property(\"ADBE Geometry2-0007\");\n\
                 \x20   rot.setValueAtTime(t0, 0);\n\
                 \x20   rot.setValueAtTime(t1, {angle_deg:.1});\n\
                 \x20   applyEase(rot, 85);\n"
            ));
        } else if id_l.contains("shake") || id_l.contains("wiggle") || id_l.contains("handheld") || id_l.contains("earthquake") {
            body.push_str(&format!(
                "    var tile = fx.addProperty(\"ADBE Tile\");\n\
                 \x20   tile.property(\"ADBE Tile-0004\").setValue(140);\n\
                 \x20   tile.property(\"ADBE Tile-0005\").setValue(140);\n\
                 \x20   tile.property(\"ADBE Tile-0006\").setValue(1);\n\
                 \x20   var tx = fx.addProperty(\"ADBE Geometry2\");\n\
                 \x20   var pos = tx.property(\"ADBE Geometry2-0002\");\n\
                 \x20   pos.expression = \"wiggle({freq_hz:.1}, {amp_px:.1})\";\n"
            ));
        } else if id_l.contains("glow") || id_l.contains("pro_mist") || id_l.contains("halation") {
            body.push_str(&format!(
                "    var glow = fx.addProperty(\"ADBE Glo2\");\n\
                 \x20   glow.property(\"ADBE Glo2-0002\").setValue({blur_px:.1});\n\
                 \x20   glow.property(\"ADBE Glo2-0003\").setValue({g_int:.2});\n",
                g_int = 0.8 + intensity_norm * 2.2
            ));
        } else if id_l.contains("flash") || id_l.contains("exposure") || id_l.contains("twitch") || id_l.contains("flicker") {
            body.push_str(&format!(
                "    var exp = fx.addProperty(\"ADBE Exposure2\");\n\
                 \x20   var ev = exp.property(\"ADBE Exposure2-0003\");\n\
                 \x20   ev.setValueAtTime(t0, 0);\n\
                 \x20   ev.setValueAtTime(tMid, {peak:.2});\n\
                 \x20   ev.setValueAtTime(t1, 0);\n\
                 \x20   applyEase(ev, 70);\n",
                peak = 1.2 + intensity_norm * 2.8
            ));
        } else if id_l.contains("turbulent") || id_l.contains("heat") || id_l.contains("dist_") {
            body.push_str(&format!(
                "    var turb = fx.addProperty(\"ADBE Turbulent Displace\");\n\
                 \x20   turb.property(\"ADBE Turbulent Displace-0002\").setValue({amt:.1});\n\
                 \x20   turb.property(\"ADBE Turbulent Displace-0003\").setValue(45);\n\
                 \x20   turb.property(\"ADBE Turbulent Displace-0006\").expression = \"time * 180\";\n",
                amt = 15.0 + intensity_norm * 80.0
            ));
        } else if id_l.contains("lens") || id_l.contains("prism") || id_l.contains("optics") {
            body.push_str(&format!(
                "    var opt = fx.addProperty(\"ADBE Optics Compensation\");\n\
                 \x20   var fov = opt.property(\"ADBE Optics Compensation-0001\");\n\
                 \x20   opt.property(\"ADBE Optics Compensation-0002\").setValue(1);\n\
                 \x20   fov.setValueAtTime(t0, 0);\n\
                 \x20   fov.setValueAtTime(tMid, {fov:.1});\n\
                 \x20   fov.setValueAtTime(t1, 0);\n\
                 \x20   applyEase(fov, 78);\n",
                fov = 35.0 + intensity_norm * 75.0
            ));
        } else if id_l.contains("grain") || id_l.contains("vhs") || id_l.contains("crt") || id_l.contains("noise") {
            body.push_str(&format!(
                "    var noise = fx.addProperty(\"ADBE Noise2\");\n\
                 \x20   noise.property(\"ADBE Noise2-0001\").setValue({amt:.1});\n",
                amt = 4.0 + intensity_norm * 18.0
            ));
        } else if id_l.contains("blur") || id_l.contains("focus") {
            body.push_str(&format!(
                "    var gblur = fx.addProperty(\"ADBE Gaussian Blur 2\");\n\
                 \x20   var bl = gblur.property(\"ADBE Gaussian Blur 2-0001\");\n\
                 \x20   bl.setValueAtTime(t0, {blur_px:.1});\n\
                 \x20   bl.setValueAtTime(t1, 0);\n\
                 \x20   applyEase(bl, 75);\n"
            ));
        } else {
            // Safe generic Adjustment Layer effect fallback (Hue/Saturation + Exposure)
            body.push_str(&format!(
                "    var exp = fx.addProperty(\"ADBE Exposure2\");\n\
                 \x20   exp.property(\"ADBE Exposure2-0003\").setValue({ev:.2});\n",
                ev = (intensity_norm - 0.5) * 1.2
            ));
        }
    }

    format!(
        "// INSANE-EFFECTS -> Adobe After Effects ExtendScript (ES3 Strict)\n\
         // Effect: {safe_name} ({safe_id}) | Recommended Blend Mode: {blend}\n\
         (function () {{\n\
         \x20   function applyEase(prop, influencePct) {{\n\
         \x20       if (!prop || !prop.numKeys || prop.numKeys < 1) return;\n\
         \x20       var easeIn = new KeyframeEase(0, influencePct);\n\
         \x20       var easeOut = new KeyframeEase(0, influencePct);\n\
         \x20       for (var k = 1; k <= prop.numKeys; k++) {{\n\
         \x20           try {{\n\
         \x20               prop.setInterpolationTypeAtKey(k, KeyframeInterpolationType.BEZIER, KeyframeInterpolationType.BEZIER);\n\
         \x20               prop.setTemporalEaseAtKey(k, [easeIn], [easeOut]);\n\
         \x20           }} catch (e) {{}}\n\
         \x20       }}\n\
         \x20   }}\n\n\
         \x20   var comp = app.project ? app.project.activeItem : null;\n\
         \x20   if (!(comp && comp instanceof CompItem)) {{\n\
         \x20       if (!app.project) {{ app.newProject(); }}\n\
         \x20       comp = app.project.items.addComp(\"INSANE-FX Comp\", 1920, 1080, 1.0, 10.0, 30.0);\n\
         \x20       comp.openInViewer();\n\
         \x20   }}\n\n\
         \x20   var dur = {dur:.3};\n\
         \x20   var t0 = comp.time;\n\
         \x20   var tMid = t0 + dur * 0.5;\n\
         \x20   var t1 = t0 + dur;\n\n\
         \x20   app.beginUndoGroup(\"INSANE-FX: {safe_name}\");\n\
         \x20   try {{\n\
         {body}\
         \x20   }} finally {{\n\
         \x20       app.endUndoGroup();\n\
         \x20   }}\n\
         }})();\n"
    )
}

/// Write `.jsx` script and execute via `AfterFX.exe -r <script.jsx>` when installed.
pub fn apply_to_after_effects(
    effect_id: &str,
    effect_name: &str,
    sliders: &HashMap<String, f64>,
    duration_sec: f64,
    fps: f64,
    overlay_media_path: Option<&str>,
    blend_mode: Option<&str>,
) -> Result<AeApplyResult, String> {
    let status = detect_after_effects();
    let blend = recommended_blend_mode(effect_id, blend_mode).to_string();
    let jsx = generate_extendscript_jsx(
        effect_id,
        effect_name,
        sliders,
        duration_sec,
        fps,
        overlay_media_path,
        Some(&blend),
    );
    let safe = nle_matrix::sanitize_id(effect_id);
    let script_path = ae_scripts_dir().join(format!("{}_apply.jsx", safe));
    std::fs::write(&script_path, jsx.as_bytes())
        .map_err(|e| format!("failed to write ExtendScript '{}': {}", script_path.display(), e))?;
    let script_str = script_path.to_string_lossy().into_owned();

    if let Some(exe) = status.exe_path.clone() {
        let spawn_res = hidden_command(&exe).args(["-r", &script_str]).spawn();
        match spawn_res {
            Ok(_) => {
                app_log::info("ae_bridge", format!("Executed AfterFX.exe -r {}", script_str));
                return Ok(AeApplyResult {
                    executed: true,
                    script_path: script_str,
                    exe_path: Some(exe),
                    blend_mode: blend,
                    message: format!("Sent {} to After Effects at comp playhead.", effect_name),
                });
            }
            Err(e) => {
                app_log::warn("ae_bridge", format!("AfterFX.exe launch failed: {}", e));
            }
        }
    }

    app_log::info("ae_bridge", format!("Generated AE ExtendScript: {}", script_str));
    Ok(AeApplyResult {
        executed: false,
        script_path: script_str.clone(),
        exe_path: None,
        blend_mode: blend,
        message: format!(
            "After Effects not detected locally — ExtendScript saved at {} (File > Scripts > Run Script File).",
            script_str
        ),
    })
}

/// Materialize an `.ffx` (if bundled) or ES3 `.jsx` preset into `target_dir` for drag-out / AE import.
pub fn materialize_ae_preset(
    target_dir: &Path,
    effect_id: &str,
    effect_name: &str,
    sliders: &HashMap<String, f64>,
    duration_sec: f64,
    fps: f64,
    blend_mode: Option<&str>,
) -> Result<PathBuf, String> {
    std::fs::create_dir_all(target_dir).map_err(|e| e.to_string())?;
    let safe = nle_matrix::sanitize_id(effect_id);

    // Check for bundled/user `.ffx` binary preset first
    for ffx_dir in [ae_ffx_dir(), PathBuf::from("presets").join("ffx")] {
        let ffx_src = ffx_dir.join(format!("{}.ffx", safe));
        if ffx_src.is_file() {
            let dest = target_dir.join(format!("{}.ffx", safe));
            if ffx_src != dest {
                std::fs::copy(&ffx_src, &dest).map_err(|e| e.to_string())?;
            }
            return Ok(dest);
        }
    }

    // Otherwise materialize clean ES3 `.jsx` preset applier
    let jsx = generate_extendscript_jsx(
        effect_id,
        effect_name,
        sliders,
        duration_sec,
        fps,
        None,
        blend_mode,
    );
    let dest = target_dir.join(format!("{}_{}fps_AE.jsx", safe, (fps.round() as u32).max(1)));
    std::fs::write(&dest, jsx.as_bytes()).map_err(|e| e.to_string())?;
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_es3_safe(jsx: &str) {
        assert!(jsx.contains("app.beginUndoGroup(\"INSANE-FX:"), "missing beginUndoGroup");
        assert!(jsx.contains("app.endUndoGroup()"), "missing endUndoGroup");
        assert!(!jsx.contains("\n    const ") && !jsx.contains(" const "), "ES3 forbids const");
        assert!(!jsx.contains("\n    let ") && !jsx.contains(" let "), "ES3 forbids let");
        assert!(!jsx.contains("=>"), "ES3 forbids arrow functions");
        assert!(!jsx.contains('`'), "ES3 forbids template literals");
    }

    #[test]
    fn generates_valid_es3_for_ae_presets() {
        let mut sliders = HashMap::new();
        sliders.insert("intensity".to_string(), 0.8);
        sliders.insert("zoomPct".to_string(), 185.0);

        for id in [
            "viral_whip_pan_left",
            "ae_smooth_zoom_in",
            "ae_beat_camera_shake",
            "ae_deep_glow",
            "ae_kinetic_slam",
            "ae_tracking_expand",
            "ae_turbulent_heat_displace",
        ] {
            let jsx = generate_extendscript_jsx(id, id, &sliders, 0.45, 30.0, None, None);
            assert_es3_safe(&jsx);
        }

        let ov = generate_extendscript_jsx(
            "viral_film_burn",
            "Film Burn",
            &sliders,
            1.2,
            30.0,
            Some("C:\\exports\\film_burn.mov"),
            Some("Screen"),
        );
        assert_es3_safe(&ov);
        assert!(ov.contains("BlendingMode.SCREEN"));
    }
}

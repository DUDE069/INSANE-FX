use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

/// Premiere .prfpset XML structure
#[derive(Debug, Serialize)]
pub struct Prfpset {
    pub name: String,
    pub version: String,
    pub effects: Vec<PrfpsetEffect>,
}

#[derive(Debug, Serialize)]
pub struct PrfpsetEffect {
    pub id: String,
    pub name: String,
    pub category: String,
    pub intensity: f32,
    pub speed: f32,
    pub radius: f32,
    pub color: [f32; 3],    // RGB [0.0, 1.0]
    pub duration: f32,
    pub keyframes: Vec<PrfpsetKeyframe>,
}

#[derive(Debug, Serialize, Clone)]
pub struct PrfpsetKeyframe {
    pub time: f32,
    pub value: f32,
    pub ease: Option<String>,  // "linear", "ease-in", "ease-out", "bezier"
}

impl Prfpset {
    /// Generate a .prfpset XML from slider values and effect parameters
    ///
    /// Slider overrides expected:
    /// - intensity: 0.0 to 1.0 (effect strength)
    /// - speed: -10 to 10 (rate of motion, negative = reverse)
    /// - radius: 0.1 to 100 (blur, glow, vortex strength)
    /// - color: RGB values [0.0, 1.0] or [0, 255]
    /// - duration: 0.1 to 60 (effect duration in seconds)
    ///
    /// # Example
    /// ```
    /// use insane_fx::prfpset_gen::generate_prfpset;
    /// let preset = generate_prfpset([
    ///     "Glitch",    // name
    ///     0.7,         // intensity
    ///     -2.5,        // speed (counter-clockwise)
    ///     15.0,        // radius
    ///     1.0, 0.0, 0.0,  // red color
    ///     3.0,         // duration
    /// ]);
    /// ```
    pub fn generate_preset(
        name: &str,
        intensity: f32,
        speed: f32,
        radius: f32,
        color: &[f32; 3],
        duration: f32,
    ) -> Self {
        Prfpset {
            name: name.to_string(),
            version: "1.0.0".to_string(),
            effects: vec![PrfpsetEffect {
                id: uuid::Uuid::new_v4().to_string(),
                name: name.to_string(),
                category: "generators_vfx".to_string(),
                intensity,
                speed,
                radius,
                color: *color,
                duration,
                keyframes: vec![
                    PrfpsetKeyframe {
                        time: 0.0,
                        value: intensity,
                        ease: Some("linear".to_string()),
                    },
                    PrfpsetKeyframe {
                        time: duration,
                        value: intensity,
                        ease: Some("linear".to_string()),
                    },
                ],
            }],
        }
    }

    /// Generate Bezier keyframe for motion/shake/zoom/blur/glitch presets
    pub fn bezier_keyframe(time: f32, start: f32, end: f32, control: f32) -> PrfpsetKeyframe {
        PrfpsetKeyframe {
            time,
            value: start + (end - start) * (3.0 * control * (1.0 - control)), // simplified cubic bezier
            ease: Some("bezier".to_string()),
        }
    }

    /// Write Premiere Pro `<PremiereData Version="3">` XML with ObjectID/ObjectRef to file.
    pub fn write_to_file(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create .prfpset parent dir: {}", e))?;
        }
        let xml_escape = |s: &str| -> String {
            s.replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
                .replace('"', "&quot;")
                .replace('\'', "&apos;")
        };

        let mut xml = String::new();
        xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
        xml.push_str("<PremiereData Version=\"3\">\n");

        let mut next_id: u32 = 1;
        let bin_id = next_id;
        next_id += 1;

        let effect = self.effects.first();
        let preset_id = next_id;
        next_id += 1;
        let comp_id = next_id;
        next_id += 1;

        let intensity = effect.map(|e| e.intensity).unwrap_or(0.7);
        let speed = effect.map(|e| e.speed).unwrap_or(1.0);
        let radius = effect.map(|e| e.radius).unwrap_or(10.0);
        let color = effect.map(|e| e.color).unwrap_or([0.9, 0.9, 0.9]);
        let duration = effect.map(|e| e.duration).unwrap_or(3.0).max(0.1);
        let match_name = format!("AE.INSANE_FX.{}", self.name.replace(' ', "_"));

        let param_specs: Vec<(&str, f32, f32, f32, f32)> = vec![
            ("Intensity", intensity, 0.0, 1.0, 1.0),
            ("Speed", speed, -10.0, 10.0, 1.0),
            ("Radius", radius, 0.0, 200.0, 10.0),
            ("ColorR", color[0], 0.0, 1.0, 0.9),
            ("ColorG", color[1], 0.0, 1.0, 0.9),
            ("ColorB", color[2], 0.0, 1.0, 0.9),
            ("Duration", duration, 0.1, 60.0, 3.0),
        ];

        let param_ids: Vec<u32> = (0..param_specs.len())
            .map(|_| {
                let id = next_id;
                next_id += 1;
                id
            })
            .collect();

        xml.push_str(&format!(
            "  <TreeItemBase ObjectID=\"{}\" ClassID=\"63a2a1e4-c95d-4a9b-8e23-1d82f4a7c001\" Version=\"1\">\n",
            bin_id
        ));
        xml.push_str("    <Node Version=\"1\">\n");
        xml.push_str("      <Properties Version=\"1\"/>\n");
        xml.push_str("    </Node>\n");
        xml.push_str(&format!("    <Name>{}</Name>\n", xml_escape(&self.name)));
        xml.push_str(&format!(
            "    <Preset ObjectRef=\"{}\"/>\n",
            preset_id
        ));
        xml.push_str("  </TreeItemBase>\n");

        xml.push_str(&format!(
            "  <VideoFilterPreset ObjectID=\"{}\" ClassID=\"2824b60b-1a23-4c9e-9d1f-9d0a1a2e4b01\" Version=\"3\">\n",
            preset_id
        ));
        xml.push_str(&format!("    <Name>{}</Name>\n", xml_escape(&self.name)));
        xml.push_str(&format!("    <PresetVersion>{}</PresetVersion>\n", xml_escape(&self.version)));
        xml.push_str(&format!(
            "    <Description>INSANE-FX Premiere Pro Effect Preset ({})</Description>\n",
            xml_escape(&self.name)
        ));
        xml.push_str("    <Type>0</Type>\n");
        xml.push_str("    <FilterComponents>\n");
        xml.push_str(&format!("      <FilterComponent ObjectRef=\"{}\"/>\n", comp_id));
        xml.push_str("    </FilterComponents>\n");
        xml.push_str("  </VideoFilterPreset>\n");

        xml.push_str(&format!(
            "  <VideoFilterComponent ObjectID=\"{}\" ClassID=\"d10a1a5e-2b3c-4d4e-8f5a-6b7c8d9e0f02\" Version=\"8\">\n",
            comp_id
        ));
        xml.push_str(&format!(
            "    <MatchName>{}</MatchName>\n",
            xml_escape(&match_name)
        ));
        xml.push_str(&format!("    <DisplayName>{}</DisplayName>\n", xml_escape(&self.name)));
        xml.push_str("    <Params>\n");
        for pid in &param_ids {
            xml.push_str(&format!("      <Param ObjectRef=\"{}\"/>\n", pid));
        }
        xml.push_str("    </Params>\n");
        xml.push_str("  </VideoFilterComponent>\n");

        // Premiere ticks: 254016000000 ticks per second.
        let end_ticks: u64 = ((duration as f64) * 254_016_000_000.0).round() as u64;
        for (idx, (pname, val, lo, hi, def_val)) in param_specs.iter().enumerate() {
            let pid = param_ids[idx];
            let clamped = val.clamp(*lo, *hi);
            xml.push_str(&format!(
                "  <VideoComponentParam ObjectID=\"{}\" ClassID=\"fe964a02-1122-4334-8556-778899aabbcc\" Version=\"10\">\n",
                pid
            ));
            xml.push_str(&format!("    <Name>{}</Name>\n", pname));
            xml.push_str(&format!("    <CurrentValue>{}</CurrentValue>\n", clamped));
            xml.push_str(&format!("    <StartKeyframe>0,{},0,0,0,0,0,0</StartKeyframe>\n", clamped));
            xml.push_str(&format!("    <LowerBound>{}</LowerBound>\n", lo));
            xml.push_str(&format!("    <UpperBound>{}</UpperBound>\n", hi));
            xml.push_str(&format!("    <DefaultValue>{}</DefaultValue>\n", def_val));
            xml.push_str("    <Keyframes>\n");
            if let Some(fx) = effect {
                if *pname == "Intensity" && !fx.keyframes.is_empty() {
                    for kf in &fx.keyframes {
                        let ticks = ((kf.time.max(0.0) as f64) * 254_016_000_000.0).round() as u64;
                        xml.push_str(&format!("      <Keyframe>{},{},0,0,0,0,0,0</Keyframe>\n", ticks, kf.value.clamp(*lo, *hi)));
                    }
                } else {
                    xml.push_str(&format!("      <Keyframe>0,{},0,0,0,0,0,0</Keyframe>\n", clamped));
                    xml.push_str(&format!("      <Keyframe>{},{},0,0,0,0,0,0</Keyframe>\n", end_ticks, clamped));
                }
            }
            xml.push_str("    </Keyframes>\n");
            xml.push_str("  </VideoComponentParam>\n");
        }

        xml.push_str("</PremiereData>\n");
        fs::write(path, xml).map_err(|e| format!("Failed to write .prfpset file: {}", e))
    }
}

/// Generate a .prfpset XML preset and write to file
pub fn generate_and_write_prfpset(
    name: &str,
    intensity: f32,
    speed: f32,
    radius: f32,
    color: &[f32; 3],
    duration: f32,
    output_path: &Path,
) -> Result<(), String> {
    let preset = Prfpset::generate_preset(name, intensity, speed, radius, color, duration);
    preset.write_to_file(output_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_prfpset_has_effects() {
        let preset = Prfpset::generate_preset(
            "Test Glitch",
            0.7,
            -2.5,
            15.0,
            &[1.0, 0.0, 0.0],
            3.0,
        );
        assert_eq!(preset.effects.len(), 1);
        assert_eq!(preset.effects[0].intensity, 0.7);
        assert_eq!(preset.effects[0].speed, -2.5);
        assert_eq!(preset.effects[0].radius, 15.0);
    }

    #[test]
    fn test_prfpset_has_keyframes() {
        let preset = Prfpset::generate_preset(
            "Test Effect",
            1.0,
            1.0,
            10.0,
            &[0.5, 0.5, 0.5],
            5.0,
        );
        assert_eq!(preset.effects[0].keyframes.len(), 2);
        assert_eq!(preset.effects[0].keyframes[0].time, 0.0);
        assert_eq!(preset.effects[0].keyframes[1].time, 5.0);
    }

    #[test]
    fn test_prfpset_write_xml() {
        let preset = Prfpset::generate_preset(
            "Test",
            0.5,
            1.0,
            5.0,
            &[0.0, 1.0, 0.0],
            2.0,
        );
        let path = std::env::temp_dir().join("insane_fx_test.prfpset");
        let result = preset.write_to_file(&path);
        assert!(result.is_ok());
        let content = std::fs::read_to_string(&path).unwrap();
        assert!(content.contains("<PremiereData Version=\"3\">"));
        assert!(content.contains("ObjectID=\"2\""));
        assert!(content.contains("ObjectRef=\"2\""));
        assert!(content.contains("<CurrentValue>0.5</CurrentValue>"));
    }

    #[test]
    fn test_prfpset_differs_with_sliders() {
        let preset1 = Prfpset::generate_preset(
            "Effect",
            1.0,
            1.0,
            10.0,
            &[1.0, 0.0, 0.0],
            5.0,
        );
        let preset2 = Prfpset::generate_preset(
            "Effect",
            0.5,
            -1.0,
            5.0,
            &[0.0, 1.0, 0.0],
            2.0,
        );

        let path1 = std::env::temp_dir().join("insane_fx_test1.prfpset");
        let path2 = std::env::temp_dir().join("insane_fx_test2.prfpset");
        let result1 = preset1.write_to_file(&path1);
        let result2 = preset2.write_to_file(&path2);

        assert!(result1.is_ok() && result2.is_ok());
        let content1 = std::fs::read_to_string(&path1).unwrap();
        let content2 = std::fs::read_to_string(&path2).unwrap();
        assert!(content1.contains("<CurrentValue>1</CurrentValue>"));
        assert!(content2.contains("<CurrentValue>0.5</CurrentValue>"));
        assert!(content1.contains("<CurrentValue>-1</CurrentValue>") == false);
        assert!(content2.contains("<CurrentValue>-1</CurrentValue>"));
    }
}
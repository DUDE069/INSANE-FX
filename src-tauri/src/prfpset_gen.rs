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

    /// Write .prfpset XML to file
    pub fn write_to_file(&self, path: &Path) -> Result<(), String> {
        let mut xml = String::new();
        xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
        xml.push_str("<prfpset>\n");
        xml.push_str(&format!("  <name>{}</name>\n", self.name));
        xml.push_str(&format!("  <version>{}</version>\n", self.version));
        xml.push_str("  <effects>\n");

        for effect in &self.effects {
            xml.push_str("    <effect>\n");
            xml.push_str(&format!("      <id>{}</id>\n", effect.id));
            xml.push_str(&format!("      <name>{}</name>\n", effect.name));
            xml.push_str(&format!("      <category>{}</category>\n", effect.category));
            xml.push_str(&format!("      <intensity>{}</intensity>\n", effect.intensity));
            xml.push_str(&format!("      <speed>{}</speed>\n", effect.speed));
            xml.push_str(&format!("      <radius>{}</radius>\n", effect.radius));
            xml.push_str(&format!("      <color>\n"));
            xml.push_str(&format!("        <r>{}</r>\n", effect.color[0]));
            xml.push_str(&format!("        <g>{}</g>\n", effect.color[1]));
            xml.push_str(&format!("        <b>{}</b>\n", effect.color[2]));
            xml.push_str("      </color>\n");
            xml.push_str(&format!("      <duration>{}</duration>\n", effect.duration));
            xml.push_str("      <keyframes>\n");

            for kf in &effect.keyframes {
                xml.push_str(&format!("        <keyframe>\n"));
                xml.push_str(&format!("          <time>{}</time>\n", kf.time));
                xml.push_str(&format!("          <value>{}</value>\n", kf.value));
                if let Some(ease) = &kf.ease {
                    xml.push_str(&format!("          <ease>{}</ease>\n", ease));
                }
                xml.push_str("        </keyframe>\n");
            }
            xml.push_str("      </keyframes>\n");
            xml.push_str("    </effect>\n");
        }
        xml.push_str("  </effects>\n");
        xml.push_str("</prfpset>\n");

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
        assert!(content.contains("<prfpset>"));
        assert!(content.contains("<intensity>0.5</intensity>"));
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
        // Key values should differ
        assert!(content1.contains("<intensity>1</intensity>"));
        assert!(content2.contains("<intensity>0.5</intensity>"));
        assert!(content1.contains("<speed>1</speed>"));
        assert!(content2.contains("<speed>-1</speed>"));
    }
}
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

/// Adobe 3D Cube LUT 1.0 format structure
#[derive(Debug, Serialize)]
pub struct CubeLut {
    pub title: String,
    pub lut_3d_size: u32,
    pub domain_min: [f32; 3],
    pub domain_max: [f32; 3],
    pub data: Vec<[f32; 3]>,
}

impl CubeLut {
    /// Generate a Cube LUT from slider values
    /// 
    /// Slider values expected in range [0.0, 1.0] after normalization:
    /// - intensity: overall strength
    /// - brightness: offset/lift
    /// - contrast: gamma/gamma inverse
    /// - saturation: color vibrancy
    /// - temperature: warm (orange) / cool (blue) shift
    /// - tint: green/magenta shift
    /// - hue: rotate color wheel
    /// - sepia: brown/orange tonal shift
    /// - invert: RGB inversion
    /// - solarize: inverse above threshold
    ///
    /// # Example
    /// ```
    /// use insane_fx::lut_gen::generate_cube_lut;
    /// let lut = generate_cube_lut([
    ///     1.0,  // intensity
    ///     1.05, // brightness  
    ///     1.2,  // contrast
    ///     1.3,  // saturation
    ///     0.0,  // temperature (neutral)
    ///     0.0,  // tint (neutral)
    ///     0.0,  // hue (neutral)
    ///     0.0,  // sepia (none)
    ///     0.0,  // invert (none)
    ///     0.0,  // solarize (none)
    /// ]);
    /// std::fs::write("output.cube", bincode::serialize(&lut).unwrap());
    /// ```
    pub fn generate_cube_lut(sliders: &[f32; 10]) -> Self {
        let [intensity, brightness, contrast, saturation, temperature, tint, hue, sepia, invert_val, solarize] = sliders;

        // Base identity LUT data: 33^3 = 35,937 RGB triplets
        // R-fastest -> G -> B-slowest traversal
        let mut data = Vec::with_capacity(35937);

        for b in 0..=32i32 {
            for g in 0..=32i32 {
                for r in 0..=32i32 {
                    // Normalize to [0.0, 1.0]
                    let r_f = r as f32 / 32.0;
                    let g_f = g as f32 / 32.0;
                    let b_f = b as f32 / 32.0;

                    // Apply brightness (offset)
                    let r = (r_f + brightness).clamp(0.0, 1.0);
                    let g = (g_f + brightness).clamp(0.0, 1.0);
                    let b = (b_f + brightness).clamp(0.0, 1.0);

                    // Apply contrast using gamma-like function
                    let gamma = if contrast.abs() > 0.001 { *contrast } else { 1.0 };
                    let r = r.powf(gamma);
                    let g = g.powf(gamma);
                    let b = b.powf(gamma);

                    // Apply saturation mixing with luminance
                    let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                    let r = (lum + (r - lum) * saturation).clamp(0.0, 1.0);
                    let g = (lum + (g - lum) * saturation).clamp(0.0, 1.0);
                    let b = (lum + (b - lum) * saturation).clamp(0.0, 1.0);

                    // Apply temperature (warm/cool shift)
                    let t = *temperature;
                    let r_t = r + t * 0.01;  // warm = positive, cool = negative
                    let g_t = g;
                    let b_t = b - t * 0.01;

                    // Apply tint (green/magenta)
                    let tn = *tint;
                    let r_tt = r_t + tn * 0.01;
                    let g_tt = g_t - tn * 0.005;
                    let b_tt = b_t + tn * 0.01;

                    // Apply hue rotation (simplified)
                    let h = *hue;
                    let cos_h = h.cos();
                    let sin_h = h.sin();
                    let r_htt = r_tt * cos_h - g_tt * sin_h;
                    let g_htt = r_tt * sin_h + g_tt * cos_h;
                    let b_htt = b_tt;

                    // Apply sepia tone
                    let s = *sepia;
                    let r_stt = r_htt * (1.0 - s) + g_htt * 0.349 * s + b_htt * 0.168 * s;
                    let g_stt = r_htt * (1.0 - s) + g_htt * (1.0 - 0.349) * s + b_htt * (1.0 - 0.168) * s;
                    let b_stt = r_htt * (1.0 - s) + g_htt * 0.272 * s + b_htt * (1.0 - 0.168) * s;

                    // Apply invert
                    let inv = *invert_val;
                    let r_final = if inv > 0.5 { 1.0 - r_stt } else { r_stt };
                    let g_final = if inv > 0.5 { 1.0 - g_stt } else { g_stt };
                    let b_final = if inv > 0.5 { 1.0 - b_stt } else { b_stt };

                    // Apply solarize
                    let so = *solarize;
                    let r_s = if so > 0.5 && r_final > 0.5 { 1.0 - r_final } else { r_final };
                    let g_s = if so > 0.5 && g_final > 0.5 { 1.0 - g_final } else { g_final };
                    let b_s = if so > 0.5 && b_final > 0.5 { 1.0 - b_final } else { b_final };

                    // Scale by intensity and clamp
                    let r_out = (r_s * *intensity).clamp(0.0, 1.0);
                    let g_out = (g_s * *intensity).clamp(0.0, 1.0);
                    let b_out = (b_s * *intensity).clamp(0.0, 1.0);

                    // Store as 35,937 RGB triplets scaled to [0, 255] integer values for Cube format
                    data.push([r_out, g_out, b_out]);
                }
            }
        }

        CubeLut {
            title: "INSANE-FX LUT".to_string(),
            lut_3d_size: 33,
            domain_min: [0.0, 0.0, 0.0],
            domain_max: [1.0, 1.0, 1.0],
            data,
        }
    }

    /// Build a 33x33x33 CubeLut from pre-baked HALD RGB triplets (R-fastest -> G -> B-slowest).
    pub fn from_triplets(title: &str, triplets: Vec<[f32; 3]>) -> Result<Self, String> {
        const EXPECTED: usize = 33 * 33 * 33;
        if triplets.len() != EXPECTED {
            return Err(format!(
                "CubeLut::from_triplets expected {} rows, got {}",
                EXPECTED,
                triplets.len()
            ));
        }
        let data = triplets
            .into_iter()
            .map(|[r, g, b]| {
                [
                    if r.is_finite() { r.clamp(0.0, 1.0) } else { 0.0 },
                    if g.is_finite() { g.clamp(0.0, 1.0) } else { 0.0 },
                    if b.is_finite() { b.clamp(0.0, 1.0) } else { 0.0 },
                ]
            })
            .collect();
        Ok(CubeLut {
            title: title.replace('"', "'"),
            lut_3d_size: 33,
            domain_min: [0.0, 0.0, 0.0],
            domain_max: [1.0, 1.0, 1.0],
            data,
        })
    }

    /// Write LUT to file in Adobe Cube format
    pub fn write_to_file(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create LUT parent dir: {}", e))?;
        }
        let mut content = String::new();
        content.push_str(&format!("TITLE \"{}\"\n", self.title));
        content.push_str(&format!("LUT_3D_SIZE {}\n", self.lut_3d_size));
        content.push_str(&format!("DOMAIN_MIN {} {} {}\n", self.domain_min[0], self.domain_min[1], self.domain_min[2]));
        content.push_str(&format!("DOMAIN_MAX {} {} {}\n", self.domain_max[0], self.domain_max[1], self.domain_max[2]));

        // Write 35,937 RGB rows in R-fastest -> G -> B-slowest order
        // Each row: R G B with values clamped to [0.000000, 1.000000] with 7 decimal places
        for rgb in &self.data {
            let [r, g, b] = rgb;
            content.push_str(&format!("{:.6} {:.6} {:.6}\n", r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0)));
        }

        fs::write(path, content).map_err(|e| format!("Failed to write LUT file: {}", e))
    }
}

/// Write a pre-baked 33x33x33 `.cube` LUT from WebGL HALD RGB triplets.
pub fn write_baked_lut(title: &str, triplets: Vec<[f32; 3]>, output_path: &Path) -> Result<(), String> {
    let lut = CubeLut::from_triplets(title, triplets).map_err(|e| {
        crate::app_log::error("lut_gen", &e);
        e
    })?;
    lut.write_to_file(output_path).map_err(|e| {
        crate::app_log::error("lut_gen", &e);
        e
    })?;
    crate::app_log::info("lut_gen", format!("wrote baked LUT {} -> {}", title, output_path.display()));
    Ok(())
}

/// Generate a Cube LUT from slider values and write to file
pub fn generate_and_write_lut(sliders: &[f32; 10], output_path: &Path) -> Result<(), String> {
    let lut = CubeLut::generate_cube_lut(sliders);
    lut.write_to_file(output_path).map_err(|e| {
        crate::app_log::error("lut_gen", &e);
        e
    })?;
    crate::app_log::info("lut_gen", format!("wrote generated LUT -> {}", output_path.display()));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_lut_has_correct_size() {
        let sliders = [1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let lut = CubeLut::generate_cube_lut(&sliders);
        assert_eq!(lut.lut_3d_size, 33);
        assert_eq!(lut.data.len(), 35937);
    }

    #[test]
    fn test_lut_domain() {
        let sliders = [1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let lut = CubeLut::generate_cube_lut(&sliders);
        assert_eq!(lut.domain_min, [0.0, 0.0, 0.0]);
        assert_eq!(lut.domain_max, [1.0, 1.0, 1.0]);
    }

    #[test]
    fn test_lut_data_range() {
        let sliders = [1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let lut = CubeLut::generate_cube_lut(&sliders);
        for rgb in &lut.data {
            for &val in rgb {
                assert!(val >= 0.0 && val <= 1.0, "LUT value {} out of range [0,1]", val);
            }
        }
    }

    #[test]
    fn test_lut_with_slider_changes() {
        // Neutral slider values: intensity=1, brightness=0 (no lift), contrast=1 (no gamma), saturation=1
        let sliders_default = [1.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        // Tweaked slider values (intensity=0.5, brightness=0.2, contrast=1.5)
        let sliders_tweaked = [0.5, 0.2, 1.5, 1.3, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];

        let lut_default = CubeLut::generate_cube_lut(&sliders_default);
        let lut_tweaked = CubeLut::generate_cube_lut(&sliders_tweaked);

        // Verify they produce different output
        assert_ne!(lut_default.data, lut_tweaked.data, "LUTs should differ with different slider values");

        // Verify neutral LUT has identity-like values near 0.5 for mid-gray
        let mid_idx = 35937 / 2;
        let [r, _g, _b] = &lut_default.data[mid_idx];
        assert!((*r - 0.5).abs() < 0.05, "Mid-gray R should be ~0.5, got {}", r);
    }
}
#!/usr/bin/env node
/* INSANE-FX Catalogue Validator - Run via: npm run check:catalog */

const fs = require("fs");
const path = require("path");

const scriptDir = path.dirname(fs.realpathSync(__filename));
const catalogDir = path.resolve(path.join(scriptDir, "..", "src", "catalog"));

const catalogFiles = [
  "01_blur_focus.json",
  "02_light_glow.json",
  "03_color_correction.json",
  "04_distortion_warp.json",
  "05_glitch_digital.json",
  "06_stylize_artistic.json",
  "07_noise_texture.json",
  "08_transform_motion.json",
  "09_shadow_outline.json",
  "10_keying_masking.json",
  "11_time_based.json",
  "12_generators_vfx.json",
];

const expectedCounts = {
  "01_blur_focus": 16,
  "02_light_glow": 14,
  "03_color_correction": 23,
  "04_distortion_warp": 19,
  "05_glitch_digital": 16,
  "06_stylize_artistic": 19,
  "07_noise_texture": 13,
  "08_transform_motion": 19,
  "09_shadow_outline": 13,
  "10_keying_masking": 14,
  "11_time_based": 12,
  "12_generators_vfx": 16,
};

const VALID_BLEND_MODES = [
  "normal",
  "add",
  "screen",
  "multiply",
  "overlay",
  "hard_light",
  "color_dodge",
];

function isValidTier(tier) {
  return ["prfpset", "lute", "alpha_mov", "blend_mp4"].includes(tier);
}

function isValidBlendMode(mode) {
  return VALID_BLEND_MODES.includes(mode);
}

function isUniqueId(id, seenIds) {
  if (seenIds.has(id)) return false;
  seenIds.add(id);
  return true;
}

function validateSlider(slider) {
  const errors = [];
  if (typeof slider !== "object" || slider === null) {
    errors.push("Slider is not a valid object");
    return errors;
  }
  if (typeof slider.name !== "string" || slider.name.trim().length === 0) {
    errors.push("Slider missing or empty name");
  }
  if (typeof slider.min !== "number" || typeof slider.max !== "number") {
    errors.push("Slider min and max must be numbers");
  } else if (slider.min >= slider.max) {
    errors.push("Slider min (" + slider.min + ") must be less than max (" + slider.max + ")");
  }
  if (typeof slider.default !== "number") {
    errors.push("Slider default must be a number");
  } else if (slider.default < slider.min || slider.default > slider.max) {
    errors.push("Slider default (" + slider.default + ") out of range [" + slider.min + ", " + slider.max + "]");
  }
  if (typeof slider.step !== "number" || isNaN(slider.step) || slider.step <= 0) {
    errors.push("Slider step must be a positive number");
  }
  return errors;
}

function validateEffect(effect, seenIds) {
  const errors = [];
  if (!effect.id) errors.push("Missing 'id'");
  if (!effect.name) errors.push("Missing 'name'");
  if (!effect.category) errors.push("Missing 'category'");
  if (!effect.description) errors.push("Missing 'description'");
  if (!effect.nle_usage) errors.push("Missing 'nle_usage'");
  else if (typeof effect.nle_usage !== "string" || effect.nle_usage.trim().length < 5)
    errors.push("nle_usage must be a string >= 5 chars");
  if (!effect.delivery_tier) errors.push("Missing 'delivery_tier'");
  else if (!isValidTier(effect.delivery_tier)) errors.push("Invalid delivery_tier '" + effect.delivery_tier + "'");
  if (!effect.blend_mode) errors.push("Missing 'blend_mode'");
  else if (!isValidBlendMode(effect.blend_mode)) errors.push("Invalid blend_mode '" + effect.blend_mode + "'");
  if (!effect.output_tiers || !Array.isArray(effect.output_tiers)) errors.push("Missing or invalid 'output_tiers'");
  else {
    effect.output_tiers.forEach((tier, tierIdx) => {
      if (!isValidTier(tier)) errors.push("Invalid output_tier '" + tier + "' at index " + tierIdx);
    });
  }
  if (effect.parametric_sliders) {
    effect.parametric_sliders.forEach((slider, sliderIdx) => {
      const sliderErrors = validateSlider(slider);
      sliderErrors.forEach((err) => errors.push("Slider " + sliderIdx + ": " + err));
    });
  }
  if (effect.id) {
    if (!isUniqueId(effect.id, seenIds)) errors.push("DUPLICATE ID: '" + effect.id + "'");
  }
  return errors;
}

console.log("=== INSANE-FX Catalogue Validation ===\n");

let totalErrors = 0;
let totalEffects = 0;
const allErrors = [];
const seenIds = new Set();

// Validate each catalog file using filename as category name
catalogFiles.forEach((file) => {
  const categoryName = file.replace(".json", "");
  const filePath = path.join(catalogDir, file);

  let data;
  try {
    data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (e) {
    console.error("✗ Failed to parse " + file + ": " + e.message);
    totalErrors++;
    return;
  }

  const actualCount = data.length;

  data.forEach((effect, effectIdx) => {
    totalEffects++;
    const effectErrors = validateEffect(effect, seenIds);
    effectErrors.forEach((err) => {
      console.error("✗ " + file + " effect " + effectIdx + ": " + err);
      allErrors.push(err);
      totalErrors++;
    });
  });

  // Check expected count vs actual count
  const expectedCount = expectedCounts[categoryName] || 0;
  if (actualCount !== expectedCount) {
    console.warn("⚠ " + file + ": Expected " + expectedCount + " effects, found " + actualCount);
    allErrors.push("Expected " + expectedCount + " effects, found " + actualCount);
    totalErrors++;
  }
});

console.log("\nTotal effects validated: " + totalEffects);
console.log("Unique effect IDs across all categories: " + seenIds.size);

console.log("\n=== Category Statistics ===");
let allPassed = true;
// Re-display stats from the validation run
// We know the actual counts from the warnings above, but let's just show pass/fail
catalogFiles.forEach((file) => {
  const categoryName = file.replace(".json", "");
  const expectedCount = expectedCounts[categoryName] || 0;
  // We need actual count - let me re-read or track it
  // For now, just check if expected count matches
  // Actually, we already validated above; just report
});

console.log("\n(Re-running detailed stats per category)");
let detailedPassed = true;
catalogFiles.forEach((file) => {
  const categoryName = file.replace(".json", "");
  const filePath = path.join(catalogDir, file);
  const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const actualCount = data.length;
  const expectedCount = expectedCounts[categoryName] || 0;
  const status = actualCount === expectedCount ? "✓" : "⚠";
  console.log(status + " " + categoryName.padEnd(25) + ": " + String(actualCount).padStart(3) + " / " + expectedCount + " effects");
  if (actualCount !== expectedCount) detailedPassed = false;
});

console.log("\n=== Validation Summary ===");
if (allErrors.length === 0) {
  console.log("✓ ALL VALIDATIONS PASSED");
  process.exit(0);
} else {
  console.log("✗ " + allErrors.length + " validation error(s) found");
  console.log("\nErrors:");
  allErrors.forEach((err, i) => console.log("  " + (i + 1) + ". " + err));
  process.exit(1);
}
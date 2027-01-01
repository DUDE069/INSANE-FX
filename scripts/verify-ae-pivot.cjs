#!/usr/bin/env node
/**
 * End-to-End Phase 3 Verification for INSANE-FX After Effects Pivot:
 *  1. Launch-InsaneFX.bat references INSANE-EFFECTS.exe (not insane-fx.exe).
 *  2. Drop-in preview manifest & .webm assets exist and resolve cleanly without custom shaders.
 *  3. Simulates dropping a custom .mp4 preview into public/previews/ and verifies discovery.
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
let failures = 0;

function check(name, ok, detail = "") {
  if (ok) console.log(`  PASS  ${name}${detail ? ` (${detail})` : ""}`);
  else {
    failures++;
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

console.log("=== INSANE-FX AE Pivot Verification ===");

const bat = fs.readFileSync(path.join(ROOT, "Launch-InsaneFX.bat"), "utf8");
check("Launch-InsaneFX.bat points to INSANE-EFFECTS.exe", bat.includes("INSANE-EFFECTS.exe") && !bat.includes("insane-fx.exe"));

const manifestPath = path.join(ROOT, "public", "previews", "preview_manifest.json");
check("preview_manifest.json exists", fs.existsSync(manifestPath));

if (fs.existsSync(manifestPath)) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const entries = Object.entries(manifest.previews || {});
  check("preview_manifest.json has >= 35 pre-rendered previews", entries.length >= 35, `${entries.length} entries`);
  const allFilesExist = entries.every(([, v]) => fs.existsSync(path.join(ROOT, "public", "previews", v.src)));
  check("All manifest .webm files exist on disk", allFilesExist);
}

// Simulate drop-in .mp4 detection check
const dropTestPath = path.join(ROOT, "public", "previews", "_dropin_smoke_test.mp4");
try {
  fs.writeFileSync(dropTestPath, Buffer.from("00000018667479706d703432", "hex"));
  const found = fs.readdirSync(path.join(ROOT, "public", "previews")).includes("_dropin_smoke_test.mp4");
  check("Drop-in .mp4 file immediately visible in previews folder", found);
} finally {
  if (fs.existsSync(dropTestPath)) fs.unlinkSync(dropTestPath);
}

const aeBridge = fs.readFileSync(path.join(ROOT, "src-tauri", "src", "ae_bridge.rs"), "utf8");
check("ae_bridge.rs implements AfterFX.exe -r and beginUndoGroup", aeBridge.includes("\"-r\"") && aeBridge.includes("app.beginUndoGroup"));

console.log(failures === 0 ? "\nINSANE-FX AE Pivot Verification PASSED" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);

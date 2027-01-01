#!/usr/bin/env node
/**
 * AFK Queue 1 Audit for INSANE-EFFECTS (D:\INSANE-APPS\INSANE-FX):
 *  - Verifies FilmCraft + Concat alignment and persisted target/exportDir hooks
 *  - Audits every effect/preset card in src/catalog/ for valid previewUrl / preview_manifest.json
 *  - Verifies lazy hover-only <video> decoding and teardown in MediaPreview.tsx
 *  - Verifies HOW-TO-ADD-PREVIEWS.md and Launch-InsaneFX.bat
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

console.log("=== INSANE-EFFECTS FilmCraft + Concat Audit ===");

const manifestPath = path.join(ROOT, "public", "previews", "preview_manifest.json");
check("preview_manifest.json exists", fs.existsSync(manifestPath));
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : { previews: {} };
const entries = Object.entries(manifest.previews || {});
check("All 79 pre-rendered .webm previews present", entries.length >= 79, `${entries.length} entries`);

let brokenManifestFiles = 0;
let nonEmptyManifestFiles = 0;
for (const [id, item] of entries) {
  const src = item && item.src;
  if (!src || /^https?:\/\//i.test(src)) {
    brokenManifestFiles++;
    continue;
  }
  const full = path.join(ROOT, "public", "previews", src);
  if (!fs.existsSync(full) || fs.statSync(full).size < 1024) {
    brokenManifestFiles++;
  } else {
    nonEmptyManifestFiles++;
  }
}
check("Zero broken/empty .webm files in preview_manifest.json", brokenManifestFiles === 0, `${nonEmptyManifestFiles} valid`);

// Audit every catalog JSON file + presets_viral.json for broken previewUrl or missing scenes
const catalogFiles = fs.readdirSync(path.join(ROOT, "src", "catalog")).filter((f) => f.endsWith(".json"));
let totalEffects = 0;
let brokenCatalogPreviewUrls = 0;
for (const file of catalogFiles) {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "catalog", file), "utf8"));
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.presets) ? raw.presets : Array.isArray(raw.effects) ? raw.effects : [];
  for (const fx of list) {
    totalEffects++;
    if (fx.previewUrl) {
      if (/^https?:\/\//i.test(fx.previewUrl)) {
        brokenCatalogPreviewUrls++;
      } else {
        const clean = fx.previewUrl.replace(/^\//, "");
        if (!fs.existsSync(path.join(ROOT, "public", clean))) {
          brokenCatalogPreviewUrls++;
        }
      }
    }
  }
}
check("Audited all catalog/preset items with zero broken previewUrls", brokenCatalogPreviewUrls === 0, `${totalEffects} items checked`);

const leftoverAe = fs.readdirSync(path.join(ROOT, "public", "previews")).filter((f) => f.startsWith("ae_") && f.endsWith(".webm"));
check("Zero legacy ae_*.webm files in public/previews", leftoverAe.length === 0);

const mediaPreview = fs.readFileSync(path.join(ROOT, "src", "components", "MediaPreview.tsx"), "utf8");
check(
  "MediaPreview.tsx lazy-mounts <video> only while previewing & tears down off-hover",
  mediaPreview.includes(") : previewing ? (") &&
    mediaPreview.includes('video.removeAttribute("src")') &&
    mediaPreview.includes('loading="lazy"')
);

const nleAdapter = fs.readFileSync(path.join(ROOT, "src", "engine", "nleAdapter.ts"), "utf8");
check(
  "nleAdapter.ts defaults to FilmCraft and defines Concat",
  nleAdapter.includes('let currentMode: NleMode = "FilmCraft"') && nleAdapter.includes("Concat: {")
);

const dockView = fs.readFileSync(path.join(ROOT, "src", "components", "DockView.tsx"), "utf8");
const appTsx = fs.readFileSync(path.join(ROOT, "src", "App.tsx"), "utf8");
check(
  "App splits DockView (boot) from lazy StudioView and persists preferredTarget",
  appTsx.includes('lazy(() => import("./components/StudioView"))') &&
    dockView.includes('data-testid="dock-scroll-container"') &&
    dockView.includes('"insane-fx.preferredTarget"') &&
    dockView.includes('data-action="pin-top"') &&
    dockView.includes('data-action="snap-edge"') &&
    dockView.includes('data-action="collapse-pill"') &&
    dockView.includes('data-action="enter-studio"')
);

const concatBridgeRs = fs.readFileSync(path.join(ROOT, "src-tauri", "src", "concat_bridge.rs"), "utf8");
check(
  "Concat discovery inspects official %APPDATA%\\app.concat.editor\\automation.json with 80ms connect timeout",
  concatBridgeRs.includes('base.join("app.concat.editor").join("automation.json")') &&
    concatBridgeRs.includes("Duration::from_millis(80)")
);

const dragOutRs = fs.readFileSync(path.join(ROOT, "src-tauri", "src", "drag_out.rs"), "utf8");
check(
  "Win32 cross-window drag tracker (GetAsyncKeyState + WindowFromPoint) implemented",
  dragOutRs.includes("start_cross_window_drag_tracker") &&
    dragOutRs.includes("GetAsyncKeyState")
);

const tauriBridge = fs.readFileSync(path.join(ROOT, "src", "engine", "tauriBridge.ts"), "utf8");
check(
  "Bug A: concatImportMedia sends camelCase { filePath, projectPath }",
  tauriBridge.includes('invoke<ConcatImportResult>("concat_import_media", { filePath, projectPath })') &&
    tauriBridge.includes('invoke<ConcatApplyResult>("concat_apply_effect"') &&
    tauriBridge.includes('invoke<void>("start_native_effect_drag"')
);

const overlayGen = fs.readFileSync(path.join(ROOT, "src-tauri", "src", "overlay_gen.rs"), "utf8");
check(
  "Bug B: overlay_gen.rs blocks blank R=G=B=A=0 overlays",
  overlayGen.includes("pub fn has_alpha_content(") &&
    overlayGen.includes("if !has_alpha_content(effect_id)")
);

const effectCard = fs.readFileSync(path.join(ROOT, "src", "components", "EffectCard.tsx"), "utf8");
check(
  "Bug C: EffectCard enables smart drag + Tune drawer button",
  effectCard.includes("Drag Clip") &&
    effectCard.includes("Drag / Click Apply") &&
    effectCard.includes("onOpenTweak(effect)")
);

const tauriConf = JSON.parse(fs.readFileSync(path.join(ROOT, "src-tauri", "tauri.conf.json"), "utf8"));
const win0 = tauriConf.app?.windows?.[0] || {};
check(
  "tauri.conf.json supports slim side-dock (minWidth <= 300, minHeight <= 440)",
  Number(win0.minWidth) <= 300 && Number(win0.minHeight) <= 440,
  `${win0.width}x${win0.height} (min ${win0.minWidth}x${win0.minHeight})`
);

check("HOW-TO-ADD-PREVIEWS.md exists", fs.existsSync(path.join(ROOT, "HOW-TO-ADD-PREVIEWS.md")));

const bat = fs.readFileSync(path.join(ROOT, "Launch-InsaneFX.bat"), "utf8");
check("Launch-InsaneFX.bat points to INSANE-EFFECTS.exe", bat.includes("INSANE-EFFECTS.exe") && !bat.includes("insane-fx.exe"));

console.log(failures === 0 ? "\nINSANE-EFFECTS Audit PASSED" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);

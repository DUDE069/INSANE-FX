# Plan 006 — Pro Engine, Drag, Materializer, Size

## Parallel structure (disjoint scopes)

- **Coordinator:** AGENTS.md Step 0 (done first), this spec+contract,
  windows-sys dep pre-added to Cargo.toml, final CDP/materializer/clipboard
  verification, report.
- **S1 `src/**`** (UI + preview engine + bridge client): previewEngine.ts,
  EffectPreview rewrite (canvas + IntersectionObserver + LRU), EffectCard
  pointer-drag + footer anatomy, EffectGrid, SearchFilterBar palette,
  App shell (44px toolbar, 240px rail, scene state, pin, badge, filters),
  TweakDrawer (live canvas preview, format select, apply-to-clip UI wired to
  bridge), tauriBridge (mode/format params, applyToClip), ErrorBoundary palette.
- **S2 `src-tauri/src/**`** (Rust): materialize routing (mode/format),
  duration-aware overlay_gen, apply_filter_to_clip + filtergraph map,
  CF_HDROP copy, LRU prune, tests. Cargo.toml windows-sys already added by
  coordinator — S2 must not edit Cargo.toml (report if a feature is missing).
- **S3 (after S1+S2 land):** vite.config (sourcemap false), npm+cargo build,
  DESKTOP-READY copy, target/cache purge, sizes. Coordinator runs final CDP.

## Bridge contract (frozen, see spec.md)

materialize_effect {effectId, tier, sliders, mode, format?};
apply_to_clip {clipPath, effectId, sliders} → path string;
copy_file_path {path} → CF_HDROP (fallback text).

## Parameter parity rule

Preview sigma/intensity mappings and FFmpeg export mappings share constants:
document the table in both `previewEngine.ts` and Rust `overlay_gen.rs`
comments; coordinator spot-checks blur (gblur sigma) + glow + grain values
in generated files vs preview behavior.

## Verification (coordinator, fresh post-build)

CDP Checks 1–5 adapted: clean load; geometry; ≥10 card histograms distinct;
drawer slider move ⇒ preview canvas pixels change (sample canvas pixels
before/after via CDP evaluate getImageData checksum); materializer invokes
from page context (Universal mp4 ffprobe yuv420p; Premiere prfpset/cube
exist + slider value present); clipboard CF_HDROP readback (STA PowerShell
GetFileDropList contains the materialized path); drag payload = existing
file path (same invoke result); close orphans 0; sizes + folder <300MB.

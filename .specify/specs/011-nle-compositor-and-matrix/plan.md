# Plan 011 — INSANE-FX True NLE Compositor, Straight Alpha & Editor Matrix

## Scope (Strict)
Only files inside `D:\INSANE-APPS\INSANE-FX\` (plus `D:\INSANE-APPS\DESKTOP-READY\INSANE-FX.exe` & `INSANE-FX.lnk`).

## Architecture Changes
1. **Catalog Blend-Mode Metadata (`src/catalog/*.json`, `src/catalog/index.ts`, `scripts/check-catalog.cjs`)**:
   - Add `blend_mode: BlendMode` (`normal | add | screen | multiply | overlay | hard_light | color_dodge`) to all 194 effects in `01_*.json`..`12_*.json`, type definitions in `index.ts`, and validator in `check-catalog.cjs`.
2. **GPU Kernel & Straight-Alpha Pipeline (`src/engine/kernels/render.ts`, `src/engine/kernels/shaders.ts`, `src/engine/renderFrame.ts`, `src/engine/gpuExport.ts`, `src-tauri/src/gpu_export.rs`)**:
   - `render.ts`: allow `backgroundMode: "transparent" | "black" | "opaque"` (`renderer.background.alpha = 0` for transparent, `0x000000` for black). Update `shaders.ts` and `transitionFragment` so alpha is computed from source alpha + additive effect contribution (glow, halation, grain, vignette, shadows, generators) rather than forcing `alpha = 1.0`.
   - `renderFrame.ts`: respect `backgroundMode` and support previewing straight alpha over checkerboard or pure `#000000` black.
   - `gpuExport.ts`: rewrite `renderAlphaFrame` so it renders the layer + effect stack directly on a transparent WebGL/2D surface (NOT clipping away outer glows/halos with `destination-in`!) and supports `"transparent"` (alpha) or `"black"` (screen/add H.264 MP4).
   - `gpu_export.rs`: run an explicit straight-alpha un-premultiply pass on raw RGBA frames (`if a > 0 { rgb = min(255, round(rgb * 255 / a)) } else { rgb = 0 }`) when `straight_alpha` / alpha format (`webm`, `mov`, `png`) is selected; add `-metadata:s:v:0 alpha_mode="1"` for VP9 WebM.
3. **HALD 33³ `.cube` LUT Baking (`src/engine/haldLut.ts`, `src/engine/tauriBridge.ts`, `src-tauri/src/lut_gen.rs`, `src-tauri/src/main.rs`)**:
   - Generate a 33x33x33 identity HALD RGB canvas (`33*33` x `33` or `1089x33` / `512x512` tiled grid), run it through `renderKernel(spec, haldCanvas, ...)` on the exact PixiJS WebGL shader pipeline, extract the 35,937 RGB triplets in R-fastest -> G -> B-slowest order, and pass them to Rust `export_baked_lut` (with `lut_gen.rs` fallback for headless Rust callers). Clamp and validate `[0.0, 1.0]`.
4. **Live Preview Toggle (`src/App.tsx`, `src/components/PreviewMonitor.tsx`, `src/engine/nleAdapter.ts`)**:
   - Add target NLE mode selector (`Universal | FilmForth | Kdenlive | Premiere | CapCut`) and preview background toggle (`Checkerboard Alpha` | `Black Screen` | `Reference Clip` | `Split Wipe`) in the toolbar/monitor.
5. **Per-Editor Capability Matrix & Native NLE Exporters (`src-tauri/src/nle_matrix.rs`, `src-tauri/src/mlt_gen.rs`, `src-tauri/src/prfpset_gen.rs`, `src-tauri/src/overlay_gen.rs`, `src-tauri/src/drag_out.rs`, `src-tauri/src/main.rs`)**:
   - Create `nle_matrix.rs`: maps `(target_nle, effect_id, delivery_tier, blend_mode, fps)` to primary & fallback formats and deterministic filename `<Effect>_<FPS>fps_<BLEND>.<ext>`.
   - Upgrade `prfpset_gen.rs` to valid Premiere Pro `<PremiereData Version="3">` XML with `ObjectID`/`ObjectRef`, effect component, and normalized keyframe/param ranges.
   - Create `mlt_gen.rs`: generates valid Kdenlive `.mlt` XML (`<mlt>`, `<producer>`, `<filter mlt_service="frei0r.*"|"avfilter.*">`, `<transition mlt_service="qtblend">`).
   - Upgrade `drag_out.rs`: delegate `materialize_drag_artifact` to real media/preset/LUT/MLT generation via `nle_matrix` + `overlay_gen` + `lut_gen` + `prfpset_gen` + `mlt_gen` (removing the text placeholder!), and add `verify_file_ready_and_unlocked` (flush + reopen write-share check) before `tauri-plugin-drag` or `CF_HDROP`.
6. **Build & Verification**:
   - Run `npm run check:catalog`, `npm run typecheck`, `npm run build`, `cargo test`, build terminal-free `INSANE-FX.exe` -> `DESKTOP-READY\INSANE-FX.exe`, and run a comprehensive automated verification script checking 3 representative effects (color LUT, alpha/glow overlay, `gl-transition`) with pixel/alpha/fringe/`ffprobe`/`.cube` assertions.

# Spec 011 — INSANE-FX True NLE Compositor, Straight Alpha & Editor Matrix

## Root Causes Diagnosed (from source audit)
1. **Opaque WebGL canvas & missing un-premultiplication (`src/engine/kernels/render.ts`, `src/engine/kernels/shaders.ts`, `src/engine/gpuExport.ts`, `src-tauri/src/gpu_export.rs`)**:
   - `WebGLRenderer` initializes with `backgroundAlpha: 1, backgroundColor: 0x0e1014`, making every kernel output opaque dark slate instead of transparent RGBA!
   - Custom GLSL shaders in `shaders.ts` and `gl-transitions` in `render.ts` unconditionally write `alpha = 1.0` instead of preserving/computing effect alpha (e.g., glow, grain, vignette, halation, transition mix).
   - `renderAlphaFrame` in `gpuExport.ts` clips kernel output with `destination-in` using the un-effected base layer mask, erasing outer glows/halos/shadows!
   - PixiJS WebGL canvases are premultiplied-alpha; piping canvas pixels directly to `gpu_export.rs` without straight-alpha un-premultiplication (`rgb /= max(a, 1e-5)`) creates black fringes and wrong translucency in NLEs.
2. **Missing blend-mode metadata & dual-background preview (`src/catalog/*.json`, `src/App.tsx`, `src/components/PreviewMonitor.tsx`)**:
   - Catalog effects lack standardized `blend_mode` (`normal`, `add`, `screen`, `multiply`, `overlay`, `hard_light`, `color_dodge`).
   - No live preview toggle in the monitor for checkerboard alpha vs pure `#000000` black screen-blend vs split-screen/reference clip.
3. **Approximate LUT & incomplete per-editor NLE materialization (`src-tauri/src/lut_gen.rs`, `prfpset_gen.rs`, `overlay_gen.rs`, `drag_out.rs`, `main.rs`)**:
   - `drag_out.rs:materialize_drag_artifact` writes a plain-text stub instead of real media/preset artifacts, and does not verify file flush/non-locked status before drag-out or `CF_HDROP`.
   - `lut_gen.rs` approximates 10 sliders in Rust instead of supporting an exact 33x33x33 `.cube` LUT baked from a 3D identity HALD sampled through the actual PixiJS WebGL shader pipeline!
   - `prfpset_gen.rs` emits custom `<prfpset>` tags rather than Premiere Pro `<PremiereData Version="3">` (`ObjectID`/`ObjectRef`) XML.
   - No Kdenlive `.mlt` XML generator (`qtblend`/`frei0r`/`avfilter`) and no unified per-editor capability matrix (`FilmForth`, `Kdenlive`, `Premiere`, `CapCut`/`Filmora`/`DaVinci`, `Universal`) with deterministic `<Effect>_<FPS>fps_<BLEND>.<ext>` filenames.

## Acceptance Criteria
1. PixiJS renderer supports `transparent` (`backgroundAlpha: 0`) and `black` (`0x000000`) background modes; shaders & `gl-transitions` preserve/output meaningful alpha in transparent mode and clean black-bg emission in black mode.
2. `gpu_export.rs` (and TS export path) performs explicit straight-alpha un-premultiplication (`rgb /= max(a, 1e-5)`) before FFmpeg encoding for alpha outputs (`mov` ProRes 4444 `yuva444p10le`, `webm` VP9 `yuva420p` with `alpha_mode=1`, `png`).
3. Every effect in `src/catalog/*.json` carries validated `blend_mode` (`normal|add|screen|multiply|overlay|hard_light|color_dodge`), and `npm run check:catalog` passes 194/194.
4. `App.tsx` / `PreviewMonitor.tsx` expose a live background/preview toggle (`Checkerboard Alpha` | `Black Screen` | `Reference Clip` | `Split Wipe`).
5. Per-editor capability matrix implemented across `drag_out.rs`, `overlay_gen.rs`, `lut_gen.rs`, `prfpset_gen.rs`, new `mlt_gen.rs`, and `main.rs` — including HALD-baked 33³ `.cube` LUTs through the PixiJS WebGL pipeline, Premiere `<PremiereData>` XML (`ObjectID`/`ObjectRef`), Kdenlive `.mlt` XML, deterministic `<Effect>_<FPS>fps_<BLEND>.<ext>` naming, and file-flush/lock verification prior to drag/`CF_HDROP`.
6. Automated verification renders 3 representative catalog effects (1 color LUT, 1 alpha/glow overlay, 1 `gl-transition`), proving non-zero alpha distribution, zero black-fringe premultiplication artifacts, valid `0.0..1.0` `.cube` LUT bounds, and valid `ffprobe` container metadata.

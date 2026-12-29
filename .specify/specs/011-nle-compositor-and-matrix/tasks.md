# Tasks 011 — INSANE-FX True NLE Compositor, Straight Alpha & Editor Matrix

- [x] T001: Add `blend_mode` metadata to all 194 catalog entries (`src/catalog/*.json`), update `src/catalog/index.ts`, and validate in `scripts/check-catalog.cjs`.
- [x] T002: Fix WebGL renderer alpha/background modes in `src/engine/kernels/render.ts`, `src/engine/kernels/shaders.ts`, `src/engine/renderFrame.ts`, and `src/engine/gpuExport.ts` (preserving outer glows/alpha without clipping or dark-slate fill).
- [x] T003: Implement straight-alpha un-premultiplication and VP9 `alpha_mode=1` in `src-tauri/src/gpu_export.rs`.
- [x] T004: Implement 33x33x33 HALD identity image baking through PixiJS WebGL in `src/engine/haldLut.ts` + Rust `export_baked_lut` in `lut_gen.rs` & `main.rs`.
- [x] T005: Implement per-editor capability matrix (`nle_matrix.rs`), Kdenlive MLT XML (`mlt_gen.rs`), Premiere `<PremiereData Version="3">` (`prfpset_gen.rs`), deterministic `<Effect>_<FPS>fps_<BLEND>.<ext>` naming, and locked-file verification in `drag_out.rs` / `main.rs`.
- [x] T006: Add NLE mode selector (`FilmForth`, `Kdenlive`, `Premiere`, `CapCut`, `Universal`) and live preview toggle (`Checkerboard`, `Black Screen`, `Reference`, `Split`) in `src/App.tsx`, `PreviewMonitor.tsx`, `ExportModal.tsx`, `nleAdapter.ts`, `tauriBridge.ts`.
- [x] T007: Run `npm run check:catalog`, `npm run typecheck`, `npm run build`, `cargo test`, build release `.exe` to `DESKTOP-READY\INSANE-FX.exe`, and run 3-effect verification suite (alpha distribution, zero black fringe, `.cube` 0..1 bounds, `ffprobe`).

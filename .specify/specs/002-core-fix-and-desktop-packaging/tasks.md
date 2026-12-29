# Tasks 002 — INSANE-FX Core Fix & Desktop Packaging

- [x] T1 Ground generators (prfpset/lut/overlay/filmcraft_bridge/drag_out incl. OLE notes) + App/TweakDrawer/EffectCard/catalog wiring points
- [x] T2 main.rs: `windows_subsystem` attr + invoke_handler (export_prfpset, export_lut, materialize_effect, drag_icon_path, copy_file_path, reveal_in_explorer) + drag plugin init + app_cache_dir setup
- [x] T3 capabilities/default.json (`core:default` + `drag:default`, window main)
- [x] T4 Commands write REAL files to app_cache_dir/exports; drag_out $HOME/cwd bug removed (explicit cache base); overlay_gen: hidden ffmpeg spawns, intensity propagation, ffmpeg-9.1 `geq` filter fix (`lum_expr/cb_expr/cr_expr/alpha_expr`)
- [x] T5 Drag decision: Path 1 — `@crabnebula/tauri-plugin-drag` obtainable (npm 2.1.0 / cargo 2.1.1 probes exit 0). Resolution pins diagnosed through two exit-101 conflicts → `tauri = "2.11.6"` + `tauri-utils = "~2.9.3"`. Grid dragstart → materialize → plugin `startDrag` with real file path + embedded PNG icon. Copy/Reveal commands work regardless
- [x] T6 Frontend: preset-save invokes generation with live sliders (path surfaced in status line; console.log-only save removed); Copy File / Reveal buttons in grid + drawer (minimal additions); HTML5 text drag removed
- [x] T7 Validators: npm build exit 0; check:catalog 194/194 exit 0; check:smoke 21/21 exit 0; cargo test 22 passed; cargo build --release exit 0. Samples: prfpset 787 B XML w/ propagated `<intensity>`, cube 970,370 B `LUT_3D_SIZE 33`, MOV 984,862 B prores/yuva444p12le, MP4 4,399 B h264/yuv420p (ffprobe re-verified by coordinator)
- [x] T8 Release exe `release/INSANE-FX.exe` (8,935,424 B, SHA256 58659300…A270); isolated-dir launch proven twice (sub-agent + coordinator): window handle nonzero, only webview2 child (zero console), clean close, 0 orphans
- [x] T9 DESKTOP-READY (coordinator): `INSANE-FX.exe` copy (hash match) + `INSANE-FX.lnk` → release exe, icon set
- [x] T10 This tasks file + checklist (coordinator, from specialist report + independent spot-checks)

## Flagged UNCERTAIN (not claimed PASS)

- Interactive drop of a dragged effect onto a real editor (Premiere/FilmForth/Explorer) — plugin wired with real file path; headless session cannot perform the drop. User manual check: drag any effect card onto an editor timeline.
- GUI click-through of preset-save/copy/reveal inside the launched exe — command core proven by cargo tests + samples; JS API 2.13 vs Rust tauri 2.11.6 pin noted. One manual minute in the GUI confirms.
- Catalog UI screenshot — window/title proven; catalog data validates 194/194 via check:catalog.

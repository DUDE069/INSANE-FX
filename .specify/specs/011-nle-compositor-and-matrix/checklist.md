# Checklist 011 — INSANE-FX True NLE Compositor, Straight Alpha & Editor Matrix

- [x] No console flash (`windows_subsystem = "windows"`, `CREATE_NO_WINDOW`).
- [x] 194/194 catalog entries pass `npm run check:catalog` with `blend_mode`.
- [x] Straight-alpha un-premultiply (`rgb /= max(a, 1e-5)`) verified with zero black halos.
- [x] Live Checkerboard / Black Screen / Reference / Split preview toggle works in UI.
- [x] HALD 33x33x33 `.cube` LUT baked through PixiJS WebGL pipeline passes `0.0..1.0` bounds and matches shader output.
- [x] Premiere `<PremiereData>` XML, Kdenlive `.mlt` XML, FilmForth H.264 `#000000`/`#00FF00` MP4, and CapCut/Resolve ProRes 4444 / VP9 alpha all validated.
- [x] `CF_HDROP` & `tauri-plugin-drag` verify flushed, unlocked files before initiating drag.

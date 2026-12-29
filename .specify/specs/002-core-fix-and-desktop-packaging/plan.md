# Plan 002 — INSANE-FX

## Approach (ordered)

1. **Ground** the generator modules fully: `prfpset_gen.rs`, `lut_gen.rs`,
   `overlay_gen.rs`, `filmcraft_bridge.rs`, rest of `drag_out.rs`
   (OLE section from line ~196), plus frontend `App.tsx`,
   `TweakDrawer.tsx`, `EffectCard.tsx`, `catalog/index.ts` tier data.
2. **Capability + handler wiring:** `capabilities/default.json`
   (`core:default` for window `main`); `main.rs` gains
   `windows_subsystem` attr, `invoke_handler` with new commands, and a
   setup that resolves `app_cache_dir()` for artifact output.
3. **Commands (wrap, don't rewrite generators):**
   `export_prfpset(effect_id, sliders)`, `export_lut(effect_id, sliders)`,
   `materialize_effect(effect_id, tier, sliders)` writing real files into
   app-cache `exports/` (prfpset XML / `.cube` / overlay render via
   existing `overlay_gen` + ffmpeg PATH spawn), returning absolute paths.
   Fix `drag_out` cache dir to the passed app-cache base.
4. **Drag mechanism decision (evidence-based):** check network/cache for
   `@crabnebula/tauri-plugin-drag` (npm + cargo). If obtainable: add
   plugin (JS `startDrag` on drag start after materialize; HTML5 drag
   suppressed for card drags). Else: minimal OLE `DoDragDrop` via
   `windows-sys` (cached crates) behind the same command surface. Else
   (both blocked): fallback-only with explicit report flag — last resort.
5. **Frontend wiring:** `handlePresetSave` → invoke export command with
   live slider values → path shown; card/drawer get Copy File (clipboard
   via command) + Reveal (`explorer /select` via command). Keep UI
   additions minimal per project UX discipline.
6. **Build + validity checks:** `npm run build`, `check:catalog`,
   `check:smoke`, `cargo build --release`; generator validation via
   existing Rust unit tests + a small scripts check that generated
   sample files are non-empty/well-formed (XML parse, cube header).
7. **Packaging:** copy exe to `INSANE-FX/release/INSANE-FX.exe`; isolated-
   dir launch proof (temp dir copy, no siblings); `DESKTOP-READY`
   delivery (exe copy if proven single-file, plus `.lnk` either way).
8. **Verification:** direct exe launch (zero console via window-handle
   check), catalog load in release, generation file checks, close →
   no orphans. Drag payload: materialized file path + plugin/OLE call
   exercised via command test; interactive drop into an editor marked
   as manual-verify if headless limits apply (flagged, not faked).

## Risks / mitigations

- New-crate network access may fail → cached-crate OLE or fallback path
  (decision recorded with cargo/npm evidence).
- `overlay_gen` render expectations (ffmpeg presence) — PATH/WinGet
  ffmpeg exists on this machine; spawn hidden (`CREATE_NO_WINDOW`).
- Always-on-top drawer during smokes: launched/closed programmatically.
- Rollback: wiring is additive; generators unchanged in behavior.

## Validators

check:catalog, check:smoke, cargo test/build, generated-file validation,
isolated-dir launch + console-window scan, orphan scan after close.

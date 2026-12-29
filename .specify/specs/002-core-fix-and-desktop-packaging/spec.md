# Spec 002 — Core Fix & Desktop Packaging: INSANE-FX

## Context

INSANE-FX compiles and its catalog/smoke asset checks pass, but the
shipped app's core workflows are hollow: the Rust generation layer is
never called, preset save does nothing, and drag-out produces text, not
files. The release exe is also not proven console-free or portable.

## Root causes (audit evidence)

- RC1 **Rust layer unwired.** `src-tauri/src/main.rs` is a bare
  `Builder::default().run(...)` — no `invoke_handler`, zero
  `#[tauri::command]` in the crate, and no `capabilities/` directory.
  The frontend contains no `invoke()` calls. `prfpset_gen`, `lut_gen`,
  `overlay_gen`, `drag_out`, `filmcraft_bridge` are dead code (compiler
  "never used" warnings in the 001 audit).
- RC2 **Preset save is a no-op.** `App.tsx handlePresetSave` only
  `console.log`s — slider tweaks never reach any file, violating the
  project's own rule that tweaks must propagate into exports.
- RC3 **Drag-out is not a file drag.** `App.tsx` HTML5 drag sets
  `text/plain` JSON + `text/html` name. External editors receive text,
  not a file path. `drag_out.rs::materialize_drag_artifact` (placeholder
  text writer, `$HOME/.cache/drag` — `HOME` is unset on Windows, so it
  falls back to cwd-relative `.cache/drag`) is never called.
- RC4 **No console-free guarantee.** `main.rs` lacks
  `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]`.
- RC5 **Release parity unproven.** `bundle.active=false`; no test that
  the exe works from an isolated directory (cwd-relative cache paths in
  RC3 would break or litter), no capability/asset-scope audit.

Verified healthy: 194-effect catalog data + validation scripts, frontend
embedded by Vite, `tauri.conf.json` window config (pinned, always-on-top,
370×760), generator modules' pure logic (prfpset XML, LUT, overlay
generators exist and compile).

## Requirements

- R1: Register real Tauri commands wrapping the existing generators
  (prfpset, LUT, overlay/materialize) with slider values propagated;
  add `capabilities/default.json`.
- R2: Preset save + export actions invoke generation and surface the
  written file path; no console-only saves.
- R3: Drag-out delivers a real file to external apps (native drag via
  `@crabnebula/tauri-plugin-drag` if obtainable, else dependency-free
  OLE via `windows-sys`, else documented fallback-only) AND every effect
  card/drawer gains working Copy File + Reveal in Explorer actions.
- R4: Materialized artifacts are valid per tier (well-formed prfpset
  XML, `.cube` with LUT header, overlay media ffprobe-valid) — not
  placeholder text — written under the Tauri app cache dir (no `$HOME`,
  no cwd dependence).
- R5: `windows_subsystem = "windows"` in release; zero console window.
- R6: Release exe proven from an isolated temp directory (catalog/UI
  load, generation writes work); shipped to `release/INSANE-FX.exe` +
  `DESKTOP-READY` (exe copy if single-file proven, else `.lnk`).
- R7: Preservation — catalog items, LUTs, XML templates, UI design
  unchanged; additions are wiring + small actions only.

## Acceptance criteria

Mirrors `.gravitas/opencode-contract.json` (002) for INSANE-FX.

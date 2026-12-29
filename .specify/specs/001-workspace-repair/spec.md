# Spec 001 — Workspace Copy Repair: INSANE-FX

## Context

INSANE-FX (Tauri v2 + React effects drawer) was copied from `D:\INSANE-FX`
to `D:\INSANE-APPS\INSANE-FX`. Baseline audit before any edit: `npm run build`
PASS, `check:catalog` PASS (194/194 effects), `check:smoke` PASS (21/21),
`cargo check` PASS. No hardcoded old-location paths were found in source,
scripts, or configs. Ports are collision-free (Vite default 5173 =
`tauri.conf.json` devUrl; CAPTIONS uses 4173/4174, ISLAND dev uses 1420).

## Defects found

1. The shipped release binary (`src-tauri\target\release\insane-fx.exe`,
   2026-12-12) predates the copy, so there was no proof the app builds from
   the new location. A fresh release build is required for a verified-build
   claim.
2. No uniform `start.bat` at the project root (only
   `Launch-InsaneFX.bat`, which is already `%~dp0`-quoted).

## Requirements

- R1: Fresh `cargo build --release` in `src-tauri` after the final edit;
  `bundle.active` is false, so plain cargo release matches the launcher's
  expected exe path.
- R2: Re-run `npm run build`, `check:catalog`, `check:smoke` as fresh
  post-edit evidence.
- R3: Launch-smoke the release exe (>= 6 s alive), then close it.
- R4: `start.bat` at project root, `%~dp0`-relative, fully quoted.
- R5: Zero changes to the 194-effect catalog, LUTs, XML templates, presets,
  or UI.

## Acceptance criteria

Mirrors `.gravitas/opencode-contract.json` for this project.

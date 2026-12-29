# Tasks 001 — INSANE-FX Workspace Copy Repair

- [x] T1 Audit copied tree (baseline: web build, catalog, smoke, cargo check all PASS pre-edit; no hardcoded old-location paths found)
- [x] T2 Write `.gravitas/opencode-contract.json` acceptance criteria + scope
- [x] T3 Fresh `npm run build` after final edit — PASS (exit 0)
- [x] T4 Fresh `npm run check:catalog` — PASS, 194/194 effects, exit 0
- [x] T5 Fresh `npm run check:smoke` — PASS, 21/21, exit 0
- [x] T6 Fresh `cargo build --release` in `src-tauri` — PASS, exit 0 (4m57s); `insane-fx.exe` refreshed 2026-12-15 22:30 (8,901,632 bytes)
- [x] T7 Launch-smoke release exe — PASS (alive after 6 s, then closed)
- [x] T8 Add root `start.bat` (`%~dp0`-relative, fully quoted, delegates to `Launch-InsaneFX.bat`)
- [x] T9 SpecKit artifacts: spec.md, plan.md, tasks.md (this file), checklist.md

## Notes

- No source files were modified. Pre-existing cargo warnings (unused
  dependencies `fs2`/`which`/`rayon`/`md5`/`crossbeam`, dead code) were
  observed and deliberately left untouched — out of repair scope.
- Dev port 5173 (Vite default) matches `tauri.conf.json` devUrl; no
  collision with CAPTIONS (4173/4174) or ISLAND (1420).

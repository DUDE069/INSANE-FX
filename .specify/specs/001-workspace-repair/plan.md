# Plan 001 — INSANE-FX

## Approach

No source edits. The repair is proof-of-build from the new location:
fresh web build + catalog/smoke checks, fresh Rust release binary, launch
smoke, and a `start.bat` wrapper delegating to the existing
`Launch-InsaneFX.bat` (already `%~dp0`-quoted).

Plain `cargo build --release` is sufficient (no tauri-cli needed):
`tauri.conf.json` sets `bundle.active: false` and `frontendDist: ../dist`,
so `tauri-build` embeds the freshly built web dist into
`target\release\insane-fx.exe` — exactly the path the launcher expects.

## Execution order

Contract -> `npm run build` -> `check:catalog` -> `check:smoke` ->
`cargo build --release` (src-tauri) -> exe launch smoke (>= 6 s) ->
`start.bat` -> evidence report.

## Risks and mitigations

- Copied `target/` cache may carry fingerprints from the old path; cargo
  detects path changes and rebuilds affected crates automatically. Worst
  case is a slower build, never a silently wrong binary.
- The always-on-top drawer window appears during the launch smoke; it is
  closed immediately after the liveness check.
- Rollback: `dist/` is regenerable via `npm run build`; catalog, LUTs, and
  presets are never written by this plan.

## Validators (fresh, after final edit)

npm build, check:catalog (194), check:smoke (21), cargo release, launch smoke.

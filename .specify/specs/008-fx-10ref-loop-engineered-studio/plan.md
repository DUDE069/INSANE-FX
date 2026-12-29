# Plan 008 — 10-Ref Studio: parallel scopes, contracts, gate loop

## Disjoint write scopes (frozen)

| Agent | Owns |
|---|---|
| Coordinator | Specs/contracts, final CDP gate harness, DESKTOP-READY refresh, target purge, FX-LOOP-STUDIO-REPORT.md |
| S1 | `src/engine/**`, `src/store/**`, `src/catalog/**` |
| S2 | `src/components/**`, `src/styles/**`, `src/App.tsx`, `src/main.tsx` |
| S3 | `src-tauri/**`, `src/engine/tauriBridge.ts` (IPC boundary; S1/S2 treat as read-only) |

## Execution order

1. Coordinator: freeze contracts (spec.md §Frozen contracts), write this SpecKit set, dispatch S1/S2/S3 in parallel.
2. Specialists implement their scope against the contracts; each runs `npm run build` (S1/S2) or `cargo test` (S3) before reporting.
3. Coordinator integrates, `npm run build` + `cargo build --release`, copies to DESKTOP-READY, runs the 7-gate CDP harness on the compiled exe.
4. Diagnose/repair loop per failing gate (max 5 attempts per gate, each with a changed strategy).
5. Purge `src-tauri\target` intermediates, measure sizes/RAM/CPU, write report, attempt `gravitas doctor/proof`.

## Gate harness design

CDP strict-attach to tauri.localhost in an isolated temp dir. Exposes app test hooks (S1/S2 provide `window.__fxTest` API):
`getState()`, `dispatch(cmd)`, `undoDepth()`, `frameHash(effectId, hover)`, `renderAt(frame)`, `hoverEffect(id)`, `unhover()`,
`clickThrough()`, `exportAll()`, `measureDragPrep()`.
Gates read these hooks and real DOM (cards, panels, drawer), plus external ffprobe/RGBA decode for Gate 5 and process/RAM/CPU counters for Gate 7.

## Risk controls

- No WebGL (Intel Iris Xe fallback): single shared Canvas2D processor + pooling (OpenCut pattern) with proxy resolution for hover/scrub (Natron pattern).
- Hover isolation is structural: hoverPreviewState is a separate module-level store slice; renderFrame receives it as an argument; CommandRegistry has no command for it.
- Frame determinism: integer frames + rational fps; interpolate/spring shared formulas documented in a parity table consumed by both TS and Rust.

# Plan 004 — FX White Screen Fix

## Diagnosis summary (Step 1 CDP capture, pre-edit)

JS/CSS load 200; React throws on first render reading `parametric_sliders`
of null (TweakDrawer mounted with `tweakEffect=null`); root empty; screenshot
100% white (464×950, 1 color). Window dims/config, CSP, IPC bridge all healthy.

## Fix order

1. `TweakDrawer.tsx`: prop type → `EffectEntry | null`; effects/deps use
   `effect?.parametric_sliders`; early return `!effect?.parametric_sliders`;
   `if (!effect) return;` at top of copy/reveal handlers. Drawer still
   returns null when no effect/sliders (identical visuals when effect set).
2. `tauriBridge.ts`: `defaultSliders(effect: EffectEntry | null)` +
   `effect?.parametric_sliders?.forEach`.
3. `EffectCard.tsx`: `effect?.parametric_sliders` guard.
4. New `src/components/ErrorBoundary.tsx` (light app-styled panel, error
   message + stack detail); wrap `<App/>` in `main.tsx`.
5. `tauri.conf.json`: window `backgroundColor: "#f0f2f5"`.
   `index.html`: inline `<style>html,body{background:#f0f2f5}</style>`.
6. `npm run build` + `cargo build --release` (custom-protocol already enabled);
   copy exe → `release\` + `DESKTOP-READY\INSANE-FX.exe` (hash recorded).
7. Strict CDP proof (isolated temp dir, port 9223 — 9222 was occupied):
   reload-captured console/exceptions zero, network zero failures,
   root innerHTML + rendered card count + body text assertions,
   screenshot non-white/variance analysis (temp PNG deleted after),
   clean close + orphan scan. Also re-run check:catalog/check:smoke and
   typecheck.

## Risks

- Handler narrowing in TS (prop union) — guards added per-handler.
- ErrorBoundary must not alter normal rendering (pass-through on success).
- Rebuild size/time: LTO profile from 003 (exe ~3 MB expected).

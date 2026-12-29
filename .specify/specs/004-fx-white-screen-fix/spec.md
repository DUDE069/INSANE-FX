# Spec 004 — FX Blank White Window Fix

## Captured evidence (Step 1, CDP on the shipped DESKTOP-READY exe, before any edit)

- Page loads from `http://tauri.localhost/`; JS bundle 200 (no network failures, CSP null).
- `document.getElementById('root').innerHTML.length === 0`, body text empty, 8 DOM nodes total.
- Uncaught (twice, deterministic, also after reload):
  `TypeError: Cannot read properties of null (reading 'parametric_sliders')`
  at render (minified frames Uf/Ll/mc/dc in index-DQiMhyNC.js).
- Screenshot: 464×950, non-white pixel ratio 0.0, 1 unique color — pure white.
- body background transparent → default white WebView shows through.

## Root cause

`App.tsx` holds `tweakEffect: EffectEntry | null` initialized to `null` and
always renders `<TweakDrawer effect={tweakEffect}>`. `TweakDrawer` dereferences
`effect.parametric_sliders` in hook dependency arrays (`[effect.parametric_sliders]`,
line 146) and effect bodies before any null guard, and its prop type falsely
claims `effect: EffectEntry`. First render throws → React unmounts to empty
root → blank white window. Assets/IPC/capabilities are healthy (JS 200,
`__TAURI_INTERNALS__` present).

## Requirements

- R1: Null-safe effect handling in TweakDrawer (prop type `EffectEntry | null`;
  optional-chaining in deps/effects/early-return; handler guards). Behavior
  with a non-null effect unchanged.
- R2: Defensive optional chaining in `tauriBridge.defaultSliders` and
  `EffectCard` slider read.
- R3: Top-level React ErrorBoundary (app-styled) around `<App/>` in main.tsx:
  future render errors show a readable diagnostic instead of a white screen.
- R4: No white flash: window `backgroundColor` in tauri.conf.json + inline
  body background in index.html, both matching the app's `#f0f2f5` theme.
- R5: Rebuild (npm build + cargo release, custom-protocol) → DESKTOP-READY copy.
- R6: Strict rendered-UI proof via CDP after reload: zero exceptions/console
  errors, zero failed/4xx-5xx requests, root innerHTML substantial, effect
  cards/search/controls present in DOM, body text non-empty, screenshot
  programmatically non-blank (non-white ratio > 0 with color variance),
  clean close with zero orphans. Temp screenshot deleted after analysis.
- R7: Preservation: catalog (194), sliders, generators, UI design unchanged
  except the boundary fallback UI (only visible on crash).

## Acceptance

Mirrors FX `.gravitas/opencode-contract.json` (004).

# Tasks 004 — FX Blank White Window Fix

- [x] T1 CDP capture on shipped exe (isolated, devtools attached, reload): exception `Cannot read properties of null (reading 'parametric_sliders')`, rootLen=0, screenshot pure white (0.0 non-white ratio, 1 color) — recorded before edits. Assets were healthy (JS 200, CSP null, IPC present)
- [x] T2 TweakDrawer null-safety: prop `EffectEntry | null`; deps `[effect?.parametric_sliders]`; both effects guarded `effect?.parametric_sliders`; early return `!effect?.parametric_sliders`; `if (!effect) return;` in copy/reveal handlers. Non-null behavior unchanged
- [x] T3 tauriBridge.defaultSliders accepts null + `effect?.parametric_sliders?.forEach`; EffectCard preview guard `effect?.parametric_sliders`
- [x] T4 `src/components/ErrorBoundary.tsx` (app-light styled panel, message + Reload) wrapping `<App/>` in main.tsx; success path transparent
- [x] T5 Backgrounds: tauri.conf window `backgroundColor: "#f0f2f5"` + index.html inline `html,body{background:#f0f2f5;margin:0}` (matches appStyle #f0f2f5; probes confirm bodyBg rgb(240,242,245))
- [x] T6 Rebuild: npm run build PASS (tsc clean, asset index-NsYGP89h.js) + cargo build --release PASS (custom-protocol from 003 retained); exe 2,998,784 B SHA256 DD5FF00606570A9650B8798C50DA531F9E18F0373925F427459EDEFB7CFD1786 copied to release\ + DESKTOP-READY (hashes identical)
- [x] T7 Strict CDP proof on fresh DESKTOP-READY exe (isolated temp dir, zero 5173 listeners): events=[] (zero exceptions/console errors/network failures after reload); rootLen=217,850; 1,408 DOM nodes; buttons=392; inputs=1 (search); rootDivs=1,004; bodyText shows header/NLE modes/categories/effect cards (Gaussian Blur… + Copy File/Reveal); resources JS+favicon 200; screenshot 464×950 non-white ratio 0.0817, 267 unique colors (was 0.0/1) — temp PNG deleted after analysis; clean close, orphans 0
- [x] T8 check:catalog (194) PASS + check:smoke (21/21) PASS + typecheck (in build) PASS; FX-WHITE-SCREEN-REPORT.md written

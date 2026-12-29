# Tasks 008 — 10-Ref Studio

- [x] T0 Coordinator: reference mechanism map, frozen contracts, SpecKit 008 set, dispatch S1/S2/S3
- [x] T1 S1 engine/store/catalog: types (contract exact + additive fields), CommandRegistry (all 10 controls + undo/redo cap 100 + 500ms coalescing + presets + clipboard), interpolate/spring/speedOf formulas, 23 In/Out/Loop presets, pure renderFrame + LRU 60 + pool 8, test hooks, 12 catalog views + param schemas
- [x] T2 S2 UI: EffectsPanel (views/categories/cards), AnimationsPanel (In/Out/Loop/Custom + context controls), PreviewMonitor (text NEUROBUDDYY.AI, before/after, split wipe, transport, quick export/drag), EffectControls (10 actions + transform), AnimationControls, Timeline + KeyframeList, GraphEditor (Value/Speed + bezier handles), PresetsPanel, resizable studio layout, shortcuts, installTestHooks
- [x] T3 S3 Rust/bridge: export_overlay/export_lut/export_clip/drag_materialize commands, asset protocol grounded in registry sources (protocol-asset feature, no capability id exists), CSP updated, preview 80/drag 100 MB caps, render gate max 2, 44/44 cargo tests
- [x] T3b Coordinator integration fixes: set_keyframe_interp persists dragged bezier; empty animationId = explicit removal (types + reducer)
- [x] T4 Build: npm PASS (408.06 kB) + cargo release PASS (5m57s); DESKTOP-READY updated 3,172,352 B SHA256 2886D3060400D60BD5F040F2E1CC61669D05CD2E6097A9803C88827AF6551239
- [x] T5 Gate 1 PASS: zero console errors/exceptions/network 4xx-5xx/ErrorBoundary across tabs, card→drawer→close, transport, graph, undo probes (totalErrors 0)
- [x] T6 Gate 2 PASS: 5 effects hover hash differs (3307596604 → 3308310857/3388736549/3373617705/3695122231/2375527248) and restores exactly; undo depth 0 before/during/after hover
- [x] T7 Gate 3 PASS: apply, toggle, slider set_param, reset, duplicate, reorder, copy/paste settings, save preset, before/after toggle, delete (state transitions captured)
- [x] T8 Gate 4 PASS: NEUROBUDDYY.AI text layer in state; zoom_in 1.5s ease_out; glow + RGB split; bezier keyframes 0.15@0 → 0.95@45; frames distinct at 0/22/45 (2571175 / 2198894297 / 3786559424); graph Value→Speed→Value verified with 2 bezier handles, 1 segment, 2 keyframe dots
- [x] T9 Gate 5 PASS: 3 overlays ffprobe vp9 yuva420p (1920×1080); RGBA audit corner α=0 in all frames, animated center (199→0→0 magenta/cyan), frame diffs 6.1M/5.2M; clip export h264 yuv420p + aac 1.0s
- [x] T10 Gate 6 PASS: drag prep 6.2 ms (<50); CF_HDROP clipboard readback returned the real file path (fresh in 008)
- [x] T11 Gate 7 PASS: exe 3,172,352 B (≤6MB); FX folder 111.5 MB (<200MB); RAM idle 149.9 MB → 150.6 MB after 30 hovers (stable); idle CPU 0%; target purged −3,105 MB (now 3 MB); 0 orphans after close
- [x] T12 FX-LOOP-STUDIO-REPORT.md; gravitas doctor ready_with_limitations / proof no-session

## Honest caveats
- Headless limits: interactive OS drag into a real NLE and human-feel evaluation are not machine-testable; CF_HDROP payload and materialized files are verified programmatically.
- export_clip renders layers[0] effects + scale/rotate/opacity transform (position/anchor/text not composited by the Rust exporter); the in-app preview covers the full composition.
- Zoompan needs probed dimensions; falls back to scale/crop pan when ffprobe fails.

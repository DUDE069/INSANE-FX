# Tasks — Spec 010 Phase A (GPU previews, memory/renderer stability)

## Phase A scope (this pass only)

- [x] A1. Reverse-engineering notes + root-cause evidence (`reverse-engineering-notes.md`).
- [x] A2. Add GPU dependencies (`pixi.js`, `pixi-filters`, `gl-transitions`) + `playwright-core`.
- [x] A3. Fetch 24 CC0/public-domain scene photographs into `public/scenes/` (23 slugs; `autumn_leaves` aliases `forest_path`).
- [x] A4. Give all 48 sliderless effects a primary control (`amount` / `progress`) in the catalog JSON.
- [x] A5. Generate exhaustive kernel registry (`scripts/gen-kernel-registry.cjs` → `src/engine/kernels/registry.generated.ts`), 194 effects / 44 kernels / unique signature per effect.
- [x] A6. Build `src/engine/kernels/` runtime: single PixiJS WebGL renderer, pixi-filters bindings, gl-transitions loader, custom GLSL families.
- [x] A7. Delete all substring dispatch: `renderFrame.applyEffectToCanvas` and `previewEngine.applyEffect` delegate to the typed registry only.
- [x] A8. Bounded caches: resting thumbnail LRU (revokes ObjectURLs on eviction), frame LRU, disk `preview-cache` (Rust 80 MiB LRU).
- [x] A9. Unique per-slug resting thumbnails baked at `heroU` with the real shader/evaluator + before/after toggle.
- [x] A10. Replace `MediaPreview` category clip reuse + unbounded base64 map; per-slug scene images; no per-card `<video>`.
- [x] A11. Virtualize Effects / Animations / Templates grids; memoize cards; hover-only 30 fps rAF with idle stop.
- [x] A12. Delete dead `hoverPreview.ts` + `EffectPreview.tsx`; move `SampleScene` to `previewEngine.ts`.
- [x] A13. Verification gate: `npm run typecheck`, `npm run build`, kernel registry check, Playwright hover/scroll/hash gate.
- [x] A14. Record evidence in this file and stop (no Phase B, no release build).

## Evidence log

Verified on 2026-12-20 against the production build (`dist/`) served by `vite preview`
on `127.0.0.1:4179`, headless Chrome with SwiftShader WebGL
(`--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist --enable-webgl`).

### Validators (all run after the final code mutation)

| Validator | Result |
| --- | --- |
| `npm run check:kernel-registry` | `registry OK: 194 effects, 194 unique kernel signatures` |
| `npm run typecheck` (`tsc -noEmit`) | PASS, 0 errors |
| `npm run build` (`tsc -noEmit && vite build`) | PASS, 980 modules transformed, built in ~9 s (only chunk-size / dynamic-import informational warnings) |
| `node scripts/verify-phase-a.cjs` (`npm run verify:phase-a`) | **PHASE A GATE: PASS (30/30 checks)** |

### Kernel runtime proof (A6)

- All 194 catalogue effects rendered through the single shared PixiJS WebGL renderer:
  **194/194 unique frame hashes, 0 nulls, 0 duplicate groups** (`filters: 194`, `programs: 119`).
- Two real GLSL bugs found and fixed by the probe:
  - `shaders.ts`: `(i % 2 == 0)` → `(mod(float(i), 2.0) < 0.5)` (all 13 `shadow_glsl` effects previously hashed identically).
  - `render.ts` `cleanTransitionSource`: strips `in ` parameter qualifiers (`#define in varying` compat prefix broke gl-transitions `in vec2` params).

### Gate details (A13, 30/30)

Static checks:
- Generated registry in sync: `registry OK: 194 effects, 194 unique kernel signatures`.
- No substring dispatch (`ku(`, `id.includes(`) in `previewEngine.ts`, `renderFrame.ts`, `kernels/render.ts`, `views.ts`, `packages.ts`, `AnimationsPanel.tsx`, `AnimationControlFields.tsx`, `studioUtils.ts`.
- No category `switch` fallback in effect dispatch.
- Dead `src/engine/hoverPreview.ts` + `src/components/EffectPreview.tsx` deleted.
- `MediaPreview.tsx` contains no `base64ByPreviewName`, `CATEGORY_PREVIEW_NAMES`, `DEFAULT_PREVIEW_NAMES`, or `<video>`.
- Exactly one `new WebGLRenderer(` in `kernels/render.ts`.
- Thumbnail cache is a bounded `LruCache` that calls `URL.revokeObjectURL` on eviction.
- 194 effects, 0 without a parametric primary slider.

Browser checks (Effects / Animations / hover / stress):
- Effects grid is virtualized (`scrollHeight 46846`, `clientHeight 586`, one `VirtualWindow`).
- All **194** Effects resting thumbnails baked and hashed: **194/194 unique**, 0 blank, **24 distinct** per-slug CC0 scenes.
- All **23** Animations presets (8 In + 7 Out + 8 Loop) hashed: **23/23 unique**; hovered card animates live (30 fps loop).
- Hover on an Effects card: exactly 1 live canvas (`data-preview-live="true"`), primary control sweeps (`progress 0.051 → 0.470`), **0 `<video>` elements**, `undoDepth === 0`, document JSON byte-identical before/after.
- Preview Monitor hover: `glow_standard` / `glitch_rgb` frames distinct, `unhover` restores the exact rest hash (`3307596604`), undo depth 0.
- Tweak drawer: 480×270 GPU preview rendered from the assigned scene; Before toggle switches to the raw scene (hashes differ, means 104 vs 107); undo depth 0.
- Stress: **72** rapid hover/scroll cycles + 5 rapid tab switches: max **1** live hover canvas (0 at idle), max **0** `<video>` elements, **0** console errors, **0** page errors, **0** crashes, JS heap **8.7 MB → 9.5 MB (Δ +0.8 MB)** after GC, final `undoDepth === 0`.

### Files (Phase A)

New:
- `src/engine/kernels/{render,shaders,scenes,cache,thumbs,registry.generated}.ts`
- `scripts/gen-kernel-registry.cjs`, `scripts/verify-phase-a.cjs`
- `src/components/VirtualWindow.tsx`
- `public/scenes/` (24 CC0 photographs + manifests)

Rewritten / surgically changed:
- `src/components/MediaPreview.tsx`, `EffectCard.tsx`, `EffectsPanel.tsx`, `AnimationsPanel.tsx`, `PresetsPanel.tsx`, `EffectGrid.tsx`, `AnimationControlFields.tsx`, `TweakDrawer.tsx`, `PreviewMonitor.tsx`
- `src/engine/previewEngine.ts`, `src/engine/renderFrame.ts`, `src/catalog/views.ts`, `src/catalog/packages.ts`, `src/App.tsx`, `index.html`, `package.json`
- 48 sliderless effects patched in `src/catalog/*.json`

Deleted: `src/engine/hoverPreview.ts`, `src/components/EffectPreview.tsx`.

### Notes / limitations

- `pixi.js` renders through a WebGL2→WebGL1-compatible context with a 320×180 stage; the GPU runtime is the ONLY preview render path for the 194 catalogue effects. Legacy procedural scenes (`portrait/city/landscape/motion/portrait-green`) remain only as `renderRawScene` / `getSceneCanvas` inputs (used by the header sample-footage selector and raw-scene helpers).
- Desktop-only paths (not exercised by the browser gate): `cachePut/cacheGet("preview", "thumb-<slug>.webp" | "scene-<slug>.webp")` persist WebP blobs into `%LOCALAPPDATA%\INSANE-FX\preview-cache\`, whose 80 MiB LRU is enforced by `src-tauri/src/cache.rs`; CSP `img-src` / `media-src` and `assetProtocol.scope` already cover that folder. These paths are compile-verified only in this pass (no release build, no desktop runtime gate).
- Hover previews use the single shared WebGL renderer; no preview `<video>` decoder exists anywhere (0 `<video>` at rest, hover, and after stress). User-media clip layers still create one `<video>` per distinct source path via `renderFrame.getMediaSource`, now bounded to an 8-entry LRU that pauses and detaches evicted sources.
- No Phase B work, no `cargo build --release`, no `.exe` produced in this pass.

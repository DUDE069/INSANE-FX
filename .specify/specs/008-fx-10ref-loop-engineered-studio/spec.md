# Spec 008 — 10-Reference Engineered Effects/Animation/Keyframe Studio

## Context

INSANE-FX already ships: Concat-shaped package catalog (158 real packages),
internet-cached real previews, true-alpha WebM/ProRes/LUT materializer, CF_HDROP
drag, and a blueprint dark shell. This spec turns it into a non-destructive
keyframe studio with a command-driven, undoable document model, modeled
clean-room on the mechanisms below. AGPL/GPL sources are studied for
architecture only; no code is copied.

## Reference mechanism map (clean-room)

| Ref | Mechanism adopted |
|---|---|
| FilmCraft | strict Effects Browser vs Effect Controls split; exact rational timebase (frame:int, fps rational, no float drift); schema-driven inspector from effect_defs; copy-on-write document snapshots for preview/export; shared ◀ ◆ ▶ navigator + Value/Velocity graphs; CPU compositor fallback |
| EffectCraft | engine-first store (UI only dispatches commands); ONE CommandRegistry for Apply/Enable/Reset/Delete/Duplicate/Reorder/Copy-Paste/KeyframeEdit/SavePreset; undo/redo on versioned JSON; teardown of workers on close |
| Concat | declarative manifests; pure `renderFrame(documentState, hoverPreviewState, t)`; hoverPreviewState strictly ephemeral (never dirties undo); In/Out/Loop live card previews |
| OpenCut | LRU frame cache, IntersectionObserver lazy cards, canvas pooling, throttled rAF, single shared processor |
| GL Transitions | per-item `previewProgress` (0<p<1) frame for unambiguous thumbnails; transition metadata with default uniforms |
| Theatre.js | keyframe tracks with connector bars showing interpolation; multi-select drag/copy/paste; lightweight playback evaluation |
| Remotion | pure `(frame, fps, durationInFrames) -> params` using clamped `interpolate()` + damped `spring()`; SAME formulas for preview and Rust/FFmpeg export |
| Kdenlive/MLT | non-destructive effect stack with per-effect zones; Ctrl/Shift multi-keyframe selection + bulk move; relative-path hygiene; alpha preservation |
| Natron/OpenFX | proxy-resolution interactive render (540p hover/scrub, full res export); bounded RAM+disk LRU; dope sheet + curve editor; non-blocking background export |
| Friction/Olive | 2D transform hierarchy Anchor→Scale→Rotation→Position→Opacity for video/image/text layers; reusable preset serialization |

## Frozen contracts (coordinator-owned)

```ts
// src/store/types.ts (S1 implements; S2 consumes; S3 receives serialized form)
type Interp = "linear" | "hold" | "ease_in" | "ease_out" | "ease_in_out" | "bezier";
interface Keyframe { id: string; frame: number; value: number; interp: Interp; bezier?: { x1: number; y1: number; x2: number; y2: number } }
interface ParamTrack { value: number; keyframes: Keyframe[]; min: number; max: number; step: number; label: string }
interface EffectInstance { id: string; effectId: string; name: string; enabled: boolean; params: Record<string, ParamTrack>; zone?: { inFrame: number; outFrame: number | null } }
interface LayerTransform { anchor: { x: number; y: number }; scale: number; rotation: number; position: { x: number; y: number }; opacity: number }
interface Layer { id: string; kind: "video" | "image" | "text"; name: string; text?: string; srcPath?: string; transform: LayerTransform; effects: EffectInstance[]; animationId?: string; animationParams?: Record<string, number> }
interface DocumentState { version: 1; fps: number; durationFrames: number; layers: Layer[]; selectedLayerId: string | null }
type Command =
  | { type: "apply_effect"; effectId: string; name: string; params: Record<string, ParamTrack> }
  | { type: "toggle_effect"; effectInstanceId: string }
  | { type: "set_param"; effectInstanceId: string; paramKey: string; value: number }
  | { type: "reset_effect"; effectInstanceId: string }
  | { type: "delete_effect"; effectInstanceId: string }
  | { type: "duplicate_effect"; effectInstanceId: string }
  | { type: "reorder_effect"; effectInstanceId: string; delta: -1 | 1 }
  | { type: "copy_settings"; effectInstanceId: string }
  | { type: "paste_settings"; effectInstanceId: string }
  | { type: "save_preset"; name: string }
  | { type: "add_keyframe"; effectInstanceId: string; paramKey: string; frame: number; value?: number; interp?: Interp }
  | { type: "delete_keyframe"; effectInstanceId: string; paramKey: string; keyframeId: string }
  | { type: "set_keyframe_interp"; effectInstanceId: string; paramKey: string; keyframeId: string; interp: Interp }
  | { type: "move_keyframes"; moves: Array<{ effectInstanceId: string; paramKey: string; keyframeId: string; frame: number }> }
  | { type: "set_transform"; field: keyof LayerTransform; value: number | { x: number; y: number } }
  | { type: "apply_animation"; animationId: string; params: Record<string, number> }
  | { type: "add_text_layer"; text: string }
  | { type: "set_clip"; srcPath: string; kind: "video" | "image" }
  | { type: "select_layer"; layerId: string | null }
  | { type: "undo" } | { type: "redo" };
// CommandRegistry: dispatch(cmd) -> { ok, error? }; undo()/redo(); getState(); subscribe(fn);
// hoverPreview: setHoverPreview(effectId | null) stored OUTSIDE DocumentState and undo history.
// renderFrame(doc, hover, frame, width, height) -> HTMLCanvasElement | ImageData (pure, cached LRU).
```

Tauri IPC additions (S3 implements; S2 consumes via bridge):
`export_overlay { effectId, params, format }` -> path; `export_lut { effectId, params }` -> path;
`export_clip { srcPath, docJson, fps }` -> path; `cache_preview_get/list/put` (existing cache_* keep);
`drag_materialize { effectId, params, format }` -> path (fast path; prewarmed).

## Requirements (mapped to the product brief)

- R1 three-tier previews (thumbnail at previewProgress, hover play from internet cache, live hover on user footage that never touches documentState/undo, before/after + split wipe).
- R2 effects panel: search Ctrl+K, all views (All/Favorites/Recent/Trending + category groups), card anatomy (preview, name, 1-line, human category, star, Built-in badge, drag/copy/reveal).
- R3 schema-driven controls for RGB Split / Gaussian Blur / Glow / Color Correction (exact listed params).
- R4 Effect Controls stack with ALL 10 actions + Transform section (Position/Scale/Rotation/Anchor/Opacity).
- R5 Animation panel In(8)/Out(7)/Loop(8)/Custom with context-aware controls (type/duration 0.2–5 default 1.5/delay/easing incl. Bezier/direction only when applicable/advanced start/end/repeat/reverse) + dual previews.
- R6 timeline + keyframe lanes (scrub, space, arrows, connectors, add/delete/prev/next/multi-select/copy/paste/interp) + Value/Speed graph editor with draggable bezier handles.
- R7 unified layout: left Effects|Animations|Presets; center Preview Monitor (video/image/text layer, before/after, transport, quick export + drag bar); right Effect Controls + Animation Controls; bottom collapsible Timeline/Keyframe/Graph; resizable panes down to compact mode.
- R8 exports: true-alpha WebM default (ProRes 4444 optional, green/black H.264 optional), real .cube, clip composition H.264 with audio; never gray dummy.
- R9 <50 ms drag on cache hit (prewarm queue, drag-cache 100 MB LRU, pointer ≥6px), Copy/Reveal on the same file.
- R10 budgets: exe <=6 MB, folder <200 MB post-purge, preview-cache <=80 MB, drag-cache <=100 MB, idle CPU <2%, stable RAM hovering 30+ cards, zero orphans.

## 7 Gates (must pass on the shipped exe; loop up to 5x per gate)

1. Zero errors/hooks: 0 console errors, 0 exceptions, 0 network 4xx/5xx, 0 ErrorBoundary across click-through.
2. Internet preview + hover isolation: cached media exists; hovering 5 effects changes frames (hash_hover != hash_idle); leaving restores (hash_after == hash_idle); undoStack.length === 0.
3. Effect Controls 10-action suite verified programmatically.
4. NEUROBUDDYY.AI E2E: text layer -> In/Zoom In 1.5s Ease Out -> Glow + RGB Split -> Glow Intensity keyframes 0.15@0s → 0.95@1.5s Bezier -> Value & Speed graph -> distinct frames at t=0/0.75/1.5.
5. Zero gray-box: 3 exports ffprobe yuva420p (overlays) / yuv420p (clip), corner alpha 0, frame_0 != frame_15 != frame_30.
6. Drag: cache-hit prep <50 ms; CF_HDROP clipboard readback.
7. Size/RAM/CPU/teardown: exact exe + folder sizes, idle/peak RAM, idle CPU, 0 orphans after close.

## Deviations policy

Every product-spec item that cannot be completed at production quality in this pass is marked PARTIAL with what exists vs what is missing in FX-LOOP-STUDIO-REPORT.md. Gate results are reported verbatim; no gate is claimed PASS without measured output.

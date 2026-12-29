# Spec 006 — Pro Engine: DSP Previews, Native Drag, Universal Materializer, Size

## Context

005 shipped a dark layout with CSS/SVG-approximated previews. This spec
professionalizes INSANE-FX to commercial NLE panel architecture: real
mathematical pixel processing in preview with 1:1 export parity, native
OS drag-out with NLE-aware file routing, blueprinted dark shell, and
zero-bloat packaging. Permanent workspace rules live in
`D:\INSANE-APPS\AGENTS.md` (SpecKit/Gravitas/Multi-Agent/NLE/zero-bloat).

## Root causes / gaps (audit)

- Previews are CSS filters over SVG scenes (approximations), not DSP math
  driven by each effect's actual slider parameters; drawer has no live
  preview canvas; slider changes do not preview.
- Drag triggers on HTML5 `dragstart` (no pointer threshold — clicks and
  drags race); `copy_file_path` puts path **text** on the clipboard via
  PowerShell, not a `CF_HDROP` file copy.
- Materializer routes only by delivery tier: Universal mode still yields
  ProRes MOV / prfpset / cube that FilmForth may reject; overlay renders
  are 1-second flat color (duration slider ignored); no "Apply to My Clip".
- Drawer dropzone: App handler is `console.log` only.
- Folder regrew to 1.42 GB after 004/005 rebuilds (target caches not purged
  post-build).

## Bridge contract (shared S1/S2 interface — frozen)

- `materialize_effect { effectId, tier, sliders, mode, format? }`
  - mode "Universal": always a directly importable media file — H.264
    `yuv420p` MP4 overlay (green-screen for `keying_*`, Screen/black
    otherwise), duration from sliders (clamp 1–10 s, default 3); `format`
    may force "mp4" | "mov" (ProRes alpha) | "green".
  - mode "Premiere"/"FilmCraft": existing tier routing (prfpset/cube/ProRes MOV).
- `apply_to_clip { clipPath, effectId, sliders }` → rendered `<stem>_fx.mp4`
  beside the clip (fallback exports dir), FFmpeg filtergraph with the same
  parameter mapping as previews.
- `copy_file_path { path }` → real `CF_HDROP` clipboard copy (PowerShell text fallback).
- `export_prfpset` / `export_lut` / `drag_icon_path` / `reveal_in_explorer`: unchanged.
- Exports cache pruned to ≤100 MB LRU after each materialize.

## Requirements

- R1 (S1): Shared preview engine (`src/engine/previewEngine.ts`): procedural
  scenes as cached canvases (portrait/city/landscape/motion + green variant),
  DSP kernels (separable Gaussian/box/directional blur, CDL+temp/tint+S-curve,
  saturation by luma mix, glow threshold+blur+screen, radial chromatic
  aberration, glitch band shift, Brown–Conrady distortion + swirl, vignette,
  midtone-weighted grain, posterize, Sobel edge, chroma key w/ checkerboard,
  transforms, shadows, generator overlays) mapped for **all 194 effects**
  from their slider defaults. One shared processor + IntersectionObserver
  lazy render (320×180 cards) + LRU bitmap cache (≤80). Zero placeholder cards.
- R2 (S1): Blueprint shell — colors canvas #0E1014 / panels #151820 / cards
  #1B1F2A / hover #222836 / borders rgba(255,255,255,.08) / text #F1F5F9 /
  muted #8B95A7 / accent #3B82F6, param accent #06B6D4; 44px toolbar (brand,
  NLE segmented, Sample Footage select + live scene thumbnail canvas, pin,
  `194 FX` badge); 240px collapsible rail (Ctrl+K search, wrapped mood pills,
  readable categories, Fav/Recent/Custom/SFX tabs); grid
  `repeat(auto-fill,minmax(210px,1fr))` gap 12; 16:9 preview cards with
  footer (name, category badge, star, Drag grip, Copy, Reveal);
  TweakDrawer right slide-over with **live 16:9 preview canvas** updating
  from sliders (rAF-throttled) + format select (H.264 MP4 default) +
  "Apply to My Clip" dropzone/picker. #310 wrapper pattern preserved.
- R3 (S1): Pointer-threshold drag (down → ≥6px move starts native drag;
  click still opens drawer; `user-select:none` on cards).
- R4 (S2): Rust — mode/format routing above, duration-aware overlay renders,
  `apply_to_clip` filtergraph parity (documented sigma/intensity constants
  matching TS engine), CF_HDROP clipboard, 100 MB LRU prune, tests extended.
- R5 (S3): vite sourcemap=false explicit; build pipeline; verify Cargo
  profile; purge target caches (debug/deps/build/fingerprint/incremental/
  pdb/lib/rlib/exp); FX folder <300 MB; exe hash/size reported.
- R6: CDP final proof (coordinator): zero errors incl. slider drags on ≥3
  effects; geometry (toolbar full width, no overlaps, ≥3 cols, no h-overflow,
  no snake_case); ≥10 sampled cards distinct pixel histograms; drawer live
  preview changes pixels when a slider moves; materializer invoked from page
  context in Universal (mp4 yuv420p ffprobe-valid) + Premiere (prfpset/cube);
  clipboard contains CF_HDROP file path (STA readback); clean close, 0 orphans.

## Acceptance

Mirrors FX contract (006). Preservation: 194 catalog, ErrorBoundary, #310
safety, generators, standalone custom-protocol packaging.

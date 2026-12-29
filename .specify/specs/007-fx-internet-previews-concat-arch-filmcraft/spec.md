# Spec 007 — Internet Previews, Concat-Driven Catalog, True Alpha for FilmCraft

## Context

The 006 build renders DSP previews locally and exports solid-color overlays.
Real-world use exposed three failures: previews are self-generated rather than
real internet media; dragging into FilmCraft shows an opaque gray rectangle
(the overlay renderer draws solid gray/white, not transparent animated FX);
and drag start can block on a fresh FFmpeg encode.

## Reference architecture (real Concat repo data, fetched this session)

`github.com/jub0t/Concat` (open-source CapCut alternative). Tree API:
449 package files under `src/crates/concat-effects/packages/`; each package =
`effect.toml` + `effect.wgsl` + `fixtures.toml`. Manifest schema (from real
`effect.toml` files, format = 2):
`[effect] id/name/kind ("effect" | "transition" | ...)/category/shelves/order/
intensity/description`; `[[param]] key/label/unit/min/max/step/default
(+type enum|int, values, labels)`; `[wgsl] entry + [[wgsl.pass]] target/shrink`;
`[transition] entry/fallback`; `[card] moment`. License note: Concat sources
carry AGPL-3.0-or-later headers (some files none) → we adopt the **schema and
engineering patterns only**; no Concat code, WGSL, or text is copied into
INSANE-FX.

## Root causes (audit)

- RC1 Previews: 006 draws procedural scenes in Canvas2D; no internet media,
  no cache, no hover-to-play video.
- RC2 Gray box: `overlay_gen::generate_screen_mp4` fills the frame with solid
  gray (`color=c=0xVVVVVV`) and `generate_alpha_mov` fills solid white with
  alpha=intensity. FilmCraft gets an opaque gray rectangle. FilmCraft natively
  supports WebM VP9 alpha (yuva420p), ProRes 4444 (.mov) and .cube; NOT
  .prfpset.
- RC3 Drag latency: materialize runs FFmpeg synchronously inside dragstart;
  no warm cache.
- RC4 Catalog is a single fixed JSON set; no Concat-style package schema,
  no Effects/Animations/Transitions/LUT tabs.

## Requirements

- R1 Package schema (TS types mirroring Concat's fields) + tabs:
  Effects / Animations (In/Out/Combo) / Transitions / Color LUTs. Existing
  194 effects preserved and mapped into tabs; Concat metadata imported as
  real package entries (id/name/kind/category/params/description), cached
  locally. Sync button in header refreshes from GitHub (online), graceful
  offline.
- R2 Real internet preview media: fetched from real public URLs (Wikimedia
  Commons API for freely-licensed short videos), cached under
  `%LOCALAPPDATA%\INSANE-FX\preview-cache\` (LRU cap), served as blob URLs;
  card = poster frame at rest, `<video muted loop playsInline>` plays on
  hover, pauses on leave; offline+uncached → "Connect to download preview"
  badge. No self-drawn fake canvas previews as the card visual.
- R3 True alpha exports: FilmCraft/Universal overlays default to WebM VP9
  `yuva420p` with REAL animated transparent content (transparent background,
  animated colored effect pixels via time-dependent lavfi/geq expressions);
  ProRes 4444 `yuva444p10le` `.mov` on request; color filters → real 33³
  `.cube`. NEVER an opaque gray dummy frame.
- R4 Animations (In/Out/Combo) + pixel filters in FilmCraft/Universal:
  drawer "Active Clip" bar (pick/drop once, persists) → `apply_animation_to_clip`
  renders the user's clip with the curve (audio preserved), immediately draggable;
  with no clip, drag yields a transparent animated motion-graphic webm (never gray).
- R5 Instant drag: background prewarm on hover/category open into
  `%LOCALAPPDATA%\INSANE-FX\drag-cache\` (150 MB LRU); dragstart with pointer
  threshold ≥5 px; cache hit → native CF_HDROP drag with measured preparation
  < 50 ms; miss → inline spinner + fast preset (-deadline realtime -cpu-used 6),
  then ready notification. Copy/Reveal always point at the verified file.
- R6 Packaging: standalone offline-capable exe (custom-protocol), windows
  subsystem, optimized profile, post-build target purge; no localhost dev
  server.

## Acceptance

Mirrors FX contract (007): internet preview proof (cache files from real URLs,
HTTP 200, hover video.paused===false and currentTime advances), zero gray-box
proof (≥3 FilmCraft/Universal exports ffprobe yuva420p/yuva444p10le, corner
alpha==0, animated non-gray content across frames), drag preparation < 50 ms
measured, zero console errors, clean close/orphans, size + cache purge report.

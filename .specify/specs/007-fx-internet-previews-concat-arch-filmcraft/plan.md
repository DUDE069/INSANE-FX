# Plan 007 — Internet Previews, Concat Catalog, True Alpha, Drag Speed

## Parallel structure (disjoint scopes)

- Coordinator: fetch Concat tree + manifests (real data), fetch Commons preview
  media, write this spec + contract, integrate, build, CDP + ffprobe proof,
  DESKTOP-READY update, target purge, FX-FILMCRAFT-FIX-REPORT.md.
- S1 `INSANE-FX\src\**`: package schema module + tabs UI, internet preview
  cards (hover-to-play video, poster, offline badge, sync button), Active Clip
  bar + animation wiring, drag prewarm/instant flow client, drawWer format toggle.
- S2 `INSANE-FX\src-tauri\src\**`: cache commands (preview/drag, LRU caps),
  true-alpha overlay renderer (animated transparent content), FilmCraft/
  Universal routing defaults (webm alpha / prores / cube), prewarm command,
  apply_animation_to_clip, tests incl. decoded-frame pixel audit.

## Frozen bridge contract (JS ↔ Rust)

```
invoke("cache_put",  { namespace: "preview"|"drag", name, dataBase64 }) -> path
invoke("cache_get",  { namespace, name }) -> string|null          // base64
invoke("cache_list", { namespace }) -> [{ name, path, size }]
invoke("materialize_effect", { effectId, tier, sliders, mode, format? }) -> path
    // format: "webm" (VP9 alpha) | "prores" (4444 mov) | "mp4" | "green" | "lut" | "prfpset"
invoke("prewarm_effect", { effectId, tier, sliders, mode, format? }) -> path
invoke("apply_animation_to_clip", { clipPath, effectId, sliders }) -> path
invoke("apply_to_clip", { clipPath, effectId, sliders }) -> path
invoke("copy_file_path", { path }) ; invoke("reveal_in_explorer", { path })
```
Cache roots: `%LOCALAPPDATA%\INSANE-FX\{preview-cache,drag-cache}\`
(preview LRU 100 MB, drag LRU 150 MB pruned on write).

## Mode routing (S2)

- FilmCraft / Universal:
  - color_correction category (or format "lut") → `.cube`
  - animations/transform kinds → transparent animated WebM (no clip) or
    apply_animation_to_clip (clip loaded)
  - every other overlay → WebM VP9 `yuva420p` (default) / ProRes 4444
    `yuva444p10le` (format "prores") / green (format "green")
- Premiere: existing tier routing (prfpset/cube/mov/mp4) unchanged.

## True-alpha renderer (S2, no gray)

lavfi transparent source + time-dependent geq expressions per category:
`color=c=black@0:s=WxH:d={dur}:r={fps},format=rgba,geq=r='..X,Y,T..':g=..:b=..:a='..'`
with category expressions (glow radial pulse, glitch banded offsets, grain
noise, light-leak gradient sweep, particles seeded spots, border stroke,
transition wipe, motion shapes) → `-c:v libvpx-vp9 -pix_fmt yuva420p
-auto-alt-ref 0 -deadline realtime -cpu-used 6` (fast preset for drag speed)
or `prores_ks -profile:v 4 -pix_fmt yuva444p10le`.

## Verification (coordinator, on DESKTOP-READY exe)

CDP: hover card → video paused false + currentTime advances; sync button;
Active Clip apply (temp clip via ffmpeg testsrc) → output exists; drag prep
timing (performance.now around cache-hit invoke) < 50 ms; zero errors; close
orphans 0. FFprobe/pixel audit: >=3 exports (glow, glitch, grain or similar)
yuva420p, corner alpha 0, center alpha > 0, frames t=0/0.5/1 differ. Sizes +
purge report.

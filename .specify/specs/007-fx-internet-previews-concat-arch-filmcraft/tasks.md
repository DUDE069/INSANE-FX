# Tasks 007 — Internet Previews, Concat Catalog, True Alpha, Drag Speed

- [x] T0 Coordinator: Concat repo tree API + full tarball fetched (158 real effect.toml parsed → .cache/concat-snapshot.json: effect 47, filter 57, transition 29, audio 25); 3 real Commons CC BY-SA 4.0 clips (240p VP9 transcodes, 0.3–1.2 MB) + category aliases + credits.json downloaded to %LOCALAPPDATA%\INSANE-FX\preview-cache (35 files, 20.9 MB); spec/plan/tasks/contract written
- [x] T1 S2 `cache.rs`: base64 codec, %LOCALAPPDATA%\INSANE-FX\{preview-cache,drag-cache}, namespace/name confinement, LRU prune on write (preview 100 MiB / drag 150 MiB), cache_put/get/list commands (cache prune test: 30 bytes cap respected, oldest evicted, newest kept)
- [x] T2 S2 true-alpha renderer: animated transparent lavfi+geq content per category (`render_true_alpha`); VP9 yuva420p default FilmCraft/Universal, ProRes 4444 on request, cube for color filters; 16 px zero border mask
- [x] T3 S2 prewarm_effect (idempotent) + apply_animation_to_clip (zoompan/scale-crop curves, audio preserved with AAC fallback); routing tests PASS; cargo test 35/35 with pixel audit (corner α=0 at t=0/0.5/1, center α>0, frame0≠frame15)
- [x] T4 S1 `src/catalog/packages.ts` (Concat-mirrored schema, TOML subset parser, normalizer, 194 adapter), package tabs with counts (Effects 175, Anim In 18, Anim Out 1, LUTs 23), `CatalogSyncButton`
- [x] T5 S1 `MediaPreview` internet preview cards: cached blob URLs, lazy 240 px resolve, dedupe, hover play / leave pause+reset, offline badge `data-preview-badge="offline"`, poster via metadata
- [x] T6 S1 Active Clip bar + apply + draggable result, format toggle (WebM alpha default / ProRes / Green), hover prewarm, 150 ms drag-pending spinner; pointer threshold 6 px
- [x] T7 Build: npm PASS + cargo release PASS (5m09s); DESKTOP-READY updated 3,102,208 B SHA256 89E939AE2FB7F0104D68C3EA4FB6A8696D472F73667C7100F2722AB6A4987D64 (hash-identical copies)
- [x] T8 CDP on DESKTOP-READY exe (strict tauri.localhost, isolated dir): hover video paused=false t=1.20→2.01, paused on leave; sync idle→online·158 packages; drag prep cache-hit 6.4/5.0/4.4 ms (<50 ms); 3 alpha exports OK; apply_animation_to_clip OK; #310 sequence card1→card2→close→card3 with drawer heads/ranges updating; real network failures 0 (4 media aborts, all canceled ERR_ABORTED); clean close, orphans 0
- [x] T9 Independent audit: ffprobe all three = vp9 1920×1080 yuva420p; decoded frames t=0/15/30 → corner α=0 everywhere, center α>0 (glow 134 warm yellow; glitch 199/0/0 magenta/cyan bands; grain 43/60/23 white), frame diffs 410k–6.1M bytes, no flat gray frame
- [x] T10 target purged −3,639 MB (now 3 MB); FX folder 108.1 MB; FX-FILMCRAFT-FIX-REPORT.md; gravitas doctor ready_with_limitations / proof no-session

## Flags (honest)
- VP9 alpha lives in WebM side data: plain ffprobe shows yuv420p+alpha_mode; forcing libvpx-vp9 reports yuva420p (what the audit asserts).
- ProRes 4444 decodes as yuva444p12le (12-bit) though the encoder input is yuva444p10le.
- FilmCraft import itself cannot be tested on this machine (not installed).
- Interactive OS-level drag into an editor needs one manual drag (CF_HDROP clipboard readback and materialized file verified programmatically).
- Category previews map a small set of real Commons clips (credits.json); per-effect bespoke preview videos do not exist publicly.
- File.path for picked clips depends on WebView2 (actionable error otherwise).

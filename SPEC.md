# MASTER SPECIFICATION: INSANE-FX (Pinned Universal Visual Effects & Asset Panel)

## 1. VISION & UNIVERSAL NLE COMPATIBILITY
Build **`INSANE-FX`**: an ultra-lightweight, **Always-on-Top pinned floating desktop drawer** built with **Tauri v2 (Rust) + Vite + React + TypeScript + Tailwind CSS**.
- Park it neatly over **FilmCraft, Filmora, Premiere Pro, DaVinci Resolve, CapCut, or After Effects** without ever modifying any editor's source code or breaking official updates.
- Hover any effect card to see a live, zero-lag preview on sample footage (or the user's own clip frame).
- Grab and **drag any card straight out of the pinned window** directly onto the editing software's timeline or media bin using real Windows OLE file drag-and-drop (`@crabnebula/tauri-plugin-drag`).

### Target NLE Mode Switcher (Top Bar)
Include a fast 1-click **Target Editor** switcher (`Universal (Filmora / CapCut / Resolve)` | `FilmCraft` | `Premiere Pro`) that automatically adapts each card's default drag-out artifact so EVERY effect is genuinely useful in *any* editor:
1. **Native Preset Drag (`.prfpset` XML + FilmCraft `.json`):** For **FilmCraft** and **Premiere Pro** — drags real editable effect stacks with Bezier keyframes (shakes, zooms, blurs, glows, distortions, glitches, color grades) or 1-click installs directly into FilmCraft's `/Effect Presets/INSANE-FX/` folder + optional authenticated `--control` live apply (`FILMCRAFT_CONTROL_TOKEN`).
2. **Universal Drag-and-Drop Assets (Works in Filmora, CapCut, Resolve, FilmCraft, Premiere, After Effects):**
   - **3D Color LUTs (`.cube`):** Real mathematically generated 33x33x33 `.cube` LUT files for all Color Correction & Grade effects (dragging `.cube` or importing into Filmora/Resolve/FilmCraft/CapCut applies the exact grade natively).
   - **Transparent Alpha Overlays (`.mov` ProRes 4444 `yuva444p10le`, or probed VP9 alpha `.webm`):** For procedural VFX & generators (*Rain, Snow, Lightning, Fire, Smoke, Particles, Audio Spectrum, Audio Waveform, Equalizer, Countdown, Timecode Burn-in, Grid, Borders, HUDs*).
   - **Blend-Mode Overlays (`.mp4` H.264 on pure black for `Screen` / `Add` / `Overlay` blend modes):** For *Light Leaks, Lens Flares, God Rays, Film Grain, VHS Glitch, Scanlines, Dust & Scratches, CRT, Halos* — 100% compatible with Filmora, CapCut, Resolve, and FilmCraft with tiny file sizes.
3. **Universal "Clip Lab" Filter Baker (For Editors Without `.prfpset`, e.g., Filmora / CapCut):**
   - For pixel-level effects that cannot be a standalone overlay (e.g., *Datamosh, Cartoon, Oil Painting, Pixel Sort, Wave Warp, Fisheye, Twirl, RGB Split, Camera Shake, Chroma Key*), allow dropping a short clip directly into the card's drawer to process it via FFmpeg filtergraph with the user's live slider tweaks and immediately **drag the processed clip straight into Filmora / any editor**.

---

## 2. HARD ENGINEERING & PERFORMANCE GUARDRAILS
- **Real OS Drag-Out (`@crabnebula/tauri-plugin-drag`):** Always resolve **absolute Windows paths** for BOTH `item: [absPath]` and `icon: absPngPath` (relative icon paths silently fail on Windows). Materialize files into `D:\INSANE-FX\.cache\drag\` cleanly with descriptive filenames (`INSANE-FX_<effectId>_<variant>.<ext>`).
- **Zero-Heat Hover Previews (Strict CPU Budget):**
  - Static thumbnails at rest (`0%` CPU/GPU).
  - Live preview animates **ONLY on the single card currently hovered** (`onMouseEnter` -> start, `onMouseLeave` -> stop/cleanup immediately), capped at 24–30 fps.
  - Use hardware-accelerated CSS/SVG filters + a single shared Canvas2D micro-previewer (no mounting 180 simultaneous `<video>` elements or heavy WebGL contexts).
- **Strict Override Propagation (No Hardcoded Empty Overrides):** Every slider tweak inside the Inspector Drawer (`intensity`, `speed`, `radius`, `color`, `duration`, `blendMode`, `fps`, `resolution`) MUST be forwarded into the Rust/FFmpeg/LUT/`.prfpset` generator and verified by automated tests.
- **Probed Alpha Codec Safety:** Run a startup `ffmpeg` alpha capability probe. Use **ProRes 4444 (`prores_ks -profile:v 4 -pix_fmt yuva444p10le`)** as the guaranteed verified alpha codec whenever Windows `libvpx` drops VP9 alpha; verify decoded alpha with `ffprobe` in smoke tests.
- **Zero Orphan Processes & Clean Teardown:** Track every spawned `ffmpeg` child process in Rust/Node, wire a working **Cancel** button, and purge `.cache/drag/` automatically on app exit (plus a manual Purge button).
- **Minimal RAM:** Keep runtime memory lean (< 100 MB idle). Closing the pinned drawer frees 100% of RAM before heavy editing/rendering.

---

## 3. CLEAN, ZERO-CLUTTER FLOATING UI DESIGN
Learn from past UX mistakes: **NO giant confusing forms, NO duplicate error boxes, NO hidden buried actions.** Model the compact layout directly after **Mister Horse Premiere Composer**, **Motion Bro**, and **CapCut Effects**:

### Window Chrome (Slim 34px Custom Titlebar, `data-tauri-drag-region`)
- App badge (`INSANE-FX`)
- **Pin Button (`Always-on-Top`):** ON by default so the drawer floats cleanly over Filmora/FilmCraft/Resolve without disappearing behind the editor.
- **Size Toggle:** 1-click toggle between **Slim Pinned Drawer (`370x760`)** and **Expanded Browser (`860x740`)**.
- **Auto-Dim Toggle:** Optional subtle fade to 88% opacity when unfocused so the underlying timeline stays easy to see.
- **Target Editor Pill:** `Universal` | `FilmCraft` | `Premiere`
- **Compact Status Dot** (click to open clean Settings modal: FilmCraft `/Effect Presets` path, optional `--control` port/token, FFmpeg status, custom preview frame upload).

### Main Drawer Layout (3 Clean Vertical Zones)
1. **Top Search & Filter Strip (Compact, Fixed):**
   - Instant fuzzy search (`Search 185+ effects, glitches, LUTs...`)
   - Quick filter tabs: `All` | `★ Favs` | `Recent` | `Custom` | `SFX`
   - Compact horizontally scrollable **12 Category Pills** (with counts)
   - Sample footage switcher (`Portrait` | `Gaming` | `Night` | `+ My Frame`) so hover previews match the user's footage.
2. **Center Hover-to-Preview Visual Grid (Main Area):**
   - 2 columns in Slim Drawer mode, 4 columns in Expanded mode.
   - Each **EffectCard** shows:
     - Clean 16:9 thumbnail that springs to life smoothly **only on hover**.
     - Subtle corner delivery badge (`PRFPSET` | `LUT` | `ALPHA` | `BLEND` | `CLIP LAB` | `ACTION`).
     - Star (`★`) favorite button + Info/Tweak (`⚙`) button.
     - **Press & Drag anywhere on the card** -> initiates real Windows drag-and-drop straight into Filmora / FilmCraft / any NLE.
     - **Double-Click** -> if FilmCraft `--control` is connected, applies live; otherwise copies/reveals the ready file or opens the quick Tweak Drawer.
3. **Slide-Up Info & Parametric Tweak Drawer (Opens only when `⚙` is clicked — never clutters the grid):**
   - **Plain-English Guide:** Clear 1-line explanation of what the effect does + **"How to Use in [Selected Editor]"** tip (e.g., *"Drop on Track V2 and set Blend Mode to Screen"* or *"Apply to an Adjustment Layer spanning 8 frames over a cut"*).
   - **2–4 Clean Live Sliders** (e.g., `Intensity`, `Speed / Duration`, `Radius`, `Tint / Glow Color`, `Resolution 1080p/Vertical 9:16`) that update the card's live preview in real time.
   - **Optional Input Dropzone** (shown ONLY when relevant: drop audio for *Audio Spectrum / Waveform / Equalizer*, or drop a short clip for *Clip Lab* FFmpeg baking).
   - **Clean Action Row:** `[Drag Out Card]` · `[Install to FilmCraft]` (when in FilmCraft mode) · `[Reveal in Explorer]` · `[Save Custom Preset]`.
- **Unified Single Toast/Error Bar:** Exactly ONE dismissible notification banner at the bottom—never duplicated.

---

## 4. COMPLETE 12-CATEGORY CATALOGUE (~185 EFFECTS — DATA-DRIVEN JSON)
Store all effects in modular JSON files under `src/catalog/` (strictly schema-validated, unique IDs, zero duplicates, real explanations, NLE usage tips, delivery tiers, and parametric defaults):

1. **`01_blur_focus.json` (17):** Gaussian Blur, Box Blur, Directional Blur, Radial Blur, Zoom Blur, Motion Blur, Bokeh Blur, Lens Blur, Focus Blur, Tilt Shift, Compound Blur, Channel Blur, Smart Blur, Surface Blur, Field Blur, Defocus, Pixel Motion Blur.
2. **`02_light_glow.json` (19):** Glow, Edge Glow, Echo Glow, Neon Glow, Lens Flare, Light Leak, Glint, Volumetric Rays, God Rays, Light Rays, Lighting Effects, Wonder Glow, Alpha Glow, Halo, Light Sweep, Light Burst, Light Flicker, Aperture Diffraction, Lens Reflections.
3. **`03_color_correction.json` (24):** Brightness, Contrast, Saturation, Vibrance, Hue Shift, Tint, Temperature, Exposure, Gamma Correction, Colour Balance, Colour Wheels, RGB Curves, LUT, Black & White, Colourize, Invert, Solarize, Colour Replace, Colour Pass, Colour Isolation, Channel Mixer, False Colour, Colour Posterize. *(Every color preset must generate a genuine downloadable/draggable `.cube` 3D LUT + `.prfpset`!)*
4. **`04_distortion_warp.json` (20):** Wave Warp, Turbulent Displacement, Twirl, Spherize, Ripple, Displacement Map, Mesh Warp, Bulge, Pinch, Warp, Lens Distortion, Chromatic Aberration, RGB Split, Fisheye, Perspective Warp, Corner Pin, Rolling Shutter, Ripple Warp, Heat Distortion.
5. **`05_glitch_digital.json` (17):** Digital Glitch, RGB Glitch, VHS Glitch, Datamosh, Pixel Sort, Scanlines, Digital Noise, Signal Interference, Screen Tear, Frame Skip, Flicker, Digital Mosaic, Hologram, CRT Effect, Cyberpunk, Pixelate, Digital Distortion.
6. **`06_stylize_artistic.json` (23):** Posterize, Cartoon, Sketch, Pencil Sketch, Watercolor, Oil Painting, Emboss, Bevel & Emboss, Find Edges, Edge Detect, Brush Strokes, Mosaic, Roughen Edges, Halftone, Comic Book, Vintage, Film Grain, Sepia, Duotone, Tri-tone, Negative, Crosshatch.
7. **`07_noise_texture.json` (14):** Film Grain, Noise, Fractal Noise, Gaussian Noise, Digital Noise, Dust & Scratches, Paper Texture, Texture Overlay, Grunge, Scratches, Vignette, Film Damage, Grain Flicker, Texture Displacement.
8. **`08_transform_motion.json` (20):** Transform, 3D Rotate, Spin, Grow, Shrink, Move, Wiggle, Camera Shake, Zoom In, Zoom Out, Flip Horizontal, Flip Vertical, Auto Reframe, Offset, Motion Tracking, Stabilization, Motion Tile, Replicate, Echo.
9. **`09_shadow_outline.json` (14):** Drop Shadow, Long Shadow, Inner Shadow, Outer Glow, Inner Glow, Outline, Stroke, Edge Feather, Bevel, Extrude, 3D Shadow, Reflection, Mirror, Alpha Glow.
10. **`10_keying_masking.json` (14):** Chroma Key, Ultra Key, Luma Key, Colour Key, Alpha Mask, Track Matte Key, Object Mask, Face Mask, Mask Feather, Mask Expansion, Rotoscoping, Difference Matte, Garbage Matte, Compositing.
11. **`11_time_based.json` (12):** Slow Motion, Fast Motion, Time Remapping, Reverse, Freeze Frame, Frame Blending, Optical Flow, Posterize Time, Strobe Light, Frame Echo, Time Displacement, Motion Trails.
12. **`12_generators_vfx.json` (17):** Lightning, Fire, Smoke, Rain, Snow, Particle System, Audio Spectrum, Audio Waveform, Equalizer Visualization, Countdown, Timecode Burn-in, Grid, Colour Generator, Gradient Generator, Fractal Generator, Light Rays Generator.

Plus a lightweight **Companion SFX Tab**: let the user point to any local folder of `.wav`/`.mp3` sound effects (whooshes, risers, bass drops, clicks) to hover-audition and drag straight onto any NLE's audio track (plus include 5 synthesized procedural starter SFX generated cleanly via FFmpeg so it works out of the box!).

---

## 5. EXTERNAL REFERENCES & BENCHMARKS (USE REA CLEAN-ROOM ANALYSIS)
Study layout patterns, taxonomy, hover previews, and export standards across these references (clean-room implementation only):

### User-Provided Website Benchmarks
- **Tella Effects Panel Guide** (`https://www.tella.com/definition/video-effects-panel`) — Panel-to-Inspector UX and collapsible organization.
- **VideoCluck** (`https://videocluck.com/#features`) — Creator-oriented visual effect discovery.
- **InVideo** (`https://invideo.io/`) — Dark asset card browser and drag-and-drop overlay feel.
- **Evvot Tools** (`https://evvot.com/tools`) — Focused, zero-friction utility workflows.
- **EditAtlas Library** (`https://edit.trysometh.ing/library` & `https://github.com/EditAtlas/skills`) — Editing technique taxonomy, modular effect recipes, and audio-visual pairing.
- **EasyMovie / Cenareo Help** (`https://help.easy.movie/hc/en-us`) — Clean plain-English effect catalog descriptions.
- **Klaket** (`https://klaket.io/en`) — Local-first browser processing and 95+ filter / 60+ transition ergonomics.

### Industry Panel & Reference Catalogues
- **Mister Horse (Premiere Composer)**, **Motion Bro**, **AEJuice Pack Manager**, **CapCut Effects Panel**, **Mixkit / Motion Array Free Presets** (compact pinned drawers, hover-only previews, favorite/custom workflows, `.prfpset` recipes).
- **Adobe Premiere Pro Effects Library**, **Adobe Premiere Elements Visual Reference**, **DaVinci Resolve FX Catalogue & Fusion Guide**, **OpenShot Effects Catalogue**.

### Open-Source Technical Specs
- **FilmCraft Specs:** `https://github.com/storytold/filmcraft` (`docs/file-format-parity.md`, `docs/project-files.md`, `docs/control-protocol.md`).
- **Tauri v2 Native Drag-Out:** `https://github.com/crabnebula-dev/drag-rs` (`tauri-plugin-drag` + `@crabnebula/tauri-plugin-drag`).
- **FFmpeg Filtergraph & 3D `.cube` LUT Spec (Adobe Cube LUT Specification 1.0).**

---

## 6. ISOLATED FOLDER STRUCTURE
D:\INSANE-FX\
├── package.json
├── SPEC.md
├── AGENTS.md
├── src-tauri/
│   ├── Cargo.toml                  # tauri v2, tauri-plugin-drag, serde, serde_json, quick-xml, tokio
│   ├── tauri.conf.json             # Compact floating window (370x760), frameless custom titlebar, alwaysOnTop: true
│   └── src/
│       ├── main.rs / lib.rs        # Window pin toggle, compact/expanded resize, opacity toggle, cleanup on exit
│       ├── drag_out.rs             # Materializes artifact -> resolves absolute item & icon PNG paths -> native drag
│       ├── prfpset_gen.rs          # Parametric Premiere/FilmCraft `.prfpset` XML + FilmCraft `.json` generator
│       ├── lut_gen.rs              # True 33x33x33 `.cube` 3D LUT generator with live parameter sliders
│       ├── overlay_gen.rs          # Streaming FFmpeg procedural generator (probed alpha ProRes 4444 / Screen-blend MP4 / Audio Spectrum / Clip Lab baker)
│       └── filmcraft_bridge.rs     # Optional authenticated `--control` TCP client (`FILMCRAFT_CONTROL_TOKEN`) + `/Effect Presets` installer
├── src/
│   ├── engine/
│   │   ├── catalogTypes.ts         # Strict TypeScript schema for all 12 categories & delivery tiers
│   │   ├── hoverPreview.ts         # Zero-heat single-card hover FX simulator (CSS + Canvas2D, 24–30fps cap)
│   │   └── nleAdapter.ts           # Maps Target NLE (Universal / FilmCraft / Premiere) -> best artifact & usage tip
│   ├── catalog/                    # 01_blur_focus.json ... 12_generators_vfx.json + index.ts + custom/
│   └── components/
│       ├── TitleBar.tsx            # Slim 34px bar: Pin, Slim/Wide, Auto-Dim, Target NLE, Status/Settings
│       ├── SearchFilterBar.tsx     # Fuzzy search, Fav/Recent/Custom/SFX, Category pills, Sample footage switcher
│       ├── EffectGrid.tsx          # Virtualized/clean visual grid
│       ├── EffectCard.tsx          # Static thumbnail -> hover live FX -> real drag-out handle + ★ + ⚙
│       ├── TweakDrawer.tsx         # Slide-up info, NLE tip, live sliders, optional Clip/Audio drop, Save Custom
│       ├── SfxTab.tsx              # Local SFX folder browser + 5 FFmpeg-synthesized starter SFX + hover play + drag-out
│       └── SettingsModal.tsx       # FilmCraft presets folder, `--control` port/token, FFmpeg probe status, Purge Cache
├── assets/
│   ├── sample-frames/              # 3 lightweight embedded/generated sample frames (Portrait, Gaming, Night)
│   └── drag-icons/                 # Valid absolute-path PNG icons per category for Windows OLE drag
└── .cache/drag/                    # Ephemeral materialized drag artifacts (auto-purged on exit)

---

## 7. PHASED EXECUTION PLAN (EXECUTE SEQUENTIALLY, VERIFY EVERY PHASE)

1. **Phase 1 — Pinned Tauri v2 Shell + Real Windows Drag-Out Proof-of-Concept:**
   - Scaffold Tauri v2 + Vite + React + Tailwind inside `D:\INSANE-FX`.
   - Implement slim 34px titlebar with working **Pin (Always-on-Top)** toggle, **Slim (370x760) / Expanded (860x740)** resize, **Target NLE** selector, and **Settings** modal with live `ffmpeg` + alpha codec capability probe.
   - Wire `@crabnebula/tauri-plugin-drag` with absolute item + PNG icon paths.
   - Verify `cargo check`, `tsc --noEmit`, `npm run build`, and a real unit/integration test confirming `.prfpset` and `.cube` drag artifacts materialize cleanly with valid non-zero output. Commit Phase 1.

2. **Phase 2 — Complete 12-Category Visual Catalogue (~185 Effects) & Zero-Heat Hover Preview Engine:**
   - Author all 12 JSON catalog files (`01` through `12`, ~185 unique validated effects) with accurate explanations, NLE tips, delivery tiers, and 2–4 parametric sliders each.
   - Implement strict catalog validator script (`npm run check:catalog`) ensuring 100% unique IDs, valid tiers, valid slider ranges, and all 12 categories populated.
   - Build Search, Favorites, Recents, Custom Presets, Sample Frame switcher (+ custom user frame upload), zero-heat hover-only previewer, and the slide-up **TweakDrawer**. Commit Phase 2.

3. **Phase 3 — Real Generators: `.cube` 3D LUTs, `.prfpset` XML, Probed Alpha Overlays & FilmCraft Bridge:**
   - Implement `lut_gen.rs`: mathematically valid 33x33x33 `.cube` LUT files reflecting live slider values (Brightness, Contrast, Saturation, Temperature, Tint, Sepia, Duotone, Invert, Solarize, Vintage, Cyberpunk, etc.).
   - Implement `prfpset_gen.rs`: valid Premiere/FilmCraft `.prfpset` XML with real Bezier keyframe curves reflecting live slider overrides (`intensity`, `speed`, `radius`).
   - Implement `overlay_gen.rs`: FFmpeg procedural generator producing real verified **ProRes 4444 (`yuva444p10le`) alpha `.mov`** (or probed VP9 alpha) AND **Screen-blend `.mp4`** overlays for Category 12 + Light Leaks/VHS/Grain/Audio Spectrum/Countdown/Timecode, plus the **Clip Lab** FFmpeg filter baker for Universal editors (Filmora/CapCut/Resolve).
   - Implement `filmcraft_bridge.rs` (authenticated `--control` TCP handshake with `FILMCRAFT_CONTROL_TOKEN` + 1-click Install to `/Effect Presets` + graceful offline fallback).
   - Build **SfxTab** with 5 FFmpeg-synthesized starter SFX (whoosh, riser, impact hit, click, glitch zap) + local folder browser. Commit Phase 3.

4. **Phase 4 — End-to-End Gravitas Verification, Launcher & Release Check:**
   - Run full automated verification suite (`tsc --noEmit`, `npm run build`, `cargo test`, `check:catalog`, and a real end-to-end smoke test) proving:
     a. A generated `.cube` file parses cleanly with valid `LUT_3D_SIZE 33` header and reflects non-default slider overrides.
     b. A generated `.prfpset` XML is well-formed and reflects non-default slider overrides (no hardcoded empty overrides).
     c. A procedural alpha overlay (`Countdown` or `Rain`) and an `Audio Spectrum` overlay render cleanly and pass `ffprobe` pixel-format/duration verification (verified real alpha channel, 0 orphan `ffmpeg` processes).
     d. A Clip Lab FFmpeg bake (`RGB Split` or `Camera Shake`) produces a valid playable `.mp4`.
     e. Cache purge clears `.cache/drag/` completely.
   - Create `D:\INSANE-FX\Launch-InsaneFX.bat` (launches the built Tauri release `.exe` if present, or runs cleanly with zero leftover terminals).
   - Print a concise **Verification Summary Table** (Pass/Fail per check, total effect count, alpha codec probed, folder size excluding `node_modules` and `target`) and make the final clean Git commit.
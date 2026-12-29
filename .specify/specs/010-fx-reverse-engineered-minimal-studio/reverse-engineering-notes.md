# Reverse-Engineering Notes — Effect.app / Envato MOGRT / Shader & Keyframe Architectures + INSANE-FX Root Causes

- **Spec:** `010-fx-reverse-engineered-minimal-studio`
- **Date:** 2026-12-20
- **Phase:** Step 1 — research only. **No application source code was edited.**
- **Deliverable:** this file only.
- **Tools used:** `playwright` (live browsing + DOM/CSS extraction), `chrome-devtools` (`new_page`, `evaluate_script`), raw HTTP `fetch` of GitHub README/source/manifest files, local source reading + an offline classifier script (`fx-classify.cjs`, reproducible copy inline in Appendix A).

> **Evidence convention**
> - `[LIVE]` = observed in a live browser session on the cited URL (DOM, computed style, visible text).
> - `[SRC]` = read from `D:\INSANE-APPS\INSANE-FX\src\...` at a cited line.
> - `[CALC]` = derived by the offline classifier or by arithmetic on observed values.
> - `[UNVERIFIED]` = could not be directly confirmed in this session; marked explicitly.
> - Everything from effect.app / Envato / GitHub is treated as *reference data* for **clean-room** UX and architecture study. No proprietary code, copy, imagery, presets or font files are to be reused; only generic, independently-implementable ideas are recorded.

---

## 0. Executive summary (read this first)

1. **effect.app's product idea** is "effect library as art direction": an `/explore` grid where every preset is a **named, art-directed look** (e.g. *Euphoria*, *Fight Club*, *Kodak Gold 200*, *Paper texture*) with its own thumbnail/video, its own before/after pair, and a small number of curated sliders. Under the hood it still exposes a very large parameter list (the loaded `Paper texture` effect renders **39 sliders** in the right panel), so their "art-directed / not buried in menus" promise lives at the **library level**, not in a 3–5 control panel. That is the gap our "minimal studio" can occupy.
2. **Envato MOGRT templates** sell the opposite trade-off: the pack is complex (4K, 1.9 GB, dozens of titles), but the editor experience is "drop the `.mogrt` in Premiere Pro's Essential Graphics panel and touch 3–5 controls" (text, colour, duration, speed). The complexity is *frozen into the template*; the user only sees the knobs that matter. This is the pattern to adopt for our preset cards/drawer.
3. **The three open-source architectures** agree on one shape: **a tiny pure function + a manifest of parameters + a host that supplies inputs and time**.
   - `pixijs/filters`: one self-contained filter per folder (shader + typed options with `@default` docs) that the host composes on the GPU.
   - `gl-transitions`: one `vec4 transition(vec2 uv)` function per transition, `progress` as the single time input, parameters declared in comment annotations and compiled into a JSON manifest.
   - `lottie-web`: a declarative JSON document of keyframed properties interpolated by one property engine with Bezier easing.
4. **INSANE-FX bug (a) — identical "same-same" previews** has four compounding causes, not one:
   - (a1) card hover only sweeps `parametric_sliders[0]` — **48 of 194 effects have no sliders at all** and a further few branches ignore the swept value, so their hover preview is a still image; several effects' first slider is not a visual amount (`seed`, `format`, `start_number`, `opacity`, `vertices`, …);
   - (a2) `applyEffect` dispatches on `id.includes(key)` substrings, so **194 effects collapse to 157 distinct kernel branches** (e.g. `glow_standard` & `glow_light_leak` share a branch; `keying_chroma`, `keying_ultra`, `keying_difference_mat` share one; `shadow_drop`, `shadow_outer`, `shadow_3d_shadow` share one);
   - (a3) the "distinct" sibling kernels are separated mostly by a few-percent `hash01(id)` brightness/tint bias — invisible at 320×180;
   - (a4) `MediaPreview` serves **one shared per-category `.webm`** for every card in a category (all 12 categories resolve to ~4–5 byte-identical clip sizes on disk), so an entire category plays the *same clip*.
   - Latent (not mounted): `EffectPreview.tsx` renders the **raw scene** while `previewing` is true, so if it were used, every hovered card would show the identical "before" frame.
5. **INSANE-FX bug (b) — "memory / WebGL crashes after hovering many cards"**: the codebase contains **zero WebGL** (`getContext("2d", …)` only, verified by grep). The crash is a Chromium/WebView2 **GPU-process / renderer memory exhaustion** caused by:
   - every preview canvas being created with `{ willReadFrequently: true }` → forced **CPU-backed** surfaces, 194 of them;
   - `effectCache` (cap 80, mixes 320×180 and 480×270) being thrashed by 24 frames per hovered card → only ~3 cards fit before full eviction + synchronous re-render;
   - `frameCache` (cap 60 × 640×360) storing a **new hover-keyed canvas for every hovered card**;
   - `MediaPreview` doing **base64 → bytes → Blob → object URL per card** (full copy of the clip per card, one `<video>` decoder per card, never-shared), plus a module-level `base64ByPreviewName` Map that **retains the base64 string forever**;
   - `PreviewThumb` running an **uncapped 60 fps** `requestAnimationFrame` loop that re-runs full CPU-image kernels (`getImageData`/`putImageData` over 57,600 px) on the main thread;
   - a module `hoverPreview.ts` that implements the intended 24–30 fps cap + single-active-card contract, but **is imported by nothing** (dead code);
   - `App` holding `hoverEffectId` state and `EffectCard` not being memoised → every hover re-renders the whole grid (194 cards) and re-runs `renderFrame` for the monitor hover key.
   - Fix direction (for Step 2): see §5.

---

## 1. effect.app — full reverse-engineering

### 1.1 Site map and feature inventory `[LIVE]`

Pages visited: `/features`, `/animate`, `/features/batch`, `/export-video`, `/explore`, `/?effect=paper-texture` (the editor), plus link extraction from `/features`.

**Positioning copy (`/features`)**
- H1: "GET THE EFFECT. SKIP THE SOFTWARE." — "VHS, MOTION BLUR, CRT, AND MORE. WORKS WITH IMAGES AND VIDEOS IN YOUR BROWSER."
- Hero pill list: `REALTIME EFFECTS • VIDEO SUPPORT • PRESETS`.
- "INSTANT RESULTS — EVERY TWEAK UPDATES LIVE, SO YOU SEE THE RESULT INSTANTLY AND EXPERIMENT IN SECONDS."

**Feature cards on `/features` (exact headings):**

| Feature card | What it claims |
|---|---|
| EXPORT VIDEO AND ANIMATIONS | Load hi-res images/videos, export in 4K |
| BATCH EDIT MULTIPLE IMAGES | Build look once, export whole set through it |
| DRIVE THE EDITOR WITH MCP | Agent connects over MCP; asks for a look and it applies real effects live |
| SAVE AND SHARE PRESETS | Create custom looks, save as presets |
| SEE ART-DIRECTED LOOKS LIBRARY | Curated preset collection; browse, tweak, learn |
| MAKE PHOTOS LOOK LIKE FILM | Film effects for photos/videos |
| ANIMATE EFFECTS WITH KEYFRAMES | Keyframe any parameter, save motion as preset, stack for unique looks |
| USE EFFECTS IN FIGMA | Apply effects to any frame inside Figma |
| TRY BROWSER EXTENSION | Send any image to the active session |
| GET EFFECTS IN YOUR POCKET | iOS beta |

**Trust pillars:** PRIVATE BY DESIGN (everything runs locally in the browser), ART-DIRECTED ("we cut the noise and keep what shapes the look. Enough range to explore, never buried in menus."), ALWAYS IMPROVING, SMALL TEAM.

**Plans:** FREE $0 (core editor + small exports), PRO $12/mo (watermark-free commercial exports), ANIMATE $20/mo (keyframes + longer motion exports), STUDIO $30/mo (high-volume desktop workflows + batch export).

**Integrations:** Figma plugin, Photoshop, After Effects plugin, MCP, Desktop app, Chrome extension, iOS.

### 1.2 `/explore` — library UX `[LIVE]`

- H1: `IMAGE & VIDEO EFFECTS LIBRARY`; sub: "EXPLORE CURATED EFFECTS AND PRESETS FOR BOTH IMAGES AND VIDEOS. CLICK ON AN EFFECT TO PREVIEW IT IN REAL-TIME."
- Top filter tabs (art-directed collections, not technical categories): `ALL`, `PRINT & PAPER`, `DRAWING & PAINTING`, `Y2K`, `FILM & TV`, `NEW PRESETS`.
- Then a **taxonomy of technical families** used for browsing: `PRESETS`, `ADJUST`, `COLOR`, `FILM`, `RETRO`, `GLITCH`, `PRINT`, `BLUR`, `DISTORT`, `OVERLAY` with items such as:
  - ADJUST: Color grading, Hue curves, Curves, Exposure, Hue/saturation, Color balance, Color matrix, Levels, RGB Gain, Color temperature, Contrast.
  - COLOR: Gradient map, Thermal, Threshold, Monochrome, Duotone.
  - FILM: Instant Film, Infrared Film, Classic Film, Halation, Film Grain, Black & White, Vintage Film, Star glow, Bloom, Vignette.
  - RETRO: Apple II, MacPaint, VHS, ASCII, Dither, CRT screen, NTSC, LED screen.
  - GLITCH: Pixel sort, Grid split, JPEG glitch, Frame drop, Modulation Glitch, RGB Shift, Stripe.
  - PRINT: Paper texture, Bevel, Paper cutout, Risograph, Ink bleed, Halftone screen, Paper scan, Emboss.
  - BLUR: Camera shake, Motion trails, Texture Blur, Depth of field, Circular blur, Motion blur, Radial blur, Zoom blur, Blur/sharp, Gaussian blur.
  - DISTORT: Crystal prism, Scatter, Displacement, Reeded glass, Elastic grid, Cubify, Ripple, Transform, Polar to rectangular, Pinch, Perspective, Swirl, Rectangular to polar.
  - OVERLAY: Text, Blob Tracker, Layer Mix, Noise.
- Preset names are **art-directed and human** (Shift, Abstract frames, Chromatic light streaks, Polaroid transfer, Abstract comics, Echo, Night vision, Printed Ink, Line halftone, Thermal scan, Twilight, Emulsion lift, Cotton halftone, Gritty risograph, Watercolor paper texture, Pink LED, Kaleidoscope, Smudged scan, Acid gradient, Prism streak, Neon split, Teal and peach, Figure in Blue, Vintage soft focus film, Old tape, Cyberpunk, Infrared pink, Acid dream, Washed green, Heatwave, Ascii cut, Polaroid 600, A Kind of Blue, Bubble type, Handheld Portra, KITSCH, Liquid lines, Damaged JPEG, Tile shift, Contour lines, JPEG compression, Old editorial, Scribble frames, CUTE FUNGUS, BVEL WAVE, Messy Desktop, Dot matrix, Tranquil, Glitch blur, Blue steel, Bad signal, Glass panes, Slow Shutter, Star burst, PS1, Wet paper, Grunge dither, Mixed media, Motion freeze, 1D, Light streaks, Sepia, Icy tones, Broken glass, Red lights, Luma pulse, Motion blur shake, Ghosts, Nokia 3310, Kodak Gold 200, Tonal compression, Thermal camera, Angelic, Radiant, Broken halftone, Screen DOF, Face spin, Bronze Vessel, Interlacing, Strobe, Crumpled paper, Folded paper, Tracing paper, TV, Marathon, High-tech low-Life, Modulation Dither, Type Distress I/II, Soft bleed cracks, MSX ASCII, Emboss dirt, RGB hatch, Digital Gobelen, ORB, Grunge, Static grain), credited to `EFFECT.APP` or community authors.

**Card anatomy (`[LIVE]`, extracted `outerHTML`):**
```html
<div class="card card--preset" role="button" tabindex="0"
     data-item-type="preset" data-ar="0.6666666666666666"
     data-favorited="false" data-item-name="Shift" data-item-key="shift">
  <div class="card__media">
    <img class="card__image" src="https://cdn.effect.app/shared/shift.jpg?v=…" alt="Preview of Shift">
    <img class="card__image card__image--orig" src="https://cdn.effect.app/shared/shift-orig.jpg?v=…">
    …
  </div>
  <div class="card__info"><div class="card__name">…</div><div class="card__author">…</div></div>
</div>
```
- **Two stacked images per card**: graded preview + `-orig` original → before/after reveal (hover / compare). `data-ar` drives aspect ratio (0.667 = 2:3 portrait for presets, landscape for others).
- **Video preview variant**: `<video class="card__image card__image--video" autoplay loop muted>` pointing at `https://cdn.effect.app/shared/<slug>.mp4?v=<epoch>` — i.e. **one dedicated short clip per effect/preset**, not one per category. 391 `<img>` and 31 `<video>` elements were present on the page (lazy `loading="lazy" decoding="async"`, responsive `srcset` through a CDN image resizer `width=400|640|853, quality=80, format=auto`).
- The page also pre-renders the full preset list for the editor (the `/?effect=…` route is the same SPA), which is why the editor body text contains the whole library.

### 1.3 Editor layout (`/?effect=paper-texture`) `[LIVE]`, measured at viewport 1036×647

| Region | Class (first tokens) | Measured rect (x, y, w, h) | Notes |
|---|---|---|---|
| Left rail | `.rail` | 0, 0, **56**, 647 | logo 40×40, `.rail__nav` buttons, `.rail__tabs` (4 tabs 40×40), `.rail__bottom` with `.rail__badge` |
| Library panel | `.previews-panel` | 56, 112, **310**, 527 | search + category tabs + cards |
| Layers panel | `.aside_layers` | 382, 8, 256, 56 header | header "LAYERS" + SAVE PRESET; body: layers list (`0:00.0 0:05.0`, `Paper texture`, row actions Settings / Hide / Duplicate / Delete, kind tag `Linear`) |
| Canvas stage | `.canvas-container` / `.canvas-screen` | centre | holds `.canvas-overlay.ui-overlay`, `.crop-overlay.ui-overlay` |
| Floating toolbar | `.toolbar` | bottom centre **319×58** | zoom `%`, **PNG**, **EXPORT** (`toolbar__export-group`, `export-button`, `export-button__recording-indicator`) |
| Right controls panel | `.aside_controls` | 772, 8, **256**, 631 | header: effect title (e.g. `PAPER TEXTURE`) + trail buttons (reset `aside_controls__button_rst`, etc.); body `.aside_controls__params` (scroll) |
| Animation timeline | `.aside_anim` (hidden until used) | bottom | `.tl-controls` (Play `#tl-play-btn`, Loop `#tl-loop-btn`), `.tl-ruler` with `.tl-ruler__mark` / `.tl-ruler__label` (0.5 s ticks 0 → 5 s), `.tl-scrubber`, `.tl-time__current` (`0:00.0`), `.aside_anim__handle` drag handle |
| Appearance options | header text | — | `APPEARANCE`, `DARK`, `COMPACT LAYOUT OFF`, `CONTROLS SIDE RIGHT` |

Layout takeaway: **rail → library → canvas (floating toolbar) → layers → inspector**, with the timeline as an *unhide-on-demand* bottom drawer only when a keyframe exists. The canvas owns centre stage; export lives in one floating pill.

### 1.4 Minimal parameter / slider anatomy `[LIVE]`

Exact DOM of one control (whitespace collapsed):
```html
<div class="param-control slider" style="--progress: 76.38888888888889%;">
  <div class="param-control__header">
    <label class="param-control__title">Grain direction</label>
    <button class="param-control__anim-btn" type="button" aria-label="Add animation keyframe">
      <svg class="param-control__anim-icon param-control__anim-icon--off">…</svg>     <!-- #icon-anim-keyframe -->
      <svg class="param-control__anim-icon param-control__anim-icon--add">…</svg>     <!-- #icon-anim-keyframe-add -->
      <svg class="param-control__anim-icon param-control__anim-icon--focused">…</svg> <!-- #icon-anim-keyframe-active -->
    </button>
    <input type="number" value="95" min="-180" max="180" step="1" style="width: 6ch;">
  </div>
  <div class="slider__range-wrapper">
    <input class="slider__range" type="range" min="-180" max="180" step="1" value="95" tabindex="0">
    <div class="slider__track"></div>
  </div>
</div>
```
Other control types in the same panel:
- **Dropdown**: `.param-control.dropdown` → `.dropdown__label` ("Blend") + `.dropdown__wrapper > button.dropdown__trigger[aria-haspopup=listbox]` → value text ("Normal") + chevron.
- **Colour**: `.param-control.color` → `.param-control__header` with label ("Paper color") + `<input type="color" value="#efeae6">`.
- **Frame/size panel** (`.frame-panel`): Size W / H, Aspect ratio presets `Original, Free, 1:1, 4:5, 4:3, 3:4, 3:2, 2:3, 16:9, 9:16`.

CSS facts (`[LIVE]` computed style + stylesheet rules):
- `.slider__range` is a native range input, `appearance: none`, **36 px** tall, ~246 px wide, transparent background; the visible fill is a separate `.slider__track` div driven by the inline CSS variable `--progress: <pct>%` on `.param-control.slider`.
- `.param-control__anim-btn`: 16×16, `opacity: 0` at rest, **revealed on `.param-control__header:hover`** and `:focus-visible`; hit area expanded with `::before { inset: -8px }`; when `.param-control__anim-btn--active` → `opacity: 1; color: var(--accent-keyframe)`.
- Three icon states off / add / focused are all in the DOM; only one `display: block` at a time (CSS swaps which `param-control__anim-icon--*` is shown) — zero layout shift, no icon font.
- Controls panel is a scroll container (`overflow: hidden auto`, thin scrollbar).
- `aside_controls[data-mode="effect"|"preset"]` switches between the effect inspector and the **preset** inspector (same component, two panels).

**Important observation for our spec:** loading the *Paper texture* effect in the live editor renders **39 visible `.slider` controls** (Opacity, Paper color, Ink, Sheet size, Grain direction, Seed, Fiber length, …). effect.app's "art-directed" minimalism is therefore in the **curation and naming**, not in a small parameter count. A deliberately small **3–5 control** panel per effect is still a differentiator (see §2).

### 1.5 Keyframe / easing UX `[LIVE]` + `[LIVE copy on /animate]`

- Every slider carries the hover-revealed **keyframe diamond button** (`.param-control__anim-btn`, `aria-label="Add animation keyframe"`, three icon states off/add/focused-active above). "Click the animate button on any value you want to move. Drop a keyframe, slide along the timeline, drop another with a different value."
- **Any parameter** can be animated: "Animate one value or twenty at once. Layer moving grain over a shifting blur over a pulsing glow…"
- **Easing is chosen per keyframe via right-click**: "Right-click a keyframe to set how it moves: **linear, sine, ease in-out, cubic, or elastic bounce**." `[LIVE]` the layer-actions row for a keyframe-kind layer exposes `Linear | Settings | Delete` — i.e. the segment/easing is shown as a small property on the keyframe row, default `Linear`, with a Settings popover to change it.
- **Timeline**: hidden `.aside_anim` bottom drawer with Play, Loop, ruler 0 → 5 s at 0.5 s major ticks, scrubber, and a current-time readout (`0:00.0`). Ruler ticks are real elements (`.tl-ruler__mark`), so scrubbing is DOM-measured, not canvas-only.
- **Animated presets**: "Save an animated look as a preset, then drop it on any image or video. Stack a few and the motions combine." So a preset = effect stack + keyframe tracks, and presets compose additively.
- **Export of motion**: "Export up to 4K", "Save your animation as a real video file".
- `[UNVERIFIED]` the exact easing-menu item list in the live editor was not opened (requires a keyframe on a loaded media item and a non-blocked session); the five curve names above come from the `/animate` feature page, the default `Linear` and the Settings/Delete row come from live DOM.

### 1.6 Presets `[LIVE]`

- `SAVE PRESET` button in the layers header (`aside_layers__header`) and `.aside_controls__button`.
- Preset save/publish modal (`.preset-edit-modal`, `.preset-publish-modal`): name field, cover image with `Capture from canvas` / `Remove cover` buttons, `Save preset`, `Skip`, `Publish to Community`, `Copy link`, `Unpublish`, `Submit to Community`.
- Preset library = the `/explore` catalogue; presets can be **stacked** (`Layer Mix`) and **saved as personal presets**.
- Each preset bundles: cover (graded + `-orig`), optional looping clip, parameter values, and optional animation.

### 1.7 Batch editing (`/features/batch`) `[LIVE]`

- Pitch: "BUILD THE LOOK ONCE. BATCH THE WHOLE SET. … SELECT THE WHOLE SET, CONFIRM ONCE, AND THE EXPORT RUNS WITHOUT YOU." (Studio plan.)
- Flow: **BUILD THE EFFECT STACK** on the canvas → **SELECT YOUR IMAGES** (Media panel; `Cmd`-click / `Ctrl`-click multi-select, `Shift`-click range) → **EXPORT THEM ALL** (Batch Export + confirm; runs unattended; **`Escape`** stops it).
- DOM hooks: `.media-panel__batch`, `.media-panel__batch-count`, `.media-tile`, `.media-tile__pick`, `.media-panel__grid`. The batch always uses "the stack that is on the canvas"; every image gets the same effects; batch is for images (video batch `[UNVERIFIED]`; FAQ asks "CAN I BATCH VIDEOS?").
- Variants: "ORIGINAL / VARIANT 1 / VARIANT 2 / VARIANT 3" preview strip; presets or an MCP agent can drive batches.

### 1.8 Live recording + export pipeline (`/export-video` + hidden export menu) `[LIVE]`

Export menu DOM (`.export-menu`, hidden until EXPORT is pressed), sections in order:

| Section | Options observed |
|---|---|
| `Export as • Pro only` | `Image` / `Video` (disabled/hidden for free state) |
| `Length` | `5s`, `10s` |
| `Format` | `MP4`, `WebM`, `Frames`, `PNG`, `JPEG` |
| `Frame Rate` | `24`, `25`, `30`, `50`, `60` |
| `Quality` | `Good`, `Better`, `Best` |

- `.export-button__recording-indicator` exists in the toolbar → **RECORD IN REAL TIME**: "Tweak parameters while recording to capture transitions and animated changes." This is the "live recording" mode: capture the canvas in real time as the user drags sliders rather than baking keyframes.
- Export page copy: "EXPORT UP TO 4K — Keep the details of the original footage."; "SAVE AS PNG SEQUENCE — frame-by-frame PNG sequences for lossless quality"; "ANIMATE STILLS — bring a static image to life with animated effects, then export as video"; "CHOOSE OUTPUT FORMAT — full control over frame rate and output format".
- `[UNVERIFIED]` the actual encoder implementation (MediaRecorder vs WebCodecs vs server) was not inspected; only the UI surface above was observed.

### 1.9 What to adopt vs. avoid (clean-room takeaways for INSANE-FX)

**Adopt (ideas only):**
1. **Art-directed naming + dedicated preview asset per effect** — each card must look different at a glance; never share one clip across a whole category.
2. **Before/after pair** on every card (graded + `-orig`) — it communicates *what changed* far better than a single still.
3. **Hover-revealed keyframe diamond** on each parameter header; invisible at rest, 3 icon states pre-mounted (no layout shift), accent colour var for active state.
4. **One-slider-one-number-input-one-track** control anatomy: label + numeric input + custom track (`--progress` CSS var). Cheap, accessible (native range + number), themeable.
5. **On-demand timeline drawer** that only appears when a keyframe exists; Play / Loop / ruler / scrubber / timecode.
6. **Single floating export pill** (zoom %, format, EXPORT) instead of a toolbar of menus; export options in one grouped popover.
7. **"Build once, export set"** batch mental model with `Escape` to stop and a visible batch count.
8. **Preset = stack + params (+ optional keyframes)**, saveable, shareable, stackable.

**Avoid:**
- 39 sliders per effect (effect.app's own gap) — our differentiator is ≤ 5 curated controls with an "Advanced" disclosure for the rest.
- Preset names/artwork copied from effect.app or Envato; reuse none of their assets or text.
- Category-level preview clips.

---

## 2. Envato Elements — MOGRT-compatible template UX pattern `[LIVE]`

**Listing page:** `https://elements.envato.com/video-templates/compatible-with-premiere-pro` — H1 "Premiere Pro Video Templates".
- **Filters**: Categories (`Broadcast Packages`, `Elements`, `Infographics`, `Logo Stings`, `LUTs`, `Openers`, `Product Promo`, `Titles`), Applications Supported (After Effects, **Premiere Pro**, Apple Motion, Final Cut Pro, DaVinci Resolve), **"Plugins: No plugins required"**, Resolution (720p, 1080p, 2K, 4K), plus a huge tag list (`3d logo intro`, `lower thirds`, `mogrt`, `slideshow`, …).
- Cards are a single autoplaying thumbnail + title + author (e.g. "Text Match Cut | MOGRT"), a video duration chip, and MOGRT pricing/licence badges.

**Detail page** `https://elements.envato.com/text-match-cut-mogrt-AXK23KJ`:
- Title pattern: `<Name> | MOGRT, Titles ft. <keywords> compatible with Premiere Pro`.
- **Attributes block**: `Resolution 3840 x 2160`, `File Size 1.9 GB`, `Application Supported: Premiere Pro`, `Required Plugin: None required`, licence.
- Description is written in **outcome language, not parameter language**: "Unleash impactful text reveals with this dynamic match cut animation template… Easily customize the text and integrate it into your next video…" — plus "Perfect for these creative pros:" and "use cases" bullets (keyword highlight transitions, fast typography intro, news-style recap).
- No mention of shader chains, keyframe curves, or node graphs: the buyer is told **what to change** (text) and **what result they get**.

**The MOGRT UX pattern (3–5 simple controls hiding a complex chain):**
1. **A frozen recipe**: all timing, easing, layering, animation curves, effects and transitions are baked by the template author.
2. **An "Essential Graphics" control surface** of ~3–5 exposed controls — typically:
   - **Text / Content** (one or a few text fields),
   - **Colour / Accent**,
   - **Duration / Length** or **Speed**,
   - **Media / Logo / Image** slot,
   - optional **Position / Scale**.
3. **Every exposed control is safe**: it maps to a curated range with a sensible default so the user cannot break the look.
4. **"No plugins required"**: the complexity is pure built-in software; the user installs nothing and learns nothing.
5. **One asset, many outputs**: drop into timeline, edit controls, done; the same recipe works for any footage length.

**How to translate to INSANE-FX "minimal studio" (recommendation, no code yet):**
- Each catalogue effect keeps its full engine parameter set internally but exposes **at most 5 "Studio Controls"** in the card/drawer:
  1. **Amount / Intensity** (one 0–100 primary slider, always first, always visually dominant),
  2. **Style / Variant** (dropdown picking the sub-look — replaces dozens of near-duplicate catalogue entries),
  3. **Colour / Tint** (optional color input or warm–cool slider),
  4. **Speed / Rate** (duration or animation speed; drives keyframe loop),
  5. **Blend / Mix** (how much of the effect over the original).
- The remaining parameters live behind a collapsed **"More controls"** disclosure, prefilled with the preset's tuned values; presets store those values so users never need to open it.
- Catalogue cards describe **outcome + use case** ("the look", "where to use it"), not parameter names.

---

## 3. GitHub shader / keyframe architectures — clean-room notes

### 3.1 `pixijs/filters` `[fetched raw README + GitHub API tree + src/glow]`

- **Repo shape:** monorepo of independent packages; `src/` top-level folders observed: `adjustment`, `advanced-bloom`, `ascii`, `backdrop-blur`, `bevel`, `bloom`, `bulge-pinch`, `color-gradient`, `color-map`, `color-overlay`, `color-replace`, `convolution`, `cross-hatch`, `crt`, `defaults`, `dot`, `drop-shadow`, `emboss`, `glitch`, `glow`, `godray`, `grayscale`, `hsl-adjustment`, `kawase-blur`, `motion-blur`, `multi-color-replace`, `old-film`, `outline`, `pixelate`, `radial-blur`, `reflection`, `rgb-split`, `shockwave`, `simple-lightmap`, `simplex-noise`, `tilt-shift`, `twist`, `zoom-blur`.
- **One filter = one folder**, each independently installable/importable (`pixi-filters/<name>`), so an app pays only for the filters it ships.
- **Typed options object with defaults**: `GlowFilterOptions` documents each uniform with JSDoc `@default` (`distance = 10`, `outerStrength = 4`, `innerStrength = 0`, `color = 0xffffff`, `alpha = 1`, `quality`, …). The filter class extends Pixi's `Filter` and builds a `GlProgram` from a **paired GLSL (`glow.frag`) + WGSL (`glow.wgsl`)** shader with a shared vertex shader from `../defaults`.
- **Composability:** filters are attached to display objects and chain through Pixi's `FilterSystem`; `padding`/`resolution`/`antialias` are part of the filter contract, letting effects that sample neighbours (blur/glow/displacement) declare the extra border they need.
- **Clean-room takeaway:** treat each effect as a *self-describing module* = `{ id, label, params schema (type, default, min, max, step, optional group), shader/passes, padding }`, registered in a flat registry; the host composes passes and may **declare neighbour-sampling padding**. Do not copy shader code or option names verbatim; re-derive from first principles.

### 3.2 `gl-transitions/gl-transitions` `[fetched raw README, spec section, API listing, DuotoneFade.glsl]`

- **Scale:** **482 `.glsl` files** in `transitions/` (verified via GitHub API), community-authored, translated to **SkSL, GLSL ES 3.00, WGSL, Metal, AGSL** and shipped for JS, WebGL/regl/gl-react, React Native Skia, Remotion, Swift/Metal, Android AGSL, Rust.
- **Spec v1 contract:**
  - A transition is GLSL ES 1.00 implementing **one pure function** `vec4 transition(vec2 uv)`; the host supplies the rest of the fragment shader (`precision`, `main()`, uniforms, the `getFromColor(uv)` / `getToColor(uv)` samplers, and the contextual `progress` in `[0,1]`).
  - `uv` runs `(0,0)` → `(1,1)` from bottom-left over the output; transitions must be **resolution-independent** (no `gl_FragCoord`, no `resolution` uniform); output is **straight (non-premultiplied) RGBA**; at `progress=0` only `from` is rendered, at `progress=1` only `to`.
  - Minimal example (fade): `return mix(getFromColor(uv), getToColor(uv), progress);`
- **Parameters are declared as annotations on `uniform` comments** and compiled into a per-transition manifest: `name`, `type` (`float`, `vec2/3/4`, `color`, `bool`, …), `default`, and when annotated `min`, `max`, `step`, `color`, `description`, plus header `tags`, `description`, and a `preview` progress value for still thumbnails (e.g. `DuotoneFade.glsl`: `uniform vec4 shadowInk; // = vec4(…); uniform vec4 highlightInk; // = …; // @range(0,1) uniform float contrast; // = 0.6; // @range(0,1) uniform float grain; // = 0.4;`).
- **Quality process:** CI compiles every translation and renders against the GLSL original, recording per-target compatibility in `compatibility.json`.
- **Clean-room takeaway:** the strongest model for INSANE-FX: **one tiny deterministic core per effect**, **`progress` (0→1) as the universal animation input**, an **annotation-driven parameter manifest** that the UI, presets and exporter all read from, and a **`preview` progress** for representative thumbnails. The manifest is the single source of truth for sliders, defaults and export.

### 3.3 `airbnb/lottie-web` `[fetched raw README, GitHub API trees, PropertyFactory.js head]`

- **Declarative document model:** Lottie plays **After Effects animations exported as JSON (Bodymovin)**; designers author in AE, the runtime renders natively. Data drives everything.
- **Player module layout (`player/js/`):**
  - `animation/`: `AnimationItem.js`, `AnimationManager.js` (+ worker overrides) — public playback API: `play`, `stop`, `pause`, `setSpeed`, `goToAndStop(value, isFrame)`, `setDirection`, `playSegments`, `setSubframe`, `destroy`, `getDuration(inFrames)`, global `lottie.play(name)` etc.
  - `utils/`: `PropertyFactory.js` (keyframe interpolation engine), `PolynomialBezier.js`, `bez.js`, `TransformProperty.js`, `DataManager.js`, `SlotManager.js`, `FontManager.js`, `asset_loader.js`, `imagePreloader.js`, `markers/`, `shapes/`, `text/`, `expressions/`, `effects/`.
  - `renderers/`: `BaseRenderer`, `SVGRenderer`, `CanvasRenderer`, `HybridRenderer` + `renderersManager` — **one document model, swappable back-ends**.
  - `elements/`, `effects/`, `mask.js`, `modules/`, `pooling/`, `3rd_party/BezierEaser`.
- **Keyframe evaluation (`PropertyFactory.js`):** value interpolation per property: find surrounding keyframes by frame/time, compute eased progress through `BezierEaser` (cubic bezier cubic-bezier(x1,y1,x2,y2) from AE keyframe handles), then interpolate (multidimensional arrays via typed `float32` arrays); supports hold keyframes, offsets, temporal easing and spatial bezier tangents for position paths; `setSubframe(true)` interpolates between authored AE frames on every `rAF`.
- **Clean-room takeaway:** separate **the animation document** (tracks of keyframes per property: frame/time, value, interpolation type, optional bezier handles) from **the evaluator** (pure function `(keyframes, time) → value`) and from **the renderer**. Our `animations.ts`/`keyframes.ts` already follow this split — keep it and make the evaluator shared by preview and export so they can never diverge.

### 3.4 Cross-repo synthesis (what "minimal studio" architecture should look like)

| Concern | Open-source precedent | INSANE-FX target shape |
|---|---|---|
| Effect unit | one folder per filter (pixijs/filters); one `transition()` per `.glsl` (gl-transitions) | one entry per **kernel** in a flat registry: id, human name, 1 primary `amount`, optional style enum, optional colour, optional speed; numeric `min/max/step/default`; representative `preview` progress |
| Time | `progress` 0→1 (gl-transitions); keyframed properties (lottie) | one universal `progress: 0..1` per effect + keyframe tracks evaluated by shared pure evaluator |
| Controls | typed options with `@default` (pixi); comment-annotated uniforms → manifest (gl-transitions) | manifest-driven UI: ≤ 5 curated controls + "More controls" disclosure; the same manifest feeds sliders, presets, export |
| Assets | per-preset poster/clip (effect.app) | one dedicated preview clip/pair **per effect/preset** (never per category), decoded once and shared |
| Rendering | GLSL + WGSL behind one typed wrapper (pixi); swappable renderers (lottie) | one rendering path for preview/export; if WebGL is used, a single shared context with a per-border padding contract; CPU fallback only for export verification |
| Playback | `AnimationItem` public API (lottie) | single "active preview" controller: one hover at a time, 24–30 fps cap, cancel on leave, destroy decoders |

---

## 4. INSANE-FX — root-cause analysis of the two reported defects

Scope inspected (read-only): `src/engine/previewEngine.ts`, `src/engine/renderFrame.ts`, `src/engine/hoverPreview.ts`, `src/engine/animations.ts`, `src/components/EffectCard.tsx`, `EffectPreview.tsx`, `MediaPreview.tsx`, `EffectGrid.tsx`, `EffectsPanel.tsx`, `App.tsx`, `TweakDrawer.tsx`, `PreviewMonitor.tsx`, plus the 12 catalogue JSON files and `%LOCALAPPDATA%\INSANE-FX\preview-cache\`.

Catalogue facts (`[CALC]`): **12 categories, 194 effects**; **48 effects have no `parametric_sliders`**; primary slider names are led by `radius` (13), `intensity` (12), `amount` (11), `speed` (4), `echo_count` (3), `frequency` (3), `bands` (5), `opacity` (3), `scale` (3), `distance` (3), plus single-use names like `seed`/`format`/`start_number`/`vertices`/`branches` that are not visual "amounts".

### 4.1 Bug (a): identical / "same-same" animation previews

#### Cause (a1) — hover animation sweeps only the first slider, and 48 effects have none

`src/components/EffectCard.tsx` lines 90–174 (`PreviewThumb`):
- `draw(progress)` copies every default slider then overwrites **only** `effect.parametric_sliders[0]` with `min + (max-min) * progress` (lines 125–130).
- The hover loop (lines 146–160) drives `progress` as a 1600 ms cosine ping-pong `0.05 → 1 → 0.05`, quantised to 24 steps (`Math.round(p * 24) / 24`), and calls `draw` every animation frame.

`src/engine/previewEngine.ts` lines 197–202 (`primaryT`):
```ts
const s = effect.parametric_sliders?.[0];
if (!s) return 0.7;                       // ← constant for the 48 slider-less effects
```
So for the **48 slider-less effects** (list in Appendix B) `primaryT` is always 0.7 → every frame renders the same picture → the "animation preview" is a static image. Examples: `color_invert`, `dist_perspective`, `dist_ripple_warp`, `glitch_datamosh`, `glitch_screen_tear`, `stylize_cartoon`, `stylize_sketch`, `stylize_negative`, all `shadow_*` bevel/mirror/extrude, `time_reverse`, `time_freeze_frame`, `transform_flip_horizontal`, `transform_flip_vertical`, …

Even among effects **with** sliders:
- The first slider is frequently **not** a visual amount: `seed` (Seed), `format`, `start_number`, `vertices`, `branches`, `particle_count` (generators), `top_left_x`, `pos_x`/`offset_x`, `key_color`/`target_color`, `highlight_color`. Sweeping them either does nothing visible or only shifts colour/position subtly.
- Several branches **ignore `t`/`vis` entirely**: `transform_flip_horizontal` / `transform_flip_vertical` use a constant `scale: 1.02`; `shadow_mirror` depends only on `hv > 0.5`; `keying.track_mat/garbage_mat` geometry is constant and only the checker fill/overlay alpha changes.
- Slider semantics are inconsistent: e.g. `color_invert` has no slider, `blur_gaussian` uses `radius 0..100 default 10`, `glow_*` uses `intensity`; the same visual property is named differently across categories, so a single sweep convention cannot fit all.

#### Cause (a2) — substring dispatch collapses 194 effects into 157 kernel branches

`src/engine/previewEngine.ts` lines 788–1177: `applyEffect()` does `const ku = (key, id) => id.includes(key)` and a long `if / else if` chain over the effect id. Offline classifier replication (`fx-classify.cjs`, Appendix A) — **194 effects → 157 distinct branches**:

| Category | effects | distinct branches | Colliding groups |
|---|---:|---:|---|
| blur_focus | 16 | 14 | `blur_direction` = `blur_motion`; `blur_radial` = `blur_zoom` |
| light_glow | 14 | 9 | generic ← `glow_standard`, `glow_light_leak`; flare ← `glow_lens_flare`, `glow_glint`, `glow_light_burst`; godrays ← `glow_volumetric`, `glow_god_rays`; aperture ← `glow_aperture`, `glow_lens_reflections` |
| color_correction | 23 | 20 | temperature ← `color_temperature`, `color_tint2`; colorize ← `color_colorize`, `color_false_colour`; pass/isolation ← `color_pass`, `color_isolation` |
| distortion_warp | 19 | 16 | barrel ← `dist_bulge`, `dist_fisheye`; chromatic ← `dist_chromatic_aberration`, `dist_rgb_split`; perspective ← `dist_perspective`, `dist_corner_pin` |
| glitch_digital | 16 | 14 | else ← `glitch_digital`, `glitch_signal`; mosaic/pixelate ← `glitch_mosaic`, `glitch_pixelate` |
| stylize_artistic | 19 | 16 | cartoon/comic ← `stylize_cartoon`, `stylize_comic_book`; sketch/pencil ← `stylize_sketch`, `stylize_pencil_sketch`; find_edges/edge_detect ← `stylize_find_edges`, `stylize_edge_detect` |
| noise_texture | 13 | 10 | grain(hash) ← `noise_film_grain`, `noise_gaussian`; scratches/dust/film_damage ← `noise_dust_scraches`, `noise_scratches`, `noise_film_damage` |
| transform_motion | 19 | 15 | zoom_in/grow; zoom_out/shrink; move/offset; motion_tile/replicate |
| shadow_outline | 13 | 10 | drop/3d/outer ← `shadow_drop`, `shadow_outer`, `shadow_3d_shadow`; long/extrude ← `shadow_long`, `shadow_extrude` |
| keying_masking | 14 | 9 | else-chromaKey(hash) ← `keying_chroma`, `keying_ultra`, `keying_difference_mat`; colour/color/compositing ← `keying_colour`, `keying_compositing`; object/alpha mask; track/garbage mat `keying_alpha_mask`, `keying_object_mask`, `keying_track_mat`, `keying_garbage_mat` |
| time_based | 12 | 8 | slow/fast motion; time_displacement/remapping; frame_blending/optical_flow; frame_echo/motion_trails |
| generators_vfx | 16 | 16 | all unique |

(Keying effects are always rendered over the dedicated `portrait-green` scene — `previewEngine.ts` line 1194 — so every keying card differs from other categories, but within keying the three generic ids are the same kernel.)

#### Cause (a3) — "distinct" siblings differ only by a hash-percent bias

Where ids do hit different sub-branches, the separation is often a tiny per-id constant, e.g.:
- `light_glow` generic branch: `glowOp(..., vis * (0.8 + hv * 0.4), ...)` + `pointOp(r * (1 + vis * 0.14), ...)` (lines 872–875) — `hv = hash01(id)` shifts strength by a few percent only.
- blur lens/defocus/smart/surface/focus: same Gaussian + brightness bias `1 + vis * (0.06 + hv * 0.2)` (lines 819–827).
- `distortion_warp` fallback: sign of `k1` from `hv > 0.55`; **`dist_mesh`/`dist_warp`/`dist_displacement`/`dist_turbulent` share the identical barrel map + wave warp** (lines 967–986); `dist_perspective` and `dist_corner_pin` are literally the same `transformOp` call.
- `noise_texture` fallback grain branch only differs by amplitude for `noise_gaussian` (line 1078).
- `color_correction` fallback `cdlOp` (line 941) — in the classifier this bucket is empty because every colour id matched an earlier key, but the branch exists as a catch-all.

At 320×180 CSS-scaled thumbnail size, a 6–20 % brightness/tint bias is barely perceptible, so the user reads these as "same-same".

#### Cause (a4) — one shared preview clip per category in `MediaPreview`

`src/components/MediaPreview.tsx` lines 20–33:
```ts
const CATEGORY_PREVIEW_NAMES: Record<string, string[]> = {
  blur_focus: ["blur-focus.webm", "blur_focus.webm"],
  light_glow: ["light-glow.webm", "light_glow.webm"],
  color_correction: ["color-grade.webm", "color-correction.webm", "color_correction.webm"],
  …
};
const DEFAULT_PREVIEW_NAMES = ["default.webm", "scene-city.webm", "preview.webm"];
```
`resolveCategoryPreview(effect.category)` (lines 48–57) returns the **first cached file for the category** — the effect id is never part of the lookup. Every card in `blur_focus` (16 cards) therefore plays `blur-focus.webm`.

Disk evidence `[CALC]` from `%LOCALAPPDATA%\INSANE-FX\preview-cache\` (37 files):

| bytes | files |
|---:|---|
| 1 226 510 | `animation`, `clip-space`, `color-grade`, `color_correction`, `generators_vfx`, `preview`, `scene-landscape`, `shadow_outline`, `stylize`, `stylize_artistic`, `time` |
| 849 639 | `concat-tree.json` (not a clip) |
| 427 403 | `blur-focus`, `blur_focus`, `clip-studio`, `distortion`, `distortion_warp`, `keying_masking`, `noise`, `noise_texture`, `scene-portrait` |
| 306 477 | `clip-city`, `default`, `glitch`, `glitch_digital`, `keying`, `light-glow`, `light_glow`, `motion`, `particles`, `scene-city`, `time_based`, `transform_motion` |

Only **four distinct clip sizes** across 34 video files (several categories are byte-for-byte duplicates under different names, e.g. `blur-focus.webm` and `blur_focus.webm` are both 427 403 bytes, `light_gold`/`light-glow`/`motion`/`keying` all 306 477). So the internet-preview path shows the **same footage for an entire category**, and for a large part of the catalogue the same 4 clips.

#### Cause (a5, latent) — `EffectPreview.tsx` draws the raw "before" scene on hover

`src/components/EffectPreview.tsx` lines 56–66:
```ts
const src = previewing
  ? renderRawScene(scene, 320, 180)   // ← identical raw scene for every effect
  : renderEffectCanvas(effect, scene, defaultSlidersOf(effect), 320, 180);
```
If `EffectPreview` is ever mounted, hovering any card shows the **raw sample scene**, identical for every card. Grep shows it is currently **not mounted** (only `import type { SampleScene }` in `EffectCard`, `EffectGrid`, `EffectsPanel`, `TweakDrawer`, `App`), so it is a latent trap rather than the active cause.

#### Cause (a6) — silent kernel failure falls back to the raw scene

`renderEffectCanvas` catches any exception and redraws the untouched raw scene (`previewEngine.ts` lines 1205–1211), and `PreviewThumb.draw` swallows exceptions (lines 131–137). Any kernel that throws therefore renders the **same untouched scene** as the "before" state, indistinguishable across effects.

**Summary for (a):** the "same-same" preview is over-determined — category-shared clips (a4) + primary-slider-only sweep on 48 slider-less effects (a1) + substring-collapsed kernels (a2) + hash-only sibling differences (a3) + raw-scene fallbacks (a5/a6). Fixing only one of these will not remove the symptom.

### 4.2 Bug (b): memory / "WebGL" crashes after hovering multiple cards

**First correction of the premise:** there is **no WebGL anywhere in `src/`** — all rendering is Canvas 2D (`grep getContext(` yields only `"2d"` contexts: `EffectCard.tsx:123`, `EffectPreview.tsx:59`, `previewEngine.ts:52/558`, `renderFrame.ts:63`, `TweakDrawer.tsx:190`, `PreviewMonitor.tsx:33/141`, `AnimationsPanel.tsx:50`). The user-visible crash ("WebGL context/GPU process crashed", tab unresponsive, black canvases) is WebView2/Chromium's **GPU-process memory exhaustion / renderer OOM**, caused by the 2D surface + decoder load below. `[SRC]`

#### (b1) 194 unvirtualised cards, each with a CPU-backed canvas and a resolver

- `EffectGrid.tsx` lines 49–70 maps **all** effects to `EffectCard` with no windowing/virtualisation. `PreviewMonitor` + `TweakDrawer` render additional canvases (640×360, 480×270).
- `EffectCard`'s `PreviewThumb` creates a 320×180 `<canvas>` and a **`getContext("2d", { willReadFrequently: true })`** per card (`EffectCard.tsx:123`). `willReadFrequently` tells Chromium to keep the canvas in **CPU (software) memory** and disable GPU acceleration for it. 194 × 320×180×4 B ≈ **44.7 MB** of CPU-backed surface just for card thumbnails, created as the grid scrolls (IntersectionObserver root margin 240 px) and **never released** (no `width = 0`/context loss on unmount; the canvases die only when React unmounts the card — which for a single-page grid is never). `[SRC]`/`[CALC]`
- Every card also mounts `MediaPreview`, which calls `resolveCategoryPreview(effect.category)` per card (deduplicated only at the `cache_get` promise level).

#### (b2) Per-card blob + base64 → bytes → Blob copies, and a forever-growing base64 cache

`MediaPreview.tsx`:
- Line 38: `const base64ByPreviewName = new Map<string, Promise<string | null>>();` — **module-level, never cleared**. Every category name tried (including misses returning `null`) stays in the Map, and every hit keeps the **full base64 string** (1.23 MB clip → ~1.64 MB JS string, ~3.3 MB as UTF-16) for the lifetime of the page.
- Lines 65–76 `blobUrlFromBase64`: `base64ToBytes(base64)` allocates a `Uint8Array`, then `new ArrayBuffer(bytes.length)` + `.set(bytes)` allocates a **second full copy**, then `new Blob([buffer])` wraps it. Called **once per card** — the URL is not shared across cards with the same category.
- Net effect: for a category clip of ~0.5–1.2 MB, all cards in that category each hold their own Blob copy and their own `<video src=blob:…>`. Across ~194 cards the duplicated bytes are on the order of **130–200 MB**, plus base64 strings retained in the module Map.
- Each mounted card's `<video>` is a **separate media pipeline / decoder instance**; even `preload="metadata"` creates a decoder, and hover `play()` creates decoding threads. Chromium has a small limit on concurrent hardware decoders (commonly ~8–16); the rest fall back to software decode or fail. Hovering across many cards starts/rewinds many videos in quick succession (lines 189–204 `video.play()` / `pause()` + `currentTime = 0`) while none are destroyed → decoder churn and GPU/compositor memory spikes. This is the most likely trigger of the "crash after hovering N cards" report.
- Blob URLs are only revoked when a card unmounts or its media changes (lines 181–185), which for the grid means never during a session. `[SRC]`/`[CALC]`

#### (b3) Hover loop is **uncapped 60 fps** and thrashes a cache sized for ~3 cards

- `EffectCard.tsx` lines 146–160: `requestAnimationFrame(tick)` calls `draw()` on **every** frame; no delta check, no 24–30 fps cap, no `document.hidden` check.
- Each `draw` invokes `renderEffectCanvas` → cache key `id|scene|WxH|params`. With 24 quantised progress steps, **each hovered card inserts up to 24 new cache entries** (and each miss runs the full kernel chain synchronously). `CACHE_CAP = 80` (`previewEngine.ts:33`) → the cache holds **~3 cards' worth of hover frames**; by the 4th card everything is evicted and every frame re-renders from scratch. Hovering across the grid near-guarantees 100 % miss rate after the first few cards.
- Heavy kernels run per frame on the main thread: `gaussianBlur` (sigma up to 12, separable kernel 37 taps × 2 passes) over 57,600 px; `pointOp`/`cdlOp`/`glitchOp` call `getImageData` + `putImageData` (full-frame readback) per frame; `pixel_sort` sorts rows per frame (lines 993–1005). `[SRC]`
- A shared module-level `tempA`/`tempB` pair plus `snapshotOf` (`previewEngine.ts:36–37, 225–230`) is reused across 320×180 (cards), 480×270 (TweakDrawer) and 640×360 (PreviewMonitor) callers; when sizes differ the canvas is resized (`c.width = w`), which **reallocates and clears** the backing store — heavy churn when card hover and the monitor/drawer alternate sizes.

#### (b4) `frameCache` grows a new canvas per hovered card

`renderFrame.ts` lines 133–136 / 467–479: `FRAME_CACHE_MAX = 60`, key = `${revision}|${hover ?? ""}|${frame}|${width}x${height}`. The PreviewMonitor renders at **640×360** (`PreviewMonitor.tsx` lines 320–321). Hovering card A then card B inserts a new **~0.92 MB** canvas per distinct hovered effect (`hover` is part of the key). 60 entries ≈ **55 MB** of canvases dedicated mostly to one-off hover frames; meanwhile the 8-slot `pool` (`POOL_MAX = 8`) is fine. `[SRC]`/`[CALC]`

#### (b5) Every hover re-renders the entire grid

- `EffectsPanel.tsx` passes `onHoverChange={onHover}` → `App.handleHover` → `setHoverEffectId(id)` (`App.tsx:287–294`). `hoverEffectId` is App state → **App re-renders on every mouse-enter/leave**, passing new props into `EffectsPanel` → `EffectGrid` → all 194 `EffectCard`s. No `React.memo` exists on `EffectCard`/`EffectGrid`/`MediaPreview`/`PreviewThumb` (grep `React.memo|memo(` finds none). So each hover re-renders 194 cards × (~12 elements each) + 194 `MediaPreview` effect hooks + 194 `PreviewThumb` effect hooks; `MediaPreview`'s hover effect runs on every re-render for every card (cheap no-op when not previewing, but still a `pause()` + `currentTime = 0` write).
- `handleHoverWarm` also fires per hover (`App.tsx:472`) and `onHoverWarm` is passed to the grid.

#### (b6) Dead "zero-heat" module

`src/engine/hoverPreview.ts` (126 lines) implements exactly the intended contract: single `activeCardId`, `activatePreview` deactivating the previous card, a **30 fps cap** (`if (delta > 33)`), `deactivatePreview` cancelling the rAF. **Nothing imports it** (grep across `src/` shows no importers; `EffectCard` implements its own uncapped loop instead). Its `updatePreview` is also a stub that only sets `opacity 0.8` / `transform scale(1)`. This is dead code that misleads maintenance and hides the missing cap.

#### (b7) Smaller allocators

- `silhouetteCanvas()` (`previewEngine.ts:632`) allocates **a new canvas** on every shadow/outline call (not pooled) — per frame while hovering shadow/outline cards.
- `renderEffectCanvas` creates a new `out` canvas per cache miss; each cached canvas keeps a 2D context alive.
- `TweakDrawer` renders 480×270 on every slider change (coalesced) into the same `effectCache` (cap 80 → up to ~41 MB if all entries are drawer-size).
- `EffectPreview`/`PreviewThumb` use `IntersectionObserver` once per card (194 observers until they fire, then disconnected) — acceptable, but combined with the above contributes to GC churn.

#### Memory ledger (order-of-magnitude `[CALC]`)

| Holder | Count | Size each | Total |
|---|---:|---:|---:|
| `effectCache` mixed 320×180 / 480×270 | ≤ 80 | 0.23–0.52 MB | 18–41 MB |
| `frameCache` 640×360 | ≤ 60 | 0.92 MB | ~55 MB |
| Card `<canvas>` surfaces (CPU-backed) | 194 | 0.23 MB | ~45 MB |
| Per-card Blob copies of category clips | ~194 | 0.31–1.23 MB | ~60–240 MB |
| Module `base64ByPreviewName` strings | ~12–24 | ~1.6–3.3 MB | ~20–60 MB |
| `<video>` decoders (one per mounted card) | up to 194 | decoder + textures | not linearly bounded → **crash trigger** |
| JS heap (`performance.memory` is only ~15 MB *before* media/cards are interacted with) | — | — | grows fast |

**Summary for (b):** the crash is a resource-accumulation bug, not a GPU shader bug: per-card media copies + one decoder per card + CPU-backed canvases + uncapped re-render loops + cache sizes that multiply on every hover. The right fix is architectural (one shared preview pool, one active hover controller, shared decoded media, release on leave, virtualise cards), not a band-aid.

---

## 5. Step 2 blueprint (recommendations only — no code changed)

Ordered by impact/effort; to be turned into `spec.md` / `plan.md` / `tasks.md` in Step 2.

### 5.1 Preview system ("same-same" fix + crash fix together)

1. **One active hover controller** (revive the intent of `hoverPreview.ts`): module/store holds `activePreviewId`; entering a card starts one loop capped at **24–30 fps** (timestamp accumulator, `document.visibilityState` guard), leaving cancels it; duration ~1.6–2.0 s ping-pong on a **normalised `progress` 0→1**; never more than one animated card at a time. Do not put `hoverEffectId` into App-level state that re-renders the grid — use a tiny external store with per-card subscription (or `React.memo` on `EffectCard` and stable callbacks).
2. **Per-effect preview identity**: every effect gets its **own** preview clip/poster pair (`<effect-id>.webm` + `<effect-id>-orig.jpg`), generated offline per effect from its own kernel at a showcase `progress` (like gl-transitions' `preview` field) — eliminate the category→clip map. Until a clip exists, fall back to the live canvas render, never to the raw scene.
3. **Shared preview media**: decode each clip **once** into one shared `Blob`/`objectURL` (or one `<video>` pool of 1–2 elements whose `src` is swapped); revoke nothing that is still referenced; bound any base64 Map with an LRU and drop the string after creating the Blob. At rest, show a static poster `<img>` (no `<video>` decoders until hover) — zero idle CPU as the project rules require.
4. **Virtualise the grid** (or cap mounted cards to viewport ± 2 rows) and **destroy** off-screen card canvases (`canvas.width = 0; canvas.height = 0;` on unmount/hide) and close `ImageBitmap`s.
5. **GPU-first rendering**: move kernels to a **single shared WebGL2 context** (one canvas, redraw the hovered card region via scissor/blit) with a typed filter registry (pixi/gl-transitions pattern) and **explicit padding per effect** (blur/glow need neighbour taps); keep Canvas2D only as a deterministic export fallback. If staying on CPU for now: stop passing `willReadFrequently: true` to display canvases (only to readback canvases), use `OffscreenCanvas`/worker for heavy kernels, and `createImageBitmap` for transfers.
6. **Cache policy**: key hover frames by `effectId|scene|progressStep` with a per-effect cap (e.g. 24) and LRU by card, not one global 80; keep `frameCache` hover entries out of the long-lived monitor cache (or cap hover frames at a handful); cache `renderRawScene` once per scene (already cached); make `silhouetteCanvas` use the existing pool.
7. **Remove dead/misleading code**: `hoverPreview.ts` stub loop or wire it in; `EffectPreview.tsx` raw-scene-on-hover behaviour if kept.

### 5.2 Minimal control model (the "3–5 controls" studio)

- Every effect manifest exposes `studioControls` (subset + order of the full param schema), default: `amount` (primary 0–100), `style` (optional enum), `colour` (optional), `speed` (optional), `mix` (0–100). `PreviewThumb`/drawer sweeps the **primary `amount`**; the "More controls" disclosure reveals the rest.
- Manifest-driven: one JSON/TS registry entry per effect (`id`, `name`, `outcome`, `category`, `controls`, `previewProgress`, `kernel`) feeding cards, drawer, presets and exporter — the gl-transitions `params` + pixi `Options` pattern.
- Replace substring dispatch with explicit `kernel` ids in the manifest so two catalogue entries can never silently share a branch; where variants are genuinely the same kernel, collapse them into one entry with a **Style** dropdown instead of two cards.

### 5.3 Keyframe / easing / presets / batch / export (effect.app parity targets)

- **Keyframe UX**: hover-revealed diamond on each control header (3 pre-mounted icon states, `--accent-keyframe` active), on-demand bottom timeline drawer with Play/Loop/ruler/scrubber/timecode, right-click (or Settings on the keyframe row) to pick per-keyframe easing: Linear / Sine / Ease In-Out / Cubic / Elastic Bounce (align with `animations.ts` groups and `keyframes.ts` `interpolate`).
- **Presets** = effect stack + parameter values + optional animation tracks; save/share, stackable; before/after cover.
- **Batch**: "build the stack once → multi-select media → Batch Export (confirm, `Esc` to cancel)".
- **Export**: one floating export pill with destination (Image / Video), format (MP4 / WebM / PNG sequence), fps (24/25/30/50/60), length (5 s / 10 s / custom), quality (Good/Better/Best); Real-time recording mode indicator; 4K stills sequence; NLE alpha exports follow the project's FFmpeg alpha rules (ProRes 4444 fallback, H.264 screen/add `.mp4`).

### 5.4 Open questions to settle in Step 2

- Should the studio go **WebGL2-first** now (bigger change, fixes both defects structurally) or keep Canvas2D with worker offload for this milestone? (Recommendation: WebGL2 shared context for hover/scrub preview; keep CPU kernels as the golden reference for export parity tests.)
- Who authors per-effect preview clips: generated at build time from the golden CPU kernel (deterministic) or at first run? (Recommendation: build-time script → `.cache/previews/<effect-id>.webm` + `-orig.jpg`.)
- Catalogue collapse: how many of the 194 entries become "Style" variants of a smaller set (target ~40–60 kernels)? Needs a mapping table in `plan.md`.

---

## Appendix A — Offline classifier (reproducible)

Script saved at `C:\Users\ariya\AppData\Local\Temp\opencode\fx-classify.cjs` (outside the repo; not app source). It loads `src/catalog/*.json`, mirrors `applyEffect`'s `id.includes(key)` branch **in code order** for every category, and prints per-category distinct-kernel counts + collision groups + slider-less list. Key results are reproduced in §4.1 (a2) and Appendix B.

## Appendix B — The 48 catalogue effects with no `parametric_sliders` `[CALC]`

`color_invert, dist_displacement, dist_mesh, dist_warp, dist_perspective, dist_ripple_warp, glitch_datamosh, glitch_screen_tear, glitch_frame_skip, stylize_cartoon, stylize_sketch, stylize_pencil_sketch, stylize_watercolor, stylize_oil_painting, stylize_emboss, stylize_find_edges, stylize_edge_detect, stylize_brush_strokes, stylize_roughen_edges, stylize_comic_book, stylize_negative, stylize_crosshatch, noise_grunge, noise_scratches, noise_film_damage, noise_grain_flicker, noise_texture_overlay, noise_displacement, transform_flip_horizontal, transform_flip_vertical, transform_auto_reframe, transform_motion_tracking, transform_stabilization, shadow_bevel, shadow_extrude, shadow_mirror, shadow_alpha_glow, keying_alpha_mask, keying_track_mat, keying_face_mask, keying_rotoscoping, keying_compositing, time_remapping, time_reverse, time_freeze_frame, time_frame_blending, time_optical_flow, time_time_displacement`

## Appendix C — Source references (file:line)

| Topic | Location |
|---|---|
| hover rAF loop, 24-step cosine sweep, primary slider only | `src/components/EffectCard.tsx:90–174` |
| `willReadFrequently` per-card canvas | `src/components/EffectCard.tsx:123` |
| hover/leave state + callbacks | `src/components/EffectCard.tsx:293–301` |
| grid maps all effects, no memo/virtualisation | `src/components/EffectGrid.tsx:49–70` |
| `onHoverChange={onHover}` wiring | `src/components/EffectsPanel.tsx:194–195` |
| App `hoverEffectId` state + `handleHover` | `src/App.tsx:224, 287–294, 617–647` |
| `hoverPreview.ts` 30 fps cap (imported by nobody) | `src/engine/hoverPreview.ts:1–126` |
| raw-scene-on-hover latent bug | `src/components/EffectPreview.tsx:56–66` |
| category→clip map, base64 Map, per-card Blob | `src/components/MediaPreview.tsx:20–76, 160–204` |
| video play/pause/rewind on hover | `src/components/MediaPreview.tsx:189–204` |
| `CACHE_CAP = 80`, `tempA/tempB`, `hash01`, `primaryT` | `src/engine/previewEngine.ts:33–50, 63–68, 197–202` |
| `applyEffect` substring dispatch | `src/engine/previewEngine.ts:788–1177` |
| silent fallback to raw scene | `src/engine/previewEngine.ts:1205–1211` |
| `renderEffectCanvas` cache key + LRU | `src/engine/previewEngine.ts:1186–1220` |
| `FRAME_CACHE_MAX = 60`, `POOL_MAX = 8`, hover key | `src/engine/renderFrame.ts:8–13, 89–136, 435–479` |
| PreviewMonitor 640×360 | `src/components/PreviewMonitor.tsx:141–148, 317–321` |
| TweakDrawer 480×270 | `src/components/TweakDrawer.tsx:184–194, 490–491` |
| animation evaluator data shape | `src/engine/animations.ts:1–60` |

## Appendix D — Live-session evidence log

| URL / target | Tool | What was captured |
|---|---|---|
| `https://effect.app/features` | playwright | headings, nav links, feature-card copy, plans, pillars, changelog titles |
| `https://effect.app/animate` | playwright | animation feature copy: any parameter, curve names (linear, sine, ease in-out, cubic, elastic bounce), save/stack presets, export |
| `https://effect.app/features/batch` | playwright | 3-step batch flow, Ctrl/Shift-click, Escape to stop, Studio plan, media-panel hooks |
| `https://effect.app/export-video` | playwright | output format, 4K, PNG sequence, live recording, animate stills |
| `https://effect.app/explore` | playwright | collection tabs, taxonomy, 150+ preset names, `.card` outerHTML, stacked `card__image` + `card__image--orig`, `card__image--video` per-slug mp4 on CDN, lazy loading |
| `https://effect.app/?effect=paper-texture` | playwright | 39 visible sliders, exact `param-control` DOM, slider/anim-btn CSS, layout rects (rail 56, previews 310, controls 256, toolbar 319×58), layers/controls headers, hidden export menu sections, hidden timeline DOM (`tl-*`), media/frame panels |
| `https://effect.app/?effect=paper-texture` | chrome-devtools (`new_page`, `evaluate_script`) | page loads in Chrome DevTools; only a 34×34 `<canvas>` in DOM at rest; WebGL/WebGL2 available in browser; JS heap ~15 MB used before interaction; 40 scripts; console shows one 401 (unauthenticated API) |
| `https://elements.envato.com/video-templates/compatible-with-premiere-pro` | playwright | title, filters (categories, applications, no plugins, resolution), MOGRT card names |
| `https://elements.envato.com/text-match-cut-mogrt-AXK23KJ` | playwright | attributes (3840×2160, 1.9 GB, Premiere Pro, no plugin required), outcome-oriented description, "Perfect for these creative pros", use-case bullets |
| `raw.githubusercontent.com/pixijs/filters/main/README.md` + GitHub API `src/` + `src/glow/GlowFilter.ts` | fetch | 38 filter folders, typed options with `@default`, GLSL+WGSL pair, defaults vertex shader |
| `raw.githubusercontent.com/gl-transitions/gl-transitions/master/README.md` + API `transitions/` + `DuotoneFade.glsl` | fetch | spec v1 (`transition(vec2 uv)`, `progress`, straight RGBA, resolution-independent, `getFromColor/getToColor`), 482 `.glsl`, comment-annotated uniforms/params, `preview`, cross-compiled targets + CI compatibility |
| `raw.githubusercontent.com/airbnb/lottie-web/master/README.md` + API `player/js/*` + `PropertyFactory.js` | fetch | declarative Bodymovin JSON, renderers (SVG/Canvas/Hybrid), `AnimationItem` API, `PropertyFactory` keyframe interpolation with `BezierEaser` |
| `%LOCALAPPDATA%\INSANE-FX\preview-cache\` | shell listing | 37 files, 4 distinct clip sizes, category-duplicate names |
| `D:\INSANE-APPS\INSANE-FX\src\**` | read/grep | all file:line references in Appendix C |

## Appendix E — Explicitly unverified in this session

- The live easing popover contents inside the effect.app editor (curve names taken from `/animate` copy; live DOM only confirmed `Linear | Settings | Delete` on a keyframe layer row and the 3-state animate button).
- Internal export encoder of effect.app (MediaRecorder vs WebCodecs vs server) — only the export-menu UI and marketing copy were observed.
- Whether effect.app's own canvas uses WebGL/OffscreenCanvas/workers internally (only a 34×34 canvas exists in the DOM at rest; rendering pipeline not inspected).
- Envato's exact "Essential Graphics" control count per template (the detail page does not list controls; the 3–5 control pattern is the documented Premiere Pro MOGRT/Essential Graphics workflow and the listing's "Easy to customize / no plugins" positioning).
- The INSANE-FX crash was not reproduced live in a browser in this session; root cause is established from source inspection + arithmetic on observed cache/canvas/media sizes, and should be confirmed with a live DevTools memory/task-manager trace during Step 2 before/after the fix.

# Spec 005 — React #310 Fix, Layout Rebuild, Real Previews, Dark Theme

## Root causes (audit evidence, this session)

- RC1 **#310 hooks bug:** `TweakDrawer.tsx:219` calls `useRef` inline in JSX
  (`ref={useRef(...)}`) *after* the early return at line 213. With
  `effect === null` the hook never runs; selecting an effect renders content
  and the hook count grows → React error #310 (caught by the 004 ErrorBoundary).
  Pre-existing since the original drawer; the 004 null-guards exposed it.
- RC2 **310px-era layout:** `App` renders everything inside a fixed 370px
  (860px expanded) left panel; wider windows leave the right side empty.
  `EffectGrid` uses `display:grid` with no template → single column.
- RC3 **Dead card component:** `EffectGrid` imports `EffectCard` but renders
  its own items (gray ✨ box, raw `effect.category` slug, bare buttons).
  `EffectCard` (with hover-preview engine) is unused; both show placeholders.
- RC4 **Search/filter wiring broken:** `SearchFilterBar` input never updates
  its local query (only notifies App, whose state is never applied to the
  grid — App passes raw `ALL_EFFECTS`); mood chips notify nobody (App never
  passes `onMoodSelect`); NLE buttons set React state but never the module
  `setNleMode`, so mode labels never change.
- RC5 **No Tailwind pipeline:** tailwindcss/postcss are in package.json but
  there is no tailwind/postcss config and no CSS entry — class-based styling
  never compiled. Codebase standard is inline style objects; keep it.

## Requirements

- R1: Wrapper-pattern TweakDrawer (`if (!effect) return null` outer guard +
  `TweakDrawerContent key={effect.id}` with every hook unconditional,
  `drawerRef` hoisted). Audit confirms no other conditional/post-return hooks
  in src/ (static grep + reads).
- R2: App shell: full-width top header (title, NLE segmented control wired to
  `setNleMode`, Sample Footage select, pin toggle), 260px sidebar (search,
  mood pills wrapped, categories, tabs), main grid area filling the rest.
- R3: Filtering actually applied in App (search text, category, tab incl.
  favorites, mood keywords); SearchFilterBar input keeps local+parent sync.
- R4: `EffectGrid` renders real `EffectCard`s; grid uses
  `repeat(auto-fill, minmax(220px, 1fr))`, zero horizontal overflow.
- R5: `EffectPreview` component: 4 procedural SVG scenes (portrait/city/
  landscape/motion) + per-effect CSS/SVG filters & overlays (blur/glow/color/
  distortion/glitch/stylize/noise/transform/shadow/keying/time/generators),
  hover = before/after, no placeholder/sparkle. Scene select updates all cards.
- R6: Dark studio theme end-to-end (header/sidebar/cards/drawer/ErrorBoundary,
  window+body bg #0b0f14); readable category labels via `getCategoryName`;
  polished Copy/Reveal/favorite controls; drawer = right-side panel synced
  to App `tweakOpen` (fixes isExpanded previously wired to panel-expand state).
- R7: Window defaults 1200×760, minWidth 400; preservation — catalog,
  generators, commands, drag, preset propagation, custom-protocol packaging.

## Acceptance

Mirrors FX contract (005) incl. CDP Checks 1–5 (clean load, geometry,
previews/screenshot, #310 click-through null→effect→effect→null→effect +
search/category/mood/sample/NLE interactions, clean shutdown).

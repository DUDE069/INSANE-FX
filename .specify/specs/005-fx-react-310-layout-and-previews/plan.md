# Plan 005 — FX #310, Layout, Previews, Dark Theme

## Order

1. Finish audit reads: SearchFilterBar tail (styles/tabs/results), SfxTab hook
   region, EffectEntry fields, hoverPreview engine surface.
2. **Hooks fix first:** TweakDrawer wrapper split + hoisted `drawerRef`;
   verify no other conditional hooks (grep inventory + reads).
3. **New `EffectPreview.tsx`** (scenes + per-effect visuals + hover before/after).
4. **EffectCard**: dark card styles, preview area = EffectPreview
   (`data-preview`, `data-effect-id`), category via `getCategoryName`,
   Copy/Reveal buttons + favorite polish, hover elevation.
5. **EffectGrid**: render EffectCards; container
   `grid-template-columns: repeat(auto-fill, minmax(220px, 1fr))`;
   pass scene/favorites/toggles/copy/reveal through. Remove duplicated
   item markup + loading gray box (keep empty-state text).
6. **SearchFilterBar**: dark styles; search input syncs local state;
   remove Sample Footage span+junk row (moves to App header select);
   mood pills inline-flex wrap; category pills dark/active states.
7. **App**: dark shell (header bar / sidebar 260 / main), lift
   `sampleScene` + `mood` state, apply real filtering (search/category/tab/
   mood), NLE buttons call `setNleMode`, pin toggle via Tauri window API
   (guarded), drawer `isExpanded={tweakOpen}`.
8. **TweakDrawer restyle**: right-side panel, dark surfaces, open-sync effect
   (slide-in on open, delayed unmount on close for slide-out).
9. **ErrorBoundary + index.html + tauri.conf**: dark theme (#0b0f14),
   window 1200×760 min-width 400.
10. Typecheck/build → cargo release → DESKTOP-READY copy.
11. CDP joined proof script (Checks 1–5): geometry probes, click-through
    sequence with continuous error collection, screenshots + pixel analysis,
    temp PNGs deleted, clean close/orphans, catalog/smoke.

## Risks

- 194 SVG-filtered cards: keep filters static (no per-card animation loops);
  hover transitions only on the hovered card.
- SVG filter ids: `useId()` prefix per preview instance.
- SearchFilterBar category/tab semantics differ (tab==category slug in its
  model) — App filtering must map both state sources coherently:
  selectedCategory (slug) from category pills; tab fav filters favorites.
- Mood keyword mapping is heuristic (no mood field on effects — confirm in
  catalog type read); keep it permissive when no moods selected.

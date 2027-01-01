import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ALL_EFFECTS, type EffectEntry } from "../catalog/index";
import { type NleMode } from "../engine/nleAdapter";
import { P0_P1_EFFECT_ENTRIES, VIRAL_BY_ID } from "../engine/presetEngine";
import { searchEffects } from "../engine/search";
import type { SampleScene } from "../engine/previewEngine";
import { EffectCard } from "./EffectCard";
import { VirtualWindow, type VirtualRow } from "./VirtualWindow";
import { logEvent } from "../services/consoleLog";
import { studio } from "../styles/studioTheme";
import { emptyStateStyle, badgeStyle } from "../styles/theme";

export const STUDIO_CATEGORY_TABS = [
  { id: "viral", label: "🔥 Viral" },
  { id: "transitions", label: "Transitions" },
  { id: "motion_shake", label: "Motion & Shake" },
  { id: "glitch_digital", label: "Glitch" },
  { id: "light_glow", label: "Light & Glow" },
  { id: "blur_focus", label: "Blur" },
  { id: "color_film", label: "Color & Film" },
  { id: "text_overlays", label: "Text & Overlays" },
  { id: "all", label: "All FX" },
  { id: "favorites", label: "★ Favorites" },
  { id: "recent", label: "🕒 Recent" },
] as const;

export type StudioCategoryTabId = (typeof STUDIO_CATEGORY_TABS)[number]["id"];

const GRID_GAP = 10;
const HEADER_ROW_HEIGHT = 28;

export interface EffectsPanelProps {
  scene: SampleScene;
  favorites: Set<string>;
  recentIds: string[];
  selectedEffectId?: string | null;
  activeCategory?: StudioCategoryTabId;
  onCategoryChange?: (cat: StudioCategoryTabId) => void;
  searchQuery?: string;
  onSearchQueryChange?: (q: string) => void;
  onToggleFavorite: (id: string) => void;
  onHover: (id: string | null) => void;
  onApply: (effect: EffectEntry) => void;
  onOpenTweak: (effect: EffectEntry) => void;
  onCopyFile: (effect: EffectEntry) => void;
  onRevealFile: (effect: EffectEntry) => void;
  onDragStart: (effect: EffectEntry) => void | Promise<void>;
  onHoverWarm?: (effect: EffectEntry) => void;
  searchRef?: React.RefObject<HTMLInputElement>;
  filmcraftLive?: boolean;
  nleMode?: NleMode;
  extraEffects?: EffectEntry[];
  onApplyToFilmCraft?: (effect: EffectEntry) => void;
  onBakeToClip?: (effect: EffectEntry) => void;
  onFilmCraftDragStart?: (effect: EffectEntry, x: number, y: number) => void;
  onFilmCraftDragMove?: (x: number, y: number) => void;
  onFilmCraftDragEnd?: (effect: EffectEntry, x: number, y: number, cancelled: boolean) => void;
}

export const EffectsPanel: React.FC<EffectsPanelProps> = ({
  favorites,
  recentIds,
  selectedEffectId = null,
  activeCategory,
  onCategoryChange,
  searchQuery,
  onSearchQueryChange,
  onToggleFavorite,
  onHover,
  onApply,
  onOpenTweak,
  onCopyFile,
  onRevealFile,
  onDragStart,
  onHoverWarm,
  filmcraftLive = false,
  nleMode,
  extraEffects = [],
  onApplyToFilmCraft,
  onBakeToClip,
  onFilmCraftDragStart,
  onFilmCraftDragMove,
  onFilmCraftDragEnd,
}) => {
  const [localQuery, setLocalQuery] = useState("");
  const [localView, setLocalView] = useState<StudioCategoryTabId>("viral");
  const query = searchQuery !== undefined ? searchQuery : localQuery;
  const view = activeCategory !== undefined ? activeCategory : localView;
  const setView = useCallback(
    (next: StudioCategoryTabId) => {
      setLocalView(next);
      onCategoryChange?.(next);
    },
    [onCategoryChange]
  );
  const [focusedIndex, setFocusedIndex] = useState<number>(0);
  const hasSearch = query.trim().length > 0;

  useEffect(() => () => onHover(null), [onHover]);

  const allEffects = useMemo(() => {
    const merged = new Map<string, EffectEntry>();
    for (const p of P0_P1_EFFECT_ENTRIES) merged.set(p.id, p);
    for (const e of Object.values(ALL_EFFECTS)) merged.set(e.id, e);
    for (const u of extraEffects) merged.set(u.id, u);
    return Array.from(merged.values());
  }, [extraEffects]);

  useEffect(() => {
    logEvent(
      "info",
      "catalog",
      `[ACTION] catalog load: ${allEffects.length} total effects (${Object.keys(VIRAL_BY_ID).length} Viral Pack), default view "${view}"`
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    if (hasSearch) {
      return searchEffects(allEffects, query);
    }
    if (view === "viral") {
      return allEffects.filter((e) => Boolean(VIRAL_BY_ID[e.id]));
    }
    if (view === "all") {
      return allEffects;
    }
    if (view === "favorites") {
      return allEffects.filter((e) => favorites.has(e.id));
    }
    if (view === "recent") {
      const rank = new Map(recentIds.map((id, i) => [id, i]));
      return allEffects
        .filter((e) => rank.has(e.id))
        .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
    }
    if (view === "transitions") {
      return allEffects.filter(
        (e) =>
          e.viralGroup === "Transitions" ||
          e.id.startsWith("p0_") ||
          (e.id.startsWith("p1_") && (e.id.includes("whip") || e.id.includes("zoom") || e.id.includes("flash") || e.id.includes("leak") || e.id.includes("glitch"))) ||
          e.category === "time_based"
      );
    }
    if (view === "text_overlays") {
      return allEffects.filter(
        (e) =>
          e.viralGroup === "Text & Overlays" ||
          e.category === "viral_text" ||
          e.id.startsWith("fc_kinetic") ||
          e.id.startsWith("fc_typewriter") ||
          e.id.startsWith("fc_tracking") ||
          e.id.startsWith("fc_glow_flicker")
      );
    }
    if (view === "motion_shake") {
      return allEffects.filter(
        (e) =>
          e.viralGroup === "Motion & Shake" ||
          e.category === "transform_motion" ||
          e.id === "p1_shake"
      );
    }
    if (view === "glitch_digital") {
      return allEffects.filter(
        (e) => e.viralGroup === "Glitch" || e.category === "glitch_digital" || e.id.startsWith("dist_rgb")
      );
    }
    if (view === "light_glow") {
      return allEffects.filter(
        (e) => e.viralGroup === "Light & Glow" || e.category === "light_glow"
      );
    }
    if (view === "blur_focus") {
      return allEffects.filter(
        (e) => e.viralGroup === "Blur" || e.category === "blur_focus"
      );
    }
    if (view === "color_film") {
      return allEffects.filter(
        (e) =>
          e.viralGroup === "Color & Film" ||
          e.category === "color_correction" ||
          e.category === "noise_texture"
      );
    }
    return allEffects;
  }, [allEffects, view, favorites, recentIds, query, hasSearch]);

  const lastLoggedQuery = useRef<string | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (lastLoggedQuery.current === q) return;
    const timer = window.setTimeout(() => {
      lastLoggedQuery.current = q;
      logEvent(
        "info",
        "search",
        q.length > 0
          ? `[ACTION] search "${q}" -> ${filtered.length} of ${allEffects.length} effects match`
          : `[ACTION] search cleared -> ${filtered.length} of ${allEffects.length} effects shown`
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query, filtered.length, allEffects.length]);

  const groups = useMemo(() => {
    const map = new Map<string, EffectEntry[]>();
    for (const effect of filtered) {
      const groupName = hasSearch
        ? effect.viralGroup || "Search Results"
        : view === "viral"
          ? effect.viralGroup || "Viral Pack"
          : STUDIO_CATEGORY_TABS.find((t) => t.id === view)?.label ?? effect.category;
      const bucket = map.get(groupName);
      if (bucket) bucket.push(effect);
      else map.set(groupName, [effect]);
    }
    return [...map.entries()];
  }, [filtered, hasSearch, view]);

  const handleMouseLeaveGrid = useCallback(() => onHover(null), [onHover]);
  const focusId = filtered[focusedIndex]?.id ?? null;

  useEffect(() => {
    setFocusedIndex(0);
  }, [query, view]);

  const renderRows = useCallback(
    (width: number): VirtualRow[] => {
      // Crisp 3-column studio grid by default when center pane >= 500px; graceful 2 or 1 on narrower widths.
      const cols = width >= 500 ? 3 : width >= 320 ? 2 : 1;
      const colWidth = (width - GRID_GAP * (cols - 1)) / cols;
      const cardHeight = Math.ceil((colWidth - 16) * (9 / 16) + 46);
      const rows: VirtualRow[] = [];
      for (const [groupLabel, effects] of groups) {
        rows.push({
          key: `h:${groupLabel}`,
          height: HEADER_ROW_HEIGHT,
          node: (
            <header
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "4px 2px",
                borderBottom: `1px solid ${studio.border}`,
              }}
            >
              <span style={{ fontSize: 11, fontWeight: 700, color: studio.text, letterSpacing: "0.03em" }}>
                {groupLabel}
              </span>
              <span style={{ ...badgeStyle, marginLeft: "auto" }}>{effects.length}</span>
            </header>
          ),
        });
        for (let i = 0; i < effects.length; i += cols) {
          const chunk = effects.slice(i, i + cols);
          rows.push({
            key: `r:${groupLabel}:${i}`,
            height: cardHeight + GRID_GAP,
            node: (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                  gap: GRID_GAP,
                  alignItems: "start",
                }}
              >
                {chunk.map((effect) => (
                  <EffectCard
                    key={effect.id}
                    effect={effect}
                    isFavorite={favorites.has(effect.id)}
                    isSelected={selectedEffectId === effect.id}
                    onToggleFavorite={onToggleFavorite}
                    onOpenTweak={onOpenTweak}
                    onApply={onApply}
                    onHoverChange={onHover}
                    onHover={onHoverWarm}
                    onCopyFile={onCopyFile}
                    onRevealFile={onRevealFile}
                    onDragStart={onDragStart}
                    filmcraftLive={filmcraftLive}
                    nleMode={nleMode}
                    isFocused={hasSearch && focusId === effect.id}
                    onApplyToFilmCraft={onApplyToFilmCraft}
                    onBakeToClip={onBakeToClip}
                    onFilmCraftDragStart={onFilmCraftDragStart}
                    onFilmCraftDragMove={onFilmCraftDragMove}
                    onFilmCraftDragEnd={onFilmCraftDragEnd}
                  />
                ))}
              </div>
            ),
          });
        }
      }
      return rows;
    },
    [
      groups,
      favorites,
      selectedEffectId,
      onToggleFavorite,
      onOpenTweak,
      onApply,
      onHover,
      onHoverWarm,
      onCopyFile,
      onRevealFile,
      onDragStart,
      filmcraftLive,
      nleMode,
      hasSearch,
      focusId,
      onApplyToFilmCraft,
      onBakeToClip,
      onFilmCraftDragStart,
      onFilmCraftDragMove,
      onFilmCraftDragEnd,
    ]
  );

  return (
    <div
      data-panel="effects"
      style={{ display: "flex", height: "100%", minHeight: 0, width: "100%", background: studio.surface0 }}
    >
      {/* Left Narrow Category Sidebar */}
      <aside
        data-testid="fx-category-sidebar"
        style={{
          width: 146,
          flexShrink: 0,
          borderRight: `1px solid ${studio.border}`,
          background: studio.surface1,
          padding: "10px 8px",
          display: "flex",
          flexDirection: "column",
          gap: 3,
          overflowY: "auto",
        }}
      >
        <div style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: studio.muted, padding: "0 6px 4px" }}>
          Categories
        </div>
        {STUDIO_CATEGORY_TABS.map((tab) => {
          const active = !hasSearch && view === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-view-tab={tab.id}
              onClick={() => {
                if (hasSearch) {
                  setLocalQuery("");
                  onSearchQueryChange?.("");
                }
                setView(tab.id);
                logEvent("info", "catalog", `[ACTION] category tab "${tab.label}" (${tab.id}) -> view switch`);
              }}
              style={{
                width: "100%",
                textAlign: "left",
                padding: "7px 9px",
                borderRadius: 7,
                border: `1px solid ${active ? studio.accent : "transparent"}`,
                background: active ? "rgba(76,141,255,0.16)" : "transparent",
                color: active ? studio.text : studio.muted,
                fontSize: 11.5,
                fontWeight: active ? 700 : 500,
                cursor: "pointer",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </aside>

      {/* Center 3-Column Card Grid */}
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "8px 12px 4px",
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 700, color: studio.text }}>
            {hasSearch
              ? `Search: "${query.trim()}"`
              : STUDIO_CATEGORY_TABS.find((t) => t.id === view)?.label ?? "Effects"}
          </span>
          <span style={{ ...badgeStyle }} data-effect-count={filtered.length}>
            {filtered.length} of {allEffects.length} FX
          </span>
        </div>

        {filtered.length === 0 ? (
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px" }}>
            <div style={emptyStateStyle} data-empty="effects">
              {hasSearch
                ? `No effects match "${query.trim()}". Try keywords like "shake", "whip", "glitch", "velocity", "flash", or "vhs".`
                : "No effects in this category yet."}
            </div>
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, padding: "4px 12px 12px", display: "flex" }}>
            <VirtualWindow
              key={`${view}|${query}|${groups.length}`}
              renderRows={renderRows}
              onMouseLeave={handleMouseLeaveGrid}
              style={{ flex: 1, minHeight: 0, width: "100%" }}
            />
          </div>
        )}
      </div>
    </div>
  );
};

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

import { generateBackdropMp4, generateTransitionSfx, isDesktop, revealInExplorer, startFileDrag } from "../engine/tauriBridge";

export const STUDIO_CATEGORY_TABS = [
  { id: "all", label: "All" },
  { id: "viral", label: "Viral" },
  { id: "transitions", label: "Transitions" },
  { id: "motion_shake", label: "Motion & Shake" },
  { id: "retro_crt", label: "Retro & CRT" },
  { id: "glow_looks", label: "Glow & Looks" },
  { id: "overlays", label: "Overlays" },
  { id: "text_overlays", label: "Text" },
  { id: "tools", label: "Tools" },
  { id: "favorites", label: "★ Favorites" },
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
  transitionSfxEnabled?: boolean;
  onToggleTransitionSfx?: () => void;
  onOpenBeatTools?: () => void;
  onStatus?: (msg: string) => void;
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
  transitionSfxEnabled = false,
  onToggleTransitionSfx,
  onOpenBeatTools,
  onStatus,
}) => {
  const [localQuery, setLocalQuery] = useState("");
  const [localView, setLocalView] = useState<StudioCategoryTabId>("all");
  const [toolBusy, setToolBusy] = useState<string | null>(null);
  const [lastToolFile, setLastToolFile] = useState<string | null>(null);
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
    if (view === "all") {
      // Viral/Curated creator presets first, followed by catalog filters
      return allEffects;
    }
    if (view === "viral") {
      return allEffects.filter(
        (e) =>
          e.id.startsWith("viral_") ||
          e.id.startsWith("fc_") ||
          e.id.startsWith("p1_") ||
          Boolean(e.viralGroup)
      );
    }
    if (view === "retro_crt") {
      return allEffects.filter(
        (e) =>
          e.id.includes("vhs") ||
          e.id.includes("crt") ||
          e.id.includes("scanline") ||
          e.id.includes("grain") ||
          e.id.includes("film_damage") ||
          e.id.includes("dust") ||
          e.id.includes("vintage") ||
          e.id.includes("halftone") ||
          e.id.includes("flicker")
      );
    }
    if (view === "tools") {
      return [];
    }
    if (view === "favorites") {
      return allEffects.filter((e) => favorites.has(e.id));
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
    if (view === "motion_shake") {
      return allEffects.filter(
        (e) =>
          e.viralGroup === "Motion & Shake" ||
          e.category === "transform_motion" ||
          e.id === "p1_shake"
      );
    }
    if (view === "glow_looks") {
      return allEffects.filter(
        (e) =>
          e.viralGroup === "Light & Glow" ||
          e.viralGroup === "Color & Film" ||
          e.viralGroup === "Blur" ||
          e.category === "light_glow" ||
          e.category === "color_correction" ||
          e.category === "blur_focus"
      );
    }
    if (view === "overlays") {
      return allEffects.filter(
        (e) =>
          e.viralGroup === "Glitch" ||
          e.category === "glitch_digital" ||
          e.category === "noise_texture" ||
          e.category === "generators_vfx" ||
          e.id.includes("burn") ||
          e.id.includes("leak") ||
          e.id.includes("flash") ||
          e.id.includes("vhs") ||
          e.id.includes("crt") ||
          e.id.includes("grain")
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
        : view === "all"
          ? effect.viralGroup || "Effects"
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
      const cols = width >= 540 ? 3 : width >= 250 ? 2 : 1;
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
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, width: "100%", background: studio.surface0 }}
    >
      {/* Slim Horizontal Pill Tabs (fits 280px+ side-dock cleanly) */}
      <div
        data-testid="fx-category-sidebar"
        style={{
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 4,
          padding: "6px 10px",
          borderBottom: `1px solid ${studio.border}`,
          background: studio.surface1,
          overflowX: "auto",
        }}
      >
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
                padding: "4px 9px",
                borderRadius: 999,
                border: `1px solid ${active ? studio.accent : studio.border}`,
                background: active ? "rgba(76,141,255,0.2)" : studio.surface2,
                color: active ? "#FFFFFF" : studio.muted,
                fontSize: 10.5,
                fontWeight: active ? 700 : 500,
                cursor: "pointer",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {tab.label}
            </button>
          );
        })}
        {onToggleTransitionSfx && (
          <button
            type="button"
            data-action="toggle-transition-sfx"
            data-active={transitionSfxEnabled ? "true" : "false"}
            onClick={onToggleTransitionSfx}
            title="Auto-generate a crisp 48 kHz Whoosh / Hit SFX .wav when applying transitions"
            style={{
              padding: "4px 8px",
              borderRadius: 999,
              border: `1px solid ${transitionSfxEnabled ? "#22D3EE" : studio.border}`,
              background: transitionSfxEnabled ? "rgba(34,211,238,0.18)" : studio.surface2,
              color: transitionSfxEnabled ? "#67e8f9" : studio.muted,
              fontSize: 10,
              fontWeight: transitionSfxEnabled ? 700 : 500,
              cursor: "pointer",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {transitionSfxEnabled ? "🔊 +SFX ON" : "🔇 +SFX"}
          </button>
        )}
        <span style={{ ...badgeStyle, marginLeft: "auto", flexShrink: 0 }} data-effect-count={filtered.length}>
          {filtered.length}
        </span>
      </div>

      {/* Responsive Card Grid or Creator Mini-Tools */}
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", minHeight: 0 }}>
        {!hasSearch && view === "tools" ? (
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px", display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ padding: 12, borderRadius: 10, border: `1px solid ${studio.border}`, background: studio.surface1 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: studio.text }}>Beat-Synced Impact Shake</div>
              <div style={{ fontSize: 10.5, color: studio.muted, marginTop: 4, lineHeight: 1.45 }}>
                Detect audio peaks using the built-in FFT beat analyzer and apply synced camera hits right at the beat markers.
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
                <button
                  type="button"
                  onClick={() => onOpenBeatTools?.()}
                  style={{
                    padding: "6px 10px",
                    borderRadius: 6,
                    border: `1px solid ${studio.accent}`,
                    background: studio.accent,
                    color: "#fff",
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  Open Beat Analyzer
                </button>
              </div>
            </div>

            <div style={{ padding: 12, borderRadius: 10, border: `1px solid ${studio.border}`, background: studio.surface1 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: studio.text }}>Animated Backdrop Generator</div>
              <div style={{ fontSize: 10.5, color: studio.muted, marginTop: 4, lineHeight: 1.45 }}>
                Generate FilmCraft/Concat-safe 1080p `yuv420p` MP4 looping backdrops for instant drag-and-drop.
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
                {(["grid", "gradient"] as const).map((style) => (
                  <button
                    key={style}
                    type="button"
                    disabled={toolBusy !== null || !isDesktop()}
                    onClick={() => {
                      setToolBusy(style);
                      void generateBackdropMp4(style, 4)
                        .then((p) => {
                          if (!p) return;
                          setLastToolFile(p);
                          onStatus?.(`✓ Backdrop ready: ${p.split(/[\\/]/).pop()}`);
                        })
                        .catch((e) => onStatus?.(`Backdrop failed: ${e instanceof Error ? e.message : String(e)}`))
                        .finally(() => setToolBusy(null));
                    }}
                    style={{
                      padding: "6px 10px",
                      borderRadius: 6,
                      border: `1px solid ${studio.border}`,
                      background: studio.surface2,
                      color: studio.text,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: toolBusy ? "wait" : "pointer",
                    }}
                  >
                    {toolBusy === style ? "Rendering…" : style === "grid" ? "Generate Cyan Grid MP4" : "Generate Gradient MP4"}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ padding: 12, borderRadius: 10, border: `1px solid ${studio.border}`, background: studio.surface1 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: studio.text }}>Quick Transition SFX (48 kHz .wav)</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                {(["whoosh", "riser", "impact", "glitch"] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    disabled={toolBusy !== null || !isDesktop()}
                    onClick={() => {
                      setToolBusy(kind);
                      void generateTransitionSfx(kind)
                        .then((p) => {
                          if (!p) return;
                          setLastToolFile(p);
                          onStatus?.(`✓ SFX ready: ${p.split(/[\\/]/).pop()}`);
                        })
                        .catch((e) => onStatus?.(`SFX failed: ${e instanceof Error ? e.message : String(e)}`))
                        .finally(() => setToolBusy(null));
                    }}
                    style={{
                      padding: "5px 9px",
                      borderRadius: 6,
                      border: `1px solid ${studio.border}`,
                      background: studio.surface2,
                      color: studio.text,
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: "pointer",
                      textTransform: "capitalize",
                    }}
                  >
                    {toolBusy === kind ? "…" : kind}
                  </button>
                ))}
              </div>
            </div>

            {lastToolFile && (
              <div style={{ padding: 10, borderRadius: 8, border: "1px solid rgba(34,211,238,0.45)", background: "rgba(34,211,238,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 10.5, color: "#67e8f9", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {lastToolFile.split(/[\\/]/).pop()}
                </span>
                <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                  <button
                    type="button"
                    onClick={() => void startFileDrag(lastToolFile)}
                    style={{ padding: "4px 8px", borderRadius: 5, border: "none", background: "#22D3EE", color: "#0B1020", fontSize: 10, fontWeight: 700, cursor: "pointer" }}
                  >
                    Drag
                  </button>
                  <button
                    type="button"
                    onClick={() => void revealInExplorer(lastToolFile)}
                    style={{ padding: "4px 8px", borderRadius: 5, border: `1px solid ${studio.border}`, background: studio.surface2, color: studio.text, fontSize: 10, fontWeight: 600, cursor: "pointer" }}
                  >
                    Open
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px" }}>
            <div style={emptyStateStyle} data-empty="effects">
              {hasSearch
                ? `No effects match "${query.trim()}". Try keywords like "shake", "whip", "glitch", "velocity", "flash", or "vhs".`
                : "No effects in this category yet."}
            </div>
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, padding: "6px 10px 10px", display: "flex" }}>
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

import React, { useCallback, useMemo } from "react";
import type { EffectEntry } from "../catalog/index";
import { ALL_EFFECTS } from "../catalog/index";
import { EffectCard } from "./EffectCard";
import { VirtualWindow, type VirtualRow } from "./VirtualWindow";
import type { SampleScene } from "../engine/previewEngine";

// Responsive effects grid (Spec 006 blueprint / Spec 010 Phase A): the same
// minmax(210px, 1fr) / 12px rhythm as before, but virtualized so only visible
// rows mount (never all 194 cards / previews at once).
const GRID_GAP = 12;
const MIN_CARD_WIDTH = 210;

export interface EffectGridProps {
  effects?: EffectEntry[];
  onCardClick: (effect: EffectEntry) => void;
  onDragStart?: (effect: EffectEntry) => void | Promise<void>;
  onHover?: (effect: EffectEntry) => void;
  onCopyFile?: (effect: EffectEntry) => void;
  onRevealFile?: (effect: EffectEntry) => void;
  columnCount?: number; // legacy prop, ignored (grid is responsive)
  scene?: SampleScene;
  favorites?: Set<string>;
  onToggleFavorite?: (id: string) => void;
}

export const EffectGrid: React.FC<EffectGridProps> = ({
  effects: allEffects,
  onCardClick,
  onDragStart,
  onHover,
  onCopyFile,
  onRevealFile,
  scene = "portrait",
  favorites,
  onToggleFavorite,
}) => {
  const effects = useMemo(
    () => allEffects ?? Object.values(ALL_EFFECTS),
    [allEffects]
  );

  const renderRows = useCallback(
    (width: number): VirtualRow[] => {
      if (effects.length === 0) {
        return [
          {
            key: "empty",
            height: 80,
            node: (
              <div
                data-empty="effects-grid"
                style={{ padding: "32px", textAlign: "center", color: "#8B95A7", fontSize: "13px" }}
              >
                No effects found
              </div>
            ),
          },
        ];
      }
      const cols = Math.max(1, Math.floor((width + GRID_GAP) / (MIN_CARD_WIDTH + GRID_GAP)));
      const colW = (width - GRID_GAP * (cols - 1)) / cols;
      const rowH = Math.ceil((colW - 18) * (9 / 16) + 108);
      const rows: VirtualRow[] = [];
      for (let i = 0; i < effects.length; i += cols) {
        const chunk = effects.slice(i, i + cols);
        rows.push({
          key: `grid:${i}`,
          height: rowH + GRID_GAP,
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
                  isFavorite={favorites?.has(effect.id) ?? false}
                  onToggleFavorite={onToggleFavorite ?? (() => undefined)}
                  onOpenTweak={onCardClick}
                  onDragStart={onDragStart}
                  onHover={onHover}
                  scene={scene}
                  onCopyFile={onCopyFile}
                  onRevealFile={onRevealFile}
                />
              ))}
            </div>
          ),
        });
      }
      return rows;
    },
    [effects, favorites, onToggleFavorite, onCardClick, onDragStart, onHover, onCopyFile, onRevealFile, scene]
  );

  return (
    <div style={{ padding: "0 12px 12px", height: "100%", minHeight: 0, display: "flex" }}>
      <VirtualWindow
        renderRows={renderRows}
        style={{ flex: 1, minHeight: 0, width: "100%", paddingTop: 12 }}
      />
    </div>
  );
};

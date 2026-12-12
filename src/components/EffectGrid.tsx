import React from "react";
import { EffectEntry, ALL_EFFECTS } from "../catalog/index";
import { EffectCard } from "./EffectCard";
import { isPreviewActive, getActiveCardId } from "../engine/hoverPreview";

// Effect grid styles
const gridContainerStyle = {
  display: "grid",
  gap: "16px",
  padding: "16px",
};

const gridItemStyle: React.CSSProperties = {
  border: "1px solid var(--border, #ccc)",
  borderRadius: "8px",
  padding: "12px",
  margin: "8px",
  cursor: "pointer",
  transition: "all 0.2s ease",
  background: "var(--card-bg, #fff)",
  width: "180px",
};

const loadingStyle: React.CSSProperties = {
  height: "120px",
  background: "#f0f0f0",
  borderRadius: "4px",
  margin: "8px 0",
};

export interface EffectGridProps {
  effects?: EffectEntry[];
  onCardClick: (effect: EffectEntry) => void;
  onDragStart?: (effect: EffectEntry, event: React.DragEvent) => void;
  columnCount?: number; // 2 for slim, 4 for expanded
}

export const EffectGrid: React.FC<EffectGridProps> = ({
  effects: allEffects,
  onCardClick,
  onDragStart,
  columnCount = 4, // default to 4 columns (expanded)
}) => {
  // Default to all effects if none specified
  const effects = allEffects || Object.values(ALL_EFFECTS);

  // Calculate column width based on grid container
  const calculateColumnWidth = () => {
    const width = columnCount === 2 ? "48%" : "22%";
    return width;
  };

  const columnWidth = calculateColumnWidth();

  // Handle drag start for grid items
  const handleDragStart = (effect: EffectEntry, event: React.DragEvent) => {
    if (onDragStart) {
      onDragStart(effect, event);
    }
  };

  return (
    <div style={gridContainerStyle}>
      {effects.length === 0 && (
        <div style={loadingStyle}>No effects found</div>
      )}

      {effects.map((effect) => (
        <div
          key={effect.id}
          style={gridItemStyle}
          onClick={() => onCardClick(effect)}
          onDragStart={(e) => handleDragStart(effect, e)}
          draggable={true}
        >
          <div
            style={{
              width: "100%",
              height: "120px",
              background: "#f0f0f0",
              borderRadius: "4px",
              marginBottom: "8px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#666",
              fontSize: "12px",
              overflow: "hidden",
            }}
          >
            ✨
          </div>
          <div style={{ fontWeight: "600", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {effect.name}
          </div>
          <div style={{ fontSize: "11px", color: "#666", marginTop: "4px" }}>
            {effect.category}
          </div>
        </div>
      ))}
    </div>
  );
};
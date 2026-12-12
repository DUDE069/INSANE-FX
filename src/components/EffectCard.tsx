import React, { useState, useRef, useCallback, useEffect } from "react";
import { getActiveCardId, activatePreview, deactivatePreview, updatePreview, isPreviewActive } from "../engine/hoverPreview";
import { getNleMode, getCategoryName, getOutputTier, getImportMethod } from "../engine/nleAdapter";
import { EffectEntry } from "../catalog/index";

// Simple card style without flexDirection issues
const cardStyle: React.CSSProperties = {
  border: "1px solid var(--border, #ccc)",
  borderRadius: "8px",
  padding: "12px",
  margin: "8px",
  cursor: "pointer",
  transition: "all 0.2s ease",
  background: "var(--card-bg, #fff)",
  width: "180px",
  position: "relative",
};

// Thumbnail style
const thumbStyle: React.CSSProperties = {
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
};

// Info style
const infoStyle: React.CSSProperties = {
  fontSize: "13px",
  marginBottom: "4px",
  height: "3.5em",
  display: "flex",
  flexDirection: "column",
  justifyContent: "space-between",
};

// Name style
const nameStyle: React.CSSProperties = {
  fontWeight: "600",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

// Category style
const categoryStyle: React.CSSProperties = {
  fontSize: "11px",
  color: "#666",
  textTransform: "uppercase",
  letterSpacing: "1px",
};

// Controls style
const controlsStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  marginTop: "8px",
};

// Favorite style
const favoriteStyle: React.CSSProperties = {
  fontSize: "18px",
  cursor: "pointer",
  color: "#ddd",
  transition: "color 0.2s",
};

const favoriteActiveStyle: React.CSSProperties = {
  fontSize: "18px",
  cursor: "pointer",
  color: "#ffd700",
  transition: "color 0.2s",
};

// Tweak style
const tweakStyle: React.CSSProperties = {
  fontSize: "12px",
  color: "#666",
  cursor: "pointer",
  fontWeight: "500",
};

// Preview style
const previewStyle: React.CSSProperties = {
  width: "100%",
  height: "60px",
  background: "#e0e0e0",
  borderRadius: "4px",
  marginTop: "8px",
  position: "relative",
  overflow: "hidden",
};

export interface EffectCardProps {
  effect: EffectEntry;
  isFavorite: boolean;
  onToggleFavorite: (id: string) => void;
  onOpenTweak: (effect: EffectEntry) => void;
  onDragStart?: (effect: EffectEntry, event: React.DragEvent) => void;
}

export const EffectCard: React.FC<EffectCardProps> = ({
  effect,
  isFavorite,
  onToggleFavorite,
  onOpenTweak,
  onDragStart,
}) => {
  const [isPreviewing, setIsPreviewing] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Update preview while hovering over this card
    if (isPreviewActive() && getActiveCardId() === effect.id && cardRef.current) {
      const params: Record<string, number> = {};
      if (effect.parametric_sliders) {
        effect.parametric_sliders.forEach((slider) => {
          params[slider.name] = slider.default;
        });
      }
      updatePreview(effect.id, params, 16);
    }
  }, [effect.id]);

  // Favorite toggle
  const handleFavoriteClick = useCallback(() => {
    onToggleFavorite(effect.id);
  }, [effect.id, onToggleFavorite]);

  // Open tweak drawer
  const handleTweakClick = useCallback(() => {
    onOpenTweak(effect);
  }, [effect, onOpenTweak]);

  // Drag start
  const handleDragStart = useCallback((event: React.DragEvent) => {
    if (onDragStart) {
      onDragStart(effect, event);
    }
  }, [effect, onDragStart]);

  return (
    <div
      ref={cardRef}
      style={cardStyle}
      onMouseEnter={() => {
        // Activate preview on hover (single card only)
        if (!isPreviewActive() || getActiveCardId() === effect.id) {
          activatePreview(effect.id, cardRef.current as HTMLDivElement);
          setIsPreviewing(true);
        }
      }}
      onMouseLeave={() => {
        // Keep preview active while mouse is over the card area
        // (deactivate only when mouse leaves entirely)
      }}
      onDragStart={handleDragStart}
    >
      {/* Thumbnail area */}
      <div style={thumbStyle} onClick={handleTweakClick}>
        <span style={{ fontSize: "24px" }}>✨</span>
      </div>

      {/* Effect info */}
      <div style={infoStyle}>
        <div style={nameStyle}>{effect.name}</div>
        <div style={categoryStyle}>{effect.category}</div>
      </div>

      {/* Preview area */}
      <div style={previewStyle} onClick={handleTweakClick} />

      {/* Controls */}
      <div style={controlsStyle}>
        <div
          style={isFavorite ? favoriteActiveStyle : favoriteStyle}
          onClick={handleFavoriteClick}
          title={isFavorite ? "Remove from favorites" : "Add to favorites"}
        >
          ★
        </div>
        <div style={{ fontSize: "11px", color: "#888" }}>⚙</div>
      </div>
    </div>
  );
};
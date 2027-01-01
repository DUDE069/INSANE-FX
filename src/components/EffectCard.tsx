import React, { useState, useRef, useCallback, useEffect, memo } from "react";
import { getNleMode, type NleMode } from "../engine/nleAdapter";
import { isFilmCraftRecipe, isPlayableFileDraggable, mapToFilmCraftEffect } from "../engine/filmcraftSupport";
import { checkPresetCapabilities, effectToPresetDefinition } from "../engine/presetEngine";
import type { EffectEntry } from "../catalog/index";
import { MediaPreview } from "./MediaPreview";
import { Tooltip } from "./Tooltip";
import { palette } from "../styles/theme";

const cardStyle: React.CSSProperties = {
  border: `1px solid ${palette.border}`,
  borderRadius: "9px",
  padding: "7px",
  margin: 0,
  cursor: "pointer",
  transition: "border-color 0.14s ease, background 0.14s ease, transform 0.12s ease",
  background: palette.raised,
  position: "relative",
  minWidth: 0,
  userSelect: "none",
  WebkitUserSelect: "none",
  display: "flex",
  flexDirection: "column",
  height: "100%",
};

const cardHoverStyle: React.CSSProperties = {
  borderColor: palette.accent,
  background: palette.hover,
};

const cardSelectedStyle: React.CSSProperties = {
  borderColor: "#22D3EE",
  boxShadow: "0 0 0 1px rgba(34,211,238,0.45)",
  background: "#1E2534",
};

const nameStyle: React.CSSProperties = {
  fontWeight: 600,
  fontSize: "11.5px",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  color: palette.text,
  flex: 1,
  minWidth: 0,
};

const favoriteStyle: React.CSSProperties = {
  fontSize: "14px",
  cursor: "pointer",
  color: palette.muted,
  lineHeight: 1,
  background: "transparent",
  border: "none",
  padding: "1px 3px",
  flexShrink: 0,
};

const BADGE_COLORS: Record<string, { border: string; text: string }> = {
  Concat: { border: "rgba(56,189,248,0.75)", text: "#bae6fd" },
  AE: { border: "rgba(167,139,250,0.75)", text: "#ddd6fe" },
  Keyframe: { border: "rgba(192,132,252,0.7)", text: "#e9d5ff" },
  Native: { border: "rgba(34,197,94,0.7)", text: "#86efac" },
  Transition: { border: "rgba(76,141,255,0.7)", text: "#93c5fd" },
  Overlay: { border: "rgba(34,211,238,0.7)", text: "#67e8f9" },
  Bake: { border: "rgba(245,158,11,0.7)", text: "#fcd34d" },
};

export interface EffectCardProps {
  effect: EffectEntry;
  isFavorite: boolean;
  isSelected?: boolean;
  onToggleFavorite: (id: string) => void;
  /** Single click selects & opens preview in Right Inspector without mutating FilmCraft. */
  onOpenTweak: (effect: EffectEntry) => void;
  /** Double click / "+ Apply" pushes to FilmCraft or bakes onto active clip. */
  onApply?: (effect: EffectEntry) => void;
  onDragStart?: (effect: EffectEntry) => void | Promise<void>;
  /** Zero-disk WebGL hover callback (no FFmpeg / no :9886). */
  onHover?: (effect: EffectEntry) => void;
  onHoverChange?: (id: string | null) => void;
  scene?: string;
  onCopyFile?: (effect: EffectEntry) => void;
  onRevealFile?: (effect: EffectEntry) => void;
  filmcraftLive?: boolean;
  nleMode?: NleMode;
  isFocused?: boolean;
  onApplyToFilmCraft?: (effect: EffectEntry) => void;
  onBakeToClip?: (effect: EffectEntry) => void;
  onFilmCraftDragStart?: (effect: EffectEntry, x: number, y: number) => void;
  onFilmCraftDragMove?: (x: number, y: number) => void;
  onFilmCraftDragEnd?: (effect: EffectEntry, x: number, y: number, cancelled: boolean) => void;
}

export const EffectCard = memo(function EffectCard({
  effect,
  isFavorite,
  isSelected = false,
  onToggleFavorite,
  onOpenTweak,
  onApply,
  onDragStart,
  onHover,
  onHoverChange,
  filmcraftLive = false,
  nleMode,
  isFocused = false,
  onApplyToFilmCraft,
  onBakeToClip,
  onFilmCraftDragStart,
  onFilmCraftDragMove,
  onFilmCraftDragEnd,
}: EffectCardProps) {
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [dragPending, setDragPending] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const draggingRef = useRef(false);
  const fcPointerDragRef = useRef(false);
  const pendingTimerRef = useRef<number | null>(null);

  const activeMode = nleMode ?? getNleMode();
  const canDragFile = isPlayableFileDraggable(effect, activeMode);
  const filmcraftMapped = mapToFilmCraftEffect(effect.id);
  const hasRecipe = isFilmCraftRecipe(effect.id);
  const cap = checkPresetCapabilities(
    effectToPresetDefinition(effect),
    { live: filmcraftLive },
    activeMode
  );
  const badgeColor = BADGE_COLORS[cap.badge] ?? BADGE_COLORS.Bake;

  useEffect(
    () => () => {
      if (pendingTimerRef.current !== null) window.clearTimeout(pendingTimerRef.current);
    },
    []
  );

  // Single click: select + preview in Right Inspector (zero FilmCraft RPCs).
  const handleCardSelect = useCallback(() => {
    if (draggingRef.current) {
      draggingRef.current = false;
      return;
    }
    onOpenTweak(effect);
  }, [effect, onOpenTweak]);

  // Quick "+ Apply" button or double-click: apply cleanly to FilmCraft or bake.
  const triggerDirectApply = useCallback(() => {
    if (filmcraftLive && (hasRecipe || filmcraftMapped) && onApplyToFilmCraft) {
      onApplyToFilmCraft(effect);
    } else if (onApply) {
      onApply(effect);
    } else if (!canDragFile) {
      onBakeToClip?.(effect);
    } else {
      onOpenTweak(effect);
    }
  }, [effect, filmcraftLive, hasRecipe, filmcraftMapped, onApplyToFilmCraft, onApply, canDragFile, onBakeToClip, onOpenTweak]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest("button")) return;
      startRef.current = { x: e.clientX, y: e.clientY };
    },
    []
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (fcPointerDragRef.current) {
        onFilmCraftDragMove?.(e.clientX, e.clientY);
        return;
      }
      if (!startRef.current || draggingRef.current) return;
      const dx = e.clientX - startRef.current.x;
      const dy = e.clientY - startRef.current.y;
      const threshold = 6;
      if (Math.hypot(dx, dy) >= threshold) {
        draggingRef.current = true;
        if (!canDragFile && filmcraftLive && onFilmCraftDragStart) {
          fcPointerDragRef.current = true;
          try {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          } catch {
            /* pointer capture unsupported */
          }
          onFilmCraftDragStart(effect, e.clientX, e.clientY);
          return;
        }
        if (canDragFile) {
          try {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          } catch {
            /* pointer capture unsupported */
          }
        }
        const result = onDragStart?.(effect) as unknown;
        if (result && typeof (result as Promise<void>).then === "function") {
          if (canDragFile) {
            pendingTimerRef.current = window.setTimeout(() => setDragPending(true), 150);
          }
          void (result as Promise<void>)
            .catch((): undefined => undefined)
            .finally(() => {
              if (pendingTimerRef.current !== null) {
                window.clearTimeout(pendingTimerRef.current);
                pendingTimerRef.current = null;
              }
              setDragPending(false);
            });
        }
      }
    },
    [canDragFile, filmcraftLive, effect, onDragStart, onFilmCraftDragStart, onFilmCraftDragMove]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const wasFcDrag = fcPointerDragRef.current;
      fcPointerDragRef.current = false;
      startRef.current = null;
      if (wasFcDrag) {
        try {
          if ((e.currentTarget as HTMLElement).hasPointerCapture?.(e.pointerId)) {
            (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
          }
        } catch {
          /* ignore */
        }
        onFilmCraftDragEnd?.(effect, e.clientX, e.clientY, e.type === "pointercancel");
      }
      window.setTimeout(() => {
        draggingRef.current = false;
      }, 60);
    },
    [effect, onFilmCraftDragEnd]
  );

  return (
    <div
      ref={cardRef}
      draggable={false}
      data-effect-id={effect.id}
      data-effect-card={effect.id}
      data-testid="effect-card"
      data-drag-pending={dragPending ? "true" : undefined}
      style={{
        ...cardStyle,
        ...(isHovered ? cardHoverStyle : {}),
        ...(isSelected || isFocused ? cardSelectedStyle : {}),
      }}
      onClick={handleCardSelect}
      onDragStart={(e) => {
        if (!canDragFile) {
          e.preventDefault();
          void onDragStart?.(effect);
        }
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        triggerDirectApply();
      }}
      onMouseEnter={() => {
        setIsHovered(true);
        setIsPreviewing(true);
        onHover?.(effect);
        onHoverChange?.(effect.id);
      }}
      onMouseLeave={() => {
        setIsHovered(false);
        setIsPreviewing(false);
        onHoverChange?.(null);
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div style={{ aspectRatio: "16 / 9", position: "relative" }}>
        <MediaPreview effect={effect} previewing={isPreviewing} />
        <div
          data-capability-badge={cap.badge}
          style={{
            position: "absolute",
            top: 5,
            right: 5,
            zIndex: 10,
            padding: "1px 6px",
            borderRadius: "999px",
            border: `1px solid ${badgeColor.border}`,
            background: "rgba(13,15,19,0.88)",
            color: badgeColor.text,
            fontSize: "9px",
            fontWeight: 700,
            letterSpacing: "0.02em",
          }}
        >
          {cap.badge}
        </div>
        {(isHovered || isSelected) && (
          <button
            type="button"
            data-action="quick-apply"
            onClick={(e) => {
              e.stopPropagation();
              triggerDirectApply();
            }}
            style={{
              position: "absolute",
              bottom: 5,
              right: 5,
              zIndex: 12,
              padding: "3px 8px",
              borderRadius: "6px",
              border: "1px solid rgba(34,211,238,0.7)",
              background: "rgba(13,15,19,0.92)",
              color: "#e0f2fe",
              fontSize: "10px",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            ⚡ Apply
          </button>
        )}
        {isHovered && (canDragFile || filmcraftLive) && (
          <span
            title={
              activeMode === "Concat"
                ? "Drag ProRes 4444 / Screen MP4 / LUT directly into Concat"
                : activeMode === "AfterEffects"
                  ? "Drag .jsx preset or overlay clip"
                  : canDragFile
                    ? "Drag playable overlay/LUT to editor"
                    : "Drag card directly onto FilmCraft"
            }
            aria-label="Drag to editor"
            style={{
              position: "absolute",
              bottom: 5,
              left: 5,
              zIndex: 12,
              padding: "2px 6px",
              borderRadius: "5px",
              border: `1px solid ${canDragFile ? "rgba(34,211,238,0.45)" : "rgba(192,132,252,0.55)"}`,
              background: "rgba(13,15,19,0.92)",
              color: canDragFile ? "#67e8f9" : "#e9d5ff",
              fontSize: "9.5px",
              fontWeight: 700,
              cursor: "grab",
            }}
          >
            {dragPending
              ? "Rendering…"
              : activeMode === "Concat"
                ? effect.delivery_tier === "blend_mp4"
                  ? "✋ Drag MP4"
                  : "✋ Drag to Concat"
                : activeMode === "AfterEffects"
                  ? effect.delivery_tier === "alpha_mov" || effect.delivery_tier === "blend_mp4"
                    ? "✋ Drag Overlay"
                    : "✋ Drag .jsx"
                  : canDragFile
                    ? "✋ Drag .mov"
                    : "✋ Drag to FC"}
          </span>
        )}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: "4px", marginTop: "6px" }}>
        <div style={nameStyle} title={effect.name}>
          {effect.name}
        </div>
        <Tooltip content={isFavorite ? "Remove from favorites" : "Add to favorites"} side="top">
          <button
            type="button"
            style={isFavorite ? { ...favoriteStyle, color: palette.warn } : favoriteStyle}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(effect.id);
            }}
            aria-label={isFavorite ? "Remove from favorites" : "Add to favorites"}
          >
            ★
          </button>
        </Tooltip>
      </div>
    </div>
  );
});

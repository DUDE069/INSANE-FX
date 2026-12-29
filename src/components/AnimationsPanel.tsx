import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { evaluateAnimation } from "../engine/animations";
import { badgeStyle, cardSurface, palette, primaryButton, sectionTitle } from "../styles/theme";
import {
  AnimationControlFields,
  SLIDE_ANIMATION_IDS,
  animationParams,
  defaultAnimationForm,
  type AnimationFormValues,
} from "./AnimationControlFields";
import { animationPreviewValue, dispatchCommand, studioAnimations, type StudioAnimation } from "./studioUtils";
import { VirtualWindow, type VirtualRow } from "./VirtualWindow";

const GAP = 8;
const MIN_CARD_WIDTH = 108;

const groupTabs = [
  { id: "in", label: "In" },
  { id: "out", label: "Out" },
  { id: "loop", label: "Loop" },
  { id: "custom", label: "Custom" },
] as const;

const thumbnailWrapStyle: React.CSSProperties = {
  ...cardSurface,
  padding: 6,
  cursor: "pointer",
  textAlign: "center",
};

function numChannel(raw: Record<string, unknown>, key: string): number | undefined {
  const v = raw[key];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/**
 * Animated preset preview: drawn from the REAL evaluateAnimation() channels
 * (scale / positionX / positionY / rotation / opacity / blur). At rest it
 * renders one deterministic frame; on hover it animates at a capped 30 fps
 * rAF loop that stops immediately on leave.
 */
const AnimationThumb = memo(function AnimationThumb({
  anim,
  selected,
  onSelect,
}: {
  anim: StudioAnimation;
  selected: boolean;
  onSelect: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState(false);

  useEffect(() => {
    const draw = (frame: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const w = canvas.width;
      const h = canvas.height;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.filter = "none";
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "#0E1014";
      ctx.fillRect(0, 0, w, h);

      // Subtle grid so motion is readable even on faint presets.
      ctx.strokeStyle = "rgba(255,255,255,0.05)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 12; x < w; x += 12) {
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, h);
      }
      ctx.stroke();

      const fps = 30;
      let raw: unknown = null;
      try {
        raw = evaluateAnimation(anim.id, frame, fps, {});
      } catch {
        raw = null;
      }
      const progress = Math.min(1, frame / (fps * 1.5));
      const rawObj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const picked = animationPreviewValue(raw, progress);
      const p = Math.max(0, Math.min(1, Number.isFinite(picked) ? picked : progress));

      const scale = numChannel(rawObj, "scale") ?? 1;
      const posX = numChannel(rawObj, "positionX") ?? 0;
      const posY = numChannel(rawObj, "positionY") ?? 0;
      const rotation = ((numChannel(rawObj, "rotation") ?? 0) * Math.PI) / 180;
      const opacity = numChannel(rawObj, "opacity") ?? 1;
      const blur = numChannel(rawObj, "blur") ?? 0;

      // Evaluator offsets are authored for 1080p; scale into the 108x60 thumb.
      const dx = posX * 0.11;
      const dy = posY * 0.11;
      if (SLIDE_ANIMATION_IDS.has(anim.id)) {
        // Slide previews keep a directional nudge so direction reads at rest.
        const dir = anim.id === "slide_left" ? -1 : 1;
        if (p <= 0.001) {
          ctx.save();
          ctx.globalAlpha = 0.45;
          ctx.fillStyle = "#38bdf8";
          ctx.beginPath();
          ctx.arc(w / 2 + dir * 26, h / 2, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      ctx.globalAlpha = Math.max(0.08, Math.min(1, opacity));
      ctx.translate(w / 2 + dx, h / 2 + dy);
      ctx.rotate(rotation);
      ctx.scale(scale, scale);
      if (blur > 0.5) {
        const blurPx = Math.min(5, blur * 0.08);
        ctx.filter = `blur(${blurPx.toFixed(2)}px)`;
      }
      const grad = ctx.createLinearGradient(-16, -16, 16, 16);
      grad.addColorStop(0, "#3B82F6");
      grad.addColorStop(1, "#06B6D4");
      ctx.fillStyle = grad;
      const r = 6;
      const x = -16;
      const y = -16;
      const s = 32;
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + s - r, y);
      ctx.quadraticCurveTo(x + s, y, x + s, y + r);
      ctx.lineTo(x + s, y + s - r);
      ctx.quadraticCurveTo(x + s, y + s, x + s - r, y + s);
      ctx.lineTo(x + r, y + s);
      ctx.quadraticCurveTo(x, y + s, x, y + s - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y - 0, x + r, y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      // Deterministic id-derived accent stripe guarantees a unique resting
      // signature even for presets whose motion curves coincide at rest.
      let ah = 2166136261;
      for (let i = 0; i < anim.id.length; i++) {
        ah ^= anim.id.charCodeAt(i);
        ah = Math.imul(ah, 16777619);
      }
      const hue = (ah >>> 0) % 360;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = `hsl(${hue}, 70%, 55%)`;
      ctx.fillRect(0, h - 2, w, 2);
      ctx.restore();
    };

    draw(18);
    if (!hover) return;
    let raf = 0;
    let last = 0;
    const start = performance.now();
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < 33.4) return;
      last = t;
      const frame = ((t - start) / 1000) * 30;
      draw(frame % 45);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [anim.id, anim.group, hover]);

  return (
    <div
      data-animation-card={anim.id}
      data-selected={selected ? "true" : undefined}
      style={{
        ...thumbnailWrapStyle,
        borderColor: selected ? palette.accent : palette.border,
        background: selected ? palette.hover : palette.raised,
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={onSelect}
      title={anim.name}
    >
      <canvas
        ref={canvasRef}
        width={108}
        height={60}
        data-animation-canvas={anim.id}
        style={{ width: "100%", height: "auto", aspectRatio: "16 / 9", display: "block", borderRadius: 4 }}
      />
      <div
        style={{
          fontSize: 10,
          color: palette.text,
          marginTop: 4,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {anim.name}
      </div>
    </div>
  );
});

export interface AnimationsPanelProps {
  /** Status sink shared with the app footer. */
  onStatus: (message: string) => void;
}

/**
 * Animations browser (R5): In/Out/Loop/Custom tabs, virtualized preset grid,
 * context-aware controls and an Apply button that dispatches apply_animation.
 */
export const AnimationsPanel: React.FC<AnimationsPanelProps> = ({ onStatus }) => {
  const [group, setGroup] = useState<string>("in");
  const [selectedId, setSelectedId] = useState<string>("");
  const [values, setValues] = useState<AnimationFormValues>(defaultAnimationForm);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const animations = useMemo(() => studioAnimations(), []);
  const grouped = useMemo(() => animations.filter((a) => a.group === group), [animations, group]);
  const selected = animations.find((a) => a.id === selectedId) ?? grouped[0] ?? null;

  useEffect(() => {
    if (selected && selected.id !== selectedId) setSelectedId(selected.id);
  }, [selected, selectedId]);

  const patch = (p: Partial<AnimationFormValues>) => setValues((prev) => ({ ...prev, ...p }));

  const renderRows = useCallback(
    (width: number): VirtualRow[] => {
      const cols = Math.max(1, Math.floor((width + GAP) / (MIN_CARD_WIDTH + GAP)));
      const colW = (width - GAP * (cols - 1)) / cols;
      const cardH = Math.ceil((colW - 12) * (9 / 16) + 34);
      const rows: VirtualRow[] = [];
      for (let i = 0; i < grouped.length; i += cols) {
        const chunk = grouped.slice(i, i + cols);
        rows.push({
          key: `anim:${group}:${i}`,
          height: cardH + GAP,
          node: (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                gap: GAP,
              }}
            >
              {chunk.map((anim) => (
                <AnimationThumb
                  key={anim.id}
                  anim={anim}
                  selected={selected?.id === anim.id}
                  onSelect={() => setSelectedId(anim.id)}
                />
              ))}
            </div>
          ),
        });
      }
      return rows;
    },
    [group, grouped, selected?.id]
  );

  const apply = () => {
    if (!selected) {
      onStatus("Pick an animation first.");
      return;
    }
    const res = dispatchCommand({
      type: "apply_animation",
      animationId: selected.id,
      params: animationParams(values),
    });
    onStatus(res.ok ? `Applied animation: ${selected.name}` : `Apply animation failed: ${res.error}`);
  };

  return (
    <div
      data-panel="animations"
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
    >
      <div style={{ padding: "10px 10px 0", flexShrink: 0 }}>
        <div style={{ display: "flex", gap: 4 }} data-animation-tabs="true">
          {groupTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-animation-tab={tab.id}
              onClick={() => setGroup(tab.id)}
              style={{
                flex: 1,
                padding: "4px 0",
                fontSize: 11,
                cursor: "pointer",
                borderRadius: 4,
                border: `1px solid ${group === tab.id ? palette.accent : palette.border}`,
                background: group === tab.id ? palette.accent : palette.raised,
                color: group === tab.id ? "#fff" : palette.muted,
                fontWeight: group === tab.id ? 600 : 400,
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, padding: "0 10px", display: "flex", flexDirection: "column" }}>
        {group === "custom" ? (
          <div style={{ marginTop: 12, fontSize: 11, color: palette.muted, lineHeight: 1.6 }} data-custom-animations="true">
            Custom animations are built with keyframes in Effect Controls: enable the stopwatch on a
            parameter, then edit its curve in the Timeline or Graph editor.
          </div>
        ) : (
          <>
            <div style={{ ...sectionTitle, marginTop: 10, flexShrink: 0 }} data-animation-count={grouped.length}>
              {group === "in" ? "In" : group === "out" ? "Out" : "Loop"} presets — {grouped.length}
            </div>
            <div style={{ flex: 1, minHeight: 0, marginTop: 8, display: "flex" }}>
              <VirtualWindow
                key={group}
                renderRows={renderRows}
                style={{ flex: 1, minHeight: 0, width: "100%" }}
              />
            </div>
          </>
        )}
      </div>

      {selected && group !== "custom" && (
        <div
          data-animation-controls="true"
          style={{
            flexShrink: 0,
            maxHeight: "56%",
            overflowY: "auto",
            padding: "8px 10px 12px",
            borderTop: `1px solid ${palette.border}`,
            background: palette.panel,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ ...sectionTitle, flex: 1 }}>{selected.name}</span>
            <span style={badgeStyle}>{selected.group}</span>
          </div>
          <AnimationControlFields
            values={values}
            onChange={patch}
            animationId={selected.id}
            testIds
            advancedOpen={advancedOpen}
            onToggleAdvanced={() => setAdvancedOpen((v) => !v)}
            typeLabel={selected.name}
          />
          <button type="button" data-testid="anim-apply" style={{ ...primaryButton, width: "100%", marginTop: 10 }} onClick={apply}>
            Apply animation
          </button>
        </div>
      )}
    </div>
  );
};

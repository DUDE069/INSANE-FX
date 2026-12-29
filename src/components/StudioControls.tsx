/**
 * Envato MOGRT-style Studio Controls.
 *
 * At most FIVE primary controls are exposed per effect (Amount / Style /
 * Colour / Speed / Mix). Every remaining catalog parameter lives inside a
 * collapsed "More controls" disclosure, so a 39-slider effect still presents
 * as a calm, safe 3-5 field surface.
 */
import React, { useCallback, useMemo, useRef, useState } from "react";
import type { EffectInstance, ParamTrack } from "../store/types";
import { inferParamUnit } from "../engine/presetEngine";
import { Icon } from "./Icons";
import { studio, timecodeStyle } from "../styles/studioTheme";

export interface StudioControl {
  key: string;
  label: string;
  kind: "amount" | "style" | "colour" | "speed" | "mix";
  paramKey: string;
  track: ParamTrack;
}

const PRIMARY_ORDER: StudioControl["kind"][] = ["amount", "style", "colour", "speed", "mix"];

function classify(key: string, index: number): StudioControl["kind"] {
  const k = key.toLowerCase();
  if (/colou?r|hue|tint|sat/.test(k)) return "colour";
  if (/speed|rate|frequency|duration|phase|time/.test(k)) return "speed";
  if (/mix|blend|opacity|fade|amount/.test(k)) return "mix";
  if (index === 1) return "style";
  return "amount";
}

const LABELS: Record<StudioControl["kind"], string> = {
  amount: "Amount",
  style: "Style",
  colour: "Colour",
  speed: "Speed",
  mix: "Mix",
};

export function studioControlsFor(effect: EffectInstance): {
  primary: StudioControl[];
  extra: Array<{ key: string; track: ParamTrack }>;
} {
  const entries = Object.entries(effect.params ?? {});
  if (
    effect.effectId.startsWith("p0_") ||
    effect.effectId.startsWith("p1_") ||
    effect.effectId.startsWith("user_")
  ) {
    const primary = entries.slice(0, 6).map(([key, track], index) => ({
      key,
      label: track.label && track.label !== "Amount" ? track.label : key.replace(/[_-]+/g, " "),
      kind: PRIMARY_ORDER[Math.min(index, PRIMARY_ORDER.length - 1)],
      paramKey: key,
      track,
    }));
    const extra = entries.slice(6).map(([key, track]) => ({ key, track }));
    return { primary, extra };
  }
  const chosen = new Map<StudioControl["kind"], StudioControl>();
  const used = new Set<string>();
  entries.forEach(([key, track], index) => {
    if (chosen.size >= 5) return;
    const kind = classify(key, index);
    if (chosen.has(kind)) return;
    chosen.set(kind, { key, label: LABELS[kind], kind, paramKey: key, track });
    used.add(key);
  });
  // Guarantee an "Amount" even for oddly-named single-slider effects.
  if (!chosen.size && entries.length) {
    const [key, track] = entries[0];
    chosen.set("amount", { key, label: "Amount", kind: "amount", paramKey: key, track });
    used.add(key);
  }
  const primary = PRIMARY_ORDER.map((k) => chosen.get(k)).filter(Boolean) as StudioControl[];
  const extra = entries.filter(([key]) => !used.has(key)).map(([key, track]) => ({ key, track }));
  return { primary: primary.slice(0, 5), extra };
}

export interface StudioControlsProps {
  effect: EffectInstance;
  frame: number;
  onSetParam: (paramKey: string, value: number) => void;
  onAddKeyframe: (paramKey: string, value: number) => void;
  onResetParam: (paramKey: string) => void;
}

const labelStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: studio.muted,
};

const readoutStyle: React.CSSProperties = {
  ...timecodeStyle,
  width: 46,
  textAlign: "right",
  cursor: "ew-resize",
  userSelect: "none",
  border: "none",
  background: "transparent",
};

export const StudioControls: React.FC<StudioControlsProps> = ({
  effect,
  frame,
  onSetParam,
  onAddKeyframe,
  onResetParam,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const dragRef = useRef<{ x: number; value: number; min: number; max: number; key: string } | null>(
    null
  );
  const { primary, extra } = useMemo(() => studioControlsFor(effect), [effect]);

  const onReadoutDown = useCallback(
    (e: React.PointerEvent<HTMLInputElement>, c: StudioControl) => {
      dragRef.current = {
        x: e.clientX,
        value: c.track.value,
        min: c.track.min,
        max: c.track.max,
        key: c.paramKey,
      };
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    },
    []
  );

  const onReadoutMove = useCallback(
    (e: React.PointerEvent<HTMLInputElement>) => {
      const d = dragRef.current;
      if (!d) return;
      const span = d.max - d.min || 1;
      const next = Math.max(d.min, Math.min(d.max, d.value + ((e.clientX - d.x) / 160) * span));
      const step = effect.params[d.key]?.step || 0.01;
      onSetParam(d.key, Math.round(next / step) * step);
    },
    [effect.params, onSetParam]
  );

  const onReadoutUp = useCallback(() => {
    dragRef.current = null;
  }, []);

  return (
    <div data-studio-controls="true" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {primary.map((c) => {
        const t = c.track;
        const span = t.max - t.min || 1;
        const pct = Math.max(0, Math.min(100, ((t.value - t.min) / span) * 100));
        const hasKey = t.keyframes.some((k) => k.frame === frame);
        return (
          <div
            key={c.paramKey}
            className="param-control slider"
            data-param-control={c.kind}
            data-param-key={c.paramKey}
            style={{ ["--progress" as string]: `${pct}%` }}
          >
            <div
              className="param-control__header"
              style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 5 }}
            >
              <label className="param-control__title" style={labelStyle}>
                {c.label}
              </label>
              <span style={{ flex: 1 }} />
              <input
                className="param-control__readout"
                type="text"
                inputMode="decimal"
                value={Number.isFinite(t.value) ? String(Math.round(t.value * 100) / 100) : "0"}
                onPointerDown={(e) => onReadoutDown(e, c)}
                onPointerMove={onReadoutMove}
                onPointerUp={onReadoutUp}
                onPointerCancel={onReadoutUp}
                onDoubleClick={() => onResetParam(c.paramKey)}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) onSetParam(c.paramKey, Math.max(t.min, Math.min(t.max, v)));
                }}
                style={readoutStyle}
                aria-label={`${c.label} value`}
                title="Drag to scrub · double-click to reset"
              />
              <span
                data-param-unit={inferParamUnit(c.paramKey)}
                style={{ fontSize: 9, color: studio.muted, minWidth: 18, textAlign: "left" }}
              >
                {inferParamUnit(c.paramKey)}
              </span>
              <button
                type="button"
                className={`param-control__anim-btn${hasKey ? " param-control__anim-btn--active" : ""}`}
                data-action="add-keyframe"
                data-param={c.paramKey}
                aria-label="Add animation keyframe"
                title={hasKey ? "Keyframe at playhead" : "Add keyframe at playhead"}
                onClick={() => onAddKeyframe(c.paramKey, t.value)}
                style={{
                  width: 16,
                  height: 16,
                  display: "grid",
                  placeItems: "center",
                  border: "none",
                  background: "transparent",
                  padding: 0,
                  cursor: "pointer",
                  opacity: hasKey ? 1 : 0,
                  color: hasKey ? studio.keyframe : studio.muted,
                  transition: "opacity .12s ease",
                }}
              >
                <span className="param-control__anim-icon param-control__anim-icon--off" style={{ display: hasKey ? "none" : "block" }}>
                  <Icon name="keyframe" size={13} />
                </span>
                <span className="param-control__anim-icon param-control__anim-icon--add" style={{ display: "none" }}>
                  <Icon name="keyframeOn" size={13} />
                </span>
                <span
                  className="param-control__anim-icon param-control__anim-icon--focused"
                  style={{ display: hasKey ? "block" : "none" }}
                >
                  <Icon name="keyframeActive" size={13} />
                </span>
              </button>
            </div>
            <input
              className="slider__range"
              type="range"
              min={t.min}
              max={t.max}
              step={t.step || 0.01}
              value={t.value}
              onChange={(e) => onSetParam(c.paramKey, Number(e.target.value))}
              data-testid={`studio-${c.kind}`}
              aria-label={c.label}
              style={{ width: "100%", height: 16, margin: 0, appearance: "none", background: "transparent" }}
            />
          </div>
        );
      })}

      {extra.length > 0 && (
        <div data-more-controls="true">
          <button
            type="button"
            data-action="more-controls"
            onClick={() => setMoreOpen((v) => !v)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 5,
              width: "100%",
              padding: "6px 0",
              border: "none",
              borderTop: `1px solid ${studio.border}`,
              background: "transparent",
              color: studio.muted,
              fontSize: 11,
              cursor: "pointer",
            }}
          >
            <Icon name="chevron" size={13} style={{ transform: moreOpen ? "rotate(180deg)" : undefined }} />
            More controls <span style={{ marginLeft: "auto" }}>{extra.length}</span>
          </button>
          {moreOpen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 9, paddingBottom: 6 }}>
              {extra.map(({ key, track }) => (
                <div key={key} className="param-control slider" data-param-key={key} style={{ ["--progress" as string]: `${((track.value - track.min) / (track.max - track.min || 1)) * 100}%` }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3 }}>
                    <label style={labelStyle}>{key.replace(/_/g, " ")}</label>
                    <span style={{ flex: 1 }} />
                    <span style={timecodeStyle}>
                      {Math.round(track.value * 100) / 100} {inferParamUnit(key)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={track.min}
                    max={track.max}
                    step={track.step || 0.01}
                    value={track.value}
                    onChange={(e) => onSetParam(key, Number(e.target.value))}
                    aria-label={key}
                    style={{ width: "100%", height: 14, margin: 0, appearance: "none", background: "transparent" }}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

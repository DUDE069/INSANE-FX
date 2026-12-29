import React from "react";
import { inputStyle, numberInputStyle, palette, sectionTitle, selectStyle } from "../styles/theme";

/** Explicit slide-preset ids (exact set lookup replaces substring matching). */
export const SLIDE_ANIMATION_IDS: ReadonlySet<string> = new Set(["slide_left", "slide_right", "slide_out"]);

/**
 * Shared animation parameter form (R5) used by both the Animations panel and
 * the per-layer Animation Controls. Purely controlled - it never mutates.
 */
export interface AnimationFormValues {
  duration: number;
  delay: number;
  easing: string;
  direction: string;
  startValue: number;
  endValue: number;
  repeat: number;
  reverse: boolean;
}

export const EASING_OPTIONS = ["Linear", "Ease In", "Ease Out", "Ease In-Out", "Bezier"] as const;
export const DIRECTION_OPTIONS = ["Left", "Right", "Up", "Down"] as const;

export const defaultAnimationForm: AnimationFormValues = {
  duration: 1.5,
  delay: 0,
  easing: "Ease Out",
  direction: "Left",
  startValue: 0,
  endValue: 1,
  repeat: 1,
  reverse: false,
};

/** UI easing labels -> S1 Interp ids (consumed by evaluateAnimation). */
const EASING_TO_INTERP: Record<string, string> = {
  Linear: "linear",
  "Ease In": "ease_in",
  "Ease Out": "ease_out",
  "Ease In-Out": "ease_in_out",
  Bezier: "bezier",
};

/**
 * Serialise the form into the params map S1's evaluator reads
 * (normalizeAnimationParams): duration/delay in seconds, easing as an Interp
 * string, direction as a slide-direction string, startValue/endValue, repeat
 * and reverse. The frozen Command type says Record<string, number>; the
 * evaluator accepts the string easing/direction at runtime (reported).
 */
export function animationParams(values: AnimationFormValues): Record<string, unknown> {
  return {
    duration: values.duration,
    delay: values.delay,
    easing: EASING_TO_INTERP[values.easing] ?? "linear",
    direction: values.direction.toLowerCase(),
    startValue: values.startValue,
    endValue: values.endValue,
    repeat: values.repeat,
    reverse: values.reverse ? 1 : 0,
  };
}

const rowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  marginTop: 8,
};

const labelStyle: React.CSSProperties = {
  fontSize: 11,
  color: palette.text,
  width: 84,
  flexShrink: 0,
};

const valueStyle: React.CSSProperties = {
  fontSize: 10,
  color: palette.muted,
  fontFamily: "'Cascadia Code', Consolas, monospace",
  minWidth: 34,
  textAlign: "right",
};

export interface AnimationControlFieldsProps {
  values: AnimationFormValues;
  onChange: (patch: Partial<AnimationFormValues>) => void;
  /** The animation id decides whether Direction is applicable (slide_*). */
  animationId?: string;
  /** Emit the required data-testids (Animations panel) or plain controls. */
  testIds?: boolean;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
  /** Read-only type label shown above the controls. */
  typeLabel?: string;
}

export const AnimationControlFields: React.FC<AnimationControlFieldsProps> = ({
  values,
  onChange,
  animationId = "",
  testIds = false,
  advancedOpen,
  onToggleAdvanced,
  typeLabel,
}) => {
  const isSlide = SLIDE_ANIMATION_IDS.has(animationId);

  return (
    <div data-animation-form="true">
      {typeLabel && (
        <div style={rowStyle}>
          <span style={labelStyle}>Type</span>
          <span data-animation-type="true" style={{ fontSize: 11, color: palette.param }}>
            {typeLabel}
          </span>
        </div>
      )}

      <div style={rowStyle}>
        <span style={labelStyle}>Duration</span>
        <input
          type="range"
          data-testid={testIds ? "anim-duration" : undefined}
          min={0.2}
          max={5}
          step={0.1}
          value={values.duration}
          onChange={(e) => onChange({ duration: Number(e.target.value) })}
          style={{ flex: 1, accentColor: palette.param }}
        />
        <span style={valueStyle}>{values.duration.toFixed(1)}s</span>
      </div>

      <div style={rowStyle}>
        <span style={labelStyle}>Delay</span>
        <input
          type="range"
          data-testid={testIds ? "anim-delay" : undefined}
          min={0}
          max={3}
          step={0.05}
          value={values.delay}
          onChange={(e) => onChange({ delay: Number(e.target.value) })}
          style={{ flex: 1, accentColor: palette.param }}
        />
        <span style={valueStyle}>{values.delay.toFixed(2)}s</span>
      </div>

      <div style={rowStyle}>
        <span style={labelStyle}>Easing</span>
        <select
          data-testid={testIds ? "anim-easing" : undefined}
          style={selectStyle}
          value={values.easing}
          onChange={(e) => onChange({ easing: e.target.value })}
        >
          {EASING_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      </div>

      {isSlide && (
        <div style={rowStyle}>
          <span style={labelStyle}>Direction</span>
          <select
            data-testid={testIds ? "anim-direction" : undefined}
            style={selectStyle}
            value={values.direction}
            onChange={(e) => onChange({ direction: e.target.value })}
          >
            {DIRECTION_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </div>
      )}

      <div style={{ marginTop: 8 }}>
        <button
          type="button"
          data-testid={testIds ? "anim-advanced" : undefined}
          onClick={onToggleAdvanced}
          style={{
            width: "100%",
            textAlign: "left",
            background: "transparent",
            border: "none",
            color: palette.muted,
            ...sectionTitle,
            cursor: "pointer",
            padding: "4px 0",
          }}
        >
          {advancedOpen ? "▾" : "▸"} Advanced
        </button>
        {advancedOpen && (
          <div data-advanced-open="true" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, padding: "6px 0" }}>
            <label style={{ fontSize: 10, color: palette.muted }}>
              Start Value
              <input
                type="number"
                style={{ ...numberInputStyle, width: "100%" }}
                value={values.startValue}
                step={0.05}
                onChange={(e) => onChange({ startValue: Number(e.target.value) })}
              />
            </label>
            <label style={{ fontSize: 10, color: palette.muted }}>
              End Value
              <input
                type="number"
                style={{ ...numberInputStyle, width: "100%" }}
                value={values.endValue}
                step={0.05}
                onChange={(e) => onChange({ endValue: Number(e.target.value) })}
              />
            </label>
            <label style={{ fontSize: 10, color: palette.muted }}>
              Repeat
              <input
                type="number"
                min={1}
                max={10}
                style={{ ...numberInputStyle, width: "100%" }}
                value={values.repeat}
                onChange={(e) => onChange({ repeat: Math.max(1, Number(e.target.value)) })}
              />
            </label>
            <label style={{ fontSize: 10, color: palette.muted, display: "flex", alignItems: "center", gap: 6, marginTop: 12 }}>
              <input
                type="checkbox"
                checked={values.reverse}
                onChange={(e) => onChange({ reverse: e.target.checked })}
              />
              Reverse
            </label>
          </div>
        )}
      </div>

      <input
        type="hidden"
        data-animation-form-values={JSON.stringify(values)}
        style={inputStyle}
      />
    </div>
  );
};

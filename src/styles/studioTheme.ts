/**
 * Phase B visual system: calm dark surface hierarchy + crisp stroke icons.
 *
 * Values mirror the measured effect.app layout (56px rail / 310px library /
 * 256px inspector / 319x58 floating toolbar / 6px slim scrollbars).
 * No emoji anywhere in the Phase B shell - every glyph is a stroke SVG.
 */
import type { CSSProperties } from "react";

export const studio = {
  surface0: "#0D0F13",
  surface1: "#14171E",
  surface2: "#1B1F2A",
  surface3: "#232936",
  border: "#262C3A",
  text: "#EDF2F9",
  muted: "#8A94A6",
  accent: "#4C8DFF",
  cyan: "#22D3EE",
  amber: "#F5B544",
  keyframe: "#C084FC",
  danger: "#F87171",
  ok: "#34D399",
} as const;

export const railWidth = 56;
export const libraryWidth = 344;
export const inspectorWidth = 292;
export const toolbarWidth = 319;
export const toolbarHeight = 58;

/** Global slim scrollbars (6px) injected once by the shell. */
export const slimScrollbars = `
  * { scrollbar-width: thin; scrollbar-color: #333B4D transparent; }
  *::-webkit-scrollbar { width: 6px; height: 6px; }
  *::-webkit-scrollbar-track { background: transparent; }
  *::-webkit-scrollbar-thumb { background: #333B4D; border-radius: 3px; }
  *::-webkit-scrollbar-thumb:hover { background: #4A556B; }
`;

export const focusRing = (color = studio.accent): CSSProperties => ({
  outline: `1px solid ${color}`,
  outlineOffset: 1,
});

/** Shared monospace timecode styling (effect.app uses tabular numbers). */
export const timecodeStyle: CSSProperties = {
  fontVariantNumeric: "tabular-nums",
  fontFamily: "'Cascadia Code', 'SFMono-Regular', Consolas, monospace",
  fontSize: 11,
  color: studio.text,
  letterSpacing: "0.02em",
};

export const pillStyle: CSSProperties = {
  height: 26,
  padding: "0 9px",
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
  borderRadius: 13,
  border: `1px solid ${studio.border}`,
  background: studio.surface2,
  color: studio.muted,
  fontSize: 11,
  cursor: "pointer",
  whiteSpace: "nowrap",
  userSelect: "none",
};

export const primaryPillStyle: CSSProperties = {
  ...pillStyle,
  background: studio.accent,
  borderColor: studio.accent,
  color: "#fff",
  fontWeight: 700,
};

/**
 * Centralised studio palette + shared inline-style atoms (Spec 008).
 *
 * The studio uses the inline-style system (no Tailwind pipeline): every
 * component imports these constants so the dark studio look stays in one
 * place. Blueprint shell colours are preserved from Spec 006.
 */
import type { CSSProperties } from "react";

export const palette = {
  /** App canvas */
  canvas: "#0E1014",
  /** Panels / header / rails */
  panel: "#151820",
  /** Cards / raised controls */
  raised: "#1B1F2A",
  /** Hover state */
  hover: "#222836",
  /** Hairline border */
  border: "rgba(255,255,255,0.08)",
  /** Primary text */
  text: "#F1F5F9",
  /** Muted text */
  muted: "#8B95A7",
  /** Primary accent */
  accent: "#3B82F6",
  /** Parameter accent */
  param: "#06B6D4",
  /** Warning / pin */
  warn: "#fbbf24",
  /** Destructive */
  danger: "#f87171",
  /** Success */
  ok: "#34d399",
  /** Keyframe interpolation colours */
  hold: "#8B95A7",
  bezier: "#a78bfa",
  playhead: "#f472b6",
} as const;

export const fonts = {
  ui: "'Segoe UI', Tahoma, Arial, sans-serif",
  mono: "'Cascadia Code', Consolas, 'Courier New', monospace",
} as const;

export const radii = {
  sm: 4,
  md: 6,
  lg: 10,
  pill: 999,
} as const;

/* ------------------------------ atoms ------------------------------ */

export const surface: CSSProperties = {
  background: palette.panel,
  border: `1px solid ${palette.border}`,
  borderRadius: radii.lg,
};

export const cardSurface: CSSProperties = {
  background: palette.raised,
  border: `1px solid ${palette.border}`,
  borderRadius: radii.lg,
};

export const sectionTitle: CSSProperties = {
  fontSize: 10,
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: palette.muted,
  fontWeight: 700,
};

export const inputStyle: CSSProperties = {
  width: "100%",
  padding: "6px 9px",
  boxSizing: "border-box",
  border: `1px solid ${palette.border}`,
  borderRadius: radii.md,
  fontSize: 12,
  background: palette.canvas,
  color: palette.text,
  outline: "none",
  fontFamily: fonts.ui,
};

export const selectStyle: CSSProperties = {
  ...inputStyle,
  cursor: "pointer",
  padding: "5px 8px",
};

export const numberInputStyle: CSSProperties = {
  ...inputStyle,
  width: 62,
  padding: "3px 6px",
  fontSize: 11,
  fontFamily: fonts.mono,
};

export const pillButton: CSSProperties = {
  padding: "4px 10px",
  border: `1px solid ${palette.border}`,
  borderRadius: radii.pill,
  fontSize: 11,
  cursor: "pointer",
  background: palette.raised,
  color: palette.muted,
  whiteSpace: "nowrap",
};

export const pillActive: CSSProperties = {
  ...pillButton,
  border: `1px solid ${palette.accent}`,
  background: palette.accent,
  color: "#fff",
  fontWeight: 600,
};

export const smallButton: CSSProperties = {
  padding: "2px 7px",
  border: `1px solid ${palette.border}`,
  borderRadius: radii.sm,
  fontSize: 10,
  cursor: "pointer",
  background: palette.panel,
  color: palette.text,
  whiteSpace: "nowrap",
};

export const iconButton: CSSProperties = {
  padding: "1px 5px",
  border: `1px solid ${palette.border}`,
  borderRadius: radii.sm,
  fontSize: 11,
  lineHeight: 1.25,
  cursor: "pointer",
  background: palette.panel,
  color: palette.text,
};

export const primaryButton: CSSProperties = {
  padding: "6px 12px",
  background: palette.accent,
  color: "#fff",
  border: "none",
  borderRadius: radii.md,
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};

export const secondaryButton: CSSProperties = {
  ...primaryButton,
  background: palette.raised,
  border: `1px solid ${palette.border}`,
  color: palette.text,
};

export const badgeStyle: CSSProperties = {
  fontSize: 9,
  color: palette.muted,
  border: `1px solid ${palette.border}`,
  borderRadius: radii.pill,
  padding: "1px 7px",
  background: palette.panel,
  whiteSpace: "nowrap",
};

export const groupHeaderStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "10px 2px 6px",
  position: "sticky",
  top: 0,
  zIndex: 2,
  background: palette.panel,
};

export const emptyStateStyle: CSSProperties = {
  padding: "22px 12px",
  textAlign: "center",
  color: palette.muted,
  fontSize: 12,
  lineHeight: 1.5,
};

export const scrollAreaStyle: CSSProperties = {
  overflowY: "auto",
  minHeight: 0,
};

/** 16:9 box used by every preview surface. */
export const aspect169: CSSProperties = {
  position: "relative",
  width: "100%",
  aspectRatio: "16 / 9",
  overflow: "hidden",
  borderRadius: radii.md,
  background: "#000000",
};

/** 319x58 floating media-stage toolbar (measured effect.app geometry). */
import React from "react";
import { Icon } from "./Icons";
import { studio, toolbarHeight, toolbarWidth } from "../styles/studioTheme";

export interface FloatingToolbarProps {
  zoom: number;
  onZoom: (z: number) => void;
  beforeAfter: boolean;
  onToggleBeforeAfter: () => void;
  onPng: () => void;
  recording: boolean;
  onToggleRecord: () => void;
  onDrag: () => void;
  onExport: () => void;
}

const btn: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  height: 30,
  padding: "0 6px",
  border: "none",
  borderRadius: 6,
  background: "transparent",
  color: studio.muted,
  fontSize: 10,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

export const FloatingToolbar: React.FC<FloatingToolbarProps> = ({
  zoom,
  onZoom,
  beforeAfter,
  onToggleBeforeAfter,
  onPng,
  recording,
  onToggleRecord,
  onDrag,
  onExport,
}) => (
  <div
    data-toolbar="floating"
    style={{
      position: "absolute",
      left: "50%",
      bottom: 134,
      transform: "translateX(-50%)",
      width: toolbarWidth,
      height: toolbarHeight,
      display: "flex",
      alignItems: "center",
      gap: 2,
      padding: "0 6px",
      boxSizing: "border-box",
      borderRadius: 12,
      border: `1px solid ${studio.border}`,
      background: "rgba(20,23,30,0.94)",
      boxShadow: "0 8px 28px rgba(0,0,0,0.55)",
      backdropFilter: "blur(8px)",
      zIndex: 20,
    }}
  >
    <button type="button" data-toolbar-action="zoom" style={{ ...btn, color: studio.text }} onClick={() => onZoom(zoom >= 200 ? 50 : zoom + 25)} title="Zoom">
      <Icon name="zoom" size={13} />
      <span style={{ fontVariantNumeric: "tabular-nums" }}>{zoom}%</span>
    </button>
    <button
      type="button"
      data-toolbar-action="before-after"
      style={{ ...btn, color: beforeAfter ? studio.cyan : studio.muted }}
      onClick={onToggleBeforeAfter}
      title="Before / After"
    >
      <Icon name="before" size={13} />
    </button>
    <button type="button" data-toolbar-action="png" style={btn} onClick={onPng} title="Export PNG">
      <Icon name="image" size={13} />
    </button>
    <button
      type="button"
      data-toolbar-action="record"
      style={{ ...btn, color: recording ? "#F87171" : studio.muted }}
      onClick={onToggleRecord}
      title={recording ? "Stop live recording" : "Record parameters in real time"}
    >
      <Icon name="record" size={13} />
      {recording && <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#F87171" }} />}
    </button>
    <button type="button" data-toolbar-action="drag" style={btn} onClick={onDrag} title="Drag to NLE">
      <Icon name="drag" size={13} />
    </button>
    <span style={{ flex: 1 }} />
    <button
      type="button"
      data-toolbar-action="export"
      onClick={onExport}
      title="Export image or video"
      style={{
        height: 32,
        padding: "0 11px",
        borderRadius: 8,
        border: "none",
        background: studio.accent,
        color: "#fff",
        fontSize: 11,
        fontWeight: 700,
        cursor: "pointer",
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
      }}
    >
      <Icon name="export" size={13} /> EXPORT
    </button>
  </div>
);

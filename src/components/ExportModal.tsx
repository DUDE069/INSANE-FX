/** Export popover: Image / Video, duration, format, FPS and quality. */
import React, { useState } from "react";
import type { GpuExportFormat, GpuExportQuality } from "../engine/tauriBridge";
import { getNleCapability, NLE_CAPABILITIES, type NleMode } from "../engine/nleAdapter";
import { Icon } from "./Icons";
import { studio, timecodeStyle } from "../styles/studioTheme";

export interface ExportSelection {
  kind: "image" | "video";
  duration: number;
  format: GpuExportFormat;
  fps: 24 | 25 | 30 | 50 | 60;
  quality: GpuExportQuality;
  name: string;
  nleMode?: NleMode;
  blackBackground?: boolean;
}

export interface ExportModalProps {
  open: boolean;
  nleMode?: NleMode;
  onNleModeChange?: (mode: NleMode) => void;
  progress: { done: number; total: number } | null;
  onClose: () => void;
  onExport: (selection: ExportSelection) => void;
  onOpenUniversalBundle?: () => void;
}

const formats: Array<{ id: GpuExportFormat; label: string; hint: string }> = [
  { id: "mp4", label: "MP4", hint: "yuv420p · Concat / Screen" },
  { id: "webm", label: "WebM", hint: "VP9 yuva420p · straight alpha" },
  { id: "mov", label: "ProRes 4444", hint: ".mov · straight alpha" },
  { id: "png", label: "PNG sequence", hint: "frame_%04d.png" },
  { id: "cube", label: ".cube LUT", hint: "33³ HALD WebGL baked" },
  { id: "mlt", label: "Kdenlive .mlt", hint: "frei0r/avfilter + qtblend" },
  { id: "prfpset", label: "Premiere .prfpset", hint: "PremiereData v3 XML" },
];

const segStyle: React.CSSProperties = {
  padding: "5px 9px",
  border: `1px solid ${studio.border}`,
  background: studio.surface2,
  color: studio.muted,
  fontSize: 10,
  cursor: "pointer",
};

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  nleMode = "Universal",
  onNleModeChange,
  progress,
  onClose,
  onExport,
  onOpenUniversalBundle,
}) => {
  const [kind, setKind] = useState<"image" | "video">("video");
  const [duration, setDuration] = useState(5);
  const [format, setFormat] = useState<GpuExportFormat>("webm");
  const [fps, setFps] = useState<24 | 25 | 30 | 50 | 60>(30);
  const [quality, setQuality] = useState<GpuExportQuality>("Better");
  const [name, setName] = useState("INSANE-EFFECTS composition");
  const [blackBackground, setBlackBackground] = useState(nleMode === "FilmForth" || nleMode === "Concat");

  if (!open) return null;
  const cap = getNleCapability(nleMode);

  return (
    <div
      data-export-modal="true"
      style={{ position: "fixed", inset: 0, zIndex: 2000, display: "grid", placeItems: "center", background: "rgba(5,7,10,0.72)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{ width: 480, maxWidth: "92vw", borderRadius: 12, border: `1px solid ${studio.border}`, background: studio.surface1, boxShadow: "0 24px 70px rgba(0,0,0,0.7)", padding: 18 }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 14, color: studio.text, flex: 1 }}>Export composition</h3>
          <button type="button" onClick={onClose} aria-label="Close export" style={{ border: "none", background: "transparent", color: studio.muted, cursor: "pointer" }}>
            <Icon name="close" size={16} />
          </button>
        </div>

        <div style={{ display: "flex", gap: 4, marginBottom: 14 }}>
          {(["image", "video"] as const).map((k) => (
            <button
              key={k}
              type="button"
              data-export-kind={k}
              onClick={() => {
                setKind(k);
                if (k === "image") setFormat("png");
                else setFormat("webm");
              }}
              style={{ ...segStyle, flex: 1, borderRadius: 6, background: kind === k ? studio.accent : studio.surface2, color: kind === k ? "#fff" : studio.muted, borderColor: kind === k ? studio.accent : studio.border }}
            >
              {k === "image" ? "Image" : "Video"}
            </button>
          ))}
        </div>

        <label style={{ display: "block", fontSize: 10, color: studio.muted, marginBottom: 5 }}>Name</label>
        <input
          data-export-name
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={{ width: "100%", height: 30, boxSizing: "border-box", borderRadius: 6, border: `1px solid ${studio.border}`, background: studio.surface0, color: studio.text, padding: "0 9px", fontSize: 11, marginBottom: 14 }}
        />

        <div style={{ display: "flex", gap: 10, marginBottom: 14 }}>
          <div style={{ flex: 1 }}>
            <label style={{ display: "block", fontSize: 10, color: studio.muted, marginBottom: 5 }}>Duration</label>
            <select
              data-export-duration
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value))}
              style={{ width: "100%", height: 30, borderRadius: 6, border: `1px solid ${studio.border}`, background: studio.surface0, color: studio.text, fontSize: 11 }}
            >
              <option value={5}>5 seconds</option>
              <option value={10}>10 seconds</option>
              <option value={0}>Clip length</option>
            </select>
          </div>
          <div style={{ flex: 1 }}>
            <label style={{ display: "block", fontSize: 10, color: studio.muted, marginBottom: 5 }}>FPS</label>
            <select
              data-export-fps
              value={fps}
              onChange={(e) => setFps(Number(e.target.value) as 24 | 25 | 30 | 50 | 60)}
              style={{ width: "100%", height: 30, borderRadius: 6, border: `1px solid ${studio.border}`, background: studio.surface0, color: studio.text, fontSize: 11 }}
            >
              {[24, 25, 30, 50, 60].map((f) => (
                <option key={f} value={f}>{f} fps</option>
              ))}
            </select>
          </div>
          <div style={{ flex: 1 }}>
            <label style={{ display: "block", fontSize: 10, color: studio.muted, marginBottom: 5 }}>Quality</label>
            <select
              data-export-quality
              value={quality}
              onChange={(e) => setQuality(e.target.value as GpuExportQuality)}
              style={{ width: "100%", height: 30, borderRadius: 6, border: `1px solid ${studio.border}`, background: studio.surface0, color: studio.text, fontSize: 11 }}
            >
              {["Good", "Better", "Best"].map((q) => (
                <option key={q} value={q}>{q}</option>
              ))}
            </select>
          </div>
        </div>

        <label style={{ display: "block", fontSize: 10, color: studio.muted, marginBottom: 5 }}>Target NLE</label>
        <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
          <select
            data-export-nle
            value={nleMode}
            onChange={(e) => {
              const next = e.target.value as NleMode;
              onNleModeChange?.(next);
              if (next === "FilmForth") {
                setFormat("mp4");
                setBlackBackground(true);
              } else if (next === "Concat" || next === "FilmCraft") {
                setFormat("mov");
                setBlackBackground(false);
              } else if (next === "Kdenlive") {
                setFormat("mlt");
              } else if (next === "Premiere") {
                setFormat("prfpset");
              } else if (next === "CapCut") {
                setFormat("mov");
              } else {
                setFormat("webm");
              }
            }}
            style={{ flex: 1, height: 30, borderRadius: 6, border: `1px solid ${studio.border}`, background: studio.surface0, color: studio.text, fontSize: 11, padding: "0 6px" }}
          >
            {Object.values(NLE_CAPABILITIES).map((c) => (
              <option key={c.mode} value={c.mode}>{c.label}</option>
            ))}
          </select>
        </div>
        <div style={{ fontSize: 9, color: studio.muted, marginBottom: 12, padding: "6px 8px", borderRadius: 6, background: studio.surface0, border: `1px solid ${studio.border}` }}>
          <div><strong style={{ color: studio.text }}>Primary:</strong> {cap.primaryFormats.join(" · ")}</div>
          <div><strong style={{ color: studio.text }}>Fallback:</strong> {cap.fallbackFormats.join(" · ")}</div>
          <div style={{ marginTop: 2 }}>{cap.note}</div>
        </div>

        <label style={{ display: "block", fontSize: 10, color: studio.muted, marginBottom: 6 }}>Format</label>
        <div data-export-formats style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, marginBottom: 12 }}>
          {formats.map((f) => (
            <button
              key={f.id}
              type="button"
              data-export-format={f.id}
              onClick={() => setFormat(f.id)}
              style={{ textAlign: "left", padding: "7px 9px", borderRadius: 6, border: `1px solid ${format === f.id ? studio.accent : studio.border}`, background: format === f.id ? "rgba(76,141,255,0.14)" : studio.surface2, cursor: "pointer" }}
            >
              <div style={{ fontSize: 11, color: format === f.id ? studio.text : studio.muted, fontWeight: 600 }}>{f.label}</div>
              <div style={{ fontSize: 9, color: studio.muted }}>{f.hint}</div>
            </button>
          ))}
        </div>

        {format === "mp4" && (
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 10, color: studio.text, marginBottom: 12, cursor: "pointer" }}>
            <input
              type="checkbox"
              data-export-black-bg
              checked={blackBackground}
              onChange={(e) => setBlackBackground(e.target.checked)}
            />
            Pure #000000 Black background (for Screen / Add blend mode in Concat & NLEs)
          </label>
        )}

        {progress && (
          <div data-export-progress style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: studio.muted, marginBottom: 4 }}>
              <span>Rendering frame {progress.done} / {progress.total}</span>
              <span style={timecodeStyle}>{Math.round((progress.done / progress.total) * 100)}%</span>
            </div>
            <div style={{ height: 4, borderRadius: 2, background: studio.surface3, overflow: "hidden" }}>
              <div style={{ height: "100%", width: `${(progress.done / progress.total) * 100}%`, background: studio.accent }} />
            </div>
          </div>
        )}

        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            data-action="export-cancel"
            onClick={() => {
              (window as unknown as { __fxCancelExport?: () => void }).__fxCancelExport?.();
              onClose();
            }}
            style={{ flex: 1, height: 34, borderRadius: 7, border: `1px solid ${studio.border}`, background: studio.surface2, color: studio.muted, fontSize: 11, cursor: "pointer" }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-action="export-start"
            onClick={() =>
              onExport({
                kind,
                duration: duration === 0 ? 5 : duration,
                format,
                fps,
                quality,
                name,
                nleMode,
                blackBackground,
              })
            }
            style={{ flex: 2, height: 34, borderRadius: 7, border: "none", background: studio.accent, color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
          >
            <Icon name="export" size={14} /> Start export
          </button>
        </div>
        {onOpenUniversalBundle && (
          <button
            type="button"
            data-action="modal-open-universal-bundle"
            onClick={() => {
              onClose();
              onOpenUniversalBundle();
            }}
            style={{
              width: "100%",
              marginTop: 8,
              height: 30,
              borderRadius: 7,
              border: `1px solid ${studio.cyan}`,
              background: "rgba(34,211,238,0.10)",
              color: studio.cyan,
              fontSize: 11,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Export Bundle… (OTIO / EDL / FCPXML / ProRes / LUT)
          </button>
        )}
      </div>
    </div>
  );
};

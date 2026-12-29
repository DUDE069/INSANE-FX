import React, { useCallback, useEffect, useRef, useState } from "react";
import { frameHash, renderFrame } from "../engine/renderFrame";
import { renderAlphaFrame } from "../engine/gpuExport";
import { startFileDrag } from "../engine/tauriBridge";
import type { DocumentState, EffectInstance, Layer } from "../store/types";
import {
  badgeStyle,
  iconButton,
  palette,
  pillActive,
  pillButton,
  secondaryButton,
  smallButton,
} from "../styles/theme";
import { callIpc, dispatchCommand, paramsAt } from "./studioUtils";

/** Draw whatever renderFrame returned (canvas, ImageData or offscreen). */
function drawResult(
  ctx: CanvasRenderingContext2D,
  result: unknown,
  w: number,
  h: number
): void {
  if (!result) return;
  if (typeof HTMLCanvasElement !== "undefined" && result instanceof HTMLCanvasElement) {
    ctx.drawImage(result, 0, 0, w, h);
    return;
  }
  const image = result as ImageData;
  if (image && image.data && image.width && image.height) {
    const tmp = document.createElement("canvas");
    tmp.width = image.width;
    tmp.height = image.height;
    const tctx = tmp.getContext("2d");
    if (tctx) {
      tctx.putImageData(image, 0, 0);
      ctx.drawImage(tmp, 0, 0, w, h);
    }
    return;
  }
  try {
    ctx.drawImage(result as CanvasImageSource, 0, 0, w, h);
  } catch {
    /* unknown render result - keep the previous frame */
  }
}

/** The "before" document: same layers, no effects, no animation. */
function beforeVariant(doc: DocumentState): DocumentState {
  return {
    ...doc,
    layers: (doc.layers ?? []).map(
      (layer): Layer => ({
        ...layer,
        effects: [],
        animationId: undefined,
        animationParams: undefined,
      })
    ),
  };
}

const toolbarStyle: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: 6,
  padding: "6px 10px",
  borderTop: `1px solid ${palette.border}`,
  flexShrink: 0,
};

const toolbarGroupStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  paddingRight: 8,
  marginRight: 2,
  borderRight: `1px solid ${palette.border}`,
};

const statusLineStyle: React.CSSProperties = {
  padding: "3px 10px 6px",
  fontSize: 10,
  color: palette.muted,
  wordBreak: "break-all",
  fontFamily: "'Cascadia Code', Consolas, monospace",
  flexShrink: 0,
};

export type PreviewBgMode = "reference" | "checkerboard" | "black" | "split";

export interface PreviewMonitorProps {
  doc: DocumentState;
  frame: number;
  playing: boolean;
  /** Ephemeral hover preview effect id (never part of the document). */
  hover: string | null;
  /** true = show the raw "before" state, false = full "after" state. */
  beforeAfter: boolean;
  split: number;
  previewMode?: PreviewBgMode;
  onPreviewModeChange?: (mode: PreviewBgMode) => void;
  onToggleBeforeAfter: () => void;
  onSplitChange: (v: number) => void;
  onTogglePlay: () => void;
  onStep: (delta: number) => void;
  onStatus: (message: string) => void;
  selectedLayer: Layer | null;
  selectedEffect: EffectInstance | null;
}

const CHECKERBOARD_BG =
  "repeating-conic-gradient(#262b36 0% 25%, #171b23 0% 50%) 50% / 16px 16px";

/**
 * Preview Monitor (R1/R7): the 16:9 renderFrame canvas (rAF-throttled), clip
 * import, text layer, before/after, split wipe, transport, and the quick
 * export + drag bar.
 */
export const PreviewMonitor: React.FC<PreviewMonitorProps> = ({
  doc,
  frame,
  playing,
  hover,
  beforeAfter,
  split,
  previewMode = "reference",
  onPreviewModeChange,
  onToggleBeforeAfter,
  onSplitChange,
  onTogglePlay,
  onStep,
  onStatus,
  selectedLayer,
  selectedEffect,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{ x: number; y: number; started: boolean } | null>(null);
  const [textValue, setTextValue] = useState("NEUROBUDDYY.AI");
  const [lastPath, setLastPath] = useState("");
  const [hoverTick, setHoverTick] = useState(0);

  // Hover showcase clock: 30 fps only while an effect is hovered; idle at rest.
  useEffect(() => {
    if (!hover) {
      setHoverTick(0);
      return;
    }
    let raf = 0;
    let last = 0;
    const start = performance.now();
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < 33.4) return;
      last = t;
      setHoverTick(Math.round(t - start));
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [hover]);

  // rAF-throttled render: one scheduled frame per state change, latest props.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const w = canvas.width;
      const h = canvas.height;
      try {
        ctx.clearRect(0, 0, w, h);
        const hoverTimeMs = hover ? 620 + hoverTick : 620;
        const effectiveBg = previewMode === "black" ? "black" : "transparent";
        const after =
          !hover && (previewMode === "checkerboard" || previewMode === "black")
            ? renderAlphaFrame(doc, frame, w, h, previewMode === "black" ? "black" : "transparent")
            : renderFrame(doc, hover, frame, w, h, hoverTimeMs, effectiveBg);
        const effectiveSplit = previewMode === "split" && split === 0 ? 50 : split;
        if (beforeAfter) {
          drawResult(ctx, renderFrame(beforeVariant(doc), null, frame, w, h, hoverTimeMs, effectiveBg), w, h);
        } else if (effectiveSplit > 0) {
          drawResult(ctx, renderFrame(beforeVariant(doc), null, frame, w, h, hoverTimeMs, effectiveBg), w, h);
          ctx.save();
          ctx.beginPath();
          ctx.rect(Math.round((effectiveSplit / 100) * w), 0, w, h);
          ctx.clip();
          drawResult(ctx, after, w, h);
          ctx.restore();
          ctx.save();
          ctx.strokeStyle = "rgba(76,141,255,0.85)";
          ctx.lineWidth = 1.5;
          const sx = Math.round((effectiveSplit / 100) * w);
          ctx.beginPath();
          ctx.moveTo(sx, 0);
          ctx.lineTo(sx, h);
          ctx.stroke();
          ctx.restore();
        } else {
          drawResult(ctx, after, w, h);
        }
        try {
          canvas.dataset.frameHash = String(frameHash(canvas));
          canvas.dataset.previewMode = previewMode;
        } catch {
          /* frame hash is a test convenience only */
        }
      } catch (err) {
        ctx.fillStyle = palette.canvas;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = palette.danger;
        ctx.font = "13px sans-serif";
        ctx.fillText(`Preview error: ${String(err).slice(0, 90)}`, 16, 28);
      }
    });
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [doc, hover, hoverTick, frame, beforeAfter, split, previewMode]);

  const exportEffect = selectedEffect ?? selectedLayer?.effects?.[0] ?? null;

  const importClip = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      const path = (file as unknown as { path?: string }).path;
      if (!path) {
        onStatus(`Could not read a file path for "${file.name}" here - import from the desktop app.`);
        return;
      }
      const kind = file.type.startsWith("image") ? "image" : "video";
      const res = dispatchCommand({ type: "set_clip", srcPath: path, kind });
      onStatus(res.ok ? `Imported ${kind}: ${file.name}` : `Import failed: ${res.error}`);
    },
    [onStatus]
  );

  const addTextLayer = useCallback(() => {
    const text = textValue.trim() || "NEUROBUDDYY.AI";
    const res = dispatchCommand({ type: "add_text_layer", text });
    onStatus(res.ok ? `Added text layer: ${text}` : `Add text failed: ${res.error}`);
  }, [textValue, onStatus]);

  const exportOverlay = useCallback(
    async (format: string) => {
      if (!exportEffect) {
        onStatus("Select an effect on the layer first (Effects panel → Apply).");
        return;
      }
      const params = paramsAt(exportEffect, Math.round(frame));
      try {
        onStatus(`Exporting ${format} overlay…`);
        const path = await callIpc<string>(
          "export_overlay",
          { effectId: exportEffect.effectId, params, format },
          "exportOverlay",
          [{ effectId: exportEffect.effectId, params, format }]
        );
        setLastPath(path);
        onStatus(`Exported ${format} overlay: ${path}`);
      } catch (err) {
        onStatus(`Export failed (desktop app required): ${String(err)}`);
      }
    },
    [exportEffect, frame, onStatus]
  );

  const exportLut = useCallback(async () => {
    if (!exportEffect) {
      onStatus("Select an effect on the layer first.");
      return;
    }
    const params = paramsAt(exportEffect, Math.round(frame));
    try {
      onStatus("Exporting LUT…");
      const path = await callIpc<string>("export_lut", { effectId: exportEffect.effectId, params }, "exportLut", [
        { effectId: exportEffect.effectId, params },
      ]);
      setLastPath(path);
      onStatus(`Exported LUT: ${path}`);
    } catch (err) {
      onStatus(`LUT export failed (desktop app required): ${String(err)}`);
    }
  }, [exportEffect, frame, onStatus]);

  const exportClip = useCallback(async () => {
    if (!selectedLayer?.srcPath) {
      onStatus("Import a video/image clip first (Import Video/Image).");
      return;
    }
    try {
      onStatus("Exporting clip…");
      const path = await callIpc<string>(
        "export_clip",
        { srcPath: selectedLayer.srcPath, docJson: JSON.stringify(doc), fps: doc.fps },
        "exportClip",
        [{ srcPath: selectedLayer.srcPath, docJson: JSON.stringify(doc), fps: doc.fps }]
      );
      setLastPath(path);
      onStatus(`Exported clip: ${path}`);
    } catch (err) {
      onStatus(`Clip export failed (desktop app required): ${String(err)}`);
    }
  }, [selectedLayer, doc, onStatus]);

  const beginDrag = useCallback(async () => {
    if (!exportEffect) {
      onStatus("Add an effect to the selected layer first.");
      return;
    }
    const params = paramsAt(exportEffect, Math.round(frame));
    try {
      onStatus("Preparing drag file…");
      const path = await callIpc<string>(
        "drag_materialize",
        { effectId: exportEffect.effectId, params, format: "webm" },
        "dragMaterialize",
        [{ effectId: exportEffect.effectId, params, format: "webm" }]
      );
      setLastPath(path);
      onStatus(`Drag file: ${path}`);
      await startFileDrag(path, exportEffect.effectId);
    } catch (err) {
      onStatus(`Drag failed (desktop app required): ${String(err)}`);
    }
  }, [exportEffect, frame, onStatus]);

  const handleDragPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    dragRef.current = { x: e.clientX, y: e.clientY, started: false };
  };
  const handleDragPointerMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    const state = dragRef.current;
    if (!state || state.started) return;
    if (Math.hypot(e.clientX - state.x, e.clientY - state.y) < 6) return;
    state.started = true;
    void beginDrag();
  };
  const handleDragPointerUp = () => {
    dragRef.current = null;
  };

  return (
    <div
      data-testid="preview-monitor"
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, background: palette.canvas }}
    >
      <div
        data-testid="preview-inspection-bar"
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          padding: "5px 10px",
          borderBottom: `1px solid ${palette.border}`,
          background: palette.panel,
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 10, color: palette.muted, fontWeight: 600 }}>Preview</span>
        {([
          { id: "reference", label: "Reference" },
          { id: "checkerboard", label: "Checkerboard" },
          { id: "black", label: "Black Screen" },
          { id: "split", label: "Split Wipe" },
        ] as const).map((m) => (
          <button
            key={m.id}
            type="button"
            data-testid={`preview-mode-${m.id}`}
            data-active={previewMode === m.id ? "true" : "false"}
            style={previewMode === m.id ? pillActive : pillButton}
            onClick={() => {
              onPreviewModeChange?.(m.id);
              if (m.id === "split" && split === 0) onSplitChange(50);
              if (m.id !== "split" && split > 0) onSplitChange(0);
            }}
            title={`Preview mode: ${m.label}`}
          >
            {m.label}
          </button>
        ))}
        <button
          type="button"
          data-testid="before-after"
          data-active={beforeAfter ? "true" : "false"}
          style={beforeAfter ? pillActive : pillButton}
          onClick={onToggleBeforeAfter}
          title="Toggle before (raw) / after (full) render"
        >
          {beforeAfter ? "Before" : "After"}
        </button>
        <span style={{ fontSize: 10, color: palette.muted }}>Wipe</span>
        <input
          data-testid="split-wipe"
          type="range"
          min={0}
          max={100}
          step={1}
          value={split}
          onChange={(e) => {
            const v = Number(e.target.value);
            onSplitChange(v);
            if (v > 0 && previewMode !== "split") onPreviewModeChange?.("split");
          }}
          style={{ width: 76, accentColor: palette.param }}
          aria-label="Split wipe"
        />
        <span
          data-testid="proxy-resolution-badge"
          style={{
            ...badgeStyle,
            marginLeft: "auto",
            borderColor: "rgba(34,211,238,0.45)",
            color: "#67e8f9",
          }}
          title="Live WebGL proxy preview at 320x180 (hover/scrub never mutates host)"
        >
          320×180 WebGL Proxy · {Math.round(frame)}f / {doc.fps || 30}fps
        </span>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 10,
          background: `radial-gradient(circle at 50% 40%, #171b23 0%, ${palette.canvas} 70%)`,
        }}
      >
        <canvas
          ref={canvasRef}
          data-testid="preview-canvas"
          data-preview-bg={previewMode}
          width={640}
          height={360}
          style={{
            maxWidth: "100%",
            maxHeight: "100%",
            width: "auto",
            height: "auto",
            display: "block",
            background: previewMode === "checkerboard" ? CHECKERBOARD_BG : "#000000",
            borderRadius: 8,
            border: `1px solid ${palette.border}`,
            boxShadow: "0 8px 30px rgba(0,0,0,0.45)",
          }}
        />
      </div>

      <div style={toolbarStyle}>
        <div style={toolbarGroupStyle}>
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,image/*"
            style={{ display: "none" }}
            onChange={importClip}
          />
          <button type="button" style={smallButton} onClick={() => fileInputRef.current?.click()} data-action="import-clip">
            Import Video/Image
          </button>
        </div>

        <div style={toolbarGroupStyle}>
          <input
            data-testid="text-input"
            type="text"
            value={textValue}
            onChange={(e) => setTextValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addTextLayer();
            }}
            style={{
              width: 132,
              padding: "3px 6px",
              fontSize: 11,
              background: palette.raised,
              color: palette.text,
              border: `1px solid ${palette.border}`,
              borderRadius: 4,
            }}
            aria-label="Text layer content"
          />
          <button type="button" data-testid="add-text-layer" style={smallButton} onClick={addTextLayer}>
            + Text Layer
          </button>
        </div>

        <div style={toolbarGroupStyle}>
          <button type="button" style={iconButton} onClick={() => onStep(-1)} aria-label="Previous frame" data-action="step-back">
            ◀
          </button>
          <button
            type="button"
            data-testid="play-toggle"
            style={{ ...iconButton, minWidth: 30 }}
            onClick={onTogglePlay}
            aria-label={playing ? "Pause" : "Play"}
          >
            {playing ? "❚❚" : "▶"}
          </button>
          <button type="button" style={iconButton} onClick={() => onStep(1)} aria-label="Next frame" data-action="step-forward">
            ▶
          </button>
          <span
            data-testid="frame-counter"
            style={{ fontFamily: "'Cascadia Code', Consolas, monospace", fontSize: 11, color: palette.text, minWidth: 74, textAlign: "center" }}
          >
            f {Math.round(frame)} / {doc.durationFrames}
          </span>
        </div>

        <div style={{ ...toolbarGroupStyle, borderRight: "none", flexWrap: "wrap" }}>
          <button type="button" data-testid="export-overlay" style={secondaryButton} onClick={() => void exportOverlay("webm")}>
            Export WebM Alpha
          </button>
          <button type="button" data-testid="export-prores" style={smallButton} onClick={() => void exportOverlay("prores")}>
            Export ProRes
          </button>
          <button type="button" data-testid="export-lut" style={smallButton} onClick={() => void exportLut()}>
            Export LUT
          </button>
          <button type="button" data-testid="export-clip" style={smallButton} onClick={() => void exportClip()}>
            Export Clip
          </button>
          <span
            role="button"
            tabIndex={0}
            data-testid="drag-grip"
            title="Drag the rendered file to your editor"
            style={{ cursor: "grab", color: palette.param, fontSize: 16, padding: "0 6px" }}
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onPointerCancel={handleDragPointerUp}
          >
            ⠿
          </span>
          <span style={badgeStyle}>{playing ? "PLAYING" : "PAUSED"}</span>
        </div>
      </div>

      <div style={statusLineStyle} data-preview-status="true">
        {lastPath ? `Last file: ${lastPath}` : "Ready. Space = play/pause · ←/→ = step · Ctrl+K = search."}
      </div>
    </div>
  );
};

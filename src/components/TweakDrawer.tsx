import React, { useState, useRef, useEffect, useCallback } from "react";
import { EffectEntry } from "../catalog/index";
import { PACKAGE_BY_ID, isAnimationKind } from "../catalog/packages";
import { getNleMode, getOutputTier } from "../engine/nleAdapter";
import {
  materializeEffect,
  copyFilePath,
  revealInExplorer,
  applyAnimationToClip,
  startFileDrag,
  type MaterializeFormat,
} from "../engine/tauriBridge";
import {
  renderEffectBefore,
  renderEffectCanvas,
  type SampleScene,
} from "../engine/previewEngine";
import { ensureKernelRenderer, onKernelReady } from "../engine/kernels/render";

// Blueprint drawer (Spec 006): panels #151820, text #F1F5F9, muted #8B95A7,
// accent #3B82F6, parameter accent #06B6D4.
const drawerBackground = "#151820";
const drawerWidth = 340;

const drawerClosedStyle: React.CSSProperties = {
  transform: "translateX(105%)",
  transition: "transform 0.3s ease",
};

const drawerOpenStyle: React.CSSProperties = {
  transform: "translateX(0)",
  transition: "transform 0.3s ease",
  background: drawerBackground,
  borderLeft: "1px solid rgba(255,255,255,0.08)",
  boxShadow: "-6px 0 24px rgba(0, 0, 0, 0.5)",
};

const sliderStyle: React.CSSProperties = {
  width: "100%",
  height: "8px",
  accentColor: "#06B6D4",
  marginBottom: "12px",
  cursor: "pointer",
};

const sliderLabelStyle: React.CSSProperties = {
  marginBottom: "4px",
  fontSize: "13px",
  fontWeight: 500,
  color: "#F1F5F9",
  textTransform: "capitalize",
};

const sliderValueStyle: React.CSSProperties = {
  marginTop: "4px",
  textAlign: "right",
  fontSize: "12px",
  color: "#8B95A7",
};

const tipStyle: React.CSSProperties = {
  margin: "8px 0",
  fontSize: "12px",
  color: "#8B95A7",
  fontStyle: "italic",
};

const tierStyle: React.CSSProperties = {
  marginTop: "8px",
  fontSize: "11px",
  color: "#8B95A7",
  borderTop: "1px solid rgba(255,255,255,0.08)",
  paddingTop: "4px",
};

// Active Clip bar (Spec 007): compact dropzone pinned at the top of the drawer.
const activeClipBarStyle: React.CSSProperties = {
  border: "1px dashed rgba(255,255,255,0.18)",
  borderRadius: "8px",
  padding: "10px",
  margin: "4px 0 8px",
  background: "#1B1F2A",
  transition: "border-color 0.2s",
};

const presetButtonStyle: React.CSSProperties = {
  width: "100%",
  marginTop: "8px",
  padding: "8px",
  background: "#3B82F6",
  color: "white",
  border: "none",
  borderRadius: "6px",
  fontSize: "13px",
  cursor: "pointer",
  transition: "background 0.2s",
};

const secondaryButtonStyle: React.CSSProperties = {
  ...presetButtonStyle,
  background: "#1B1F2A",
  border: "1px solid rgba(255,255,255,0.08)",
  color: "#F1F5F9",
};

const selectStyle: React.CSSProperties = {
  width: "100%",
  background: "#0E1014",
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: "6px",
  color: "#F1F5F9",
  padding: "7px 10px",
  fontSize: "12px",
  outline: "none",
  marginTop: "4px",
};

function prettyLabel(name: string): string {
  return name.replace(/_/g, " ");
}

export interface ActiveClip {
  path: string;
  name: string;
}

export interface TweakDrawerProps {
  effect: EffectEntry | null;
  isExpanded: boolean;
  onClose: () => void;
  onSliderChange: (sliderName: string, value: number) => void;
  onPresetSave: (preset: Record<string, number>, format?: MaterializeFormat) => void;
  onDrop?: (file: File) => void;
  scene?: SampleScene;
  /** Active Clip (Spec 007): persists across effects (owned by App). */
  activeClip?: ActiveClip | null;
  onClipChange?: (clip: ActiveClip | null) => void;
}

// Outer guard + keyed content (Spec 005 #310 safety): when there is no effect
// the outer component returns null without rendering any hooks; the content
// component mounts fresh per effect id, so every hook there is unconditional.
export const TweakDrawer: React.FC<TweakDrawerProps> = (props) => {
  if (!props.effect) return null;
  return <TweakDrawerContent key={props.effect.id} {...props} effect={props.effect} />;
};

type TweakDrawerContentProps = Omit<TweakDrawerProps, "effect"> & { effect: EffectEntry };

const TweakDrawerContent: React.FC<TweakDrawerContentProps> = ({
  effect,
  isExpanded,
  onClose,
  onSliderChange,
  onPresetSave,
  onDrop,
  scene = "portrait",
  activeClip = null,
  onClipChange,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [sliderValues, setSliderValues] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    effect.parametric_sliders?.forEach((slider) => {
      initial[slider.name] = slider.default;
    });
    return initial;
  });
  const [actionStatus, setActionStatus] = useState("");
  const [format, setFormat] = useState<MaterializeFormat>("webm");
  const [beforeLatched, setBeforeLatched] = useState(false);
  const [beforeHeld, setBeforeHeld] = useState(false);
  const [clipDragOver, setClipDragOver] = useState(false);
  const [clipOutput, setClipOutput] = useState("");
  const drawerRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rafRef = useRef<number | null>(null);
  const resultDragRef = useRef<{ x: number; y: number; started: boolean } | null>(null);

  const showBefore = beforeLatched || beforeHeld;

  // Slide open when App requests the drawer (tweakOpen prop).
  useEffect(() => {
    if (isExpanded) setIsOpen(true);
  }, [isExpanded]);

  // Live preview: re-render the 480x270 canvas from sliderValues, coalesced
  // through requestAnimationFrame so a slider drag costs at most one render
  // per frame (target <16ms/frame at these sizes).
  const [kernelTick, setKernelTick] = useState(0);

  // Re-render once the shared GPU renderer + assigned scene are ready.
  useEffect(() => {
    void ensureKernelRenderer();
    return onKernelReady(() => setKernelTick((v) => v + 1));
  }, []);

  const drawPreview = useCallback(() => {
    const canvas = previewRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    const src = showBefore
      ? renderEffectBefore(effect, 480, 270)
      : renderEffectCanvas(effect, scene, sliderValues, 480, 270);
    ctx.drawImage(src, 0, 0);
  }, [effect, scene, sliderValues, showBefore, kernelTick]);

  useEffect(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      drawPreview();
    });
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [drawPreview]);

  // Track NLE mode for output tier display + format gating. FilmCraft and
  // Universal get the alpha format toggle; Premiere keeps its tier default.
  const nleMode = getNleMode();
  const showFormatToggle = nleMode === "Universal" || nleMode === "FilmCraft";
  const effectiveFormat: MaterializeFormat | undefined = showFormatToggle ? format : undefined;
  const animationKind = isAnimationKind(PACKAGE_BY_ID[effect.id]?.kind);
  const showClipHint = animationKind && !activeClip;

  // Toggle drawer open/closed
  const toggleOpen = () => setIsOpen(!isOpen);
  void toggleOpen;

  // Handle slider input change
  const handleSliderChange = (
    e: React.ChangeEvent<HTMLInputElement>,
    sliderName: string
  ) => {
    const value = parseFloat(e.target.value);
    setSliderValues((prev) => ({ ...prev, [sliderName]: value }));
    onSliderChange(sliderName, value);
  };

  // Active Clip: Tauri v2 webview Files carry a real .path in the desktop
  // app; in a plain browser they do not, so we surface an actionable status.
  const adoptClip = useCallback(
    (file: File) => {
      onDrop?.(file);
      const clipPath = (file as unknown as { path?: string }).path ?? null;
      if (!clipPath) {
        setActionStatus(
          `Could not read a file path for "${file.name}" here — pick via file dialog in desktop app.`
        );
        return;
      }
      setActionStatus("");
      setClipOutput("");
      onClipChange?.({ path: clipPath, name: file.name });
    },
    [onDrop, onClipChange]
  );

  // Drop / pick the Active Clip (once; persists across effects via App state).
  const handleClipDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setClipDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) adoptClip(file);
  };

  const handleClipDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setClipDragOver(true);
  };

  const handleClipInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) adoptClip(file);
    e.target.value = "";
  };

  // Apply the current effect + live slider values to the Active Clip.
  const handleApplyToClip = async () => {
    if (!activeClip) return;
    try {
      setActionStatus("Applying animation to clip…");
      const out = await applyAnimationToClip(effect, sliderValues, activeClip.path);
      setClipOutput(out);
      setActionStatus(`Applied to clip: ${out}`);
    } catch (err) {
      setActionStatus(`Apply to clip failed (desktop app required): ${String(err)}`);
    }
  };

  // Drag grip on the rendered result: 5px pointer threshold -> native drag.
  const handleResultPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (!clipOutput) return;
    resultDragRef.current = { x: e.clientX, y: e.clientY, started: false };
  };
  const handleResultPointerMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    const state = resultDragRef.current;
    if (!state || state.started || !clipOutput) return;
    if (Math.hypot(e.clientX - state.x, e.clientY - state.y) >= 5) {
      state.started = true;
      void startFileDrag(clipOutput, effect.id).catch((err) =>
        setActionStatus(`Drag failed: ${String(err)}`)
      );
    }
  };
  const handleResultPointerUp = () => {
    resultDragRef.current = null;
  };

  // Close drawer
  const handleClose = () => {
    setIsOpen(false);
    window.setTimeout(onClose, 280);
  };

  // Save custom preset (live slider values + selected Universal format)
  const handleSavePreset = () => {
    onPresetSave(sliderValues, effectiveFormat);
  };

  // Copy File: materialize with the live drawer sliders, copy path to clipboard
  const handleCopyFile = async () => {
    if (!effect) return;
    try {
      const path = await materializeEffect(effect, sliderValues, effectiveFormat);
      await copyFilePath(path);
      setActionStatus(`Copied: ${path}`);
    } catch (err) {
      setActionStatus(`Copy failed (desktop app required): ${String(err)}`);
    }
  };

  // Reveal: materialize with the live drawer sliders, reveal in Explorer
  const handleReveal = async () => {
    if (!effect) return;
    try {
      const path = await materializeEffect(effect, sliderValues, effectiveFormat);
      await revealInExplorer(path);
      setActionStatus(`Revealed: ${path}`);
    } catch (err) {
      setActionStatus(`Reveal failed (desktop app required): ${String(err)}`);
    }
  };

  return (
    <div
      ref={drawerRef}
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        height: "100vh",
        width: drawerWidth,
        overflowY: "auto",
        zIndex: 1000,
        background: drawerBackground,
        boxShadow: "-6px 0 24px rgba(0, 0, 0, 0.5)",
        transition: "transform 0.3s ease",
        ...isOpen ? drawerOpenStyle : drawerClosedStyle,
      }}
    >
      <div style={{ padding: "16px", color: "#F1F5F9" }}>
        <h3 style={{ margin: "0 0 10px 0", fontSize: "16px" }}>
          {effect.name} Tweaks
        </h3>

        {/* Close button */}
        <button
          onClick={handleClose}
          style={{
            position: "absolute",
            top: "10px",
            right: "10px",
            background: "transparent",
            border: "none",
            color: "#8B95A7",
            fontSize: "20px",
            cursor: "pointer",
          }}
        >
          ✕
        </button>

        {/* Active Clip bar (Spec 007): pick/drop once, persists across effects */}
        <div
          data-active-clip={activeClip ? "true" : "false"}
          style={{ ...activeClipBarStyle, borderColor: clipDragOver ? "#3B82F6" : undefined }}
          onDragOver={handleClipDragOver}
          onDragLeave={() => setClipDragOver(false)}
          onDrop={handleClipDrop}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
            <span style={{ fontSize: "12px", fontWeight: 600, color: "#F1F5F9" }}>Active Clip</span>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              style={{ ...secondaryButtonStyle, width: "auto", marginTop: 0, padding: "4px 10px", fontSize: "11px" }}
              onClick={() => fileInputRef.current?.click()}
            >
              {activeClip ? "Change" : "Pick clip"}
            </button>
            {activeClip && (
              <button
                type="button"
                style={{ ...secondaryButtonStyle, width: "auto", marginTop: 0, padding: "4px 10px", fontSize: "11px" }}
                onClick={() => {
                  onClipChange?.(null);
                  setClipOutput("");
                }}
              >
                Clear
              </button>
            )}
          </div>
          {activeClip ? (
            <div
              title={activeClip.path}
              style={{
                fontSize: "11px",
                color: "#67e8f9",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {activeClip.name}
            </div>
          ) : (
            <div style={{ fontSize: "11px", color: "#8B95A7" }}>
              Drop a video here (or pick one) to render animations on your own footage.
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            style={{ display: "none" }}
            onChange={handleClipInput}
          />
        </div>

        <button
          type="button"
          data-apply-to-clip="true"
          style={{
            ...presetButtonStyle,
            marginTop: 0,
            opacity: activeClip ? 1 : 0.5,
            cursor: activeClip ? "pointer" : "not-allowed",
          }}
          disabled={!activeClip}
          onClick={() => void handleApplyToClip()}
        >
          Apply to clip
        </button>

        {showClipHint && (
          <div data-animation-hint="true" style={{ ...tipStyle, color: "#67e8f9" }}>
            Drop your clip in the Active Clip bar for the full effect.
          </div>
        )}

        {clipOutput && (
          <div
            style={{
              marginTop: "6px",
              display: "flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "11px",
              color: "#8B95A7",
              wordBreak: "break-all",
            }}
          >
            <span style={{ flex: 1 }}>{clipOutput}</span>
            <span
              role="button"
              tabIndex={0}
              data-drag-result="true"
              title="Drag the rendered clip to your editor"
              style={{ cursor: "grab", color: "#06B6D4", fontSize: "15px", padding: "2px 4px", flexShrink: 0 }}
              onPointerDown={handleResultPointerDown}
              onPointerMove={handleResultPointerMove}
              onPointerUp={handleResultPointerUp}
              onPointerCancel={handleResultPointerUp}
            >
              ⠿
            </span>
          </div>
        )}

        {/* Live preview (16:9, rAF-throttled from sliderValues) */}
        <canvas
          ref={previewRef}
          data-preview="drawer"
          width={480}
          height={270}
          style={{
            width: "100%",
            aspectRatio: "16 / 9",
            display: "block",
            borderRadius: "8px",
            background: "#000000",
            border: "1px solid rgba(255,255,255,0.08)",
          }}
        />
        <button
          type="button"
          style={{
            ...secondaryButtonStyle,
            width: "auto",
            padding: "5px 12px",
            marginTop: "8px",
            background: showBefore ? "#06B6D4" : "#1B1F2A",
            color: showBefore ? "#0E1014" : "#F1F5F9",
          }}
          onPointerDown={() => setBeforeHeld(true)}
          onPointerUp={() => setBeforeHeld(false)}
          onPointerLeave={() => setBeforeHeld(false)}
          onClick={() => setBeforeLatched((v) => !v)}
          title="Hold to see the before frame; click to latch it"
        >
          {showBefore ? "Before" : "After"} — hold / click for Before
        </button>

        {/* Slider parameters (cyan parameter accent) */}
        <div style={{ marginTop: "14px" }}>
          {(effect.parametric_sliders ?? []).map((slider, sliderIdx) => (
            <div key={sliderIdx} style={{ marginBottom: "16px" }}>
              <div style={sliderLabelStyle}>{prettyLabel(slider.name)}</div>
              <input
                type="range"
                min={slider.min}
                max={slider.max}
                step={slider.step}
                value={sliderValues[slider.name] !== undefined ? sliderValues[slider.name] : slider.default}
                onChange={(e) => handleSliderChange(e, slider.name)}
                style={sliderStyle}
              />
              <div style={sliderValueStyle}>
                {sliderValues[slider.name] !== undefined
                  ? sliderValues[slider.name].toFixed(1)
                  : slider.default.toFixed(1)}
              </div>
            </div>
          ))}
        </div>

        {/* Alpha format toggle (FilmCraft/Universal); Premiere keeps tier default */}
        <div style={{ marginTop: "4px" }}>
          <div style={sliderLabelStyle}>Output Format</div>
          {showFormatToggle ? (
            <select
              aria-label="Output Format"
              data-format-toggle="true"
              style={selectStyle}
              value={format}
              onChange={(e) => setFormat(e.target.value as MaterializeFormat)}
            >
              <option value="webm">WebM alpha (FilmCraft)</option>
              <option value="prores">ProRes 4444 (Premiere/DaVinci)</option>
              <option value="green">Green screen</option>
            </select>
          ) : (
            <div style={{ fontSize: "11px", color: "#8B95A7", marginTop: "4px" }}>
              {nleMode} mode uses the effect tier: {getOutputTier(effect.delivery_tier, nleMode)}
            </div>
          )}
        </div>

        {/* NLE usage tip */}
        {effect.nle_usage && (
          <div style={tipStyle}>
            <strong>NLE Tip:</strong> {effect.nle_usage}
          </div>
        )}

        {/* Output tier info */}
        <div style={tierStyle}>
          Output tier: {getOutputTier(effect.delivery_tier, nleMode)}
        </div>

        {/* Save Custom Preset button */}
        <button onClick={handleSavePreset} style={presetButtonStyle}>
          Save Custom Preset
        </button>

        {/* Copy File / Reveal actions (materialize with live sliders + format) */}
        <div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
          <button onClick={handleCopyFile} style={{ ...secondaryButtonStyle, marginTop: 0 }}>
            Copy File
          </button>
          <button onClick={handleReveal} style={{ ...secondaryButtonStyle, marginTop: 0 }}>
            Reveal
          </button>
        </div>

        {actionStatus && (
          <div style={{ marginTop: "8px", fontSize: "11px", color: "#8B95A7", wordBreak: "break-all" }}>
            {actionStatus}
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * Right-hand Studio Inspector for INSANE-EFFECTS:
 *  - 16:9 Live WebGL Preview Canvas (`data-testid="preview-canvas"`) with
 *    animated transition/motion scrub, Before/After toggle & background mode pills
 *  - Dynamic parameter sliders with explicit units + Duration / Easing / Reduced Flash
 *  - Prominent full-width "Apply to Selected Clip" CTA
 *  - Compact Applied History (Undo) list wired to `effects.remove`
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DocumentState, EffectInstance } from "../store/types";
import { renderEffectBefore, renderEffectCanvas } from "../engine/previewEngine";
import { ensureKernelRenderer, onKernelReady } from "../engine/kernels/render";
import type { PreviewBgMode } from "./PreviewMonitor";
import type { EffectEntry } from "../catalog/index";
import {
  EASING_OPTIONS,
  checkPresetCapabilities,
  effectToPresetDefinition,
  evaluatePresetAtProgress,
  secondsToFramesForFps,
  type PresetEasingName,
} from "../engine/presetEngine";
import type { NleMode } from "../engine/nleAdapter";
import {
  isFilmCraftRecipe,
  isPlayableFileDraggable,
  mapToFilmCraftEffect,
  mapToFilmCraftTransition,
} from "../engine/filmcraftSupport";
import { Icon } from "./Icons";
import { StudioControls } from "./StudioControls";
import { studio, timecodeStyle } from "../styles/studioTheme";
import { logEvent } from "../services/consoleLog";

export type ApplyPosition = "playhead" | "start" | "end";

export interface AppliedFilmCraftEntry {
  uid: string;
  effectId: string;
  name: string;
  filmcraftEffect: string;
  clipId: string;
  clipName?: string | null;
  index: number;
  indices?: Array<{ effect: string; index: number }>;
  midpointSec?: number;
  appliedAt: number;
  recipe?: boolean;
}

export interface InspectorProps {
  effect: EffectEntry | null;
  instance: EffectInstance | null;
  doc: DocumentState;
  frame: number;
  playing?: boolean;
  previewMode?: PreviewBgMode;
  onPreviewModeChange?: (mode: PreviewBgMode) => void;
  onTogglePlay?: () => void;
  onSetPlaying?: (playing: boolean) => void;
  fps?: number;
  nleMode?: NleMode;
  filmcraftLive?: boolean;
  selectedClipId?: string | null;
  selectedClipName?: string | null;
  playheadSec?: number;
  applyPosition?: ApplyPosition;
  onApplyPositionChange?: (pos: ApplyPosition) => void;
  reducedFlash?: boolean;
  presetDurationSec?: number;
  presetEasing?: PresetEasingName;
  sliderOverrides?: Record<string, number>;
  appliedFilmcraft?: AppliedFilmCraftEntry[];
  onRemoveFromFilmCraft?: (item: AppliedFilmCraftEntry) => void;
  onJumpToEffect?: (item: AppliedFilmCraftEntry) => void;
  onSliderOverrideChange?: (key: string, value: number) => void;
  onReducedFlashChange?: (v: boolean) => void;
  onPresetDurationChange?: (sec: number) => void;
  onPresetEasingChange?: (easing: PresetEasingName) => void;
  onScrubFrame?: (frame: number) => void;
  onApplyToClipTarget?: (effect: EffectEntry) => void;
  onApplyToCutTarget?: (effect: EffectEntry) => void;
  onApplyToPlayheadTarget?: (effect: EffectEntry) => void;
  onSaveUserPreset?: (effect: EffectEntry) => void;
  onClose: () => void;
  onSelectEffect: (id: string) => void;
  onToggleEffect: (id: string) => void;
  onSetParam: (key: string, value: number) => void;
  onAddKeyframe: (key: string, value: number) => void;
  onResetParam: (key: string) => void;
  onSaveAnimatedPreset: () => void;
}

const CHECKERBOARD_CSS =
  "repeating-conic-gradient(#262b36 0% 25%, #171b23 0% 50%) 50% / 14px 14px";

function fmtTimeSec(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

export const Inspector: React.FC<InspectorProps> = ({
  effect,
  instance,
  frame,
  playing = false,
  previewMode = "reference",
  onPreviewModeChange,
  onTogglePlay,
  onSetPlaying,
  fps = 30,
  nleMode = "Universal",
  filmcraftLive = false,
  selectedClipId = null,
  selectedClipName = null,
  playheadSec = 0,
  applyPosition = "playhead",
  onApplyPositionChange,
  reducedFlash = false,
  presetDurationSec,
  presetEasing,
  sliderOverrides = {},
  appliedFilmcraft = [],
  onRemoveFromFilmCraft,
  onJumpToEffect,
  onSliderOverrideChange,
  onReducedFlashChange,
  onPresetDurationChange,
  onPresetEasingChange,
  onScrubFrame,
  onApplyToClipTarget,
  onApplyToCutTarget,
  onApplyToPlayheadTarget,
  onSaveUserPreset,
  onSetParam,
  onAddKeyframe,
  onResetParam,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [before, setBefore] = useState(false);
  const [kernelTick, setKernelTick] = useState(0);

  const presetDef = useMemo(() => (effect ? effectToPresetDefinition(effect) : null), [effect]);
  const activeDuration = presetDurationSec ?? presetDef?.durationSeconds ?? 0.5;
  const activeEasing: PresetEasingName = presetEasing ?? presetDef?.easing ?? "easeInOut";
  const totalPresetFrames = secondsToFramesForFps(activeDuration, fps);
  const rawProgress = totalPresetFrames > 1 ? Math.min(1, Math.max(0, (frame % Math.max(2, totalPresetFrames)) / totalPresetFrames)) : 0.5;

  const frameEval = useMemo(
    () =>
      presetDef
        ? evaluatePresetAtProgress(presetDef, rawProgress, {
            fps,
            durationSeconds: activeDuration,
            easing: activeEasing,
            reducedFlash,
            overrides: sliderOverrides,
          })
        : null,
    [presetDef, rawProgress, fps, activeDuration, activeEasing, reducedFlash, sliderOverrides]
  );

  const capCheck = useMemo(
    () =>
      presetDef
        ? checkPresetCapabilities(presetDef, { live: filmcraftLive }, nleMode)
        : null,
    [presetDef, filmcraftLive, nleMode]
  );
  const canRenderMovPlayhead = effect ? isPlayableFileDraggable(effect, nleMode) : false;

  const isAnimatedMotionCard = useMemo(() => {
    if (!effect) return false;
    if (isFilmCraftRecipe(effect.id) || mapToFilmCraftTransition(effect.id)) return true;
    const cat = presetDef?.category ?? "";
    return (
      cat.includes("transition") ||
      cat.includes("motion") ||
      cat.startsWith("viral_") ||
      cat === "light_p1" ||
      cat === "glitch_p1"
    );
  }, [effect, presetDef]);

  const prevAutoPlayEffectIdRef = useRef<string | null>(effect?.id ?? null);
  useEffect(() => {
    const nextId = effect?.id ?? null;
    if (!nextId || prevAutoPlayEffectIdRef.current === nextId) return;
    prevAutoPlayEffectIdRef.current = nextId;
    if (isAnimatedMotionCard) {
      onScrubFrame?.(0);
      if (onSetPlaying) {
        onSetPlaying(true);
      } else if (!playing) {
        onTogglePlay?.();
      }
    }
  }, [effect?.id, isAnimatedMotionCard, playing, onSetPlaying, onTogglePlay, onScrubFrame]);

  const targetHint = useMemo(() => {
    if (!effect) return null;
    if (isFilmCraftRecipe(effect.id)) return "Keyframe Recipe · 0 B";
    const fc = mapToFilmCraftEffect(effect.id);
    if (fc) return `FilmCraft · ${fc}`;
    const tr = mapToFilmCraftTransition(effect.id);
    if (tr) return `Transition · ${tr}`;
    return canRenderMovPlayhead ? "ProRes 4444 Overlay" : "FFmpeg Clip Bake";
  }, [effect, canRenderMovPlayhead]);

  useEffect(() => {
    void ensureKernelRenderer();
    return onKernelReady(() => setKernelTick((v) => v + 1));
  }, []);

  const sliderValues = useMemo(() => {
    const out: Record<string, number> = {};
    if (effect?.parametric_sliders) {
      for (const s of effect.parametric_sliders) {
        out[s.name] = typeof sliderOverrides[s.name] === "number" ? sliderOverrides[s.name]! : s.default;
      }
    }
    if (instance && instance.effectId === effect?.id) {
      for (const [key, track] of Object.entries(instance.params ?? {})) {
        if (typeof sliderOverrides[key] === "number") {
          out[key] = sliderOverrides[key]!;
        } else if (track.keyframes?.length) {
          const sorted = [...track.keyframes].sort((a, b) => a.frame - b.frame);
          const left = [...sorted].reverse().find((k) => k.frame <= frame) ?? sorted[0];
          const right = sorted.find((k) => k.frame > frame);
          if (left && !right) out[key] = left.value;
          else if (left && right) {
            const span = right.frame - left.frame || 1;
            const t = (frame - left.frame) / span;
            const eased = left.interp === "sine" ? 0.5 - 0.5 * Math.cos(Math.PI * t) : t * t * (3 - 2 * t);
            out[key] = left.value + (right.value - left.value) * eased;
          } else out[key] = track.value;
        } else {
          out[key] = track.value;
        }
      }
    }
    return out;
  }, [effect, instance, frame, sliderOverrides]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    const w = 480;
    const h = 270;
    ctx.clearRect(0, 0, w, h);

    const src = effect
      ? before
        ? renderEffectBefore(effect, w, h)
        : renderEffectCanvas(effect, "portrait", sliderValues, w, h)
      : null;

    if (!src) return;

    ctx.save();
    if (!before && frameEval && (presetDef?.category.startsWith("viral") || presetDef?.category.startsWith("transition"))) {
      const tx = (frameEval.translateX / 1920) * w * 0.28 + frameEval.shakeOffsetX * 0.4;
      const ty = (frameEval.translateY / 1080) * h * 0.28 + frameEval.shakeOffsetY * 0.4;
      ctx.globalAlpha = Math.max(0.08, Math.min(1, frameEval.opacity));
      ctx.translate(w / 2 + tx, h / 2 + ty);
      ctx.rotate((frameEval.rotationDeg * Math.PI) / 180);
      ctx.scale(frameEval.scale, frameEval.scale);
      ctx.drawImage(src, -w / 2, -h / 2, w, h);
      ctx.restore();

      if (frameEval.flashAlpha > 0.01) {
        ctx.save();
        ctx.fillStyle = `rgba(255,255,255,${Math.min(0.92, frameEval.flashAlpha).toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
      if (frameEval.lightLeakAlpha > 0.01) {
        ctx.save();
        const grad = ctx.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, `rgba(255,140,40,${(frameEval.lightLeakAlpha * 0.65).toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(236,72,153,${(frameEval.lightLeakAlpha * 0.35).toFixed(3)})`);
        grad.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
    } else if (!before && previewMode === "split") {
      const beforeCanvas = renderEffectBefore(effect!, w, h);
      ctx.drawImage(src, 0, 0, w, h);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w / 2, h);
      ctx.clip();
      ctx.drawImage(beforeCanvas, 0, 0, w, h);
      ctx.restore();
      ctx.strokeStyle = studio.cyan;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w / 2, h);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.drawImage(src, 0, 0, w, h);
      ctx.restore();
    }
  }, [effect, before, sliderValues, kernelTick, frameEval, presetDef, previewMode]);

  useEffect(() => {
    const raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [draw]);

  const lastPreviewLogRef = useRef<string>("");
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const report = () => {
      const rect = canvas.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      const key = `${w}x${h}|${effect?.id ?? "none"}|${previewMode}|${playing}`;
      if (lastPreviewLogRef.current === key) return;
      lastPreviewLogRef.current = key;
      if (w < 50 || h < 50) {
        logEvent(
          "warn",
          "preview",
          `Preview canvas collapsed (${w}x${h})`,
          JSON.stringify({ width: w, height: h, presetId: effect?.id ?? null, mode: previewMode, playing })
        );
      } else {
        logEvent(
          "info",
          "preview",
          "[preview] canvas active",
          JSON.stringify({ width: w, height: h, presetId: effect?.id ?? null, mode: previewMode, playing })
        );
      }
    };
    report();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(report);
      ro.observe(canvas);
      return () => ro.disconnect();
    }
  }, [effect?.id, previewMode, playing]);

  const bgCss =
    previewMode === "checkerboard"
      ? CHECKERBOARD_CSS
      : previewMode === "black"
        ? "#000000"
        : studio.surface0;

  return (
    <aside
      data-panel="inspector"
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        background: studio.surface1,
      }}
    >
      {/* Inspector Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "10px 12px 8px",
          borderBottom: `1px solid ${studio.border}`,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            style={{
              fontSize: 13,
              fontWeight: 700,
              color: studio.text,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {effect?.name ?? "Select an Effect"}
          </div>
          {targetHint && (
            <div style={{ fontSize: 10, color: studio.cyan, marginTop: 1 }}>{targetHint}</div>
          )}
        </div>
        {capCheck && (
          <span
            style={{
              fontSize: 9,
              fontWeight: 700,
              padding: "2px 7px",
              borderRadius: 999,
              border: `1px solid ${studio.border}`,
              background: studio.surface2,
              color: studio.text,
              flexShrink: 0,
            }}
          >
            {capCheck.badge}
          </span>
        )}
      </div>

      {/* 16:9 Live WebGL Preview Stage */}
      <div style={{ padding: "10px 12px 6px", flexShrink: 0 }}>
        <div style={{ position: "relative", borderRadius: 7, overflow: "hidden", border: `1px solid ${studio.border}`, background: bgCss }}>
          <canvas
            ref={canvasRef}
            data-testid="preview-canvas"
            data-preview="drawer"
            data-preview-bg={previewMode}
            data-playing={playing ? "true" : "false"}
            width={480}
            height={270}
            style={{ width: "100%", aspectRatio: "16 / 9", display: "block" }}
          />
          <button
            type="button"
            data-action="before-after"
            onPointerDown={() => setBefore(true)}
            onPointerUp={() => setBefore(false)}
            onPointerLeave={() => setBefore(false)}
            onClick={() => setBefore((v) => !v)}
            title="Hold or click for Before frame"
            style={{
              position: "absolute",
              bottom: 6,
              right: 6,
              padding: "2px 8px",
              borderRadius: 999,
              border: `1px solid ${before ? studio.cyan : "rgba(255,255,255,0.2)"}`,
              background: before ? studio.cyan : "rgba(13,15,19,0.82)",
              color: before ? studio.surface0 : studio.text,
              fontSize: 9.5,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {before ? "Before" : "Compare"}
          </button>
        </div>

        {/* Transport + Progress Scrub + Bg Pills */}
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6 }}>
          <button
            type="button"
            data-action="preview-toggle-play"
            data-playing={playing ? "true" : "false"}
            onClick={() => onTogglePlay?.()}
            title={playing ? "Pause preview" : "Play preview"}
            style={{
              width: 24,
              height: 22,
              borderRadius: 5,
              border: `1px solid ${playing ? studio.accent : studio.border}`,
              background: studio.surface2,
              color: studio.text,
              fontSize: 10,
              cursor: "pointer",
            }}
          >
            {playing ? "❚❚" : "▶"}
          </button>
          <input
            type="range"
            aria-label="Preview progress"
            min={0}
            max={Math.max(1, totalPresetFrames)}
            step={1}
            value={Math.min(totalPresetFrames, Math.max(0, Math.round(frame % Math.max(2, totalPresetFrames))))}
            onChange={(e) => onScrubFrame?.(Number(e.target.value))}
            style={{ flex: 1, accentColor: studio.cyan, height: 14 }}
          />
          <span style={{ ...timecodeStyle, fontSize: 9.5, color: studio.muted, width: 34, textAlign: "right" }}>
            {Math.round(rawProgress * 100)}%
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4, marginTop: 6 }}>
          <div style={{ display: "flex", gap: 3 }}>
            {([
              { id: "reference", label: "Ref" },
              { id: "checkerboard", label: "Alpha" },
              { id: "black", label: "Black" },
              { id: "split", label: "Split" },
            ] as const).map((pm) => (
              <button
                key={pm.id}
                type="button"
                data-testid={`preview-mode-${pm.id}`}
                onClick={() => onPreviewModeChange?.(pm.id)}
                style={{
                  padding: "2px 6px",
                  borderRadius: 4,
                  border: `1px solid ${previewMode === pm.id ? studio.cyan : studio.border}`,
                  background: previewMode === pm.id ? "rgba(34,211,238,0.14)" : studio.surface2,
                  color: previewMode === pm.id ? studio.cyan : studio.muted,
                  fontSize: 9,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {pm.label}
              </button>
            ))}
          </div>
          <div style={{ display: "inline-flex", gap: 3 }}>
            {([
              { label: "0%", p: 0 },
              { label: "50%", p: 0.5 },
              { label: "100%", p: 1 },
            ] as const).map((mark) => (
              <button
                key={mark.label}
                type="button"
                data-action={`preview-p${Math.round(mark.p * 100)}`}
                onClick={() => onScrubFrame?.(Math.round(totalPresetFrames * mark.p))}
                style={{
                  padding: "2px 5px",
                  borderRadius: 4,
                  border: `1px solid ${Math.abs(rawProgress - mark.p) < 0.08 ? studio.cyan : studio.border}`,
                  background: studio.surface0,
                  color: Math.abs(rawProgress - mark.p) < 0.08 ? studio.cyan : studio.muted,
                  fontSize: 9,
                  cursor: "pointer",
                }}
              >
                {mark.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Scrollable Sliders + Timing Controls */}
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "6px 12px 12px", display: "flex", flexDirection: "column", gap: 10 }}>
        {presetDef && (
          <div
            data-testid="preset-motion-panel"
            style={{
              padding: "9px 10px",
              borderRadius: 7,
              border: `1px solid ${studio.border}`,
              background: studio.surface2,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 10 }}>
              <span style={{ fontWeight: 700, color: studio.text, textTransform: "uppercase", letterSpacing: "0.04em" }}>
                Timing &amp; Easing
              </span>
              <span data-testid="proxy-timing-readout" style={{ ...timecodeStyle, fontSize: 9.5, color: studio.cyan }}>
                320×180 · {totalPresetFrames}f @ {fps}fps
              </span>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 10, color: studio.muted }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Duration</span>
                <span style={timecodeStyle}>{activeDuration.toFixed(2)} s</span>
              </div>
              <input
                type="range"
                data-testid="preset-duration-slider"
                min={presetDef.minDurationSeconds ?? 0.1}
                max={presetDef.maxDurationSeconds ?? 3.0}
                step={0.05}
                value={activeDuration}
                onChange={(e) => onPresetDurationChange?.(Number(e.target.value))}
                style={{ width: "100%", accentColor: studio.accent }}
              />
            </label>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: 10, color: studio.muted }}>Easing</span>
              <select
                data-testid="preset-easing-select"
                value={activeEasing}
                onChange={(e) => onPresetEasingChange?.(e.target.value as PresetEasingName)}
                style={{
                  flex: 1,
                  height: 24,
                  borderRadius: 4,
                  border: `1px solid ${studio.border}`,
                  background: studio.surface0,
                  color: studio.text,
                  fontSize: 10,
                  padding: "0 6px",
                }}
              >
                {EASING_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10, color: studio.text, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  data-testid="reduced-flash-toggle"
                  checked={reducedFlash}
                  onChange={(e) => onReducedFlashChange?.(e.target.checked)}
                />
                <span>Safe Flash</span>
              </label>
            </div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
              <span style={{ fontSize: 10, color: studio.muted }}>Apply Window</span>
              <div style={{ display: "inline-flex", gap: 3 }}>
                {([
                  { id: "playhead", label: "At Playhead" },
                  { id: "start", label: "Clip Start" },
                  { id: "end", label: "Clip End" },
                ] as const).map((pos) => (
                  <button
                    key={pos.id}
                    type="button"
                    data-apply-position={pos.id}
                    onClick={() => onApplyPositionChange?.(pos.id)}
                    style={{
                      padding: "2px 6px",
                      borderRadius: 4,
                      border: `1px solid ${applyPosition === pos.id ? studio.cyan : studio.border}`,
                      background: applyPosition === pos.id ? "rgba(34,211,238,0.12)" : studio.surface0,
                      color: applyPosition === pos.id ? studio.cyan : studio.muted,
                      fontSize: 9.5,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {pos.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Dynamic Parameter Sliders with Units */}
        {effect?.parametric_sliders && effect.parametric_sliders.length > 0 && (
          <div
            style={{
              padding: "9px 10px",
              borderRadius: 7,
              border: `1px solid ${studio.border}`,
              background: studio.surface2,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ fontSize: 10, fontWeight: 700, color: studio.text, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Parameters
            </div>
            {effect.parametric_sliders.map((slider) => {
              const cur = sliderValues[slider.name] ?? slider.default;
              const unit = presetDef?.parameters?.[slider.name]?.unit ?? "";
              return (
                <label key={slider.name} style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 10, color: studio.muted }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: studio.text }}>{slider.name.replace(/[_-]+/g, " ")}</span>
                    <span style={timecodeStyle}>
                      {Number.isInteger(cur) ? cur : cur.toFixed(2)} {unit}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={slider.min}
                    max={slider.max}
                    step={slider.step}
                    value={cur}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onSliderOverrideChange?.(slider.name, val);
                      if (instance?.effectId === effect.id) onSetParam(slider.name, val);
                    }}
                    style={{ width: "100%", accentColor: studio.accent }}
                  />
                </label>
              );
            })}
          </div>
        )}

        {instance && instance.effectId === effect?.id && (
          <StudioControls
            effect={instance}
            frame={frame}
            onSetParam={onSetParam}
            onAddKeyframe={onAddKeyframe}
            onResetParam={onResetParam}
          />
        )}

        {/* Compact Applied History (Undo) */}
        {appliedFilmcraft.length > 0 && (
          <div
            data-testid="applied-filmcraft-bar"
            style={{
              padding: "8px 10px",
              borderRadius: 7,
              border: `1px solid rgba(52,211,153,0.35)`,
              background: "rgba(52,211,153,0.06)",
              display: "flex",
              flexDirection: "column",
              gap: 5,
            }}
          >
            <div style={{ fontSize: 10, fontWeight: 700, color: studio.ok }}>
              Applied to FilmCraft ({appliedFilmcraft.length})
            </div>
            {appliedFilmcraft.slice(0, 6).map((item) => (
              <div
                key={item.uid}
                data-applied-filmcraft-item={item.effectId}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  fontSize: 10,
                  color: studio.text,
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {item.name} · clip {item.clipId}
                </span>
                <div style={{ display: "inline-flex", gap: 4, flexShrink: 0 }}>
                  {typeof item.midpointSec === "number" && (
                    <button
                      type="button"
                      data-action="filmcraft-jump"
                      title={`Jump FilmCraft playhead to ${fmtTimeSec(item.midpointSec)}`}
                      onClick={() => onJumpToEffect?.(item)}
                      style={{
                        border: `1px solid ${studio.border}`,
                        borderRadius: 4,
                        background: studio.surface2,
                        color: studio.cyan,
                        fontSize: 9,
                        fontWeight: 700,
                        padding: "2px 6px",
                        cursor: "pointer",
                      }}
                    >
                      ▶ {fmtTimeSec(item.midpointSec)}
                    </button>
                  )}
                  <button
                    type="button"
                    data-action="filmcraft-undo"
                    disabled={item.index < 0 && !(item.indices && item.indices.some((x) => x.index >= 0))}
                    onClick={() => onRemoveFromFilmCraft?.(item)}
                    style={{
                      border: `1px solid ${studio.border}`,
                      borderRadius: 4,
                      background: studio.surface2,
                      color: item.index >= 0 || item.indices?.some((x) => x.index >= 0) ? studio.danger : studio.muted,
                      fontSize: 9,
                      fontWeight: 700,
                      padding: "2px 6px",
                      cursor: item.index >= 0 || item.indices?.some((x) => x.index >= 0) ? "pointer" : "default",
                    }}
                  >
                    {item.index >= 0 || item.indices?.some((x) => x.index >= 0) ? "Undo" : "Keyframed"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Prominent CTA Footer */}
      {effect && (
        <div
          data-testid="apply-targets-panel"
          style={{
            flexShrink: 0,
            padding: "10px 12px 12px",
            borderTop: `1px solid ${studio.border}`,
            background: studio.surface0,
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <button
            type="button"
            data-action="target-apply-clip"
            disabled={nleMode === "FilmCraft" && filmcraftLive && !selectedClipId && !selectedClipName}
            onClick={() => onApplyToClipTarget?.(effect)}
            style={{
              width: "100%",
              height: 36,
              borderRadius: 8,
              border: "none",
              background:
                nleMode === "Concat"
                  ? "linear-gradient(135deg, #0284C7, #06B6D4)"
                  : nleMode === "AfterEffects"
                    ? "linear-gradient(135deg, #7C3AED, #2563EB)"
                    : filmcraftLive
                      ? "linear-gradient(135deg, #2563EB, #06B6D4)"
                      : "linear-gradient(135deg, #D97706, #F59E0B)",
              color: nleMode === "Concat" || nleMode === "AfterEffects" || filmcraftLive ? "#FFFFFF" : "#111827",
              fontSize: 11.5,
              fontWeight: 800,
              letterSpacing: "0.02em",
              cursor:
                nleMode === "FilmCraft" && filmcraftLive && !selectedClipId && !selectedClipName
                  ? "not-allowed"
                  : "pointer",
              opacity: nleMode === "FilmCraft" && filmcraftLive && !selectedClipId && !selectedClipName ? 0.55 : 1,
              boxShadow: "0 4px 14px rgba(37,99,235,0.28)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              padding: "0 10px",
            }}
          >
            {nleMode === "Concat"
              ? capCheck?.primaryActionLabel ?? "Send to Concat / Render"
              : nleMode === "AfterEffects"
                ? capCheck?.primaryActionLabel ?? "Export .jsx (After Effects)"
                : filmcraftLive
                  ? !selectedClipId && !selectedClipName
                    ? "Select a clip in FilmCraft first"
                    : `⚡ Apply to Clip "${selectedClipName ?? `clip ${selectedClipId}`}" (${
                        applyPosition === "playhead"
                          ? `at ${fmtTimeSec(playheadSec)}`
                          : applyPosition === "start"
                            ? "at Clip Start"
                            : "at Clip End"
                      })`
                  : capCheck?.primaryActionLabel ?? "Apply to Clip (bake)"}
          </button>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 5 }}>
            <button
              type="button"
              data-action="target-apply-cut"
              onClick={() => onApplyToCutTarget?.(effect)}
              style={{
                height: 26,
                borderRadius: 6,
                border: `1px solid ${studio.border}`,
                background: studio.surface2,
                color: studio.text,
                fontSize: 9.5,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Cut Transition
            </button>
            <button
              type="button"
              data-action="target-apply-playhead"
              disabled={!canRenderMovPlayhead}
              title={
                canRenderMovPlayhead
                  ? "Render transparent ProRes 4444 .mov overlay"
                  : "Pixel filter — uses Native Apply or Clip Bake (no blank .mov)"
              }
              onClick={() => onApplyToPlayheadTarget?.(effect)}
              style={{
                height: 26,
                borderRadius: 6,
                border: `1px solid ${canRenderMovPlayhead ? studio.cyan : studio.border}`,
                background: studio.surface2,
                color: canRenderMovPlayhead ? studio.cyan : studio.muted,
                fontSize: 9.5,
                fontWeight: 600,
                cursor: canRenderMovPlayhead ? "pointer" : "not-allowed",
                opacity: canRenderMovPlayhead ? 1 : 0.5,
              }}
            >
              {canRenderMovPlayhead ? "Export .mov" : "No Blank .mov"}
            </button>
            <button
              type="button"
              data-action="save-user-preset"
              onClick={() => onSaveUserPreset?.(effect)}
              style={{
                height: 26,
                borderRadius: 6,
                border: `1px solid ${studio.border}`,
                background: studio.surface2,
                color: studio.text,
                fontSize: 9.5,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Save Preset
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};

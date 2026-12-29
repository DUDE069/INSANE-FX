/**
 * On-demand bottom timeline (effect.app parity): Play/Loop, a 0-5s ruler,
 * scrubber, tabular timecode and keyframe diamonds with right-click easing.
 * Hidden until a keyframe diamond is clicked or Animate is toggled.
 */
import React, { useMemo, useState } from "react";
import type { DocumentState, Interp } from "../store/types";
import { EASING_MODES, Icon } from "./Icons";
import { studio, timecodeStyle } from "../styles/studioTheme";

export interface TimelineKey {
  id: string;
  effectInstanceId: string;
  paramKey: string;
  frame: number;
  interp: Interp;
  label: string;
}

export interface TimelinePanelProps {
  doc: DocumentState;
  frame: number;
  playing: boolean;
  loop: boolean;
  onScrub: (frame: number) => void;
  onTogglePlay: () => void;
  onToggleLoop: () => void;
  onSetEasing: (key: TimelineKey, interp: Interp) => void;
  onAddKeyframe: () => void;
}

function collectKeys(doc: DocumentState): TimelineKey[] {
  const out: TimelineKey[] = [];
  for (const layer of doc.layers) {
    for (const fx of layer.effects ?? []) {
      for (const [paramKey, track] of Object.entries(fx.params ?? {})) {
        for (const kf of track.keyframes ?? []) {
          out.push({
            id: kf.id,
            effectInstanceId: fx.id,
            paramKey,
            frame: kf.frame,
            interp: kf.interp,
            label: `${fx.name} · ${paramKey.replace(/_/g, " ")}`,
          });
        }
      }
    }
  }
  return out.sort((a, b) => a.frame - b.frame);
}

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  doc,
  frame,
  playing,
  loop,
  onScrub,
  onTogglePlay,
  onToggleLoop,
  onSetEasing,
  onAddKeyframe,
}) => {
  const [menu, setMenu] = useState<TimelineKey | null>(null);
  const keys = useMemo(() => collectKeys(doc), [doc]);
  const durationFrames = Math.max(1, doc.durationFrames || 90);
  const pct = (f: number) => `${Math.max(0, Math.min(100, (f / durationFrames) * 100))}%`;
  const seconds = frame / (doc.fps || 30);

  return (
    <div data-timeline-panel="true" style={{ height: "100%", display: "flex", flexDirection: "column", background: studio.surface1, minHeight: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", borderBottom: `1px solid ${studio.border}`, flexShrink: 0 }}>
        <button type="button" data-timeline="play" onClick={onTogglePlay} aria-label={playing ? "Pause" : "Play"} style={{ width: 24, height: 24, border: "none", borderRadius: 5, background: studio.surface3, color: studio.text, cursor: "pointer", display: "grid", placeItems: "center" }}>
          <Icon name={playing ? "pause" : "play"} size={12} />
        </button>
        <button type="button" data-timeline="loop" onClick={onToggleLoop} aria-label="Loop" style={{ width: 24, height: 24, border: "none", borderRadius: 5, background: loop ? studio.accent : studio.surface3, color: loop ? "#fff" : studio.muted, cursor: "pointer", display: "grid", placeItems: "center" }}>
          <Icon name="loop" size={12} />
        </button>
        <span data-timeline-timecode style={timecodeStyle}>
          {`0:${String(Math.floor(seconds)).padStart(2, "0")}.${Math.floor((seconds % 1) * 10)}`}
        </span>
        <span style={{ fontSize: 9, color: studio.muted }}>/ 0:05.0</span>
        <span style={{ flex: 1 }} />
        <button type="button" data-timeline="add-key" onClick={onAddKeyframe} style={{ height: 24, padding: "0 8px", borderRadius: 5, border: `1px solid ${studio.border}`, background: studio.surface2, color: studio.muted, fontSize: 10, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}>
          <Icon name="keyframe" size={11} /> Keyframe
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, position: "relative", overflow: "hidden" }}>
        <div data-timeline-ruler style={{ position: "absolute", inset: "8px 10px 0", height: 16 }}>
          {Array.from({ length: 11 }, (_, i) => {
            const f = (i / 10) * durationFrames;
            return (
              <span
                key={i}
                data-ruler-mark={i}
                style={{ position: "absolute", left: pct(f), top: 0, display: "flex", flexDirection: "column", alignItems: "flex-start" }}
              >
                <span style={{ width: 1, height: i % 2 === 0 ? 8 : 5, background: studio.muted, opacity: i % 2 === 0 ? 0.7 : 0.4 }} />
                {i % 2 === 0 && <span style={{ ...timecodeStyle, fontSize: 8, marginTop: 1, transform: "translateX(-2px)" }}>{(i / 10) * 5}s</span>}
              </span>
            );
          })}
        </div>

        {/* Scrubber track */}
        <div
          data-timeline-track
          onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onScrub(Math.max(0, Math.min(durationFrames, ((e.clientX - r.left) / r.width) * durationFrames)));
          }}
          style={{ position: "absolute", left: 10, right: 10, top: 34, bottom: 8, borderRadius: 4, background: studio.surface0, border: `1px solid ${studio.border}`, cursor: "ew-resize" }}
        >
          <div data-playhead style={{ position: "absolute", left: pct(frame), top: 0, bottom: 0, width: 1, background: studio.keyframe, pointerEvents: "none" }} />
          {keys.map((k, ki) => {
            // Keys sharing a frame are stacked vertically so they never
            // overlap / intercept each other's context menu.
            const earlierAtFrame = keys.slice(0, ki).filter((o) => o.frame === k.frame).length;
            return (
            <button
              key={`${k.id}-${k.paramKey}`}
              type="button"
              data-timeline-key={k.id}
              data-key-interp={k.interp}
              title={`${k.label} — right-click for easing`}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({ ...k, frame: e.clientX, interp: k.interp });
              }}
              onClick={() => onScrub(k.frame)}
              style={{
                position: "absolute",
                left: pct(k.frame),
                top: 6 + (earlierAtFrame % 4) * 11,
                width: 9,
                height: 9,
                marginLeft: -4,
                padding: 0,
                border: "none",
                background: k.interp === "linear" ? studio.keyframe : studio.cyan,
                transform: "rotate(45deg)",
                cursor: "context-menu",
              }}
            />
            );
          })}
        </div>
      </div>

      {menu && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 900 }} onClick={() => setMenu(null)} />
          <div data-easing-menu="true" style={{ position: "fixed", left: menu.frame, bottom: 190, zIndex: 901, width: 166, padding: 5, borderRadius: 7, border: `1px solid ${studio.border}`, background: studio.surface2, boxShadow: "0 10px 30px rgba(0,0,0,0.6)" }}>
            <div style={{ fontSize: 9, color: studio.muted, padding: "3px 7px 6px", textTransform: "uppercase", letterSpacing: "0.06em" }}>Easing</div>
            {EASING_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                data-easing={m.id}
                onClick={() => {
                  onSetEasing(menu, m.id);
                  setMenu(null);
                }}
                style={{ display: "flex", alignItems: "center", width: "100%", height: 25, padding: "0 7px", border: "none", borderRadius: 4, background: menu.interp === m.id ? "rgba(76,141,255,0.18)" : "transparent", color: menu.interp === m.id ? studio.text : studio.muted, fontSize: 11, cursor: "pointer", textAlign: "left" }}
              >
                {m.label}
                {menu.interp === m.id && <Icon name="check" size={11} style={{ marginLeft: "auto", color: studio.accent }} />}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
};

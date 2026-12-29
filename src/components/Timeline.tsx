import React, { useRef, useState } from "react";
import type { DocumentState, EffectInstance, Interp, Keyframe, ParamTrack } from "../store/types";
import {
  badgeStyle,
  emptyStateStyle,
  iconButton,
  palette,
  sectionTitle,
  selectStyle,
  smallButton,
} from "../styles/theme";
import {
  clamp,
  dispatchCommand,
  INTERP_OPTIONS,
  kfFullId,
  parseKfFullId,
  sortedKeyframes,
  valueAt,
} from "./studioUtils";

/* --------------------------- connector maths --------------------------- */

interface Segment {
  d: string;
  color: string;
  dash?: string;
  interp: Interp;
}

function laneY(track: ParamTrack, value: number): number {
  const span = track.max - track.min || 1;
  const n = clamp((value - track.min) / span, 0, 1);
  return 28 - n * 24; // 4..28 inside a 30-high viewBox
}

function segmentsOf(track: ParamTrack, duration: number): Segment[] {
  const kfs = sortedKeyframes(track);
  const x = (f: number) => (f / Math.max(1, duration)) * 1000;
  const out: Segment[] = [];
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    const ax = x(a.frame);
    const ay = laneY(track, a.value);
    const bx = x(b.frame);
    const by = laneY(track, b.value);
    switch (a.interp) {
      case "hold":
        out.push({ d: `M ${ax} ${ay} H ${bx} V ${by}`, color: palette.hold, dash: "4 3", interp: "hold" });
        break;
      case "ease_in":
        out.push({ d: `M ${ax} ${ay} Q ${ax} ${by} ${bx} ${by}`, color: palette.param, interp: "ease_in" });
        break;
      case "ease_out":
        out.push({ d: `M ${ax} ${ay} Q ${bx} ${ay} ${bx} ${by}`, color: palette.param, interp: "ease_out" });
        break;
      case "ease_in_out":
        out.push({
          d: `M ${ax} ${ay} C ${ax + (bx - ax) * 0.42} ${ay} ${ax + (bx - ax) * 0.58} ${by} ${bx} ${by}`,
          color: palette.param,
          interp: "ease_in_out",
        });
        break;
      case "bezier": {
        const bz = a.bezier ?? { x1: 0.42, y1: 0, x2: 0.58, y2: 1 };
        out.push({
          d: `M ${ax} ${ay} C ${ax + (bx - ax) * bz.x1} ${ay + (by - ay) * bz.y1} ${ax + (bx - ax) * bz.x2} ${ay + (by - ay) * bz.y2} ${bx} ${by}`,
          color: palette.bezier,
          interp: "bezier",
        });
        break;
      }
      default:
        out.push({ d: `M ${ax} ${ay} L ${bx} ${by}`, color: palette.accent, interp: "linear" });
    }
  }
  return out;
}

/* ------------------------------- lane -------------------------------- */

interface KfLaneProps {
  instanceId: string;
  paramKey: string;
  track: ParamTrack;
  duration: number;
  selected: Set<string>;
  onSelect: (fullId: string, additive: boolean) => void;
  onShiftDrag: (paramKey: string, anchorKfId: string, deltaFrames: number) => void;
}

const KfLane: React.FC<KfLaneProps> = ({
  instanceId,
  paramKey,
  track,
  duration,
  selected,
  onSelect,
  onShiftDrag,
}) => {
  const [dragDelta, setDragDelta] = useState(0);
  const [draggedKfId, setDraggedKfId] = useState<string | null>(null);
  const dragRef = useRef<{ startX: number; kfId: string } | null>(null);
  const laneRef = useRef<HTMLDivElement>(null);

  const kfs = sortedKeyframes(track);
  const segments = segmentsOf(track, duration);

  const handleDown = (e: React.PointerEvent<HTMLButtonElement>, kf: Keyframe) => {
    e.stopPropagation();
    const full = kfFullId(instanceId, paramKey, kf.id);
    if (e.ctrlKey || e.metaKey) {
      onSelect(full, true);
      return;
    }
    if (e.shiftKey) {
      dragRef.current = { startX: e.clientX, kfId: kf.id };
      setDraggedKfId(kf.id);
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* pointer capture unsupported */
      }
      return;
    }
    onSelect(full, false);
  };

  const handleMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const st = dragRef.current;
    if (!st || !laneRef.current) return;
    const rect = laneRef.current.getBoundingClientRect();
    setDragDelta(Math.round(((e.clientX - st.startX) / Math.max(1, rect.width)) * duration));
  };

  const handleUp = () => {
    const st = dragRef.current;
    dragRef.current = null;
    setDraggedKfId(null);
    if (st && dragDelta !== 0) onShiftDrag(paramKey, st.kfId, dragDelta);
    setDragDelta(0);
  };

  return (
    <div
      ref={laneRef}
      data-kf-lane={paramKey}
      style={{
        position: "relative",
        height: 32,
        borderBottom: `1px solid ${palette.border}`,
        background: "rgba(255,255,255,0.015)",
      }}
    >
      <span
        style={{
          position: "absolute",
          left: 5,
          top: 3,
          fontSize: 9,
          color: palette.muted,
          zIndex: 2,
          pointerEvents: "none",
        }}
      >
        {track.label}
      </span>
      <svg
        width="100%"
        height="100%"
        viewBox="0 0 1000 30"
        preserveAspectRatio="none"
        style={{ position: "absolute", inset: 0, overflow: "visible" }}
      >
        {segments.map((seg, i) => (
          <path
            key={i}
            d={seg.d}
            data-interp={seg.interp}
            stroke={seg.color}
            strokeDasharray={seg.dash}
            strokeWidth={1.6}
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      {kfs.map((kf) => {
        const full = kfFullId(instanceId, paramKey, kf.id);
        const isSelected = selected.has(full);
        const shownFrame = draggedKfId === kf.id ? kf.frame + dragDelta : kf.frame;
        return (
          <button
            key={kf.id}
            type="button"
            data-keyframe={kf.id}
            data-selected={isSelected ? "true" : undefined}
            title={`${kf.id} · frame ${kf.frame} · ${kf.value} (${kf.interp})`}
            onPointerDown={(e) => handleDown(e, kf)}
            onPointerMove={handleMove}
            onPointerUp={handleUp}
            onPointerCancel={handleUp}
            style={{
              position: "absolute",
              left: `${(shownFrame / Math.max(1, duration)) * 100}%`,
              top: `${(laneY(track, kf.value) / 30) * 100}%`,
              transform: "translate(-50%, -50%) rotate(45deg)",
              width: 9,
              height: 9,
              padding: 0,
              border: isSelected ? `2px solid ${palette.param}` : "1px solid #1e3a8a",
              background: isSelected ? palette.param : palette.accent,
              cursor: "ew-resize",
              borderRadius: 1,
              zIndex: 3,
            }}
          />
        );
      })}
    </div>
  );
};

/* ------------------------------ timeline ------------------------------ */

export interface TimelineProps {
  doc: DocumentState;
  frame: number;
  onScrub: (frame: number) => void;
  selectedEffect: EffectInstance | null;
  selectedKfIds: string[];
  onToggleKf: (fullId: string, additive: boolean) => void;
  onStatus: (message: string) => void;
}

/**
 * Timeline / Keyframe editor (R6): draggable ruler + playhead, per-param
 * keyframe lanes with interp-styled connectors, multi-select, shift-drag bulk
 * move, and the keyframe context actions.
 */
export const Timeline: React.FC<TimelineProps> = ({
  doc,
  frame,
  onScrub,
  selectedEffect,
  selectedKfIds,
  onToggleKf,
  onStatus,
}) => {
  const duration = Math.max(1, doc.durationFrames);
  const rulerRef = useRef<HTMLDivElement>(null);
  const playheadDragRef = useRef(false);
  const clipboardRef = useRef<
    Array<{ paramKey: string; frame: number; value: number; interp: Interp; bezier?: Keyframe["bezier"] }>
  >([]);
  const [interpChoice, setInterpChoice] = useState<Interp>("linear");
  const [scrubbing, setScrubbing] = useState(false);

  const selectedSet = new Set(selectedKfIds);
  const tracks = selectedEffect ? Object.entries(selectedEffect.params ?? {}) : [];
  const primaryParam = tracks[0]?.[0] ?? "";
  const primaryTrack = primaryParam ? selectedEffect?.params[primaryParam] : undefined;

  const scrubFromClientX = (clientX: number) => {
    const el = rulerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    onScrub(Math.round(ratio * (duration - 1)));
  };

  const addKf = () => {
    if (!selectedEffect || !primaryTrack || !primaryParam) return;
    const res = dispatchCommand({
      type: "add_keyframe",
      effectInstanceId: selectedEffect.id,
      paramKey: primaryParam,
      frame: Math.round(frame),
      value: valueAt(primaryTrack, frame),
      interp: interpChoice,
    });
    onStatus(res.ok ? "Keyframe added." : `Add keyframe failed: ${res.error}`);
  };

  const navKf = (dir: -1 | 1) => {
    if (!primaryTrack) return;
    const kfs = sortedKeyframes(primaryTrack);
    const current = Math.round(frame);
    const target = dir < 0 ? [...kfs].reverse().find((k) => k.frame < current) : kfs.find((k) => k.frame > current);
    if (target) onScrub(target.frame);
  };

  const deleteSelected = () => {
    const targets = selectedKfIds.map(parseKfFullId).filter((t): t is NonNullable<typeof t> => !!t);
    if (!targets.length) {
      onStatus("Select keyframes first (click a diamond, Ctrl+Click for more).");
      return;
    }
    let count = 0;
    for (const t of targets) {
      const res = dispatchCommand({
        type: "delete_keyframe",
        effectInstanceId: t.instanceId,
        paramKey: t.paramKey,
        keyframeId: t.keyframeId,
      });
      if (res.ok) count++;
    }
    onStatus(`Deleted ${count} keyframe(s).`);
  };

  const copyKfs = () => {
    if (!selectedEffect) return;
    const targets = selectedKfIds.length
      ? selectedKfIds.map(parseKfFullId).filter((t): t is NonNullable<typeof t> => !!t)
      : primaryTrack && primaryParam
      ? sortedKeyframes(primaryTrack).map((k) => ({ instanceId: selectedEffect.id, paramKey: primaryParam, keyframeId: k.id }))
      : [];
    const items: typeof clipboardRef.current = [];
    for (const t of targets) {
      const kf = selectedEffect.params[t.paramKey]?.keyframes?.find((k) => k.id === t.keyframeId);
      if (kf) items.push({ paramKey: t.paramKey, frame: kf.frame, value: kf.value, interp: kf.interp, bezier: kf.bezier });
    }
    clipboardRef.current = items;
    onStatus(`Copied ${items.length} keyframe(s).`);
  };

  const pasteKfs = () => {
    if (!selectedEffect || !clipboardRef.current.length) {
      onStatus("Nothing copied yet.");
      return;
    }
    const base = Math.min(...clipboardRef.current.map((i) => i.frame));
    const play = Math.round(frame);
    let count = 0;
    for (const item of clipboardRef.current) {
      const res = dispatchCommand({
        type: "add_keyframe",
        effectInstanceId: selectedEffect.id,
        paramKey: item.paramKey,
        frame: Math.max(0, play + (item.frame - base)),
        value: item.value,
        interp: item.interp,
      });
      if (res.ok) count++;
    }
    onStatus(`Pasted ${count} keyframe(s).`);
  };

  const applyInterp = (interp: Interp) => {
    setInterpChoice(interp);
    const targets = selectedKfIds.map(parseKfFullId).filter((t): t is NonNullable<typeof t> => !!t);
    if (!targets.length) return;
    for (const t of targets) {
      dispatchCommand({
        type: "set_keyframe_interp",
        effectInstanceId: t.instanceId,
        paramKey: t.paramKey,
        keyframeId: t.keyframeId,
        interp,
      });
    }
    onStatus(`Interpolation → ${interp} for ${targets.length} keyframe(s).`);
  };

  const handleShiftDrag = (paramKey: string, anchorKfId: string, delta: number) => {
    if (!selectedEffect) return;
    const targets = selectedKfIds.length
      ? selectedKfIds.map(parseKfFullId).filter((t): t is NonNullable<typeof t> => !!t)
      : [{ instanceId: selectedEffect.id, paramKey, keyframeId: anchorKfId }];
    const moves: Array<{ effectInstanceId: string; paramKey: string; keyframeId: string; frame: number }> = [];
    for (const t of targets) {
      const kf = selectedEffect.params[t.paramKey]?.keyframes?.find((k) => k.id === t.keyframeId);
      if (!kf) continue;
      moves.push({
        effectInstanceId: t.instanceId,
        paramKey: t.paramKey,
        keyframeId: t.keyframeId,
        frame: clamp(kf.frame + delta, 0, duration - 1),
      });
    }
    if (!moves.length) return;
    const res = dispatchCommand({ type: "move_keyframes", moves });
    onStatus(res.ok ? `Moved ${moves.length} keyframe(s) by ${delta > 0 ? "+" : ""}${delta}.` : `Move failed: ${res.error}`);
  };

  return (
    <div
      data-testid="timeline"
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, background: palette.panel }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 4,
          padding: "4px 8px",
          borderBottom: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        <span style={{ ...sectionTitle, marginRight: 6 }} data-timeline-effect={selectedEffect?.id ?? ""}>
          {selectedEffect ? selectedEffect.name : "No effect selected"}
        </span>
        <button type="button" data-action="prev-kf" style={iconButton} onClick={() => navKf(-1)} title="Previous keyframe">
          ◀
        </button>
        <button type="button" data-action="add-kf" style={iconButton} onClick={addKf} title="Add keyframe at playhead">
          ◆
        </button>
        <button type="button" data-action="next-kf" style={iconButton} onClick={() => navKf(1)} title="Next keyframe">
          ▶
        </button>
        <button type="button" data-action="delete-kf" style={smallButton} onClick={deleteSelected}>
          Delete
        </button>
        <button type="button" data-action="copy-kf" style={smallButton} onClick={copyKfs}>
          Copy
        </button>
        <button type="button" data-action="paste-kf" style={smallButton} onClick={pasteKfs}>
          Paste
        </button>
        <select
          data-testid="kf-interp"
          aria-label="Keyframe interpolation"
          style={{ ...selectStyle, width: 96, padding: "2px 4px", fontSize: 10 }}
          value={interpChoice}
          onChange={(e) => applyInterp(e.target.value as Interp)}
        >
          {INTERP_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <span style={{ flex: 1 }} />
        <span style={badgeStyle} data-selected-kf-count={selectedKfIds.length}>
          {selectedKfIds.length} selected
        </span>
      </div>

      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        <div
          ref={rulerRef}
          data-timeline-ruler="true"
          style={{
            height: 22,
            flexShrink: 0,
            position: "relative",
            borderBottom: `1px solid ${palette.border}`,
            cursor: "ew-resize",
            background: palette.canvas,
          }}
          onPointerDown={(e) => {
            setScrubbing(true);
            try {
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            } catch {
              /* pointer capture unsupported */
            }
            scrubFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (scrubbing) scrubFromClientX(e.clientX);
          }}
          onPointerUp={() => setScrubbing(false)}
          onPointerCancel={() => setScrubbing(false)}
        >
          {Array.from({ length: 9 }, (_, i) => {
            const f = Math.round(((duration - 1) * i) / 8);
            return (
              <span
                key={i}
                style={{
                  position: "absolute",
                  left: `${(f / Math.max(1, duration - 1)) * 100}%`,
                  top: 4,
                  fontSize: 9,
                  color: palette.muted,
                  transform: "translateX(-50%)",
                  pointerEvents: "none",
                  fontFamily: "'Cascadia Code', Consolas, monospace",
                }}
              >
                {f}
              </span>
            );
          })}
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
          {tracks.map(([paramKey, track]) => (
            <KfLane
              key={paramKey}
              instanceId={selectedEffect?.id ?? ""}
              paramKey={paramKey}
              track={track}
              duration={duration}
              selected={selectedSet}
              onSelect={onToggleKf}
              onShiftDrag={handleShiftDrag}
            />
          ))}
          {!selectedEffect && <div style={emptyStateStyle}>Apply an effect to a layer to edit its keyframes.</div>}
        </div>

        <div
          data-testid="playhead"
          data-frame={Math.round(frame)}
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: `${(frame / duration) * 100}%`,
            width: 9,
            marginLeft: -4,
            cursor: "ew-resize",
            zIndex: 6,
            background: "transparent",
          }}
          onPointerDown={(e) => {
            playheadDragRef.current = true;
            try {
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            } catch {
              /* pointer capture unsupported */
            }
          }}
          onPointerMove={(e) => {
            if (playheadDragRef.current) scrubFromClientX(e.clientX);
          }}
          onPointerUp={() => {
            playheadDragRef.current = false;
          }}
          onPointerCancel={() => {
            playheadDragRef.current = false;
          }}
        >
          <div style={{ width: 2, height: "100%", background: palette.playhead, margin: "0 auto" }} />
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 1,
              width: 7,
              height: 8,
              background: palette.playhead,
              clipPath: "polygon(0 0, 100% 0, 50% 100%)",
            }}
          />
        </div>
      </div>
    </div>
  );
};

/* ---------------------------- keyframe list ---------------------------- */

export interface KeyframeListProps {
  doc: DocumentState;
  frame: number;
  onScrub: (frame: number) => void;
  selectedEffect: EffectInstance | null;
  selectedKfIds: string[];
  onToggleKf: (fullId: string, additive: boolean) => void;
  onStatus: (message: string) => void;
}

/** Dope-sheet style table of the selected effect's keyframes. */
export const KeyframeList: React.FC<KeyframeListProps> = ({
  selectedEffect,
  selectedKfIds,
  onScrub,
  onToggleKf,
  onStatus,
}) => {
  if (!selectedEffect) {
    return (
      <div data-testid="keyframe-list" style={emptyStateStyle}>
        No effect selected.
      </div>
    );
  }
  const selected = new Set(selectedKfIds);
  return (
    <div data-testid="keyframe-list" style={{ padding: 8, background: palette.panel, minHeight: "100%" }}>
      <div style={{ ...sectionTitle, marginBottom: 6 }}>{selectedEffect.name} · keyframes</div>
      {Object.entries(selectedEffect.params ?? {}).map(([paramKey, track]) => (
        <div key={paramKey} data-kf-lane={paramKey} style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 10, color: palette.muted, marginBottom: 3 }}>
            {track.label} <span style={{ color: palette.param }}>({track.keyframes.length})</span>
          </div>
          {sortedKeyframes(track).map((kf) => {
            const full = kfFullId(selectedEffect.id, paramKey, kf.id);
            const isSelected = selected.has(full);
            return (
              <div
                key={kf.id}
                data-keyframe-row={kf.id}
                data-selected={isSelected ? "true" : undefined}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "2px 4px",
                  background: isSelected ? palette.hover : "transparent",
                  borderBottom: `1px solid ${palette.border}`,
                  fontSize: 10,
                }}
              >
                <button
                  type="button"
                  style={{ ...smallButton, width: 26 }}
                  onClick={(e) => onToggleKf(full, e.ctrlKey || e.metaKey)}
                >
                  ◆
                </button>
                <button
                  type="button"
                  style={{ ...smallButton, fontFamily: "'Cascadia Code', Consolas, monospace" }}
                  onClick={() => onScrub(kf.frame)}
                  title="Jump to frame"
                >
                  f{kf.frame}
                </button>
                <span style={{ color: palette.param, minWidth: 46 }}>{kf.value.toFixed(2)}</span>
                <span style={{ flex: 1 }} />
                <select
                  aria-label="Keyframe interpolation"
                  style={{ ...selectStyle, width: 76, padding: "1px 3px", fontSize: 10 }}
                  value={kf.interp}
                  onChange={(e) => {
                    const res = dispatchCommand({
                      type: "set_keyframe_interp",
                      effectInstanceId: selectedEffect.id,
                      paramKey,
                      keyframeId: kf.id,
                      interp: e.target.value as Interp,
                    });
                    if (!res.ok) onStatus(`Interpolation failed: ${res.error}`);
                  }}
                >
                  {INTERP_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  style={{ ...smallButton, color: palette.danger }}
                  onClick={() => {
                    const res = dispatchCommand({
                      type: "delete_keyframe",
                      effectInstanceId: selectedEffect.id,
                      paramKey,
                      keyframeId: kf.id,
                    });
                    if (!res.ok) onStatus(`Delete failed: ${res.error}`);
                  }}
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
};

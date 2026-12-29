import React, { useEffect, useMemo, useRef, useState } from "react";
import { speedOf } from "../engine/keyframes";
import type { DocumentState, EffectInstance, Keyframe } from "../store/types";
import { badgeStyle, palette, pillActive, pillButton, sectionTitle, smallButton } from "../styles/theme";
import { dispatchCommand, kfFullId, parseKfFullId, sortedKeyframes } from "./studioUtils";
import { CURVE_BY_ID, CURVE_FAMILIES, curvesByFamily, INSANE_CURVES } from "../engine/curveCatalog";
import { bakeCurve, closestNativeEase, shouldGuardOvershoot } from "../engine/keyframeBaker";
import type { CurveModel } from "../engine/curveModels";
import {
  filmcraftSetInterpolation,
  filmcraftSetKeyframe,
  listGraphPresets,
  loadGraphPreset,
  saveGraphPreset,
  type GraphPresetEntry,
} from "../engine/fxExtrasBridge";
import { logEvent } from "../services/consoleLog";

interface Bezier {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const DEFAULT_BEZIER: Bezier = { x1: 0.42, y1: 0, x2: 0.58, y2: 1 };

export interface GraphEditorProps {
  doc: DocumentState;
  selectedEffect: EffectInstance | null;
  frame: number;
  onScrub: (frame: number) => void;
  selectedKfIds: string[];
  onToggleKf: (fullId: string, additive: boolean) => void;
  onStatus: (message: string) => void;
  filmcraftLive?: boolean;
  selectedClipId?: string | null;
}

/**
 * Value / Speed graph editor (R6): SVG plot of the selected param track with
 * draggable bezier handles for the selected keyframe. Handle edits dispatch
 * set_keyframe_interp with the optional `bezier` payload field.
 *
 * #310: outer null guard, then a keyed content component with all hooks
 * unconditional.
 */
export const GraphEditor: React.FC<GraphEditorProps> = (props) => {
  if (!props.selectedEffect) {
    return (
      <div data-testid="graph-editor" style={{ padding: 22, textAlign: "center", color: palette.muted, fontSize: 12 }}>
        No effect selected - apply one to graph its curves.
      </div>
    );
  }
  return <GraphEditorContent key={props.selectedEffect.id} {...props} selectedEffect={props.selectedEffect} />;
};

type ContentProps = Omit<GraphEditorProps, "selectedEffect"> & { selectedEffect: EffectInstance };

const W = 600;
const H = 150;
const PAD = 14;

const GraphEditorContent: React.FC<ContentProps> = ({
  doc,
  selectedEffect,
  frame,
  onScrub,
  selectedKfIds,
  onToggleKf,
  onStatus,
  filmcraftLive = false,
  selectedClipId = null,
}) => {
  const [mode, setMode] = useState<"value" | "speed">("value");
  const [applyMode, setApplyMode] = useState<"bake" | "expression">("bake");
  const paramKeys = Object.keys(selectedEffect.params ?? {});
  const [paramKey, setParamKey] = useState(paramKeys[0] ?? "");
  const [draft, setDraft] = useState<Bezier | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ handle: 1 | 2; kfId: string } | null>(null);
  const lastDispatchRef = useRef(0);

  // Curve library state (additive): model tabs, family filter, preset select.
  const [curveModel, setCurveModel] = useState<CurveModel | "all">("all");
  const [curveFamily, setCurveFamily] = useState<"classic" | "dynamic" | "custom">("classic");
  const [curveId, setCurveId] = useState<string>("classic-ease-in-out");
  const [bakeStatus, setBakeStatus] = useState<string>("");
  const [savedGraphs, setSavedGraphs] = useState<GraphPresetEntry[]>([]);
  const [exportedJson, setExportedJson] = useState<string>("");

  useEffect(() => {
    let alive = true;
    void listGraphPresets().then((list) => {
      if (alive) setSavedGraphs(list);
    });
    return () => {
      alive = false;
    };
  }, []);

  const visibleCurves = useMemo(() => {
    const base = curvesByFamily(curveFamily);
    return curveModel === "all" ? base : base.filter((c) => c.model === curveModel);
  }, [curveFamily, curveModel]);

  const activeCurve = CURVE_BY_ID[curveId] ?? visibleCurves[0] ?? INSANE_CURVES[0];

  const activeTrack = selectedEffect.params[paramKey] ?? selectedEffect.params[paramKeys[0]];

  const handleBakeCurve = (nativeOnly: boolean) => {
    if (!activeTrack || !activeCurve) return;
    const target = {
      instanceId: selectedEffect.id,
      property: paramKey,
      durationFrames: Math.max(1, Math.round(doc.durationFrames)),
      fps: doc.fps,
      from: activeTrack.min,
      to: activeTrack.max,
    };
    const guard = shouldGuardOvershoot(paramKey, false);
    if (nativeOnly) {
      const match = closestNativeEase(activeCurve);
      const firstKey = kfs[0] ?? null;
      if (firstKey) {
        dispatchCommand({
          type: "set_keyframe_interp",
          effectInstanceId: selectedEffect.id,
          paramKey,
          keyframeId: firstKey.id,
          interp: match.interp,
          bezier: match.bezier,
        });
        setBakeStatus(`${match.label} · rmse ${match.rmse.toFixed(3)}`);
      } else {
        setBakeStatus("Add keyframes first for native easing.");
      }
      return;
    }
    const baked = bakeCurve(activeCurve, undefined, target, guard);
    const res = dispatchCommand({
      type: "bake_curve_keys",
      effectInstanceId: selectedEffect.id,
      paramKey,
      tag: baked.tag,
      keys: baked.keys.map((k) => ({ frame: k.frame, value: k.value, interp: k.interp })),
    });
    if (res.ok) {
      setBakeStatus(
        `Baked ${baked.keyCount} keys${baked.overshootClamped ? " · overshoot clamped" : ""} · ${activeCurve.name}`
      );
      onStatus(`Baked ${activeCurve.name} (${baked.keyCount} keys)`);
    } else {
      setBakeStatus(res.error ?? "Bake failed");
    }
  };

  const buildExpressionSnippet = () => {
    if (!activeCurve) return "";
    const p = activeCurve.params ?? {};
    if (activeCurve.model === "bezier") {
      return `cubicBezier(${(p.p1x ?? 0.42).toFixed(2)}, ${(p.p1y ?? 0).toFixed(2)}, ${(p.p2x ?? 0.58).toFixed(2)}, ${(p.p2y ?? 1).toFixed(2)})`;
    }
    if (activeCurve.model === "elastic") {
      return `elastic(amp=${(p.amplitude ?? 1).toFixed(2)}, freq=${(p.frequency ?? 4).toFixed(2)}, decay=${(p.decay ?? 3).toFixed(2)})`;
    }
    if (activeCurve.model === "bounce") {
      return `bounce(bounces=${Math.round(p.bounces ?? 3)}, stiffness=${(p.stiffness ?? 0.6).toFixed(2)})`;
    }
    if (activeCurve.model === "wave") {
      return `wave(freq=${(p.frequency ?? 2).toFixed(2)}, decay=${(p.decay ?? 2.5).toFixed(2)}, sharpness=${(p.sharpness ?? 1.5).toFixed(2)})`;
    }
    if (activeCurve.model === "steps") {
      return `steps(${Math.round(p.steps ?? 6)})`;
    }
    return `spline(${(activeCurve.points ?? []).map((pt) => `[${pt.x.toFixed(2)},${pt.y.toFixed(2)}]`).join(",")})`;
  };

  const handleExportCurveJson = () => {
    if (!activeTrack || !activeCurve) return;
    const baked = bakeCurve(
      activeCurve,
      undefined,
      {
        instanceId: selectedEffect.id,
        property: paramKey,
        durationFrames: Math.max(1, Math.round(doc.durationFrames)),
        fps: doc.fps || 30,
        from: activeTrack.min,
        to: activeTrack.max,
      },
      shouldGuardOvershoot(paramKey, false)
    );
    const bz = kfs[0]?.bezier ?? DEFAULT_BEZIER;
    const json = JSON.stringify(
      {
        curve: activeCurve,
        mode: applyMode,
        expression: buildExpressionSnippet(),
        inInfluence: Number(bz.x1.toFixed(3)),
        outInfluence: Number((1 - bz.x2).toFixed(3)),
        keys: baked.keys,
      },
      null,
      2
    );
    setExportedJson(json);
    void navigator.clipboard?.writeText?.(json).catch((): void => undefined);
    setBakeStatus(`Exported ${baked.keyCount} ${applyMode} keys to JSON (copied if permitted).`);
  };

  const handlePushFilmCraft = async () => {
    if (!activeTrack || !activeCurve) return;
    if (!filmcraftLive || !selectedClipId) {
      setBakeStatus("FilmCraft offline or no clip selected — use Export JSON or Bake locally.");
      handleExportCurveJson();
      return;
    }
    const fpsVal = doc.fps > 0 ? doc.fps : 30;
    const bz = kfs[0]?.bezier ?? DEFAULT_BEZIER;
    const baked = bakeCurve(
      activeCurve,
      undefined,
      {
        instanceId: selectedEffect.id,
        property: paramKey,
        durationFrames: Math.max(1, Math.round(doc.durationFrames)),
        fps: fpsVal,
        from: activeTrack.min,
        to: activeTrack.max,
      },
      shouldGuardOvershoot(paramKey, false)
    );
    const keysToPush = applyMode === "bake" ? baked.keys : [baked.keys[0], baked.keys[baked.keys.length - 1]].filter(Boolean);
    const interp = applyMode === "bake" ? "linear" : closestNativeEase(activeCurve).interp;
    let pushed = 0;
    for (const k of keysToPush) {
      const ok = await filmcraftSetKeyframe({
        clip: selectedClipId,
        effect: selectedEffect.effectId,
        param: paramKey,
        time: k.frame / fpsVal,
        value: k.value,
        interpolation: interp,
        inInfluence: Math.max(0, Math.min(1, bz.x1)),
        outInfluence: Math.max(0, Math.min(1, 1 - bz.x2)),
      });
      if (ok) pushed += 1;
    }
    if (pushed > 0) {
      const firstTimeSec = keysToPush[0] ? keysToPush[0].frame / fpsVal : 0;
      await filmcraftSetInterpolation(selectedClipId, selectedEffect.effectId, paramKey, interp, firstTimeSec);
      setBakeStatus(`Pushed ${pushed} keyframe(s) (${interp}, in=${bz.x1.toFixed(2)}, out=${(1 - bz.x2).toFixed(2)}) to FilmCraft clip #${selectedClipId}`);
      onStatus(`FilmCraft curve synced (${pushed} kf)`);
    } else {
      logEvent("warn", "filmcraft", `[ERROR] effects.setKeyframe failed for clip=${selectedClipId} effect=${selectedEffect.effectId} — check clip/effect selection`);
      setBakeStatus("FilmCraft rejected keyframe push (clip lacks keyframable param) — Export JSON ready.");
      handleExportCurveJson();
    }
  };

  const handleSaveGraph = () => {
    if (!activeCurve) return;
    const payload = JSON.stringify({ schema: 1, curve: activeCurve }, null, 2);
    void saveGraphPreset(activeCurve.id, payload, "mine").then((path) => {
      if (path) {
        setBakeStatus(`Saved ${activeCurve.id}.insanegraph`);
        void listGraphPresets().then(setSavedGraphs);
      } else {
        setBakeStatus("Preset save requires desktop build");
      }
    });
  };

  const handleLoadGraph = (entry: GraphPresetEntry) => {
    void loadGraphPreset(entry.path).then((raw) => {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as { curve?: { id?: string } };
        const id = parsed?.curve?.id;
        if (id && CURVE_BY_ID[id]) {
          setCurveId(id);
          setCurveFamily(CURVE_BY_ID[id].family);
          setCurveModel("all");
          setBakeStatus(`Loaded ${entry.name} (${entry.layer})`);
        }
      } catch {
        setBakeStatus("Invalid .insanegraph file");
      }
    });
  };

  const track = selectedEffect.params[paramKey] ?? selectedEffect.params[paramKeys[0]];
  const duration = Math.max(1, doc.durationFrames);

  const kfs = useMemo(() => (track ? sortedKeyframes(track) : []), [track]);

  const selectedKf: Keyframe | null = useMemo(() => {
    for (const full of selectedKfIds) {
      const parsed = parseKfFullId(full);
      if (!parsed || parsed.instanceId !== selectedEffect.id || parsed.paramKey !== paramKey) continue;
      const found = kfs.find((k) => k.id === parsed.keyframeId);
      if (found) return found;
    }
    return null;
  }, [selectedKfIds, selectedEffect.id, paramKey, kfs]);

  const handleKf = selectedKf ?? kfs[0] ?? null;

  // Segment containing the handle keyframe (as start ideally, else as end).
  const segment = useMemo(() => {
    if (!handleKf || kfs.length < 2) return null;
    for (let i = 0; i < kfs.length - 1; i++) {
      if (kfs[i].id === handleKf.id) return { a: kfs[i], b: kfs[i + 1], reversed: false };
    }
    for (let i = 1; i < kfs.length; i++) {
      if (kfs[i].id === handleKf.id) return { a: kfs[i - 1], b: kfs[i], reversed: true };
    }
    return null;
  }, [handleKf, kfs]);

  const min = track?.min ?? 0;
  const max = track?.max ?? 1;
  const span = max - min || 1;

  const x = (f: number) => PAD + (f / duration) * (W - PAD * 2);
  const y = (v: number) => H - PAD - ((v - min) / span) * (H - PAD * 2);

  const inverseX = (px: number) => ((px - PAD) / (W - PAD * 2)) * duration;
  const inverseY = (py: number) => min + ((H - PAD - py) / (H - PAD * 2)) * span;

  const bzOf = (kf: Keyframe): Bezier => (kf.bezier ? { ...kf.bezier } : { ...DEFAULT_BEZIER });

  const valueSegments = useMemo(() => {
    const out: Array<{ d: string; a: Keyframe; b: Keyframe }> = [];
    for (let i = 0; i < kfs.length - 1; i++) {
      const a = kfs[i];
      const b = kfs[i + 1];
      const bz = a.bezier ?? DEFAULT_BEZIER;
      const x1 = x(a.frame + (b.frame - a.frame) * bz.x1);
      const y1 = y(a.value + (b.value - a.value) * bz.y1);
      const x2 = x(a.frame + (b.frame - a.frame) * bz.x2);
      const y2 = y(a.value + (b.value - a.value) * bz.y2);
      out.push({ d: `M ${x(a.frame)} ${y(a.value)} C ${x1} ${y1} ${x2} ${y2} ${x(b.frame)} ${y(b.value)}`, a, b });
    }
    return out;
  }, [kfs, duration, span]);

  const speedPoints = useMemo(() => {
    if (!track) return "";
    const samples: string[] = [];
    let maxSpeed = 1;
    const values: Array<{ f: number; s: number }> = [];
    for (let f = 0; f <= duration; f += 2) {
      let s = 0;
      try {
        s = speedOf(track, f);
      } catch {
        s = 0;
      }
      values.push({ f, s });
      maxSpeed = Math.max(maxSpeed, Math.abs(s));
    }
    for (const { f, s } of values) {
      const px = x(f);
      const py = H - PAD - (s / maxSpeed) * (H - PAD * 2) * 0.5 - (H - PAD * 2) * 0.5;
      samples.push(`${px},${py}`);
    }
    return samples.join(" ");
  }, [track, duration, span]);

  const handlePoints = useMemo(() => {
    if (!segment) return null;
    const bz = draft ?? bzOf(segment.a);
    const { a, b } = segment;
    return {
      bz,
      c1: { x: x(a.frame + (b.frame - a.frame) * bz.x1), y: y(a.value + (b.value - a.value) * bz.y1) },
      c2: { x: x(a.frame + (b.frame - a.frame) * bz.x2), y: y(a.value + (b.value - a.value) * bz.y2) },
      ax: x(a.frame),
      ay: y(a.value),
      bx: x(b.frame),
      by: y(b.value),
    };
  }, [segment, draft, duration, span]);

  const dispatchBezier = (kfId: string, bz: Bezier, force: boolean) => {
    const now = performance.now();
    if (!force && now - lastDispatchRef.current < 80) return;
    lastDispatchRef.current = now;
    dispatchCommand({
      type: "set_keyframe_interp",
      effectInstanceId: selectedEffect.id,
      paramKey,
      keyframeId: kfId,
      interp: "bezier",
      bezier: bz,
    });
  };

  const onHandleMove = (e: React.PointerEvent<SVGCircleElement>) => {
    const drag = dragRef.current;
    if (!drag || !segment || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / Math.max(1, rect.width)) * W;
    const py = ((e.clientY - rect.top) / Math.max(1, rect.height)) * H;
    const fAt = inverseX(px);
    const vAt = inverseY(py);
    const { a, b } = segment;
    const df = b.frame - a.frame || 1;
    const dv = b.value - a.value || 1;
    const nx = Math.max(0, Math.min(1, (fAt - a.frame) / df));
    const ny = Math.max(0, Math.min(1, (vAt - a.value) / dv));
    const next: Bezier = drag.handle === 1 ? { ...(draft ?? bzOf(a)), x1: nx, y1: ny } : { ...(draft ?? bzOf(a)), x2: nx, y2: ny };
    setDraft(next);
    dispatchBezier(a.id, next, false);
  };

  const onHandleUp = () => {
    if (dragRef.current && draft && segment) dispatchBezier(segment.a.id, draft, true);
    dragRef.current = null;
    setDraft(null);
  };

  if (!track) {
    return (
      <div data-testid="graph-editor" style={{ padding: 22, textAlign: "center", color: palette.muted, fontSize: 12 }}>
        This effect has no animatable parameters.
      </div>
    );
  }

  return (
    <div data-testid="graph-editor" style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column", background: palette.panel }}>
      <div style={{ display: "flex", alignItems: "center", gap: 5, padding: "4px 8px", borderBottom: `1px solid ${palette.border}`, flexWrap: "wrap", flexShrink: 0 }}>
        <button
          type="button"
          data-testid="graph-mode"
          data-graph-mode={mode}
          style={mode === "value" ? pillActive : pillButton}
          onClick={() => setMode((m) => (m === "value" ? "speed" : "value"))}
          title="Toggle Value / Speed graph"
        >
          {mode === "value" ? "Value" : "Speed"}
        </button>
        <button
          type="button"
          data-testid="graph-apply-mode"
          style={applyMode === "bake" ? pillActive : pillButton}
          onClick={() => setApplyMode((m) => (m === "bake" ? "expression" : "bake"))}
          title="Toggle Bake keyframes vs Expression curve mode"
        >
          {applyMode === "bake" ? "Mode: Bake" : "Mode: Expression"}
        </button>
        <span style={{ ...sectionTitle, marginLeft: 4 }}>{selectedEffect.name}</span>
        <span style={{ flex: 1 }} />
        <span style={badgeStyle} data-graph-kf-count={kfs.length}>
          {kfs.length} kf
        </span>
      </div>

      <div style={{ display: "flex", gap: 4, padding: "3px 8px", flexWrap: "wrap", borderBottom: `1px solid ${palette.border}`, flexShrink: 0 }}>
        {paramKeys.map((key) => (
          <button
            key={key}
            type="button"
            data-param-pill={key}
            style={{
              ...(paramKey === key ? pillActive : pillButton),
              fontSize: 9,
              padding: "2px 7px",
              borderRadius: 4,
            }}
            onClick={() => {
              setParamKey(key);
              setDraft(null);
            }}
          >
            {selectedEffect.params[key]?.label ?? key}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        <button type="button" style={smallButton} onClick={() => onScrub(Math.round(frame))} title="Jump graph playhead">
          f{Math.round(frame)}
        </button>
      </div>

      {/* Curve library bar: 6 model tabs, family chips, preset select, bake/apply */}
      <div data-testid="curve-bar" style={{ display: "flex", alignItems: "center", gap: 4, padding: "3px 8px", flexWrap: "wrap", borderBottom: `1px solid ${palette.border}`, flexShrink: 0 }}>
        {(["all", "bezier", "spline", "elastic", "bounce", "wave", "steps"] as const).map((m) => (
          <button
            key={m}
            type="button"
            data-curve-model={m}
            style={{ ...(curveModel === m ? pillActive : pillButton), fontSize: 9, padding: "1px 6px", borderRadius: 4 }}
            onClick={() => setCurveModel(m)}
            title={`Filter curves: ${m}`}
          >
            {m === "all" ? "All" : m}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        {CURVE_FAMILIES.map((fam) => (
          <button
            key={fam}
            type="button"
            data-curve-family={fam}
            style={{ ...(curveFamily === fam ? pillActive : pillButton), fontSize: 9, padding: "1px 6px", borderRadius: 4 }}
            onClick={() => {
              setCurveFamily(fam);
              const first = curvesByFamily(fam)[0];
              if (first) setCurveId(first.id);
            }}
            title={`Curve family: ${fam.toUpperCase()}`}
          >
            {fam.toUpperCase()}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 4, padding: "3px 8px", flexWrap: "wrap", borderBottom: `1px solid ${palette.border}`, flexShrink: 0 }}>
        <select
          data-testid="curve-select"
          value={activeCurve?.id ?? ""}
          onChange={(e) => setCurveId(e.target.value)}
          style={{ flex: 1, minWidth: 110, height: 22, fontSize: 10, background: palette.canvas, color: palette.text, border: `1px solid ${palette.border}`, borderRadius: 4 }}
        >
          {visibleCurves.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <button type="button" data-testid="curve-bake" style={smallButton} onClick={() => handleBakeCurve(false)} title="Bake curve to adaptive keyframes (tag replace)">
          Bake
        </button>
        <button type="button" data-testid="curve-native" style={smallButton} onClick={() => handleBakeCurve(true)} title="Apply closest host-native easing (labelled closest)">
          Native
        </button>
        <button type="button" data-testid="curve-push-filmcraft" style={smallButton} onClick={() => void handlePushFilmCraft()} title="Push effects.setKeyframe + effects.setInterpolation to FilmCraft">
          Push FilmCraft
        </button>
        <button type="button" data-testid="curve-export-json" style={smallButton} onClick={handleExportCurveJson} title="Export keyframe / expression JSON">
          Export JSON
        </button>
        <button type="button" data-testid="curve-save" style={smallButton} onClick={handleSaveGraph} title="Save curve as .insanegraph (%LOCALAPPDATA%\INSANE-FX\curves)">
          Save
        </button>
        {savedGraphs.slice(0, 3).map((g) => (
          <button key={g.path} type="button" style={smallButton} onClick={() => handleLoadGraph(g)} title={`Load ${g.path}`}>
            {g.name}
          </button>
        ))}
        {applyMode === "expression" && (
          <code data-testid="curve-expression-box" style={{ width: "100%", fontSize: 9, color: "#93c5fd", background: palette.canvas, padding: "2px 6px", borderRadius: 4, border: `1px solid ${palette.border}` }}>
            {buildExpressionSnippet()}
          </code>
        )}
        {bakeStatus && (
          <span data-testid="curve-status" style={{ width: "100%", fontSize: 9, color: palette.muted }}>
            {bakeStatus}
          </span>
        )}
        {exportedJson && (
          <textarea
            readOnly
            rows={3}
            value={exportedJson}
            data-testid="curve-exported-json"
            style={{ width: "100%", fontSize: 9, fontFamily: "monospace", background: palette.canvas, color: palette.text, border: `1px solid ${palette.border}`, borderRadius: 4 }}
          />
        )}
      </div>

      <div style={{ flex: 1, minHeight: 0, padding: "2px 6px 6px" }}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          style={{ width: "100%", height: "100%", display: "block", background: palette.canvas, borderRadius: 6, border: `1px solid ${palette.border}`, touchAction: "none" }}
        >
          {/* value grid */}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <line
              key={t}
              x1={PAD}
              x2={W - PAD}
              y1={PAD + t * (H - PAD * 2)}
              y2={PAD + t * (H - PAD * 2)}
              stroke={palette.border}
              strokeWidth={1}
            />
          ))}

          {mode === "value" ? (
            <>
              {valueSegments.map((seg, i) => {
                const isActive = segment && seg.a.id === segment.a.id && seg.b.id === segment.b.id && draft;
                const d = isActive
                  ? `M ${x(seg.a.frame)} ${y(seg.a.value)} C ${x(seg.a.frame + (seg.b.frame - seg.a.frame) * draft!.x1)} ${y(seg.a.value + (seg.b.value - seg.a.value) * draft!.y1)} ${x(seg.a.frame + (seg.b.frame - seg.a.frame) * draft!.x2)} ${y(seg.a.value + (seg.b.value - seg.a.value) * draft!.y2)} ${x(seg.b.frame)} ${y(seg.b.value)}`
                  : seg.d;
                return (
                  <path
                    key={i}
                    d={d}
                    data-graph-segment={i}
                    stroke={seg.a.interp === "bezier" || draft ? palette.bezier : palette.param}
                    strokeWidth={2}
                    fill="none"
                  />
                );
              })}
              {kfs.map((kf) => {
                const full = kfFullId(selectedEffect.id, paramKey, kf.id);
                const isSelected = selectedKfIds.includes(full);
                return (
                  <circle
                    key={kf.id}
                    data-graph-kf={kf.id}
                    data-selected={isSelected ? "true" : undefined}
                    cx={x(kf.frame)}
                    cy={y(kf.value)}
                    r={isSelected ? 5 : 3.5}
                    fill={isSelected ? palette.param : palette.accent}
                    stroke="#0E1014"
                    strokeWidth={1}
                    style={{ cursor: "pointer" }}
                    onClick={(e) => onToggleKf(full, e.ctrlKey || e.metaKey)}
                  />
                );
              })}
              {handlePoints && (
                <>
                  <line x1={handlePoints.ax} y1={handlePoints.ay} x2={handlePoints.c1.x} y2={handlePoints.c1.y} stroke={palette.bezier} strokeDasharray="3 3" strokeWidth={1} />
                  <line x1={handlePoints.bx} y1={handlePoints.by} x2={handlePoints.c2.x} y2={handlePoints.c2.y} stroke={palette.bezier} strokeDasharray="3 3" strokeWidth={1} />
                  <circle
                    data-bezier-handle="1"
                    cx={handlePoints.c1.x}
                    cy={handlePoints.c1.y}
                    r={5}
                    fill={palette.bezier}
                    stroke="#0E1014"
                    strokeWidth={1}
                    style={{ cursor: "grab" }}
                    onPointerDown={(e) => {
                      dragRef.current = { handle: 1, kfId: segment?.a.id ?? "" };
                      try {
                        (e.currentTarget as SVGCircleElement).setPointerCapture(e.pointerId);
                      } catch {
                        /* pointer capture unsupported */
                      }
                    }}
                    onPointerMove={onHandleMove}
                    onPointerUp={onHandleUp}
                    onPointerCancel={onHandleUp}
                  />
                  <circle
                    data-bezier-handle="2"
                    cx={handlePoints.c2.x}
                    cy={handlePoints.c2.y}
                    r={5}
                    fill={palette.bezier}
                    stroke="#0E1014"
                    strokeWidth={1}
                    style={{ cursor: "grab" }}
                    onPointerDown={(e) => {
                      dragRef.current = { handle: 2, kfId: segment?.a.id ?? "" };
                      try {
                        (e.currentTarget as SVGCircleElement).setPointerCapture(e.pointerId);
                      } catch {
                        /* pointer capture unsupported */
                      }
                    }}
                    onPointerMove={onHandleMove}
                    onPointerUp={onHandleUp}
                    onPointerCancel={onHandleUp}
                  />
                </>
              )}
            </>
          ) : (
            <polyline points={speedPoints} data-graph-speed="true" stroke={palette.warn} strokeWidth={2} fill="none" />
          )}

          {/* playhead */}
          <line x1={x(frame)} x2={x(frame)} y1={0} y2={H} stroke={palette.playhead} strokeWidth={1.5} strokeDasharray="4 3" />
        </svg>
      </div>
    </div>
  );
};

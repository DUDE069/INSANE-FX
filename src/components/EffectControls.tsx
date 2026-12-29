import React, { useEffect, useState } from "react";
import type { DocumentState, EffectInstance, Layer, LayerTransform, ParamTrack } from "../store/types";
import {
  badgeStyle,
  emptyStateStyle,
  iconButton,
  numberInputStyle,
  palette,
  sectionTitle,
  selectStyle,
  smallButton,
} from "../styles/theme";
import {
  dispatchCommand,
  formatNumber,
  prettyName,
  sortedKeyframes,
  valueAt,
} from "./studioUtils";

const rowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  marginTop: 4,
};

const fieldLabelStyle: React.CSSProperties = {
  fontSize: 10,
  color: palette.muted,
  width: 58,
  flexShrink: 0,
};

const Section: React.FC<{ title: string; right?: React.ReactNode; children: React.ReactNode }> = ({
  title,
  right,
  children,
}) => (
  <section style={{ borderBottom: `1px solid ${palette.border}`, padding: "8px 10px" }}>
    <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
      <span style={sectionTitle}>{title}</span>
      <span style={{ flex: 1 }} />
      {right}
    </div>
    {children}
  </section>
);

const NumberField: React.FC<{
  label: string;
  value: number;
  step?: number;
  testId?: string;
  onChange: (v: number) => void;
}> = ({ label, value, step = 1, testId, onChange }) => (
  <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10, color: palette.muted }}>
    <span style={{ width: 30 }}>{label}</span>
    <input
      type="number"
      data-transform-field={testId}
      style={numberInputStyle}
      value={Number.isFinite(value) ? Number(value.toFixed(3)) : 0}
      step={step}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  </label>
);

export interface EffectControlsProps {
  layer: Layer | null;
  doc: DocumentState;
  frame: number;
  beforeAfter: boolean;
  onToggleBeforeAfter: () => void;
  selectedEffectId: string | null;
  onSelectEffect: (id: string) => void;
  onScrub: (frame: number) => void;
  onStatus: (message: string) => void;
}

/**
 * Effect Controls (R4): Transform + the non-destructive effect stack with the
 * full 10-action suite (+ keyframe navigator) and per-param sliders.
 *
 * #310 safety: the outer wrapper guards on a null layer without hooks; the
 * content component is keyed by layer id so every hook inside is unconditional.
 */
export const EffectControls: React.FC<EffectControlsProps> = (props) => {
  if (!props.layer) {
    return (
      <div data-panel="effect-controls" style={emptyStateStyle} data-empty="effect-controls">
        No layer selected. Import a clip or add a text layer in the Preview Monitor.
      </div>
    );
  }
  return <EffectControlsContent key={props.layer.id} {...props} layer={props.layer} />;
};

type EffectControlsContentProps = Omit<EffectControlsProps, "layer"> & { layer: Layer };

const EffectControlsContent: React.FC<EffectControlsContentProps> = ({
  layer,
  doc,
  frame,
  beforeAfter,
  onToggleBeforeAfter,
  selectedEffectId,
  onSelectEffect,
  onScrub,
  onStatus,
}) => {
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(layer.effects[0] ? [layer.effects[0].id] : [])
  );
  const [autoKey, setAutoKey] = useState<Record<string, boolean>>({});
  const [presetFor, setPresetFor] = useState<string | null>(null);
  const [presetName, setPresetName] = useState("");

  // Keep the selected effect expanded so its params (and the Timeline lanes)
  // are always in sync with the stack selection.
  useEffect(() => {
    if (!selectedEffectId) return;
    setExpanded((prev) => {
      if (prev.has(selectedEffectId)) return prev;
      const next = new Set(prev);
      next.add(selectedEffectId);
      return next;
    });
  }, [selectedEffectId]);

  const act = (cmd: unknown) => {
    const res = dispatchCommand(cmd);
    if (!res.ok && res.error) onStatus(`Command failed: ${res.error}`);
    return res;
  };

  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };

  const toggleExpand = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const trackValue = (track: ParamTrack) => valueAt(track, frame);

  const toggleKeyframe = (fx: EffectInstance, key: string, track: ParamTrack) => {
    const autoId = `${fx.id}|${key}`;
    if (!track.keyframes?.length) {
      act({
        type: "add_keyframe",
        effectInstanceId: fx.id,
        paramKey: key,
        frame: Math.round(frame),
        value: trackValue(track),
      });
      setAutoKey((prev) => ({ ...prev, [autoId]: true }));
    } else {
      setAutoKey((prev) => ({ ...prev, [autoId]: !prev[autoId] }));
    }
  };

  const jumpKeyframe = (track: ParamTrack, dir: -1 | 1) => {
    const kfs = sortedKeyframes(track);
    const current = Math.round(frame);
    const target =
      dir < 0
        ? [...kfs].reverse().find((k) => k.frame < current)
        : kfs.find((k) => k.frame > current);
    if (target) onScrub(target.frame);
  };

  const t = layer.transform;

  const setNum = (field: keyof LayerTransform, value: number) =>
    act({ type: "set_transform", field, value });

  const setPair = (field: "position" | "anchor", axis: "x" | "y", value: number) => {
    const current = t[field] ?? { x: 0, y: 0 };
    act({ type: "set_transform", field, value: { ...current, [axis]: value } });
  };

  const savePreset = (fx: EffectInstance) => {
    const name = presetName.trim() || `${fx.name} preset`;
    const res = act({ type: "save_preset", name });
    if (res.ok) {
      onStatus(`Saved preset: ${name}`);
      setPresetFor(null);
      setPresetName("");
    }
  };

  return (
    <div data-panel="effect-controls" style={{ minHeight: 0 }}>
      <div
        style={{
          padding: "8px 10px",
          borderBottom: `1px solid ${palette.border}`,
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={sectionTitle}>Selected Clip / Layer</div>
          <div
            data-selected-layer={layer.id}
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: palette.text,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {layer.name}
          </div>
          <div style={{ fontSize: 10, color: palette.muted }}>
            {layer.kind}
            {layer.text ? ` · “${layer.text}”` : ""}
            {layer.srcPath ? ` · ${layer.srcPath}` : ""}
          </div>
        </div>
        <select
          aria-label="Selected layer"
          data-layer-select="true"
          style={{ ...selectStyle, width: 92 }}
          value={doc.selectedLayerId ?? layer.id}
          onChange={(e) => act({ type: "select_layer", layerId: e.target.value })}
        >
          {(doc.layers ?? []).map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-testid="controls-before-after"
          data-active={beforeAfter ? "true" : "false"}
          style={{
            ...smallButton,
            borderColor: beforeAfter ? palette.param : palette.border,
            color: beforeAfter ? palette.param : palette.text,
          }}
          onClick={onToggleBeforeAfter}
          title="Toggle before / after"
        >
          {beforeAfter ? "Before" : "After"}
        </button>
      </div>

      <Section title="Transform" right={<span style={badgeStyle}>2D</span>}>
        <div style={rowStyle}>
          <span style={fieldLabelStyle}>Position</span>
          <NumberField label="X" value={t.position?.x ?? 0} testId="position-x" onChange={(v) => setPair("position", "x", v)} />
          <NumberField label="Y" value={t.position?.y ?? 0} testId="position-y" onChange={(v) => setPair("position", "y", v)} />
        </div>
        <div style={rowStyle}>
          <span style={fieldLabelStyle}>Anchor</span>
          <NumberField label="X" value={t.anchor?.x ?? 0} testId="anchor-x" onChange={(v) => setPair("anchor", "x", v)} />
          <NumberField label="Y" value={t.anchor?.y ?? 0} testId="anchor-y" onChange={(v) => setPair("anchor", "y", v)} />
        </div>
        <div style={rowStyle}>
          <span style={fieldLabelStyle}>Scale</span>
          <input
            data-transform-field="scale"
            type="range"
            min={0.05}
            max={4}
            step={0.01}
            value={t.scale}
            onChange={(e) => setNum("scale", Number(e.target.value))}
            style={{ flex: 1, accentColor: palette.param }}
          />
          <span style={{ fontSize: 10, color: palette.param, width: 34, textAlign: "right" }}>
            {formatNumber(t.scale)}
          </span>
        </div>
        <div style={rowStyle}>
          <span style={fieldLabelStyle}>Rotation</span>
          <input
            data-transform-field="rotation"
            type="range"
            min={-180}
            max={180}
            step={1}
            value={t.rotation}
            onChange={(e) => setNum("rotation", Number(e.target.value))}
            style={{ flex: 1, accentColor: palette.param }}
          />
          <span style={{ fontSize: 10, color: palette.param, width: 34, textAlign: "right" }}>
            {formatNumber(t.rotation, 0)}°
          </span>
        </div>
        <div style={rowStyle}>
          <span style={fieldLabelStyle}>Opacity</span>
          <input
            data-transform-field="opacity"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={t.opacity}
            onChange={(e) => setNum("opacity", Number(e.target.value))}
            style={{ flex: 1, accentColor: palette.param }}
          />
          <span style={{ fontSize: 10, color: palette.param, width: 34, textAlign: "right" }}>
            {Math.round(t.opacity * 100)}%
          </span>
        </div>
      </Section>

      <Section
        title="Effect Stack"
        right={<span style={badgeStyle}>{layer.effects.length} FX</span>}
      >
        <div data-testid="effect-stack">
          {layer.effects.length === 0 && (
            <div style={{ ...emptyStateStyle, padding: "12px 4px" }}>
              No effects on this layer. Apply one from the Effects panel.
            </div>
          )}
          {layer.effects.map((fx, index) => {
            const selected = selectedEffectId === fx.id;
            const isOpen = expanded.has(fx.id);
            return (
              <div
                key={fx.id}
                data-effect-instance={fx.id}
                data-selected={selected ? "true" : undefined}
                style={{
                  border: `1px solid ${selected ? palette.accent : palette.border}`,
                  borderRadius: 8,
                  marginTop: 6,
                  background: palette.raised,
                  overflow: "hidden",
                }}
                onClick={() => onSelectEffect(fx.id)}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "4px 6px",
                    background: selected ? palette.hover : palette.panel,
                  }}
                >
                  <button
                    type="button"
                    data-action="toggle"
                    title={fx.enabled ? "Disable effect" : "Enable effect"}
                    style={{ ...iconButton, color: fx.enabled ? palette.ok : palette.muted }}
                    onClick={stop(() => act({ type: "toggle_effect", effectInstanceId: fx.id }))}
                  >
                    {fx.enabled ? "◉" : "○"}
                  </button>
                  <span
                    style={{
                      flex: 1,
                      fontSize: 11,
                      fontWeight: 600,
                      color: fx.enabled ? palette.text : palette.muted,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {fx.name}
                  </span>
                  <button
                    type="button"
                    data-action="expand"
                    style={iconButton}
                    onClick={stop(() => toggleExpand(fx.id))}
                    title={isOpen ? "Collapse" : "Expand"}
                  >
                    {isOpen ? "▾" : "▸"}
                  </button>
                </div>

                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 3,
                    padding: "4px 6px",
                    borderTop: `1px solid ${palette.border}`,
                  }}
                >
                  <button type="button" data-action="up" style={smallButton} disabled={index === 0} onClick={stop(() => act({ type: "reorder_effect", effectInstanceId: fx.id, delta: -1 }))}>
                    ↑
                  </button>
                  <button type="button" data-action="down" style={smallButton} disabled={index === layer.effects.length - 1} onClick={stop(() => act({ type: "reorder_effect", effectInstanceId: fx.id, delta: 1 }))}>
                    ↓
                  </button>
                  <button type="button" data-action="reset" style={smallButton} onClick={stop(() => act({ type: "reset_effect", effectInstanceId: fx.id }))}>
                    Reset
                  </button>
                  <button type="button" data-action="duplicate" style={smallButton} onClick={stop(() => act({ type: "duplicate_effect", effectInstanceId: fx.id }))}>
                    Dup
                  </button>
                  <button type="button" data-action="delete" style={{ ...smallButton, color: palette.danger }} onClick={stop(() => act({ type: "delete_effect", effectInstanceId: fx.id }))}>
                    Del
                  </button>
                  <button type="button" data-action="copy" style={smallButton} onClick={stop(() => act({ type: "copy_settings", effectInstanceId: fx.id }))}>
                    Copy
                  </button>
                  <button type="button" data-action="paste" style={smallButton} onClick={stop(() => act({ type: "paste_settings", effectInstanceId: fx.id }))}>
                    Paste
                  </button>
                  <button
                    type="button"
                    data-action="save-preset"
                    style={smallButton}
                    onClick={stop(() => {
                      setPresetFor(presetFor === fx.id ? null : fx.id);
                      setPresetName("");
                    })}
                  >
                    Save Preset
                  </button>
                </div>

                {presetFor === fx.id && (
                  <div style={{ display: "flex", gap: 4, padding: "0 6px 6px" }}>
                    <input
                      data-preset-name="true"
                      type="text"
                      placeholder="Preset name…"
                      value={presetName}
                      onChange={(e) => setPresetName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") savePreset(fx);
                      }}
                      style={{ flex: 1, padding: "3px 6px", fontSize: 10, background: palette.canvas, color: palette.text, border: `1px solid ${palette.border}`, borderRadius: 4 }}
                    />
                    <button type="button" style={smallButton} onClick={() => savePreset(fx)}>
                      ✓
                    </button>
                  </div>
                )}

                {isOpen && (
                  <div style={{ padding: "0 6px 8px" }}>
                    {Object.entries(fx.params ?? {}).map(([key, track]) => {
                      const value = trackValue(track);
                      const autoId = `${fx.id}|${key}`;
                      const keyed = (track.keyframes?.length ?? 0) > 0;
                      const auto = !!autoKey[autoId];
                      return (
                        <div
                          key={key}
                          data-param-row={key}
                          style={{ marginTop: 6 }}
                          onPointerDown={() => onSelectEffect(fx.id)}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
                            <span
                              style={{
                                fontSize: 10,
                                color: palette.muted,
                                flex: 1,
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                              title={track.label || prettyName(key)}
                            >
                              {track.label || prettyName(key)}
                            </span>
                            <button
                              type="button"
                              data-action="keyframe-toggle"
                              title="Toggle keyframing"
                              style={{
                                ...iconButton,
                                color: keyed || auto ? palette.param : palette.muted,
                                borderColor: keyed || auto ? palette.param : palette.border,
                              }}
                              onClick={stop(() => toggleKeyframe(fx, key, track))}
                            >
                              ⏱
                            </button>
                            <button type="button" data-action="prev-kf" style={iconButton} onClick={stop(() => jumpKeyframe(track, -1))}>
                              ◀
                            </button>
                            <button
                              type="button"
                              data-action="add-kf"
                              style={iconButton}
                              onClick={stop(() =>
                                act({
                                  type: "add_keyframe",
                                  effectInstanceId: fx.id,
                                  paramKey: key,
                                  frame: Math.round(frame),
                                  value,
                                })
                              )}
                            >
                              ◆
                            </button>
                            <button type="button" data-action="next-kf" style={iconButton} onClick={stop(() => jumpKeyframe(track, 1))}>
                              ▶
                            </button>
                            <span
                              style={{
                                fontSize: 10,
                                fontFamily: "'Cascadia Code', Consolas, monospace",
                                color: palette.param,
                                width: 42,
                                textAlign: "right",
                              }}
                            >
                              {formatNumber(value)}
                            </span>
                          </div>
                          <input
                            data-param={key}
                            type="range"
                            min={track.min}
                            max={track.max}
                            step={track.step || 0.01}
                            value={value}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              // Keyed tracks ignore set_param (the evaluated keyframes win),
                              // so a slider edit becomes an upsert keyframe at the playhead.
                              if (keyed || autoKey[autoId]) {
                                act({
                                  type: "add_keyframe",
                                  effectInstanceId: fx.id,
                                  paramKey: key,
                                  frame: Math.round(frame),
                                  value: v,
                                });
                              } else {
                                act({ type: "set_param", effectInstanceId: fx.id, paramKey: key, value: v });
                              }
                            }}
                            style={{ width: "100%", accentColor: palette.param, height: 14 }}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Section>
    </div>
  );
};

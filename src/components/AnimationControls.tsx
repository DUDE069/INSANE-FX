import React, { useEffect, useMemo, useState } from "react";
import type { DocumentState, Layer } from "../store/types";
import {
  badgeStyle,
  emptyStateStyle,
  palette,
  primaryButton,
  secondaryButton,
  sectionTitle,
  selectStyle,
} from "../styles/theme";
import {
  AnimationControlFields,
  animationParams,
  defaultAnimationForm,
  type AnimationFormValues,
} from "./AnimationControlFields";
import { dispatchCommand, studioAnimations } from "./studioUtils";

export interface AnimationControlsProps {
  layer: Layer | null;
  doc: DocumentState;
  frame: number;
  onStatus: (message: string) => void;
}

/**
 * Per-layer Animation Controls (R5/R7): shows the applied animation and
 * mirrors the Animations panel controls with Apply / Remove.
 *
 * #310 safety: null guard in the outer wrapper (no hooks); the keyed content
 * component holds every hook unconditionally.
 */
export const AnimationControls: React.FC<AnimationControlsProps> = (props) => {
  if (!props.layer) {
    return (
      <div data-panel="animation-controls" style={emptyStateStyle} data-empty="animation-controls">
        No layer selected.
      </div>
    );
  }
  return <AnimationControlsContent key={props.layer.id} {...props} layer={props.layer} />;
};

type AnimationControlsContentProps = Omit<AnimationControlsProps, "layer"> & { layer: Layer };

const AnimationControlsContent: React.FC<AnimationControlsContentProps> = ({
  layer,
  onStatus,
}) => {
  const animations = useMemo(() => studioAnimations(), []);
  const applied = animations.find((a) => a.id === layer.animationId) ?? null;
  const [selectedId, setSelectedId] = useState(layer.animationId ?? animations[0]?.id ?? "");
  const [values, setValues] = useState<AnimationFormValues>(defaultAnimationForm);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    if (layer.animationId) setSelectedId(layer.animationId);
  }, [layer.animationId]);

  const selected = animations.find((a) => a.id === selectedId) ?? null;

  const apply = () => {
    if (!selected) {
      onStatus("Pick an animation first.");
      return;
    }
    const res = dispatchCommand({
      type: "apply_animation",
      animationId: selected.id,
      params: animationParams(values),
    });
    onStatus(res.ok ? `Applied animation: ${selected.name}` : `Apply animation failed: ${res.error}`);
  };

  const remove = () => {
    // The frozen Command union has no remove_animation: clear by applying an
    // empty id (S1 treats it as a removal) - reported as a contract gap.
    const res = dispatchCommand({ type: "apply_animation", animationId: "", params: {} });
    onStatus(res.ok ? "Animation cleared." : `Remove animation failed: ${res.error}`);
  };

  return (
    <div data-panel="animation-controls" style={{ minHeight: 0 }}>
      <div style={{ padding: "8px 10px", borderBottom: `1px solid ${palette.border}` }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={sectionTitle}>Animation</span>
          <span style={{ flex: 1 }} />
          {applied ? (
            <span style={{ ...badgeStyle, color: palette.param, borderColor: "rgba(6,182,212,0.45)" }} data-applied-animation={applied.id}>
              {applied.name}
            </span>
          ) : (
            <span style={badgeStyle}>none</span>
          )}
        </div>
        <select
          aria-label="Animation preset"
          data-animation-select="true"
          style={{ ...selectStyle, marginTop: 6 }}
          value={selectedId}
          onChange={(e) => setSelectedId(e.target.value)}
        >
          {animations.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.group})
            </option>
          ))}
        </select>
        <AnimationControlFields
          values={values}
          onChange={(patch) => setValues((prev) => ({ ...prev, ...patch }))}
          animationId={selectedId}
          advancedOpen={advancedOpen}
          onToggleAdvanced={() => setAdvancedOpen((v) => !v)}
        />
        <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
          <button type="button" data-action="apply-animation" style={{ ...primaryButton, flex: 1 }} onClick={apply}>
            Apply
          </button>
          <button type="button" data-action="remove-animation" style={{ ...secondaryButton, flex: 1 }} onClick={remove}>
            Remove
          </button>
        </div>
      </div>
    </div>
  );
};

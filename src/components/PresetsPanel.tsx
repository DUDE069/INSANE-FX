import React, { useCallback, useMemo } from "react";
import { ALL_EFFECTS } from "../catalog/index";
import { badgeStyle, cardSurface, emptyStateStyle, palette, sectionTitle, smallButton } from "../styles/theme";
import { dispatchCommand, paramTracksForEffect } from "./studioUtils";
import { VirtualWindow, type VirtualRow } from "./VirtualWindow";

interface StarterPreset {
  name: string;
  tag: string;
  blurb: string;
  effectIds: string[];
}

/** Curated multi-effect starter presets (ids resolved against the catalogue). */
const STARTER_PRESETS: StarterPreset[] = [
  { name: "Cinematic Glow", tag: "Light", blurb: "Soft bloom over a punchier grade.", effectIds: ["glow_standard", "color_contrast"] },
  { name: "RGB Split Pop", tag: "Glitch", blurb: "Chromatic punch for transitions.", effectIds: ["glitch_rgb"] },
  { name: "Dream Portrait", tag: "Blur", blurb: "Gentle diffusion with warm skin tones.", effectIds: ["blur_gaussian", "color_warmth"] },
  { name: "Neon Night", tag: "Light", blurb: "Electric rim glow and saturated colour.", effectIds: ["glow_neon", "color_saturation"] },
  { name: "VHS Retro", tag: "Glitch", blurb: "Tape wobble plus film grain.", effectIds: ["glitch_vhs", "noise_film_grain"] },
  { name: "Clean Studio", tag: "Color", blurb: "Neutral contrast and saturation.", effectIds: ["color_contrast", "color_saturation"] },
];

const PRESET_ROW_HEIGHT = 164;
const PRESET_GAP = 8;

export interface PresetsPanelProps {
  onStatus: (message: string) => void;
}

/**
 * Presets tab of the left rail: one-click multi-effect starter stacks,
 * virtualized like the Effects / Animations grids (only visible cards mount).
 * Custom presets saved from Effect Controls go through S1's save_preset
 * command and are surfaced by the desktop app's preset folder.
 */
export const PresetsPanel: React.FC<PresetsPanelProps> = ({ onStatus }) => {
  const apply = useCallback(
    (preset: StarterPreset) => {
      const ids = preset.effectIds.filter((id) => ALL_EFFECTS[id]);
      if (!ids.length) {
        onStatus(`Preset "${preset.name}" has no effects available in this catalogue.`);
        return;
      }
      let applied = 0;
      for (const id of ids) {
        const effect = ALL_EFFECTS[id];
        const res = dispatchCommand({
          type: "apply_effect",
          effectId: effect.id,
          name: effect.name,
          params: paramTracksForEffect(effect),
        });
        if (res.ok) applied++;
      }
      onStatus(`Applied preset "${preset.name}" (${applied} effect${applied === 1 ? "" : "s"}).`);
    },
    [onStatus]
  );

  const renderRows = useCallback(
    (width: number): VirtualRow[] => {
      const cols = Math.max(1, Math.floor((width + PRESET_GAP) / (250 + PRESET_GAP)));
      const colW = (width - PRESET_GAP * (cols - 1)) / cols;
      const rowH = Math.ceil(PRESET_ROW_HEIGHT + (colW < 230 ? 24 : 0));
      const rows: VirtualRow[] = [];
      for (let i = 0; i < STARTER_PRESETS.length; i += cols) {
        const chunk = STARTER_PRESETS.slice(i, i + cols);
        rows.push({
          key: `preset:${i}`,
          height: rowH + PRESET_GAP,
          node: (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                gap: PRESET_GAP,
                alignItems: "start",
              }}
            >
              {chunk.map((preset) => {
                const effects = preset.effectIds.map((id) => ALL_EFFECTS[id]).filter(Boolean);
                return (
                  <div key={preset.name} data-preset={preset.name} style={{ ...cardSurface, padding: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: palette.text, flex: 1 }}>{preset.name}</span>
                      <span style={badgeStyle}>{preset.tag}</span>
                    </div>
                    <div style={{ fontSize: 10, color: palette.muted, marginTop: 2 }}>{preset.blurb}</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginTop: 6 }}>
                      {effects.map((e) => (
                        <span key={e.id} style={{ ...badgeStyle, color: palette.param, borderColor: "rgba(6,182,212,0.35)" }}>
                          {e.name}
                        </span>
                      ))}
                      {effects.length === 0 && (
                        <span style={{ ...badgeStyle, color: palette.danger }}>no catalogue match</span>
                      )}
                    </div>
                    <button
                      type="button"
                      data-action="apply-preset"
                      style={{ ...smallButton, marginTop: 8, width: "100%", borderColor: palette.accent, color: "#bfdbfe" }}
                      onClick={() => apply(preset)}
                    >
                      Apply preset
                    </button>
                  </div>
                );
              })}
            </div>
          ),
        });
      }
      return rows;
    },
    [apply]
  );

  const footer = useMemo(
    () => (
      <div style={{ ...emptyStateStyle, marginTop: 10, borderTop: `1px solid ${palette.border}`, paddingTop: 10 }}>
        Custom presets saved from Effect Controls (Save Preset) are written through the store's save_preset
        command and kept by the desktop app.
      </div>
    ),
    []
  );

  return (
    <div
      data-panel="presets"
      style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column", padding: "10px" }}
    >
      <div style={{ ...sectionTitle, flexShrink: 0 }}>Starter presets</div>
      <div style={{ flex: 1, minHeight: 0, marginTop: 8, display: "flex" }}>
        <VirtualWindow
          renderRows={renderRows}
          style={{ flex: 1, minHeight: 0, width: "100%" }}
        />
      </div>
      <div style={{ flexShrink: 0 }}>{footer}</div>
    </div>
  );
};

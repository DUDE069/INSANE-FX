/** Looks tab: saved animated presets (stack + keyframe document). */
import React, { useCallback, useEffect, useState } from "react";
import { listLooks, saveLook, type SavedLook } from "../engine/tauriBridge";
import type { DocumentState } from "../store/types";
import { Icon } from "./Icons";
import { studio, timecodeStyle } from "../styles/studioTheme";

export interface LooksPanelProps {
  doc: DocumentState;
  onApply: (doc: DocumentState) => void;
}

export const LooksPanel: React.FC<LooksPanelProps> = ({ doc, onApply }) => {
  const [looks, setLooks] = useState<SavedLook[]>([]);
  const [name, setName] = useState("My animated look");

  const refresh = useCallback(() => {
    void listLooks()
      .then(setLooks)
      .catch(() => setLooks([]));
  }, []);
  useEffect(refresh, [refresh]);

  return (
    <div data-panel="looks" style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0, padding: 10 }}>
      <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
        <input
          data-look-name
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={{ flex: 1, minWidth: 0, height: 28, borderRadius: 5, border: `1px solid ${studio.border}`, background: studio.surface2, color: studio.text, fontSize: 11, padding: "0 7px" }}
        />
        <button
          type="button"
          data-action="save-look"
          onClick={() => {
            void saveLook(name || "Look", doc).then(() => refresh());
          }}
          style={{ height: 28, padding: "0 9px", borderRadius: 5, border: "none", background: studio.accent, color: "#fff", fontSize: 10, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}
        >
          <Icon name="add" size={12} /> Save
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
        {looks.length === 0 && <div style={{ fontSize: 11, color: studio.muted }}>No saved looks yet. Save the current stack + keyframes above.</div>}
        {looks.map((look) => (
          <div key={look.name} data-look={look.name} style={{ padding: 8, borderRadius: 6, border: `1px solid ${studio.border}`, background: studio.surface2 }}>
            <div style={{ fontSize: 11, color: studio.text, fontWeight: 600 }}>{look.name}</div>
            <div style={{ ...timecodeStyle, fontSize: 9, color: studio.muted, marginTop: 2 }}>{new Date(look.savedAt).toLocaleString()}</div>
            <button type="button" data-action="apply-look" onClick={() => onApply(look.doc as DocumentState)} style={{ marginTop: 7, width: "100%", height: 24, borderRadius: 4, border: `1px solid ${studio.accent}`, background: "transparent", color: studio.accent, fontSize: 10, cursor: "pointer" }}>
              Apply look
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

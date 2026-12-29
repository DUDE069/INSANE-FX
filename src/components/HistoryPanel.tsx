/** History tab: version snapshots with rollback. */
import React, { useCallback, useEffect, useState } from "react";
import { listHistory, saveHistory, type HistorySnapshot } from "../engine/tauriBridge";
import type { DocumentState } from "../store/types";
import { Icon } from "./Icons";
import { studio, timecodeStyle } from "../styles/studioTheme";

export interface HistoryPanelProps {
  doc: DocumentState;
  onApply: (doc: DocumentState) => void;
}

export const HistoryPanel: React.FC<HistoryPanelProps> = ({ doc, onApply }) => {
  const [items, setItems] = useState<HistorySnapshot[]>([]);
  const refresh = useCallback(() => {
    void listHistory()
      .then(setItems)
      .catch(() => setItems([]));
  }, []);
  useEffect(refresh, [refresh]);

  return (
    <div data-panel="history" style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0, padding: 10 }}>
      <button
        type="button"
        data-action="snapshot"
        onClick={() => {
          void saveHistory("Manual snapshot", doc).then(() => refresh());
        }}
        style={{ height: 28, borderRadius: 5, border: `1px solid ${studio.border}`, background: studio.surface2, color: studio.text, fontSize: 10, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 5, flexShrink: 0 }}
      >
        <Icon name="history" size={12} /> Create snapshot
      </button>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
        {items.length === 0 && <div style={{ fontSize: 11, color: studio.muted }}>No snapshots yet.</div>}
        {items.map((item, i) => (
          <div key={`${item.savedAt}-${i}`} data-history-item style={{ display: "flex", alignItems: "center", gap: 6, padding: 7, borderRadius: 5, border: `1px solid ${studio.border}`, background: studio.surface2 }}>
            <Icon name="history" size={12} style={{ color: studio.muted }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11, color: studio.text }}>{item.label}</div>
              <div style={{ ...timecodeStyle, fontSize: 9, color: studio.muted }}>{new Date(item.savedAt).toLocaleTimeString()}</div>
            </div>
            <button type="button" data-action="rollback" onClick={() => onApply(item.doc as DocumentState)} style={{ height: 22, padding: "0 7px", borderRadius: 4, border: `1px solid ${studio.accent}`, background: "transparent", color: studio.accent, fontSize: 9, cursor: "pointer" }}>
              Rollback
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

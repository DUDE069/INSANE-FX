/** Templates tab: MOGRT-style frozen recipes with 3-5 essential fields. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TEMPLATES, type FxTemplate, renderTemplateThumbnail, templateValues } from "../engine/templates";
import { VirtualWindow, type VirtualRow } from "./VirtualWindow";
import { Icon } from "./Icons";
import { studio } from "../styles/studioTheme";

const CARD_H = 186;
const GAP = 10;
const MIN_CARD = 240;

export interface TemplatesPanelProps {
  onApply: (template: FxTemplate, values: Record<string, string | number>) => void;
}

export const TemplatesPanel: React.FC<TemplatesPanelProps> = ({ onApply }) => {
  const [selected, setSelected] = useState<string>(TEMPLATES[0].id);
  const [values, setValues] = useState<Record<string, string | number>>(() => templateValues(TEMPLATES[0]));
  const thumbs = useRef(new Map<string, HTMLCanvasElement>());
  const [, force] = useState(0);

  useEffect(() => {
    let alive = true;
    for (const t of TEMPLATES) {
      if (thumbs.current.has(t.id)) continue;
      void renderTemplateThumbnail(t).then((c) => {
        if (!c || !alive) return;
        thumbs.current.set(t.id, c);
        force((v) => v + 1);
      });
    }
    return () => {
      alive = false;
    };
  }, []);

  const pick = useCallback((t: FxTemplate) => {
    setSelected(t.id);
    setValues(templateValues(t));
  }, []);

  const renderRows = useCallback(
    (width: number): VirtualRow[] => {
      const cols = Math.max(1, Math.floor((width + GAP) / (MIN_CARD + GAP)));
      const rows: VirtualRow[] = [];
      for (let i = 0; i < TEMPLATES.length; i += cols) {
        const chunk = TEMPLATES.slice(i, i + cols);
        rows.push({
          key: `tpl:${i}`,
          height: CARD_H + GAP,
          node: (
            <div style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, gap: GAP }}>
              {chunk.map((t) => (
                <div
                  key={t.id}
                  data-template-card={t.id}
                  data-selected={selected === t.id ? "true" : undefined}
                  onClick={() => pick(t)}
                  style={{ padding: 6, borderRadius: 7, border: `1px solid ${selected === t.id ? studio.accent : studio.border}`, background: selected === t.id ? studio.surface3 : studio.surface2, cursor: "pointer", overflow: "hidden" }}
                >
                  <ThumbCanvas id={t.id} canvas={thumbs.current.get(t.id)} />
                  <div style={{ fontSize: 11, fontWeight: 600, color: studio.text, marginTop: 6, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.name}</div>
                  <div style={{ fontSize: 9, color: studio.muted, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.blurb}</div>
                  {selected === t.id && (
                    <div data-template-fields="true" style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 7 }}>
                      {t.fields.map((f) => (
                        <label key={f.key} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 9, color: studio.muted }}>
                          <span style={{ width: 48 }}>{f.label}</span>
                          {f.kind === "color" ? (
                            <input type="color" value={String(values[f.key] ?? f.default)} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} style={{ width: 34, height: 20, border: "none", background: "transparent" }} />
                          ) : f.kind === "number" ? (
                            <input type="range" min={f.min ?? 0} max={f.max ?? 1} step={0.01} value={Number(values[f.key] ?? f.default)} onChange={(e) => setValues((v) => ({ ...v, [f.key]: Number(e.target.value) }))} style={{ flex: 1, accentColor: studio.accent }} />
                          ) : (
                            <input type="text" value={String(values[f.key] ?? f.default)} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} style={{ flex: 1, minWidth: 0, height: 20, borderRadius: 3, border: `1px solid ${studio.border}`, background: studio.surface0, color: studio.text, fontSize: 9, padding: "0 4px" }} />
                          )}
                        </label>
                      ))}
                      <button type="button" data-action="apply-template" onClick={(e) => { e.stopPropagation(); onApply(t, values); }} style={{ height: 24, borderRadius: 4, border: "none", background: studio.accent, color: "#fff", fontSize: 10, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 4 }}>
                        <Icon name="add" size={11} /> Apply template
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ),
        });
      }
      return rows;
    },
    [selected, values, pick, onApply]
  );

  const panel = useMemo(
    () => (
      <div data-panel="templates" style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div style={{ padding: "10px 10px 6px", fontSize: 10, color: studio.muted, flexShrink: 0 }}>
          {TEMPLATES.length} art-directed templates · 3–5 controls each
        </div>
        <div style={{ flex: 1, minHeight: 0, padding: "0 10px 12px", display: "flex" }}>
          <VirtualWindow renderRows={renderRows} style={{ flex: 1, minHeight: 0, width: "100%" }} />
        </div>
      </div>
    ),
    [renderRows]
  );
  return panel;
};

const ThumbCanvas: React.FC<{ id: string; canvas?: HTMLCanvasElement }> = ({ id, canvas }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const target = ref.current;
    if (!target || !canvas) return;
    const ctx = target.getContext("2d");
    if (ctx) ctx.drawImage(canvas, 0, 0);
  }, [canvas]);
  return (
    <canvas
      ref={ref}
      data-template-canvas={id}
      width={320}
      height={180}
      style={{ width: "100%", aspectRatio: "16 / 9", display: "block", borderRadius: 4, background: studio.surface0 }}
    />
  );
};

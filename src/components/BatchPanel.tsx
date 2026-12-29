/**
 * Batch tab: build the look once, then render a multi-selected image set
 * through the SAME shared GPU pipeline sequentially. Escape cancels.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { cachePut, bytesToBase64 } from "../engine/tauriBridge";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "../engine/kernels/registry.generated";
import { renderKernel } from "../engine/kernels/render";
import { ensureScenes, sceneCanvasSync } from "../engine/kernels/scenes";
import type { DocumentState } from "../store/types";
import { Icon } from "./Icons";
import { studio } from "../styles/studioTheme";

export interface BatchPanelProps {
  doc: DocumentState;
  onStatus: (message: string) => void;
}

interface PickedImage {
  id: string;
  name: string;
  image: HTMLImageElement;
}

export const BatchPanel: React.FC<BatchPanelProps> = ({ doc, onStatus }) => {
  const [images, setImages] = useState<PickedImage[]>([]);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const cancelled = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && running) cancelled.current = true;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [running]);

  const adopt = useCallback((files: FileList | null) => {
    if (!files) return;
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    void Promise.all(
      list.map(
        (f) =>
          new Promise<PickedImage | null>((resolve) => {
            const img = new Image();
            img.onload = () => resolve({ id: `${f.name}-${f.lastModified}`, name: f.name, image: img });
            img.onerror = () => resolve(null);
            img.src = URL.createObjectURL(f);
          })
      )
    ).then((loaded) => setImages(loaded.filter(Boolean) as PickedImage[]));
  }, []);

  const run = useCallback(async () => {
    if (!images.length || running) return;
    const layer = doc.layers.find((l) => l.id === doc.selectedLayerId) ?? doc.layers[0];
    const effects = (layer?.effects ?? []).filter((fx) => fx.enabled);
    setRunning(true);
    cancelled.current = false;
    setDone(0);
    try {
      for (let i = 0; i < images.length; i++) {
        if (cancelled.current) break;
        const item = images[i];
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) continue;
        const scale = Math.max(320 / item.image.naturalWidth, 180 / item.image.naturalHeight);
        const dw = item.image.naturalWidth * scale;
        const dh = item.image.naturalHeight * scale;
        ctx.drawImage(item.image, (320 - dw) / 2, (180 - dh) / 2, dw, dh);
        for (const fx of effects) {
          const spec = (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[fx.effectId];
          if (!spec) continue;
          await ensureScenes([spec.scene]);
          const primary = fx.params[spec.primaryKey];
          const out = renderKernel(spec, canvas, {
            t: primary ? Math.max(0, Math.min(1, (primary.value - primary.min) / (primary.max - primary.min || 1))) : 0.6,
          });
          if (out) ctx.drawImage(out, 0, 0, 320, 180);
        }
        const dataUrl = canvas.toDataURL("image/png");
        const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
        void cachePut("preview", `batch-${i}-${item.name.replace(/[^A-Za-z0-9._-]/g, "_")}.png`, b64);
        setDone(i + 1);
        await new Promise<void>((r) => setTimeout(r, 0));
      }
      const path = `${done}/${images.length}`;
      onStatus(cancelled.current ? `Batch cancelled after ${path} images.` : `Batch export complete (${images.length} images).`);
    } catch (err) {
      onStatus(`Batch export failed: ${String(err)}`);
    } finally {
      setRunning(false);
    }
  }, [images, doc, running, done, onStatus]);

  return (
    <div data-panel="batch" style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0, padding: 10 }}>
      <input ref={inputRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={(e) => adopt(e.target.files)} />
      <button type="button" data-action="batch-pick" onClick={() => inputRef.current?.click()} style={{ height: 30, borderRadius: 5, border: `1px dashed ${studio.border}`, background: studio.surface2, color: studio.muted, fontSize: 11, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 5, flexShrink: 0 }}>
        <Icon name="image" size={13} /> Pick images ({images.length})
      </button>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", marginTop: 10, display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 5, alignContent: "start" }}>
        {images.map((img) => (
          <div key={img.id} data-batch-tile title={img.name} style={{ aspectRatio: "1", borderRadius: 4, overflow: "hidden", border: `1px solid ${studio.border}`, background: studio.surface0 }}>
            <img src={img.image.src} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </div>
        ))}
      </div>
      <div style={{ flexShrink: 0, marginTop: 8 }}>
        {running && <div style={{ fontSize: 10, color: studio.muted, marginBottom: 5 }} data-batch-progress>{done} / {images.length} rendered · Esc to cancel</div>}
        <button type="button" data-action="batch-export" onClick={() => void run()} style={{ width: "100%", height: 30, borderRadius: 5, border: "none", background: studio.accent, color: "#fff", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
          {running ? "Rendering…" : `Batch export ${images.length} image${images.length === 1 ? "" : "s"}`}
        </button>
      </div>
    </div>
  );
};

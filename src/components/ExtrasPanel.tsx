import React, { useEffect, useState } from "react";
import {
  detectBeats,
  exportUniversalBundle,
  filmcraftAddMarkers,
  filmcraftAutoRelink,
  filmcraftFindMissing,
  filmcraftGraphicsNewFromFile,
  filmcraftRelink,
  openBundleFolder,
  savePastedImageChecked,
  type BeatMarkerResult,
  type BundleEffectItemInput,
  type FilmCraftContextSnapshot,
  type PastedImageInfo,
  type UniversalBundleResult,
  type WorkspaceStateSnapshot,
  type WorkspaceTodoItem,
} from "../engine/fxExtrasBridge";
import { ALL_EFFECTS } from "../catalog/index";
import { defaultSliders } from "../engine/tauriBridge";
import { copyFilePath, startFileDrag } from "../engine/tauriBridge";
import { logEvent } from "../services/consoleLog";
import { palette, pillActive, pillButton, sectionTitle, smallButton } from "../styles/theme";
import { GraphEditor } from "./GraphEditor";
import type { DocumentState, EffectInstance } from "../store/types";

export interface ExtrasPanelProps {
  onStatus?: (msg: string) => void;
  doc?: DocumentState;
  selectedEffect?: EffectInstance | null;
  frame?: number;
  onScrub?: (frame: number) => void;
  onToggleKf?: (fullId: string, additive: boolean) => void;
  filmcraftLive?: boolean;
  hostContext?: FilmCraftContextSnapshot | null;
  workspaceState?: WorkspaceStateSnapshot | null;
  onWorkspacePatch?: (patch: Partial<WorkspaceStateSnapshot>) => void;
  nleMode?: string;
}

interface MissingMediaEntry {
  item: string;
  name: string;
  path: string;
  targetPath: string;
}

function parseMissingEntries(raw: unknown): MissingMediaEntry[] {
  if (!raw || typeof raw !== "object") return [];
  const rec = raw as Record<string, unknown>;
  const list = Array.isArray(rec.missing)
    ? rec.missing
    : Array.isArray(rec.items)
      ? rec.items
      : Array.isArray(raw)
        ? raw
        : [];
  const out: MissingMediaEntry[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const id = e.item ?? e.id ?? e.path ?? "";
    const p = String(e.path ?? e.filePath ?? "");
    const n = String(e.name ?? (p ? p.split(/[\\/]/).pop() : id));
    out.push({
      item: String(id || p),
      name: n || "Unnamed item",
      path: p,
      targetPath: "",
    });
  }
  return out;
}

function formatBeatTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(3).padStart(6, "0")}`;
}

export const ExtrasPanel: React.FC<ExtrasPanelProps> = ({
  onStatus,
  doc,
  selectedEffect,
  frame,
  onScrub,
  onToggleKf,
  filmcraftLive = false,
  hostContext = null,
  workspaceState = null,
  onWorkspacePatch,
  nleMode = "Universal",
}) => {
  const [tab, setTab] = useState<"curves" | "beats" | "paste" | "relink" | "notes" | "bundle">(
    workspaceState?.extrasTab ?? "curves"
  );
  const [mediaPath, setMediaPath] = useState("");
  const [sensitivity, setSensitivity] = useState<number>(workspaceState?.beatSensitivity ?? 1.35);
  const [cooldownSec, setCooldownSec] = useState<number>(workspaceState?.beatCooldownSec ?? 0.18);
  const [beatResult, setBeatResult] = useState<BeatMarkerResult | null>(null);
  const [beatOut, setBeatOut] = useState<string>("");
  const [beatExportText, setBeatExportText] = useState<string>("");

  const [pastedImage, setPastedImage] = useState<PastedImageInfo | null>(null);
  const [pastePreviewUrl, setPastePreviewUrl] = useState<string | null>(null);
  const [pasteStatus, setPasteStatus] = useState<string>("");

  const [missingItems, setMissingItems] = useState<MissingMediaEntry[]>([]);
  const [missingSummary, setMissingSummary] = useState<string>("");
  const [fromPath, setFromPath] = useState("");
  const [toPath, setToPath] = useState("");
  const [folder, setFolder] = useState("");

  const [notes, setNotes] = useState<string>(workspaceState?.notes ?? "");
  const [checklist, setChecklist] = useState<WorkspaceTodoItem[]>(workspaceState?.checklist ?? []);
  const [newTodoText, setNewTodoText] = useState("");
  const [notesStatus, setNotesStatus] = useState("");

  const [bundleName, setBundleName] = useState("INSANE_Universal_Bundle");
  const [bundleHostTarget, setBundleHostTarget] = useState<string>(
    nleMode === "Concat" ? "Concat" : nleMode === "FilmForth" ? "FilmForth" : "FilmCraft"
  );
  const [bundleFps, setBundleFps] = useState<number>(
    hostContext?.live && hostContext.fps > 0 ? hostContext.fps : doc?.fps || 30
  );
  const [bundleSourceClip, setBundleSourceClip] = useState("");
  const [incOtio, setIncOtio] = useState(true);
  const [incEdl, setIncEdl] = useState(true);
  const [incFcpxml, setIncFcpxml] = useState(true);
  const [incProres, setIncProres] = useState(true);
  const [incLuts, setIncLuts] = useState(true);
  const [incCaptions, setIncCaptions] = useState(true);
  const [incMarkers, setIncMarkers] = useState(true);
  const [incZip, setIncZip] = useState(false);
  const [bundleBusy, setBundleBusy] = useState(false);
  const [bundleResult, setBundleResult] = useState<UniversalBundleResult | null>(null);
  const [bundleStatus, setBundleStatus] = useState("");

  useEffect(() => {
    if (hostContext?.live && hostContext.fps > 0) {
      setBundleFps(hostContext.fps);
    }
  }, [hostContext?.live, hostContext?.fps]);

  useEffect(() => {
    if (!workspaceState) return;
    if (workspaceState.extrasTab) setTab(workspaceState.extrasTab);
    if (typeof workspaceState.beatSensitivity === "number") setSensitivity(workspaceState.beatSensitivity);
    if (typeof workspaceState.beatCooldownSec === "number") setCooldownSec(workspaceState.beatCooldownSec);
    if (typeof workspaceState.notes === "string") setNotes(workspaceState.notes);
    if (Array.isArray(workspaceState.checklist)) setChecklist(workspaceState.checklist);
  }, [workspaceState]);

  const changeTab = (next: "curves" | "beats" | "paste" | "relink" | "notes" | "bundle") => {
    setTab(next);
    onWorkspacePatch?.({ extrasTab: next });
  };

  const runBundleExport = async () => {
    setBundleBusy(true);
    setBundleStatus("Generating Universal Export Bundle off-thread…");
    try {
      const layer = doc?.layers?.find((l) => l.id === doc.selectedLayerId) ?? doc?.layers?.[0];
      const activeFx = layer?.effects ?? [];
      const items: BundleEffectItemInput[] = activeFx.length
        ? activeFx.map((fx, idx) => {
            const cat = ALL_EFFECTS[fx.effectId];
            const sliders: Record<string, number> = {};
            for (const [k, t] of Object.entries(fx.params ?? {})) {
              sliders[k] = t.value;
            }
            return {
              effectId: fx.effectId,
              name: fx.name,
              tier: cat?.delivery_tier ?? "alpha_mov",
              blendMode: cat?.blend_mode ?? "normal",
              sliders,
              startSec: idx * 2,
              durationSec: 2,
            };
          })
        : [
            {
              effectId: "glow_standard",
              name: "Standard Glow",
              tier: "alpha_mov",
              blendMode: "screen",
              sliders: defaultSliders(ALL_EFFECTS.glow_standard),
              startSec: 0,
              durationSec: 2,
            },
          ];

      const markers =
        beatResult?.markers?.map((m) => ({
          seconds: m.seconds,
          name: `Beat ${m.index}`,
          comment: `~${beatResult.bpmEstimate} BPM`,
          color: "CYAN",
        })) ?? [];

      const textLayers = (doc?.layers ?? [])
        .filter((l) => l.kind === "text" && l.text)
        .map((l, idx) => ({
          start: idx * 2,
          end: idx * 2 + 2,
          text: String(l.text ?? "Caption"),
        }));

      const targetMap: Record<string, string> = {
        FilmCraft: "FilmCraft",
        Concat: "Concat",
        Universal: "Universal",
        FilmForth: "FilmForth",
        "CapCut Desktop": "CapCut",
        "Filmora Desktop": "CapCut",
        "DaVinci Resolve": "CapCut",
        "Adobe Premiere Pro": "Premiere",
      };

      const res = await exportUniversalBundle({
        name: bundleName.trim() || "INSANE_Universal_Bundle",
        fps: bundleFps,
        width: hostContext?.width || 1920,
        height: hostContext?.height || 1080,
        targetNle: targetMap[bundleHostTarget] ?? "Universal",
        sourceClipPath: bundleSourceClip.trim() || undefined,
        items,
        markers,
        captions: textLayers,
        includeOtio: incOtio,
        includeEdl: incEdl,
        includeFcpxml: incFcpxml,
        includeProres: incProres,
        includeLuts: incLuts,
        includeCaptions: incCaptions,
        includeMarkers: incMarkers,
        includeZip: incZip,
      });

      if (!res) {
        setBundleStatus("Universal Export Bundle requires the desktop build.");
        return;
      }
      setBundleResult(res);
      for (const note of res.fallbackNotes) {
        logEvent("warn", "export", `[WARN] Universal Bundle: ${note}`);
      }
      const skipCount = res.items.filter((i) => i.status === "skipped_needs_bound_clip").length;
      const summary = `Bundle ready (${res.fileCount} files @ ${res.fps}fps${skipCount > 0 ? `, ${skipCount} skipped needing bound clip` : ""}) → ${res.bundleDir}`;
      setBundleStatus(summary);
      onStatus?.(summary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logEvent("warn", "export", `[ERROR] Export Universal Bundle failed: ${msg}`);
      setBundleStatus(`Export failed: ${msg}`);
    } finally {
      setBundleBusy(false);
    }
  };

  const runBeats = async () => {
    if (!mediaPath.trim()) {
      setBeatOut("Enter a media file path first.");
      return;
    }
    setBeatOut("Analyzing audio off-thread…");
    onWorkspacePatch?.({ beatSensitivity: sensitivity, beatCooldownSec: cooldownSec });
    const res = await detectBeats(mediaPath.trim(), sensitivity, cooldownSec);
    if (!res) {
      setBeatOut("Beat detection requires the desktop build + FFmpeg and a valid file path.");
      return;
    }
    setBeatResult(res);
    setBeatOut(
      `Detected ${res.count} beats · ~${res.bpmEstimate} BPM · ${res.durationSec.toFixed(2)}s @ ${res.sampleRate} Hz`
    );
    onStatus?.(`Beats: ${res.count} markers (~${res.bpmEstimate} BPM)`);
  };

  const pushMarkers = async () => {
    if (!beatResult || beatResult.markers.length === 0) {
      setBeatOut("Analyze beats first before pushing markers.");
      return;
    }
    if (!filmcraftLive) {
      setBeatOut("FilmCraft :9886 offline — use Export CSV or JSON markers below.");
      return;
    }
    const sent = await filmcraftAddMarkers(
      beatResult.markers.map((m) => ({
        seconds: m.seconds,
        ticks: m.ticks,
        name: `Beat ${m.index}`,
      }))
    );
    if (sent) {
      setBeatOut(`Pushed ${beatResult.count} beat markers (254016000000 ticks/s) to FilmCraft.`);
    } else {
      logEvent("warn", "filmcraft", "[ERROR] markers.add failed while pushing beat markers");
      setBeatOut("Failed to push markers to FilmCraft — check Console.");
    }
  };

  const exportBeats = (fmt: "csv" | "json") => {
    if (!beatResult || beatResult.markers.length === 0) {
      setBeatOut("Detect beats first to export markers.");
      return;
    }
    const out =
      fmt === "csv"
        ? [
            "Index,Timecode,Seconds,Ticks(254016000000/s)",
            ...beatResult.markers.map(
              (m) => `${m.index},${formatBeatTime(m.seconds)},${m.seconds.toFixed(3)},${m.ticks}`
            ),
          ].join("\n")
        : JSON.stringify(
            {
              ticksPerSecond: 254016000000,
              bpmEstimate: beatResult.bpmEstimate,
              durationSec: beatResult.durationSec,
              markers: beatResult.markers,
            },
            null,
            2
          );
    setBeatExportText(out);
    void navigator.clipboard?.writeText?.(out).catch((): void => undefined);
    setBeatOut(`Prepared ${beatResult.count} markers as ${fmt.toUpperCase()} (copied if permitted).`);
  };

  const persistClipboardBase64 = async (dataBase64: string, ext: string, previewDataUrl?: string) => {
    try {
      const info = await savePastedImageChecked(dataBase64, ext);
      if (!info) {
        setPasteStatus("Pasted images require the desktop build.");
        return;
      }
      setPastedImage(info);
      setPastePreviewUrl(previewDataUrl ?? null);
      setPasteStatus(
        `Saved ${info.format.toUpperCase()} ${info.width}×${info.height} (${Math.round(info.bytes / 1024)} KB) → ${info.path}`
      );
      onStatus?.(`Pasted ${info.format.toUpperCase()} ${info.width}×${info.height}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logEvent("warn", "ui", `[ERROR] Clipboard image validation failed: ${msg}`);
      setPasteStatus(`Invalid image: ${msg}`);
    }
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageItem = items.find((it) => it.kind === "file" && it.type.startsWith("image/"));
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (!file) {
        setPasteStatus("Could not read clipboard image.");
        return;
      }
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const b64 = btoa(binary);
      const ext = file.type === "image/jpeg" ? "jpg" : file.type === "image/webp" ? "webp" : "png";
      await persistClipboardBase64(b64, ext, `data:${file.type};base64,${b64}`);
      return;
    }

    const pastedText = e.clipboardData?.getData("text/plain")?.trim() ?? "";
    const dataUrlMatch = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(pastedText);
    if (dataUrlMatch) {
      const fmt = dataUrlMatch[1].toLowerCase() === "jpeg" ? "jpg" : dataUrlMatch[1].toLowerCase();
      await persistClipboardBase64(pastedText, fmt, pastedText);
      return;
    }
    setPasteStatus("Clipboard has no PNG/JPEG/WebP image or image data URL.");
  };

  const placePastedOnFilmCraft = async () => {
    if (!pastedImage) return;
    if (!filmcraftLive) {
      setPasteStatus(`FilmCraft offline — use Drag or Copy Path for FilmForth/other editors: ${pastedImage.path}`);
      return;
    }
    try {
      await filmcraftGraphicsNewFromFile(pastedImage.path, hostContext?.playheadSec ?? 0);
      setPasteStatus(`Inserted pasted image via graphics.newFromFile → ${pastedImage.path}`);
      onStatus?.("Inserted pasted image onto FilmCraft timeline");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logEvent("warn", "filmcraft", `[ERROR] graphics.newFromFile failed: ${msg}`);
      setPasteStatus(`Insert failed (${msg}) — Copy Path still available.`);
    }
  };

  const runFindMissing = async () => {
    if (!filmcraftLive) {
      setMissingItems([]);
      setMissingSummary("FilmCraft :9886 offline — start FilmCraft to scan missing media.");
      return;
    }
    const res = await filmcraftFindMissing();
    if (!res) {
      logEvent("warn", "filmcraft", "[ERROR] media.findMissing returned no response");
      setMissingSummary("media.findMissing failed — see Console.");
      return;
    }
    const parsed = parseMissingEntries(res);
    setMissingItems(parsed);
    setMissingSummary(
      parsed.length === 0
        ? "Missing before: 0 — all project media online."
        : `Found ${parsed.length} offline/missing item(s).`
    );
  };

  const runRelinkItem = async (item: string, targetPath: string) => {
    if (!item.trim() || !targetPath.trim()) {
      setMissingSummary("Provide a replacement file path first.");
      return;
    }
    const beforeCount = missingItems.length;
    const res = await filmcraftRelink(item.trim(), targetPath.trim());
    if (!res) {
      logEvent("warn", "filmcraft", `[ERROR] media.relink failed for item=${item} -> ${targetPath}`);
      setMissingSummary(`Relink failed for ${item}`);
      return;
    }
    const refreshed = await filmcraftFindMissing();
    const afterList = refreshed ? parseMissingEntries(refreshed) : [];
    setMissingItems(afterList);
    setMissingSummary(`Relinked ${item} · missing before=${beforeCount}, after=${afterList.length}`);
  };

  const runAutoRelink = async () => {
    if (!folder.trim()) return;
    const beforeCount = missingItems.length;
    const res = await filmcraftAutoRelink(folder.trim());
    if (!res) {
      logEvent("warn", "filmcraft", `[ERROR] media.autoRelink failed for folder=${folder}`);
      setMissingSummary("Auto-relink failed or FilmCraft offline.");
      return;
    }
    const refreshed = await filmcraftFindMissing();
    const afterList = refreshed ? parseMissingEntries(refreshed) : [];
    setMissingItems(afterList);
    setMissingSummary(`Auto-relinked from ${folder} · missing before=${beforeCount}, after=${afterList.length}`);
  };

  const addTodo = () => {
    const clean = newTodoText.trim();
    if (!clean) return;
    const next = [...checklist, { id: `todo_${Date.now()}`, text: clean, done: false }];
    setChecklist(next);
    setNewTodoText("");
    onWorkspacePatch?.({ checklist: next, notes });
    setNotesStatus("Autosaved checklist → %LOCALAPPDATA%\\INSANE-APPS\\workspace-state.json");
  };

  const toggleTodo = (id: string) => {
    const next = checklist.map((t) => (t.id === id ? { ...t, done: !t.done } : t));
    setChecklist(next);
    onWorkspacePatch?.({ checklist: next, notes });
  };

  const removeTodo = (id: string) => {
    const next = checklist.filter((t) => t.id !== id);
    setChecklist(next);
    onWorkspacePatch?.({ checklist: next, notes });
  };

  const inputStyle: React.CSSProperties = {
    width: "100%",
    height: 24,
    fontSize: 10,
    background: palette.canvas,
    color: palette.text,
    border: `1px solid ${palette.border}`,
    borderRadius: 4,
    padding: "0 6px",
    boxSizing: "border-box",
  };

  return (
    <div data-testid="fx-extras" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8, fontSize: 10, color: palette.text, height: "100%", minHeight: 0, boxSizing: "border-box", overflowY: "auto" }}>
      <span style={sectionTitle}>Power Tools</span>
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", flexShrink: 0 }}>
        {(["curves", "beats", "paste", "relink", "notes", "bundle"] as const).map((t) => (
          <button key={t} type="button" data-extras-tab={t} style={tab === t ? pillActive : pillButton} onClick={() => changeTab(t)}>
            {t === "curves"
              ? "Graph 2.0"
              : t === "beats"
                ? "Beat FFT"
                : t === "paste"
                  ? "Paste Image"
                  : t === "relink"
                    ? "Auto Relink"
                    : t === "notes"
                      ? "Workspace Notes"
                      : "Export Bundle"}
          </button>
        ))}
      </div>

      {tab === "curves" &&
        (doc && onScrub ? (
          <div style={{ flex: 1, minHeight: 380, border: `1px solid ${palette.border}`, borderRadius: 6, overflow: "hidden" }}>
            <GraphEditor
              doc={doc}
              selectedEffect={selectedEffect ?? null}
              frame={frame ?? 0}
              onScrub={onScrub}
              selectedKfIds={[]}
              onToggleKf={onToggleKf ?? (() => undefined)}
              onStatus={(m) => onStatus?.(m)}
              filmcraftLive={filmcraftLive}
              selectedClipId={hostContext?.selectedClip ?? null}
            />
          </div>
        ) : (
          <div style={{ color: palette.muted }}>Curve editor is unavailable (no document).</div>
        ))}

      {tab === "beats" && (
        <div data-testid="beats-panel" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <input style={inputStyle} data-testid="beats-media-path" placeholder="Media file path (mp3/mp4/wav…)" value={mediaPath} onChange={(e) => setMediaPath(e.target.value)} />
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label style={{ display: "flex", gap: 4, alignItems: "center" }}>
              Sensitivity
              <input type="number" step={0.05} min={0.5} max={4} value={sensitivity} onChange={(e) => setSensitivity(Math.min(4, Math.max(0.5, Number(e.target.value) || 1.35)))} style={{ ...inputStyle, width: 58 }} />
            </label>
            <label style={{ display: "flex", gap: 4, alignItems: "center" }}>
              Cooldown (s)
              <input type="number" step={0.02} min={0.05} max={1.5} value={cooldownSec} onChange={(e) => setCooldownSec(Math.min(1.5, Math.max(0.05, Number(e.target.value) || 0.18)))} style={{ ...inputStyle, width: 58 }} />
            </label>
          </div>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            <button type="button" data-testid="beats-detect" style={smallButton} onClick={() => void runBeats()}>
              Detect Beats
            </button>
            <button type="button" data-testid="beats-push" style={smallButton} onClick={() => void pushMarkers()}>
              Push Markers
            </button>
            <button type="button" data-testid="beats-export-csv" style={smallButton} onClick={() => exportBeats("csv")}>
              Export CSV
            </button>
            <button type="button" data-testid="beats-export-json" style={smallButton} onClick={() => exportBeats("json")}>
              Export JSON
            </button>
          </div>
          {beatOut && <div data-testid="beats-status" style={{ color: palette.muted }}>{beatOut}</div>}
          {beatResult && beatResult.markers.length > 0 && (
            <div data-testid="beats-preview-list" style={{ maxHeight: 150, overflowY: "auto", border: `1px solid ${palette.border}`, borderRadius: 4, padding: 6, background: palette.canvas }}>
              {beatResult.markers.slice(0, 64).map((m) => (
                <div key={m.index} style={{ display: "flex", justifyContent: "space-between", fontFamily: "monospace", fontSize: 9, padding: "1px 0" }}>
                  <span>#{m.index}</span>
                  <span>{formatBeatTime(m.seconds)}</span>
                  <span style={{ color: palette.muted }}>{m.ticks} ticks</span>
                </div>
              ))}
            </div>
          )}
          {beatExportText && (
            <textarea readOnly rows={4} value={beatExportText} style={{ ...inputStyle, height: "auto", fontFamily: "monospace", fontSize: 9 }} />
          )}
        </div>
      )}

      {tab === "paste" && (
        <div data-testid="paste-panel" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div
            tabIndex={0}
            data-testid="paste-dropzone"
            onPaste={(e) => void handlePaste(e)}
            style={{ border: `1px dashed ${palette.border}`, borderRadius: 6, padding: 14, textAlign: "center", color: palette.muted, outline: "none" }}
          >
            Click here &amp; press Ctrl+V to paste PNG / WebP / JPEG image or data URL.
          </div>
          {pastePreviewUrl && (
            <img src={pastePreviewUrl} alt="Pasted preview" style={{ maxWidth: "100%", maxHeight: 120, objectFit: "contain", borderRadius: 4, border: `1px solid ${palette.border}` }} />
          )}
          {pastedImage && (
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              <button type="button" data-testid="paste-insert-filmcraft" style={smallButton} onClick={() => void placePastedOnFilmCraft()}>
                {filmcraftLive ? "Insert into FilmCraft" : "FilmCraft Offline (Drag / Copy)"}
              </button>
              <button type="button" data-testid="paste-copy-path" style={smallButton} onClick={() => void copyFilePath(pastedImage.path)}>
                Copy File
              </button>
              <button type="button" data-testid="paste-drag" style={smallButton} onClick={() => void startFileDrag(pastedImage.path)}>
                Drag to Editor
              </button>
            </div>
          )}
          {pasteStatus && <div data-testid="paste-status" style={{ color: palette.muted, wordBreak: "break-all" }}>{pasteStatus}</div>}
        </div>
      )}

      {tab === "relink" && (
        <div data-testid="relink-panel" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <button type="button" data-testid="relink-find-missing" style={smallButton} onClick={() => void runFindMissing()}>
            Find Missing Media (media.findMissing)
          </button>
          {missingItems.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 160, overflowY: "auto" }}>
              {missingItems.map((m, idx) => (
                <div key={`${m.item}-${idx}`} style={{ border: `1px solid ${palette.border}`, borderRadius: 4, padding: 5, display: "flex", flexDirection: "column", gap: 3 }}>
                  <div style={{ fontWeight: 600 }}>{m.name} (#{m.item})</div>
                  {m.path && <div style={{ color: palette.muted, fontSize: 9, wordBreak: "break-all" }}>Missing: {m.path}</div>}
                  <div style={{ display: "flex", gap: 4 }}>
                    <input
                      style={{ ...inputStyle, flex: 1 }}
                      placeholder="Replacement file path…"
                      value={m.targetPath}
                      onChange={(e) =>
                        setMissingItems((prev) =>
                          prev.map((row, j) => (j === idx ? { ...row, targetPath: e.target.value } : row))
                        )
                      }
                    />
                    <button type="button" style={smallButton} onClick={() => void runRelinkItem(m.item, m.targetPath)}>
                      Relink
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <input style={inputStyle} placeholder="Missing item ID or old path" value={fromPath} onChange={(e) => setFromPath(e.target.value)} />
          <input style={inputStyle} placeholder="Replacement file path" value={toPath} onChange={(e) => setToPath(e.target.value)} />
          <button type="button" data-testid="relink-one" style={smallButton} onClick={() => void runRelinkItem(fromPath, toPath)}>
            Relink Item (media.relink)
          </button>
          <input style={inputStyle} placeholder="Folder for batch scan (media.autoRelink)" value={folder} onChange={(e) => setFolder(e.target.value)} />
          <button type="button" data-testid="relink-folder" style={smallButton} onClick={() => void runAutoRelink()}>
            Auto Relink Folder
          </button>
          {missingSummary && <div data-testid="relink-status" style={{ color: palette.muted, wordBreak: "break-word" }}>{missingSummary}</div>}
        </div>
      )}

      {tab === "notes" && (
        <div data-testid="notes-panel" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <textarea
            data-testid="workspace-notes-input"
            value={notes}
            onChange={(e) => {
              const nextText = e.target.value;
              setNotes(nextText);
              onWorkspacePatch?.({ notes: nextText, checklist });
              setNotesStatus("Autosaving to %LOCALAPPDATA%\\INSANE-APPS\\workspace-state.json…");
            }}
            rows={7}
            placeholder="Project notes (autosaved atomically)…"
            style={{ ...inputStyle, height: "auto", padding: 6, resize: "vertical", fontFamily: "inherit" }}
          />
          <div style={{ display: "flex", gap: 4 }}>
            <input
              data-testid="workspace-todo-input"
              style={{ ...inputStyle, flex: 1 }}
              placeholder="Add pinned checklist item…"
              value={newTodoText}
              onChange={(e) => setNewTodoText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addTodo();
              }}
            />
            <button type="button" data-testid="workspace-todo-add" style={smallButton} onClick={addTodo}>
              Pin Task
            </button>
          </div>
          {checklist.map((item) => (
            <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "2px 4px", border: `1px solid ${palette.border}`, borderRadius: 4 }}>
              <input type="checkbox" checked={item.done} onChange={() => toggleTodo(item.id)} />
              <span style={{ flex: 1, textDecoration: item.done ? "line-through" : "none", color: item.done ? palette.muted : palette.text }}>
                {item.text}
              </span>
              <button type="button" onClick={() => removeTodo(item.id)} style={{ border: "none", background: "transparent", color: palette.muted, cursor: "pointer" }}>
                ×
              </button>
            </div>
          ))}
          {notesStatus && <div data-testid="notes-status" style={{ color: palette.muted }}>{notesStatus}</div>}
        </div>
      )}

      {tab === "bundle" && (
        <div data-testid="bundle-panel" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <input
            style={inputStyle}
            data-testid="bundle-name-input"
            placeholder="Bundle name"
            value={bundleName}
            onChange={(e) => setBundleName(e.target.value)}
          />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 84px", gap: 6 }}>
            <select
              data-testid="bundle-host-select"
              style={inputStyle}
              value={bundleHostTarget}
              onChange={(e) => setBundleHostTarget(e.target.value)}
            >
              <option value="FilmCraft">FilmCraft (ProRes / VP9 Alpha + Live)</option>
              <option value="Concat">Concat (ProRes / Screen MP4 + LUT)</option>
              <option value="Universal">Universal (OTIO + EDL + FCPXML)</option>
              <option value="CapCut Desktop">CapCut Desktop</option>
              <option value="Filmora Desktop">Filmora Desktop</option>
              <option value="DaVinci Resolve">DaVinci Resolve</option>
              <option value="Adobe Premiere Pro">Adobe Premiere Pro</option>
              <option value="FilmForth">FilmForth (Legacy Screen MP4)</option>
            </select>
            <select
              data-testid="bundle-fps-select"
              style={inputStyle}
              value={bundleFps}
              onChange={(e) => setBundleFps(Number(e.target.value))}
            >
              <option value={24}>24 fps</option>
              <option value={25}>25 fps</option>
              <option value={29.97}>29.97 fps</option>
              <option value={30}>30 fps</option>
              <option value={50}>50 fps</option>
              <option value={60}>60 fps</option>
            </select>
          </div>
          <input
            style={inputStyle}
            data-testid="bundle-source-clip"
            placeholder="Optional bound source clip (.mp4/.mov) for baking pixel filters"
            value={bundleSourceClip}
            onChange={(e) => setBundleSourceClip(e.target.value)}
          />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 9 }}>
            {[
              { id: "otio", label: "OTIO (timeline.otio)", val: incOtio, set: setIncOtio },
              { id: "edl", label: "EDL (CMX 3600)", val: incEdl, set: setIncEdl },
              { id: "fcpxml", label: "FCPXML v1.10", val: incFcpxml, set: setIncFcpxml },
              { id: "prores", label: "ProRes 4444 .mov", val: incProres, set: setIncProres },
              { id: "luts", label: ".cube 3D LUTs", val: incLuts, set: setIncLuts },
              { id: "captions", label: ".srt / .ass Captions", val: incCaptions, set: setIncCaptions },
              { id: "markers", label: "Beat Markers", val: incMarkers, set: setIncMarkers },
              { id: "zip", label: "ZIP Archive (bundle.zip)", val: incZip, set: setIncZip },
            ].map((t) => (
              <label key={t.id} style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  data-testid={`bundle-toggle-${t.id}`}
                  checked={t.val}
                  onChange={(e) => t.set(e.target.checked)}
                />
                <span>{t.label}</span>
              </label>
            ))}
          </div>
          <div style={{ display: "flex", gap: 5 }}>
            <button
              type="button"
              data-testid="bundle-export-btn"
              disabled={bundleBusy}
              style={{ ...smallButton, flex: 1, fontWeight: 700 }}
              onClick={() => void runBundleExport()}
            >
              {bundleBusy ? "Exporting Bundle…" : "Export Universal Bundle"}
            </button>
            {bundleResult && (
              <button
                type="button"
                data-testid="bundle-open-folder"
                style={smallButton}
                onClick={() => void openBundleFolder(bundleResult.bundleDir)}
              >
                Open Bundle Folder
              </button>
            )}
          </div>
          {bundleStatus && (
            <div data-testid="bundle-status" style={{ color: palette.muted, wordBreak: "break-word" }}>
              {bundleStatus}
            </div>
          )}
          {bundleResult && bundleResult.fallbackNotes.length > 0 && (
            <div data-testid="bundle-warnings" style={{ padding: 6, borderRadius: 4, border: "1px solid rgba(245,181,68,0.45)", background: "rgba(245,181,68,0.08)", color: "#fbbf24", fontSize: 9 }}>
              {bundleResult.fallbackNotes.map((n, i) => (
                <div key={i}>⚠ {n}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

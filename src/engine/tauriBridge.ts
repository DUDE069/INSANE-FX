/**
 * Tauri bridge for INSANE-FX desktop commands.
 * Every export/drag/copy/reveal action goes through the Rust commands in
 * src-tauri/src/main.rs so live slider values reach real generated files.
 *
 * Frozen Spec 006 contract (S1 client side):
 *  - invoke("materialize_effect", { effectId, tier, sliders, mode, format? })
 *    mode = getNleMode(); format omitted for the tier/NLE default. The extra
 *    "black" drawer choice maps to omitting format (Rust Universal default is
 *    Screen/black for non-keying effects).
 *  - invoke("apply_to_clip", { clipPath, effectId, sliders }) -> rendered mp4.
 *  - copy_file_path / export_prfpset / export_lut / drag_icon_path /
 *    reveal_in_explorer unchanged.
 *
 * Spec 007 additions (frozen bridge contract, plan.md):
 *  - invoke("cache_put",  { namespace: "preview"|"drag", name, dataBase64 }) -> path
 *  - invoke("cache_get",  { namespace, name }) -> string|null   (base64)
 *  - invoke("cache_list", { namespace }) -> [{ name, path, size }]
 *  - invoke("prewarm_effect", { effectId, tier, sliders, mode, format? }) -> path
 *  - invoke("apply_animation_to_clip", { clipPath, effectId, sliders }) -> path
 *  All are desktop-only; in a plain browser build they degrade gracefully
 *  (cache reads return null/[], cache writes and prewarm are no-ops).
 */
import { invoke as rawInvoke, convertFileSrc } from "@tauri-apps/api/core";
import { startDrag } from "@crabnebula/tauri-plugin-drag";
import { EffectEntry } from "../catalog/index";
import { getNleMode, type NleMode } from "./nleAdapter";
import { bakeHaldLut, type LutTriplet } from "./haldLut";
import { logEvent } from "../services/consoleLog";

function summarizeArgs(args?: Record<string, unknown>): string {
  if (!args) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined) continue;
    if (k === "dataBase64" || k === "rgbaBase64" || k === "docJson") {
      parts.push(`${k}=(${typeof v === "string" ? v.length : 0} chars)`);
    } else if (k === "triplets" && Array.isArray(v)) {
      parts.push(`triplets=(${v.length})`);
    } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      parts.push(`${k}=${String(v)}`);
    } else {
      try {
        const s = JSON.stringify(v);
        parts.push(`${k}=${s.length > 80 ? s.slice(0, 80) + "…" : s}`);
      } catch {
        parts.push(`${k}=[object]`);
      }
    }
  }
  return parts.join(" ");
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const highFreq = cmd === "gpu_export_frame";
  const t0 = performance.now();
  const detail = highFreq ? undefined : summarizeArgs(args);
  if (!highFreq) {
    logEvent("info", "tauri", `→ ${cmd}`, detail || undefined);
  }
  try {
    const res = await rawInvoke<T>(cmd, args);
    const dt = (performance.now() - t0).toFixed(1);
    if (!highFreq) {
      const out = typeof res === "string" && res.length <= 200 ? ` -> ${res}` : "";
      logEvent("info", "tauri", `✓ ${cmd} (${dt}ms)${out}`);
    }
    return res;
  } catch (err) {
    const dt = (performance.now() - t0).toFixed(1);
    const msg = err instanceof Error ? err.message : String(err);
    logEvent("error", "tauri", `✗ ${cmd} failed (${dt}ms): ${msg}`, detail || undefined);
    throw err;
  }
}

export type SliderMap = Record<string, number>;
/**
 * Drawer format choices. Spec 007 canonical set:
 * "webm" (VP9 alpha) | "prores" (4444 mov) | "green" | "mp4" | "lut" | "prfpset".
 * "mov" and "black" are kept for backwards compatibility; "black" is
 * translated to an omitted format below.
 */
export type MaterializeFormat =
  | "webm"
  | "prores"
  | "green"
  | "mp4"
  | "lut"
  | "prfpset"
  | "mlt"
  | "jsx"
  | "mov"
  | "black";

export interface AeStatus {
  installed: boolean;
  exePath: string | null;
  version: string | null;
  scriptsDir: string;
  ffxDir: string;
}

export interface AeApplyResult {
  executed: boolean;
  scriptPath: string;
  exePath: string | null;
  blendMode: string;
  message: string;
}

export function recommendedBlendMode(effect: EffectEntry): "Screen" | "Add" | "Overlay" | "Multiply" | "Normal" {
  const b = (effect.blend_mode ?? "").toLowerCase();
  if (b === "screen") return "Screen";
  if (b === "add" || b === "color_dodge") return "Add";
  if (b === "overlay" || b === "hard_light") return "Overlay";
  if (b === "multiply") return "Multiply";
  const id = effect.id.toLowerCase();
  if (id.includes("glow") || id.includes("flare") || id.includes("leak") || id.includes("burn") || id.includes("halation")) return "Screen";
  if (id.includes("grain") || id.includes("noise") || id.includes("vhs") || id.includes("crt")) return "Overlay";
  if (id.includes("shadow") || id.includes("vignette")) return "Multiply";
  return "Normal";
}

export interface ConcatStatus {
  live: boolean;
  bridgeLive: boolean;
  processRunning: boolean;
  pid: number | null;
  address: string | null;
  version: string | null;
  apiVersion: string | null;
  activeProject: string | null;
  discoveryPath: string | null;
  configPathChecked: string;
  reason: string;
}

export interface FilmCraftStatusInfo {
  live: boolean;
  bridgeLive: boolean;
  processRunning: boolean;
  pid: number | null;
  endpoint: string;
  protocol: string;
  configPathChecked: string;
  reason: string;
}

export interface ConcatImportResult {
  imported: boolean;
  projectPath: string | null;
  filePath: string;
  message: string;
}

export async function concatStatus(): Promise<ConcatStatus> {
  if (!isDesktop()) {
    return {
      live: false,
      bridgeLive: false,
      processRunning: false,
      pid: null,
      address: null,
      version: null,
      apiVersion: null,
      activeProject: null,
      discoveryPath: null,
      configPathChecked: "%APPDATA%\\app.concat.editor\\automation.json",
      reason: "Desktop Tauri host offline",
    };
  }
  return invoke<ConcatStatus>("concat_status");
}

export async function filmcraftStatus(): Promise<FilmCraftStatusInfo> {
  if (!isDesktop()) {
    return {
      live: false,
      bridgeLive: false,
      processRunning: false,
      pid: null,
      endpoint: "127.0.0.1:9886",
      protocol: "engine.execute",
      configPathChecked: "127.0.0.1:9886 (FILMCRAFT_CONTROL_TOKEN)",
      reason: "Desktop Tauri host offline",
    };
  }
  return invoke<FilmCraftStatusInfo>("filmcraft_status");
}

export interface ConcatApplyResult {
  applied: boolean;
  offline: boolean;
  effectId: string;
  concatId: string;
  kind: string;
  projectPath: string | null;
  message: string;
}

export async function concatImportMedia(
  filePath: string,
  projectPath?: string
): Promise<ConcatImportResult> {
  if (!isDesktop()) {
    return { imported: false, projectPath: null, filePath, message: "Desktop Tauri host offline" };
  }
  return invoke<ConcatImportResult>("concat_import_media", { filePath, projectPath });
}

export async function concatApplyEffect(
  effectId: string,
  sliders?: SliderMap,
  durationSec?: number,
  positionSec?: number,
  projectPath?: string
): Promise<ConcatApplyResult> {
  if (!isDesktop()) {
    return {
      applied: false,
      offline: true,
      effectId,
      concatId: "",
      kind: "offline",
      projectPath: null,
      message: "Open Concat or FilmCraft to apply native transitions, or drop a Visual Overlay card",
    };
  }
  return invoke<ConcatApplyResult>("concat_apply_effect", {
    effectId,
    sliders,
    durationSec,
    positionSec,
    projectPath,
  });
}

export async function checkCursorOverConcat(): Promise<{
  overConcat: boolean;
  x: number;
  y: number;
  windowTitle: string;
  processName: string;
}> {
  if (!isDesktop()) {
    return { overConcat: false, x: 0, y: 0, windowTitle: "", processName: "" };
  }
  return invoke("check_cursor_over_concat");
}

export async function setWindowAlwaysOnTop(on: boolean): Promise<void> {
  if (!isDesktop()) return;
  await invoke<void>("set_window_always_on_top", { on });
}

export async function setWindowDockMode(mode: "pill" | "compact" | "studio" | "normal"): Promise<void> {
  if (!isDesktop()) return;
  await invoke<void>("set_window_dock_mode", { mode });
}

export interface NativeDragHoverEvent {
  status: "over_concat" | "over_filmcraft" | "over_self" | "outside";
  x: number;
  y: number;
  targetLabel: string;
  bridgeLive: boolean;
  reason: string;
  effectId: string;
}

export interface NativeDragResultEvent {
  ok: boolean;
  offline?: boolean;
  cancelled?: boolean;
  target: string;
  effectId: string;
  message: string;
}

export async function startNativeEffectDrag(
  effectId: string,
  sliders?: SliderMap,
  durationSec?: number,
  includeSfx = false
): Promise<void> {
  if (!isDesktop()) return;
  await invoke<void>("start_native_effect_drag", {
    effectId,
    sliders,
    durationSec,
    includeSfx,
  });
}

export async function subscribeNativeDragEvents(
  onHover: (ev: NativeDragHoverEvent) => void,
  onResult: (ev: NativeDragResultEvent) => void
): Promise<() => void> {
  if (!isDesktop()) return () => undefined;
  const { listen } = await import("@tauri-apps/api/event");
  const unHover = await listen<NativeDragHoverEvent>("native-drag-hover", (e) => onHover(e.payload));
  const unResult = await listen<NativeDragResultEvent>("native-drag-result", (e) => onResult(e.payload));
  return () => {
    unHover();
    unResult();
  };
}

export async function snapWindowEdge(side: "left" | "right"): Promise<void> {
  if (!isDesktop()) return;
  await invoke<void>("snap_window_edge", { side });
}

export async function generateTransitionSfx(kind: "whoosh" | "riser" | "impact" | "glitch"): Promise<string> {
  if (!isDesktop()) return "";
  return invoke<string>("generate_transition_sfx", { kind });
}

export async function generateBackdropMp4(style: "grid" | "gradient", durationSec = 4): Promise<string> {
  if (!isDesktop()) return "";
  return invoke<string>("generate_backdrop_mp4", { style, durationSec });
}

export async function aeStatus(): Promise<AeStatus> {
  if (!isDesktop()) {
    return { installed: false, exePath: null, version: null, scriptsDir: "", ffxDir: "" };
  }
  return invoke<AeStatus>("ae_status");
}

export async function aeGenerateJsx(
  effect: EffectEntry,
  sliders: SliderMap,
  durationSec?: number,
  fps = 30,
  overlayMediaPath?: string
): Promise<string> {
  return invoke<string>("ae_generate_jsx", {
    effectId: effect.id,
    effectName: effect.name,
    sliders,
    durationSec,
    fps,
    overlayMediaPath,
    blendMode: recommendedBlendMode(effect),
  });
}

export async function aeApplyEffect(
  effect: EffectEntry,
  sliders: SliderMap,
  durationSec?: number,
  fps = 30,
  overlayMediaPath?: string
): Promise<AeApplyResult> {
  return invoke<AeApplyResult>("ae_apply_effect", {
    effectId: effect.id,
    effectName: effect.name,
    sliders,
    durationSec,
    fps,
    overlayMediaPath,
    blendMode: recommendedBlendMode(effect),
  });
}

export async function aeMaterializePreset(
  effect: EffectEntry,
  sliders: SliderMap,
  durationSec?: number,
  fps = 30
): Promise<string> {
  return invoke<string>("ae_materialize_preset", {
    effectId: effect.id,
    effectName: effect.name,
    sliders,
    durationSec,
    fps,
    blendMode: recommendedBlendMode(effect),
  });
}

export type CacheNamespace = "preview" | "drag";

export interface CacheEntry {
  name: string;
  path: string;
  size: number;
}

/** True when running inside the Tauri webview (commands available). */
export function isDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Live slider values seeded from the catalog defaults for an effect. */
export function defaultSliders(effect: EffectEntry | null): SliderMap {
  const values: SliderMap = {};
  effect?.parametric_sliders?.forEach((slider) => {
    values[slider.name] = slider.default;
  });
  return values;
}

function materializeArgs(effect: EffectEntry, sliders: SliderMap, format?: MaterializeFormat) {
  const args: Record<string, unknown> = {
    effectId: effect.id,
    tier: effect.delivery_tier,
    sliders,
    mode: getNleMode(),
  };
  if (format && format !== "black") args.format = format;
  return args;
}

/**
 * Generate the real artifact file for an effect at its delivery tier with
 * the given (live) slider values. Returns the absolute file path written
 * under the Tauri app-cache exports dir. Universal mode always routes
 * through materialize_effect (directly importable media); Premiere /
 * FilmCraft keep the existing prfpset/lute tier routing.
 */
export async function exportEffect(
  effect: EffectEntry,
  sliders: SliderMap,
  format?: MaterializeFormat
): Promise<string> {
  const mode = getNleMode();
  if (mode === "Concat") {
    return materializeNleArtifact(effect, sliders, "Concat", format);
  }
  if (!format && mode === "AfterEffects") {
    if (effect.delivery_tier === "lute") return exportLut(effect, sliders);
    if (effect.delivery_tier === "alpha_mov" || effect.delivery_tier === "blend_mp4") {
      return materializeNleArtifact(effect, sliders, "AfterEffects", format);
    }
    return aeMaterializePreset(effect, sliders);
  }
  if (!format && mode === "Premiere") {
    switch (effect.delivery_tier) {
      case "prfpset":
        return invoke<string>("export_prfpset", { effectId: effect.id, sliders });
      case "lute":
        return exportLut(effect, sliders);
      default:
        return materializeNleArtifact(effect, sliders, mode, format);
    }
  }
  if (!format && mode === "Kdenlive" && effect.delivery_tier === "prfpset") {
    return exportMlt(effect, sliders);
  }
  if (mode === "FilmForth" || mode === "Kdenlive" || mode === "CapCut") {
    return materializeNleArtifact(effect, sliders, mode, format);
  }
  if (mode !== "Universal") {
    switch (effect.delivery_tier) {
      case "prfpset":
        return invoke<string>("export_prfpset", { effectId: effect.id, sliders });
      case "lute":
        return exportLut(effect, sliders);
      default:
        return invoke<string>("materialize_effect", materializeArgs(effect, sliders, format));
    }
  }
  return invoke<string>("materialize_effect", materializeArgs(effect, sliders, format));
}

/** Materialize via the per-editor capability matrix with deterministic filenames. */
export async function materializeNleArtifact(
  effect: EffectEntry,
  sliders: SliderMap,
  targetNle: NleMode = getNleMode(),
  format?: MaterializeFormat,
  fps = 30
): Promise<string> {
  return invoke<string>("materialize_nle_artifact", {
    effectId: effect.id,
    tier: effect.delivery_tier,
    blendMode: effect.blend_mode,
    sliders,
    targetNle,
    format: format && format !== "black" ? format : format === "black" ? "mp4" : undefined,
    fps,
  });
}

/** Materialize (or reuse) the artifact file for an effect, honouring the current NLE mode. */
export async function materializeEffect(
  effect: EffectEntry,
  sliders: SliderMap,
  format?: MaterializeFormat
): Promise<string> {
  return invoke<string>("materialize_effect", materializeArgs(effect, sliders, format));
}

/** Render an effect onto the user's own clip; returns the rendered mp4 path. */
export async function applyToClip(
  effect: EffectEntry,
  sliders: SliderMap,
  clipPath: string
): Promise<string> {
  return invoke<string>("apply_to_clip", { clipPath, effectId: effect.id, sliders });
}

/** Copy a file path to the clipboard via the Rust command (real CF_HDROP). */
export async function copyFilePath(path: string): Promise<void> {
  await invoke<void>("copy_file_path", { path });
}

/** Reveal a file in Explorer via the Rust command. */
export async function revealInExplorer(path: string): Promise<void> {
  await invoke<void>("reveal_in_explorer", { path });
}

/**
 * Native drag-out: materialize the real file first, then hand its absolute
 * path to the OS drag via the drag plugin (PNG icon from the Rust command).
 * Caller signature unchanged from 005: startNativeDrag(effect, sliders);
 * Spec 007 adds an optional format so animation drags can request WebM alpha.
 */
const preparedOverlayPromises = new Map<string, Promise<string>>();

function overlayDragCacheKey(effectId: string, sliders: SliderMap, format?: MaterializeFormat): string {
  const keys = Object.keys(sliders).sort();
  const s = keys.map((k) => `${k}=${Number(sliders[k]).toFixed(3)}`).join(",");
  return `${effectId}|${format ?? ""}|${s}`;
}

/**
 * Pre-materialize an Overlay file into `drag-cache` on pointerdown so
 * crossing the 6px drag threshold hands an already-ready file path to OLE drag.
 */
export function prepareOverlayForDrag(
  effect: EffectEntry,
  sliders: SliderMap,
  format?: MaterializeFormat
): Promise<string> {
  if (!isDesktop()) return Promise.resolve("");
  const key = overlayDragCacheKey(effect.id, sliders, format);
  const existing = preparedOverlayPromises.get(key);
  if (existing) return existing;
  const p = invoke<string>("prepare_drag_overlay", {
    effectId: effect.id,
    sliders,
    format: format && format !== "black" ? format : format === "black" ? "mp4" : undefined,
  }).catch((err) => {
    preparedOverlayPromises.delete(key);
    throw err;
  });
  preparedOverlayPromises.set(key, p);
  if (preparedOverlayPromises.size > 40) {
    const oldest = preparedOverlayPromises.keys().next().value;
    if (oldest) preparedOverlayPromises.delete(oldest);
  }
  return p;
}

export async function startNativeDrag(
  effect: EffectEntry,
  sliders: SliderMap,
  format?: MaterializeFormat
): Promise<string> {
  const mode = getNleMode();
  const key = overlayDragCacheKey(effect.id, sliders, format);
  const prepared = preparedOverlayPromises.get(key);
  const path =
    mode === "AfterEffects" && !format && effect.delivery_tier !== "alpha_mov" && effect.delivery_tier !== "blend_mp4" && effect.delivery_tier !== "lute"
      ? await aeMaterializePreset(effect, sliders)
      : prepared
        ? await prepared
        : await materializeEffect(effect, sliders, format);
  // Never pass a .json receipt file to OS startDrag — dropping a receipt
  // onto an NLE timeline does nothing and appears as a vanished effect.
  if (path.toLowerCase().endsWith(".json")) {
    const msg = `Blocked startNativeDrag on receipt file (${path})`;
    logEvent("warn", "tauri", msg);
    throw new Error(`${effect.name} applies natively via FilmCraft (not file drag)`);
  }
  let icon = "";
  try {
    icon = await invoke<string>("drag_icon_path", { effectId: effect.id });
  } catch {
    icon = "";
  }
  await startDrag({ item: [path], icon, mode: "copy" });
  logEvent("info", "tauri", `startNativeDrag: ${effect.id}`, path);
  return path;
}

/**
 * Native drag-out of an already-rendered file path (e.g. the Active Clip
 * apply result). Reuses the effect's drag icon when one is available.
 */
export async function startFileDrag(path: string, effectId?: string): Promise<void> {
  if (path.toLowerCase().endsWith(".json")) {
    logEvent("warn", "tauri", `Blocked startFileDrag on .json receipt`, path);
    throw new Error("Cannot file-drag a .json receipt");
  }
  let icon = "";
  if (effectId) {
    try {
      icon = await invoke<string>("drag_icon_path", { effectId });
    } catch {
      icon = "";
    }
  }
  await startDrag({ item: [path], icon, mode: "copy" });
  logEvent("info", "tauri", `startFileDrag: ${effectId ?? "file"}`, path);
}

/* ------------------------- Spec 007 bridge additions ------------------------ */

/** Store raw bytes (base64) in the preview/drag cache; returns the file path. */
export async function cachePut(
  namespace: CacheNamespace,
  name: string,
  dataBase64: string
): Promise<string> {
  if (!isDesktop()) return "";
  return invoke<string>("cache_put", { namespace, name, dataBase64 });
}

/** Read a cached file as base64, or null when missing/offline. */
export async function cacheGet(
  namespace: CacheNamespace,
  name: string
): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<string | null>("cache_get", { namespace, name });
  } catch {
    return null;
  }
}

/** List the cached files in a namespace (empty when offline). */
export async function cacheList(namespace: CacheNamespace): Promise<CacheEntry[]> {
  if (!isDesktop()) return [];
  try {
    return await invoke<CacheEntry[]>("cache_list", { namespace });
  } catch {
    return [];
  }
}

/**
 * Fire-and-forget warm-up of an effect artifact so the next dragstart is a
 * cache hit. Never rejects (returns "" when the desktop bridge is absent).
 *
 * Frontend dedup: an in-flight `Map` keyed by `effectId + slidersHash`
 * skips a call if the same warm-up is already queued, preventing the
 * prewarm storm that serialized 15+ duplicate renders behind the shared
 * FFmpeg lock (22–24s stalls on `blur_gaussian` / `blur_box`).
 */
const PREWARM_IN_FLIGHT = new Map<string, Promise<string>>();

function prewarmKey(effectId: string, sliders: SliderMap): string {
  const entries = Object.entries(sliders).sort(([a], [b]) => a.localeCompare(b));
  const hash = entries.map(([k, v]) => `${k}=${Number(v).toFixed(4)}`).join(",");
  return `${effectId}|${hash}`;
}

export async function prewarmEffect(
  effect: EffectEntry,
  sliders: SliderMap,
  format?: MaterializeFormat
): Promise<string> {
  if (!isDesktop()) return "";
  const key = prewarmKey(effect.id, sliders);
  const inFlight = PREWARM_IN_FLIGHT.get(key);
  if (inFlight) return inFlight;

  const promise = (async () => {
    try {
      return await invoke<string>("prewarm_effect", materializeArgs(effect, sliders, format));
    } catch {
      return "";
    } finally {
      PREWARM_IN_FLIGHT.delete(key);
    }
  })();

  PREWARM_IN_FLIGHT.set(key, promise);
  return promise;
}

/** Render an animation curve onto the user's clip; returns the output path. */
export async function applyAnimationToClip(
  effect: EffectEntry,
  sliders: SliderMap,
  clipPath: string
): Promise<string> {
  return invoke<string>("apply_animation_to_clip", {
    clipPath,
    effectId: effect.id,
    sliders,
  });
}

/* ------------------------- Spec 008 studio exports ------------------------- */

/**
 * Export a true-alpha overlay for an effect: WebM VP9 alpha by default,
 * "prores" for 4444 MOV, "green"/"black"/"mp4" for H.264 MP4.
 */
export async function exportOverlay(
  effect: EffectEntry,
  params: SliderMap,
  format?: MaterializeFormat
): Promise<string> {
  return invoke<string>("export_overlay", { effectId: effect.id, params, format });
}

/** Export the effect's 33^3 Adobe .cube LUT baked from the PixiJS WebGL HALD pipeline (with Rust math fallback). */
export async function exportLut(
  effect: EffectEntry,
  params: SliderMap,
  fps = 30
): Promise<string> {
  try {
    const baked = await bakeHaldLut(effect.id, params);
    if (baked && baked.triplets.length === 35937) {
      return await exportBakedLut(effect, baked.triplets, fps);
    }
  } catch {
    /* fallback to Rust LUT generator */
  }
  return invoke<string>("export_lut", { effectId: effect.id, params });
}

/** Write a pre-baked 33x33x33 HALD LUT triplet array via Rust `export_baked_lut`. */
export async function exportBakedLut(
  effect: EffectEntry,
  triplets: LutTriplet[],
  fps = 30
): Promise<string> {
  return invoke<string>("export_baked_lut", {
    effectId: effect.id,
    blendMode: effect.blend_mode,
    fps,
    triplets,
  });
}

/** Export a Kdenlive/MLT `.mlt` preset XML for an effect. */
export async function exportMlt(
  effect: EffectEntry,
  sliders: SliderMap,
  fps = 30
): Promise<string> {
  return invoke<string>("export_mlt", {
    effectId: effect.id,
    blendMode: effect.blend_mode,
    sliders,
    fps,
  });
}

/**
 * Compose a studio document onto a source clip; returns the rendered
 * `<stem>_studio.mp4`. `doc` may be a DocumentState object or raw JSON.
 */
export async function exportClip(srcPath: string, doc: unknown, fps?: number): Promise<string> {
  const docJson = typeof doc === "string" ? doc : JSON.stringify(doc);
  return invoke<string>("export_clip", { srcPath, docJson, fps });
}

/** Fast drag path: returns a prewarmed artifact path (cache hit) for the grip. */
export async function dragMaterialize(
  effect: EffectEntry,
  params: SliderMap,
  format?: MaterializeFormat
): Promise<string> {
  return invoke<string>("drag_materialize", { effectId: effect.id, params, format });
}

/* ------------------------------ base64 helpers ----------------------------- */

/** Encode bytes as standard base64 (chunked to avoid call-stack limits). */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...Array.from(bytes.subarray(i, i + chunk))));
  }
  return btoa(parts.join(""));
}

/** Decode standard base64 into bytes. */
export function base64ToBytes(dataBase64: string): Uint8Array {
  const binary = atob(dataBase64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** UTF-8 text -> base64 (for caching JSON responses). */
export function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

/** Base64 -> UTF-8 text. */
export function base64ToUtf8(dataBase64: string): string {
  return new TextDecoder().decode(base64ToBytes(dataBase64));
}

/* --------------------- Phase B: GPU frame-exact export -------------------- */

export type GpuExportFormat = "mp4" | "webm" | "mov" | "png" | "cube" | "mlt" | "prfpset";
export type GpuExportQuality = "Good" | "Better" | "Best";

export interface GpuExportSession {
  id: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  rgba_path: string;
}

export async function gpuExportStart(
  width: number,
  height: number,
  fps: number,
  name: string
): Promise<GpuExportSession> {
  return invoke<GpuExportSession>("gpu_export_start", { width, height, fps, name });
}

export async function gpuExportFrame(sessionId: string, rgba: Uint8Array): Promise<number> {
  return invoke<number>("gpu_export_frame", { id: sessionId, rgbaBase64: bytesToBase64(rgba) });
}

export async function gpuExportProgress(sessionId: string): Promise<number> {
  return invoke<number>("gpu_export_progress", { id: sessionId });
}

export async function gpuExportFinish(
  sessionId: string,
  format: GpuExportFormat,
  name: string,
  quality: GpuExportQuality,
  premultiplied?: boolean
): Promise<string> {
  return invoke<string>("gpu_export_finish", {
    id: sessionId,
    format,
    name,
    quality,
    premultiplied,
  });
}

export async function gpuExportCancel(sessionId: string): Promise<void> {
  try {
    await invoke<void>("gpu_export_cancel", { id: sessionId });
  } catch {
    /* cancel is best effort */
  }
}

/** Tauri asset URL for an absolute cache path (CSP `asset:` allow-listed). */
export function assetUrl(path: string): string {
  if (!isDesktop()) return path;
  try {
    return convertFileSrc(path);
  } catch {
    return path;
  }
}

/* --------------- Phase B: Looks (preset) + History persistence ------------ */

export interface SavedLook {
  name: string;
  savedAt: number;
  doc: unknown;
}

export async function saveLook(name: string, doc: unknown): Promise<string> {
  const payload: SavedLook = { name, savedAt: Date.now(), doc };
  const safe = name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "look";
  return cachePut("preview", `look-${safe}.json`, utf8ToBase64(JSON.stringify(payload)));
}

export async function listLooks(): Promise<SavedLook[]> {
  const entries = await cacheList("preview");
  const out: SavedLook[] = [];
  for (const entry of entries) {
    if (!/^look-.*\.json$/.test(entry.name)) continue;
    try {
      const raw = await cacheGet("preview", entry.name);
      if (raw) out.push(JSON.parse(base64ToUtf8(raw)) as SavedLook);
    } catch {
      /* a corrupt look never blocks the panel */
    }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

export interface HistorySnapshot {
  label: string;
  savedAt: number;
  doc: unknown;
}

export async function saveHistory(label: string, doc: unknown): Promise<string> {
  const payload: HistorySnapshot = { label, savedAt: Date.now(), doc };
  const safe = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  return cachePut("preview", `hist-${safe}.json`, utf8ToBase64(JSON.stringify(payload)));
}

export async function listHistory(): Promise<HistorySnapshot[]> {
  const entries = await cacheList("preview");
  const out: HistorySnapshot[] = [];
  for (const entry of entries) {
    if (!/^hist-.*\.json$/.test(entry.name)) continue;
    try {
      const raw = await cacheGet("preview", entry.name);
      if (raw) out.push(JSON.parse(base64ToUtf8(raw)) as HistorySnapshot);
    } catch {
      /* ignore */
    }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

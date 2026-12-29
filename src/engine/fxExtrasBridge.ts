/**
 * Desktop bridge wrappers for the INSANE-FX extras:
 *  - Rust `bake_curve` (native parity with keyframeBaker.ts)
 *  - Rust `detect_beats` (FFmpeg decode + spectral flux onsets)
 *  - FilmCraft native keyframe / marker / media-relink commands
 *  - graph preset storage + pasted images + workspace notes
 *
 * Every wrapper degrades to a safe no-op / null when not running in Tauri.
 */
import { invoke } from "@tauri-apps/api/core";
import type { BakedCurveResult, CurveApplyRequest } from "./keyframeBaker";
import { isDesktop } from "./tauriBridge";

export interface BeatMarkerResult {
  markers: Array<{ seconds: number; ticks: number; index: number }>;
  count: number;
  sampleRate: number;
  durationSec: number;
  bpmEstimate: number;
}

export interface GraphPresetEntry {
  name: string;
  path: string;
  layer: string;
  size: number;
}

export async function bakeCurveNative(request: CurveApplyRequest): Promise<BakedCurveResult | null> {
  if (!isDesktop()) return null;
  const curve = request.curve;
  if (!curve) return null;
  return invoke<BakedCurveResult>("bake_curve", {
    request: {
      curve: { model: curve.model, params: curve.params, points: curve.points },
      target: {
        instanceId: request.target.instanceId,
        property: request.target.property,
        durationFrames: request.target.durationFrames,
        fps: request.target.fps,
        from: request.target.from ?? 0,
        to: request.target.to ?? 1,
      },
      mode: request.mode,
      guardOvershoot: request.guardOvershoot,
    },
  });
}

export async function detectBeats(
  path: string,
  sensitivity = 1.35,
  cooldownSec = 0.18
): Promise<BeatMarkerResult | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<BeatMarkerResult>("detect_beats", { path, sensitivity, cooldownSec });
  } catch {
    return null;
  }
}

export async function filmcraftSetInterpolation(
  clip: string,
  effect: string,
  param: string,
  interpolation: string,
  mediaTimeSec?: number
): Promise<unknown | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke("filmcraft_effects_set_interpolation", {
      clip,
      effect,
      param,
      interpolation,
      mediaTimeSec,
    });
  } catch {
    return null;
  }
}

export async function filmcraftGraphicsNewFromFile(
  movPath: string,
  timeSec?: number,
  track?: number
): Promise<unknown | null> {
  if (!isDesktop()) return null;
  return await invoke("filmcraft_graphics_new_from_file", {
    movPath,
    timeSec,
    track,
  });
}

export async function filmcraftSetKeyframe(payload: {
  clip: string;
  effect: string;
  param: string;
  time: number;
  value: number;
  interpolation: string;
  inInfluence: number;
  outInfluence: number;
}): Promise<unknown | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke("filmcraft_effects_set_keyframe", payload);
  } catch {
    return null;
  }
}

export async function filmcraftAddMarkers(
  markers: Array<{ seconds: number; ticks?: number; name?: string }>
): Promise<unknown | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke("filmcraft_markers_add", { markers });
  } catch {
    return null;
  }
}

export interface FilmCraftStatus {
  live: boolean;
  endpoint: string;
  protocol: string;
  reason: string;
}

export async function filmcraftStatus(): Promise<FilmCraftStatus | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<FilmCraftStatus>("filmcraft_status");
  } catch {
    return null;
  }
}

export interface FilmCraftAppliedItem {
  clip: number | string;
  effect: string;
  index: number;
}

export interface FilmCraftApplyResponse {
  applied?: FilmCraftAppliedItem[];
}

export async function filmcraftEffectsApply(
  effectId: string,
  clipIds: string[] | null = null
): Promise<FilmCraftApplyResponse> {
  if (!isDesktop()) {
    throw new Error("FilmCraft bridge requires desktop app");
  }
  return await invoke<FilmCraftApplyResponse>("filmcraft_effects_apply", {
    effectId,
    clipIds,
  });
}

export async function filmcraftEffectsApplyWithSliders(
  effectId: string,
  sliders: Record<string, number>,
  clipIds: string[] | null = null
): Promise<FilmCraftApplyResponse & { paramsApplied?: number; clipId?: string; clipName?: string | null; trackType?: string; effectMidSec?: number; verifiedApplied?: boolean }> {
  if (!isDesktop()) {
    throw new Error("FilmCraft bridge requires desktop app");
  }
  return await invoke<FilmCraftApplyResponse & { paramsApplied?: number; clipId?: string; clipName?: string | null; trackType?: string; effectMidSec?: number; verifiedApplied?: boolean }>(
    "filmcraft_effects_apply_with_sliders",
    { effectId, clipIds, sliders }
  );
}

export async function filmcraftApplyRecipe(payload: {
  recipeId: string;
  clipIds?: string[] | null;
  durationSec?: number;
  easing?: string;
  intensity?: number;
  reducedFlash?: boolean;
  applyPosition?: "playhead" | "start" | "end";
  sliders?: Record<string, number>;
}): Promise<FilmCraftApplyResponse & { recipe?: string; keyframesWritten?: number; bytesRendered?: number; windowStartSec?: number; effectMidSec?: number; clipId?: string; clipName?: string | null; trackType?: string; verifiedApplied?: boolean }> {
  if (!isDesktop()) {
    throw new Error("FilmCraft bridge requires desktop app");
  }
  return await invoke("filmcraft_apply_recipe", {
    recipeId: payload.recipeId,
    clipIds: payload.clipIds ?? null,
    durationSec: payload.durationSec ?? 0.45,
    easing: payload.easing ?? "bezier",
    intensity: payload.intensity ?? 1.0,
    reducedFlash: payload.reducedFlash ?? false,
    applyPosition: payload.applyPosition ?? "playhead",
    sliders: payload.sliders ?? {},
  });
}

export async function filmcraftPlayheadSet(seconds: number): Promise<void> {
  if (!isDesktop()) return;
  await invoke("filmcraft_playhead_set", { seconds });
}

export interface FilmCraftCursorHit {
  overFilmCraft: boolean;
  x: number;
  y: number;
  windowTitle: string;
  processName: string;
}

export async function checkCursorOverFilmCraft(): Promise<FilmCraftCursorHit> {
  if (!isDesktop()) {
    return { overFilmCraft: false, x: 0, y: 0, windowTitle: "", processName: "" };
  }
  return await invoke<FilmCraftCursorHit>("check_cursor_over_filmcraft");
}

export async function filmcraftApplyTransition(payload: {
  transitionId: string;
  clipId?: string | null;
  durationSec?: number;
  edge?: "in" | "out";
}): Promise<unknown> {
  if (!isDesktop()) {
    throw new Error("FilmCraft bridge requires desktop app");
  }
  return await invoke("filmcraft_apply_transition", {
    transitionId: payload.transitionId,
    clipId: payload.clipId ?? null,
    durationSec: payload.durationSec ?? 0.45,
    edge: payload.edge ?? "in",
  });
}

export async function filmcraftBakeToClip(payload: {
  effectId: string;
  sliders: Record<string, number>;
  clipId?: string | null;
  clipPath?: string | null;
}): Promise<{ ok: boolean; path: string; sourceClip: string; imported: boolean }> {
  if (!isDesktop()) {
    throw new Error("FilmCraft bridge requires desktop app");
  }
  return await invoke("filmcraft_bake_to_clip", {
    effectId: payload.effectId,
    sliders: payload.sliders,
    clipId: payload.clipId ?? null,
    clipPath: payload.clipPath ?? null,
  });
}

export interface FxCacheStats {
  totalBytes: number;
  exportsBytes: number;
  previewBytes: number;
  dragBytes: number;
  fileCount: number;
  capBytes: number;
}

export async function getCacheStats(): Promise<FxCacheStats | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<FxCacheStats>("get_cache_stats");
  } catch {
    return null;
  }
}

export async function clearAllCache(): Promise<FxCacheStats | null> {
  if (!isDesktop()) return null;
  return await invoke<FxCacheStats>("clear_cache");
}

export async function filmcraftEffectsRemove(clipId: string, index: number): Promise<unknown> {
  if (!isDesktop()) {
    throw new Error("FilmCraft bridge requires desktop app");
  }
  return await invoke("filmcraft_effects_remove", {
    clipId,
    index,
  });
}

export async function filmcraftPlaceProresOverlay(
  movPath: string,
  seconds = 0,
  track = "V2"
): Promise<unknown> {
  if (!isDesktop()) {
    throw new Error("FilmCraft bridge requires desktop app");
  }
  return await invoke("filmcraft_place_prores_overlay", {
    movPath,
    track,
    seconds,
  });
}

export async function filmcraftFindMissing(): Promise<unknown | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke("filmcraft_media_find_missing");
  } catch {
    return null;
  }
}

export async function filmcraftRelink(from: string, to: string): Promise<unknown | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke("filmcraft_media_relink", { from, to });
  } catch {
    return null;
  }
}

export async function filmcraftAutoRelink(folder: string): Promise<unknown | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke("filmcraft_media_auto_relink", { folder });
  } catch {
    return null;
  }
}

export async function saveGraphPreset(
  name: string,
  content: string,
  layer: "def" | "base" | "mine" = "mine"
): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<string>("save_graph_preset", { name, layer, content });
  } catch {
    return null;
  }
}

export async function loadGraphPreset(path: string): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<string>("load_graph_preset", { path });
  } catch {
    return null;
  }
}

export async function listGraphPresets(): Promise<GraphPresetEntry[]> {
  if (!isDesktop()) return [];
  try {
    return await invoke<GraphPresetEntry[]>("list_graph_presets");
  } catch {
    return [];
  }
}

export interface PastedImageInfo {
  path: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
}

export async function savePastedImageChecked(
  dataBase64: string,
  ext = "png"
): Promise<PastedImageInfo | null> {
  if (!isDesktop()) return null;
  return await invoke<PastedImageInfo>("save_pasted_image_checked", { dataBase64, ext });
}

export async function savePastedImage(dataBase64: string, ext = "png"): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<string>("save_pasted_image", { dataBase64, ext });
  } catch {
    return null;
  }
}

export async function saveWorkspaceNotes(content: string): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<string>("save_workspace_notes", { content });
  } catch {
    return null;
  }
}

export async function loadWorkspaceNotes(): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<string>("load_workspace_notes");
  } catch {
    return null;
  }
}

export interface FilmCraftContextSnapshot {
  live: boolean;
  sequenceName: string | null;
  fps: number;
  width: number;
  height: number;
  selectedClip: string | null;
  selectedClipName: string | null;
  playheadSec: number;
}

export interface FxUserPreferences {
  favorites: string[];
  recents: string[];
  reducedFlash: boolean;
}

export async function filmcraftContext(): Promise<FilmCraftContextSnapshot | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<FilmCraftContextSnapshot>("filmcraft_context");
  } catch {
    return null;
  }
}

export async function loadFxPreferences(): Promise<FxUserPreferences | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<FxUserPreferences>("load_fx_preferences");
  } catch {
    return null;
  }
}

export async function saveFxPreferences(prefs: FxUserPreferences): Promise<void> {
  if (!isDesktop()) return;
  try {
    await invoke("save_fx_preferences", { prefs });
  } catch {
    /* localStorage fallback remains intact */
  }
}

export async function listUserPresets(): Promise<Record<string, unknown>[]> {
  if (!isDesktop()) return [];
  try {
    return await invoke<Record<string, unknown>[]>("list_user_presets");
  } catch {
    return [];
  }
}

export interface WorkspaceTodoItem {
  id: string;
  text: string;
  done: boolean;
}

export interface WorkspaceStateSnapshot {
  version?: number;
  activeTab?: string;
  extrasTab?: "curves" | "beats" | "paste" | "relink" | "notes" | "bundle";
  nleMode?: string;
  selectedCurveId?: string;
  curveApplyMode?: "bake" | "expression";
  beatSensitivity?: number;
  beatCooldownSec?: number;
  notes?: string;
  checklist?: WorkspaceTodoItem[];
  updatedAt?: string;
}

export async function loadWorkspaceState(): Promise<WorkspaceStateSnapshot | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<WorkspaceStateSnapshot>("load_workspace_state");
  } catch {
    return null;
  }
}

export async function saveWorkspaceState(state: WorkspaceStateSnapshot): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<string>("save_workspace_state", { state });
  } catch {
    return null;
  }
}

export async function saveUserPreset(preset: Record<string, unknown>): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<string>("save_user_preset", { preset });
  } catch {
    return null;
  }
}

export interface BundleEffectItemInput {
  effectId: string;
  name?: string;
  tier?: string;
  blendMode?: string;
  sliders?: Record<string, number>;
  startSec?: number;
  durationSec?: number;
  track?: string;
  existingMediaPath?: string;
}

export interface BundleMarkerInput {
  seconds: number;
  name: string;
  comment?: string;
  color?: string;
}

export interface BundleCaptionCueInput {
  start: number;
  end: number;
  text: string;
}

export interface ExportBundleRequest {
  name: string;
  fps: number;
  width: number;
  height: number;
  targetNle?: string;
  outputDir?: string;
  sourceClipPath?: string;
  items: BundleEffectItemInput[];
  markers: BundleMarkerInput[];
  captions: BundleCaptionCueInput[];
  includeOtio?: boolean;
  includeEdl?: boolean;
  includeFcpxml?: boolean;
  includeProres?: boolean;
  includeLuts?: boolean;
  includeCaptions?: boolean;
  includeMarkers?: boolean;
  includeZip?: boolean;
}

export interface BundleFileEntry {
  relativePath: string;
  kind: string;
  sizeBytes: number;
  sha256: string;
}

export interface BundleItemRecord {
  effectId: string;
  name: string;
  startSec: number;
  durationSec: number;
  status: string;
  relativePath?: string | null;
  note: string;
}

export interface UniversalBundleResult {
  bundleDir: string;
  manifestPath: string;
  otioPath?: string | null;
  edlPath?: string | null;
  fcpxmlPath?: string | null;
  readmePath: string;
  zipPath?: string | null;
  fps: number;
  fileCount: number;
  files: BundleFileEntry[];
  items: BundleItemRecord[];
  fallbackNotes: string[];
}

export async function exportUniversalBundle(
  request: ExportBundleRequest
): Promise<UniversalBundleResult | null> {
  if (!isDesktop()) return null;
  return await invoke<UniversalBundleResult>("export_universal_bundle", { request });
}

export async function openBundleFolder(dirPath: string): Promise<void> {
  if (!isDesktop()) return;
  await invoke("open_bundle_folder", { dirPath });
}

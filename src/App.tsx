import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ALL_EFFECTS, type EffectEntry } from "./catalog/index";
import {
  getFavorites,
  getRecents,
  pushRecent,
  toggleFavorite as persistFavorite,
} from "./catalog/views";
import {
  getNleMode,
  NLE_CAPABILITIES,
  setNleMode as setAdapterNleMode,
  type NleMode,
} from "./engine/nleAdapter";
import { EffectsPanel, type StudioCategoryTabId } from "./components/EffectsPanel";
import { AnimationsPanel } from "./components/AnimationsPanel";
import { TemplatesPanel } from "./components/TemplatesPanel";
import { LooksPanel } from "./components/LooksPanel";
import { BatchPanel } from "./components/BatchPanel";
import { HistoryPanel } from "./components/HistoryPanel";
import { ExtrasPanel } from "./components/ExtrasPanel";
import { Inspector, type AppliedFilmCraftEntry, type ApplyPosition } from "./components/Inspector";
import { ExportModal, type ExportSelection } from "./components/ExportModal";
import { TimelinePanel, type TimelineKey } from "./components/TimelinePanel";
import { ConsolePanel } from "./components/ConsolePanel";
import { Icon, type IconName } from "./components/Icons";
import type { PreviewBgMode } from "./components/PreviewMonitor";
import { installTestHooks } from "./engine/testHooks";
import {
  clearLogs,
  getConcerns,
  getLogCounts,
  getLogs,
  logEvent,
  subscribeLogs,
} from "./services/consoleLog";
import {
  defaultSliders,
  exportEffect,
  exportLut as bridgeExportLut,
  exportMlt as bridgeExportMlt,
  materializeNleArtifact,
  aeApplyEffect,
  concatImportMedia,
  recommendedBlendMode,
  isDesktop,
  copyFilePath,
  revealInExplorer,
  startNativeDrag,
  prewarmEffect,
  cachePut,
  cacheGet,
  assetUrl,
  bytesToBase64,
  saveLook,
  saveHistory,
} from "./engine/tauriBridge";
import {
  checkCursorOverFilmCraft,
  clearAllCache,
  filmcraftApplyRecipe,
  filmcraftApplyTransition,
  filmcraftBakeToClip,
  filmcraftContext,
  filmcraftEffectsApplyWithSliders,
  filmcraftEffectsRemove,
  filmcraftPlaceProresOverlay,
  filmcraftPlayheadSet,
  getCacheStats,
  listUserPresets,
  loadFxPreferences,
  loadWorkspaceState,
  saveFxPreferences,
  saveUserPreset,
  saveWorkspaceState,
  type FilmCraftContextSnapshot,
  type FxCacheStats,
  type WorkspaceStateSnapshot,
} from "./engine/fxExtrasBridge";
import {
  resolvePresetApplyConfig,
  type PerPresetOverride,
} from "./engine/presetApplyResolver";
import {
  isFilmCraftRecipe,
  isPlayableFileDraggable,
  mapToFilmCraftEffect,
  mapToFilmCraftTransition,
} from "./engine/filmcraftSupport";
import {
  P0_P1_EFFECT_ENTRIES,
  effectToPresetDefinition,
  migratePreset,
  presetToEffectEntry,
  type PresetEasingName,
} from "./engine/presetEngine";
import {
  documentStore as store,
  resetDocument,
  setHoverPreview,
} from "./store/documentStore";
import { dispatchCommand, paramTracksForEffect } from "./components/studioUtils";
import type { DocumentState, Interp } from "./store/types";
import { TEMPLATE_BY_ID, type FxTemplate } from "./engine/templates";
import { exportComposition, renderAlphaFrame, type CompositionExportOptions } from "./engine/gpuExport";
import { toLottieDocument } from "./engine/lottie";
import { frameHash, renderFrame } from "./engine/renderFrame";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "./engine/kernels/registry.generated";
import { readKernelStraightRgba, rendererInfo, type KernelBackgroundMode } from "./engine/kernels/render";
import { bakeHaldLut, verifyIdentityHaldWebGL } from "./engine/haldLut";
import { thumbnailUrl, ensureThumbnail } from "./engine/kernels/thumbs";
import { studio, slimScrollbars } from "./styles/studioTheme";

const appStyle: React.CSSProperties = {
  height: "100vh",
  width: "100vw",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
  background: studio.surface0,
  color: studio.text,
  fontFamily: "'Segoe UI', Tahoma, Arial, sans-serif",
  fontSize: 12,
};

const railButton: React.CSSProperties = {
  width: 44,
  height: 40,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 2,
  border: "none",
  borderRadius: 8,
  background: "transparent",
  color: studio.muted,
  cursor: "pointer",
  fontSize: 8.5,
  position: "relative",
};

const PARAM_CSS = `
${slimScrollbars}
.param-control.slider { display:block; }
.param-control.slider .slider__range { -webkit-appearance:none; appearance:none; height:16px; }
.param-control.slider .slider__range::-webkit-slider-runnable-track {
  height:4px; border-radius:2px;
  background: linear-gradient(90deg, ${studio.accent} var(--progress,0%), #2B3242 var(--progress,0%));
}
.param-control.slider .slider__range::-webkit-slider-thumb {
  -webkit-appearance:none; appearance:none; width:12px; height:12px; margin-top:-4px;
  border-radius:50%; background:${studio.text}; border:2px solid ${studio.accent}; cursor:grab;
}
`;

type RailTab = "effects" | "animations" | "templates" | "looks" | "batch" | "history" | "extras";

const RAIL: Array<{ id: RailTab; label: string; icon: IconName; legacy?: string }> = [
  { id: "effects", label: "Effects", icon: "effects", legacy: "effects" },
  { id: "animations", label: "Animate", icon: "animate", legacy: "animations" },
  { id: "templates", label: "Templates", icon: "templates" },
  { id: "looks", label: "Looks", icon: "looks", legacy: "presets" },
  { id: "batch", label: "Batch", icon: "batch" },
  { id: "extras", label: "Tools", icon: "looks" },
  { id: "history", label: "History", icon: "history" },
];

export const App: React.FC = () => {
  const subscribe = useCallback((cb: () => void) => store.subscribe(cb), []);
  const getSnapshot = useCallback(() => store.getState(), []);
  const doc = useSyncExternalStore(subscribe, getSnapshot);

  const subscribeLogsCb = useCallback((cb: () => void) => subscribeLogs(cb), []);
  const getLogCountsSnapshot = useCallback(() => getLogCounts(), []);
  const logCounts = useSyncExternalStore(subscribeLogsCb, getLogCountsSnapshot);

  const [railTab, setRailTab] = useState<RailTab>("effects");
  const [activeCategory, setActiveCategory] = useState<StudioCategoryTabId>("viral");
  const [searchQuery, setSearchQuery] = useState("");
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [favorites, setFavorites] = useState<Set<string>>(() => new Set(getFavorites()));
  const [recentIds, setRecentIds] = useState<string[]>(() => getRecents());
  const [selectedEffectId, setSelectedEffectId] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ done: number; total: number } | null>(null);
  const [exporting, setExporting] = useState(false);
const FX_TARGET_STORAGE_KEY = "insane-fx.preferredTarget";
const FX_EXPORT_DIR_STORAGE_KEY = "insane-fx.lastExportDir";

function loadStoredTarget(): NleMode | null {
  try {
    const raw = window.localStorage.getItem(FX_TARGET_STORAGE_KEY);
    if (
      raw === "FilmCraft" ||
      raw === "Concat" ||
      raw === "Universal" ||
      raw === "Premiere" ||
      raw === "Kdenlive" ||
      raw === "CapCut" ||
      raw === "FilmForth" ||
      raw === "AfterEffects"
    ) {
      return raw;
    }
  } catch {
    /* ignore storage errors */
  }
  return null;
}

function saveStoredExportDir(filePath: string): void {
  try {
    const dir = filePath.replace(/[\\/][^\\/]+$/, "");
    if (dir) window.localStorage.setItem(FX_EXPORT_DIR_STORAGE_KEY, dir);
  } catch {
    /* ignore storage errors */
  }
}

  const [nleMode, setNleModeState] = useState<NleMode>(() => loadStoredTarget() ?? getNleMode());
  const manualModeOverrideRef = useRef(loadStoredTarget() !== null);
  const [filmcraftLive, setFilmcraftLive] = useState<boolean | null>(null);
  const [hostContext, setHostContext] = useState<FilmCraftContextSnapshot>({
    live: false,
    sequenceName: null,
    fps: 30,
    width: 1920,
    height: 1080,
    selectedClip: null,
    selectedClipName: null,
    playheadSec: 0,
  });
  const [cacheStats, setCacheStats] = useState<FxCacheStats | null>(null);
  const [reducedFlash, setReducedFlash] = useState(false);
  const [applyPosition, setApplyPosition] = useState<ApplyPosition>("playhead");
  const [perPresetOverrides, setPerPresetOverrides] = useState<Record<string, PerPresetOverride>>({});
  const perPresetOverridesRef = useRef<Record<string, PerPresetOverride>>({});
  const [fcDragState, setFcDragState] = useState<{
    effect: EffectEntry;
    x: number;
    y: number;
    overFilmCraft: boolean;
  } | null>(null);
  const fcDraggingActiveRef = useRef(false);
  const fcDragPollAtRef = useRef(0);
  const [userPresets, setUserPresets] = useState<EffectEntry[]>([]);
  const [toast, setToast] = useState<{
    id: number;
    message: string;
    tone: "ok" | "warn" | "error";
  } | null>(null);
  const [appliedFilmcraft, setAppliedFilmcraft] = useState<AppliedFilmCraftEntry[]>([]);
  const [previewMode, setPreviewModeState] = useState<PreviewBgMode>("reference");
  const searchRef = useRef<HTMLInputElement>(null);
  const lastSnapshotRef = useRef(0);
  const [workspaceState, setWorkspaceState] = useState<WorkspaceStateSnapshot>({});
  const workspaceLoadedRef = useRef(false);
  const workspaceSaveTimerRef = useRef<number | null>(null);

  const [selectedTweak, setSelectedTweak] = useState<EffectEntry | null>(
    () => P0_P1_EFFECT_ENTRIES[0] ?? ALL_EFFECTS.blur_gaussian ?? null
  );

  const activePresetConfig = useMemo(
    () =>
      selectedTweak
        ? resolvePresetApplyConfig(selectedTweak, perPresetOverrides, reducedFlash, applyPosition)
        : null,
    [selectedTweak, perPresetOverrides, reducedFlash, applyPosition]
  );

  const updateScopedPresetOverride = useCallback(
    (effectId: string, updater: (prev: PerPresetOverride) => PerPresetOverride) => {
      setPerPresetOverrides((prev) => {
        const nextEntry = updater(prev[effectId] ?? {});
        const nextMap = { ...prev, [effectId]: nextEntry };
        perPresetOverridesRef.current = nextMap;
        return nextMap;
      });
    },
    []
  );

  const refreshCacheStats = useCallback(async () => {
    const s = await getCacheStats();
    if (s) setCacheStats(s);
  }, []);

  const scheduleWorkspaceSave = useCallback((nextState: WorkspaceStateSnapshot) => {
    if (!isDesktop() || !workspaceLoadedRef.current) return;
    if (workspaceSaveTimerRef.current !== null) window.clearTimeout(workspaceSaveTimerRef.current);
    workspaceSaveTimerRef.current = window.setTimeout(() => {
      void saveWorkspaceState({
        ...nextState,
        version: 1,
        updatedAt: new Date().toISOString(),
      });
    }, 350);
  }, []);

  const patchWorkspaceState = useCallback(
    (patch: Partial<WorkspaceStateSnapshot>) => {
      setWorkspaceState((prev) => {
        const next = { ...prev, ...patch };
        scheduleWorkspaceSave(next);
        return next;
      });
    },
    [scheduleWorkspaceSave]
  );

  const selectNleMode = useCallback(
    (mode: NleMode, manual = true) => {
      if (manual) {
        manualModeOverrideRef.current = true;
        try {
          window.localStorage.setItem(FX_TARGET_STORAGE_KEY, mode);
        } catch {
          /* ignore */
        }
      }
      setAdapterNleMode(mode);
      setNleModeState(mode);
      patchWorkspaceState({ nleMode: mode });
      logEvent("info", "ui", `selectNleMode -> ${mode}`);
    },
    [patchWorkspaceState]
  );

  useEffect(() => {
    if (!isDesktop()) return;
    let cancelled = false;
    void (async () => {
      const [prefs, rawUserPresets, savedWs, stats] = await Promise.all([
        loadFxPreferences(),
        listUserPresets(),
        loadWorkspaceState(),
        getCacheStats(),
      ]);
      if (cancelled) return;
      if (stats) setCacheStats(stats);
      if (prefs) {
        if (Array.isArray(prefs.favorites) && prefs.favorites.length > 0) {
          setFavorites((prev) => new Set([...prev, ...prefs.favorites]));
        }
        if (Array.isArray(prefs.recents) && prefs.recents.length > 0) {
          setRecentIds((prev) => Array.from(new Set([...prefs.recents, ...prev])).slice(0, 24));
        }
        if (typeof prefs.reducedFlash === "boolean") setReducedFlash(prefs.reducedFlash);
      }
      if (Array.isArray(rawUserPresets) && rawUserPresets.length > 0) {
        setUserPresets(rawUserPresets.map((r) => presetToEffectEntry(migratePreset(r))));
      }
      if (savedWs && typeof savedWs === "object") {
        setWorkspaceState(savedWs);
        if (
          typeof savedWs.activeTab === "string" &&
          (savedWs.activeTab === "effects" ||
            savedWs.activeTab === "animations" ||
            savedWs.activeTab === "templates" ||
            savedWs.activeTab === "looks")
        ) {
          setRailTab(savedWs.activeTab as RailTab);
        }
        if (
          !loadStoredTarget() &&
          (savedWs.nleMode === "FilmCraft" ||
            savedWs.nleMode === "Concat" ||
            savedWs.nleMode === "Universal" ||
            savedWs.nleMode === "Premiere" ||
            savedWs.nleMode === "Kdenlive" ||
            savedWs.nleMode === "CapCut" ||
            savedWs.nleMode === "FilmForth" ||
            savedWs.nleMode === "AfterEffects")
        ) {
          setAdapterNleMode(savedWs.nleMode);
          setNleModeState(savedWs.nleMode);
        }
      }
      workspaceLoadedRef.current = true;
    })();
    return () => {
      cancelled = true;
      if (workspaceSaveTimerRef.current !== null) window.clearTimeout(workspaceSaveTimerRef.current);
    };
  }, []);

  const persistPrefs = useCallback(
    (nextFavs: Set<string>, nextRecents: string[], nextReducedFlash: boolean) => {
      void saveFxPreferences({
        favorites: Array.from(nextFavs),
        recents: nextRecents.slice(0, 24),
        reducedFlash: nextReducedFlash,
      });
    },
    []
  );

  // Poll FilmCraft context (8s idle TTL cache in Rust) & auto-switch to FilmCraft Live on connect.
  useEffect(() => {
    if (!isDesktop()) return;
    let timer: number | null = null;
    const poll = async () => {
      try {
        const ctx = await filmcraftContext();
        if (ctx) {
          const live = Boolean(ctx.live);
          setFilmcraftLive(live);
          setHostContext(ctx);
          if (live && !manualModeOverrideRef.current && getNleMode() !== "FilmCraft") {
            setAdapterNleMode("FilmCraft");
            setNleModeState("FilmCraft");
          }
        } else {
          setFilmcraftLive(false);
        }
      } catch {
        setFilmcraftLive(false);
      }
      timer = window.setTimeout(poll, 8000);
    };
    void poll();
    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const setPreviewMode = useCallback((mode: PreviewBgMode) => {
    setPreviewModeState(mode);
    logEvent("info", "ui", `setPreviewMode -> ${mode}`);
  }, []);

  const fps = hostContext.fps || doc.fps || 30;
  const durationFrames = Math.max(1, doc.durationFrames ?? 90);

  useEffect(() => {
    try {
      installTestHooks();
    } catch (err) {
      console.warn("installTestHooks failed:", err);
    }
  }, []);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (t: number) => {
      const dt = t - last;
      last = t;
      setFrame((f) => (f + (dt * fps) / 1000) % Math.max(2, durationFrames));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, fps, durationFrames]);

  const selectedLayer = useMemo(() => {
    const id = doc.selectedLayerId;
    return (id ? doc.layers.find((l) => l.id === id) : undefined) ?? doc.layers[0] ?? null;
  }, [doc]);

  const selectedEffect = useMemo(() => {
    if (!selectedLayer) return null;
    const byId = selectedEffectId ? selectedLayer.effects.find((e) => e.id === selectedEffectId) : undefined;
    return byId ?? selectedLayer.effects[0] ?? null;
  }, [selectedLayer, selectedEffectId]);

  const selectedCatalogEffect = useMemo(() => {
    if (selectedTweak) return selectedTweak;
    if (!selectedEffect) return null;
    return (
      ALL_EFFECTS[selectedEffect.effectId] ??
      P0_P1_EFFECT_ENTRIES.find((e) => e.id === selectedEffect.effectId) ??
      userPresets.find((e) => e.id === selectedEffect.effectId) ??
      null
    );
  }, [selectedTweak, selectedEffect, userPresets]);

  const handleHover = useCallback((id: string | null) => {
    try {
      setHoverPreview(id);
    } catch {
      /* hover must never throw */
    }
  }, []);

  const showToast = useCallback((message: string, tone: "ok" | "warn" | "error" = "ok") => {
    setToast({ id: Date.now(), message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const openTweak = useCallback((effect: EffectEntry) => {
    logEvent("info", "ui", `Click effect card '${effect.name}' (${effect.id})`);
    setSelectedTweak(effect);
    const p = effectToPresetDefinition(effect);
    const isAnimatedMotion =
      isFilmCraftRecipe(effect.id) ||
      Boolean(mapToFilmCraftTransition(effect.id)) ||
      p.category.includes("transition") ||
      p.category.includes("motion") ||
      p.category.startsWith("viral_");
    if (isAnimatedMotion) {
      setFrame(0);
      setPlaying(true);
    }
    const layer = store.getState().layers.find((l) => l.id === store.getState().selectedLayerId);
    const existing = layer?.effects.find((e) => e.effectId === effect.id);
    if (existing) setSelectedEffectId(existing.id);
  }, []);

  const buildCurrentSliders = useCallback(
    (effect: EffectEntry) =>
      resolvePresetApplyConfig(effect, perPresetOverridesRef.current, reducedFlash, applyPosition).sliders,
    [reducedFlash, applyPosition]
  );

  const recordApplied = useCallback(
    (
      effect: EffectEntry,
      items: Array<{ clip: number | string; effect: string; index: number }>,
      isRecipe = false,
      midpointSec?: number,
      clipName?: string | null
    ) => {
      if (items.length === 0) return;
      if (isRecipe && items.length > 1) {
        const removable = items
          .filter((it) => Number(it.index) >= 0)
          .map((it) => ({ effect: it.effect || effect.id, index: Number(it.index) }));
        const maxIdx = removable.reduce((m, it) => Math.max(m, it.index), -1);
        const grouped: AppliedFilmCraftEntry = {
          uid: `${Date.now()}-recipe-${items[0]!.clip}`,
          effectId: effect.id,
          name: `${effect.name} (${removable.length} fx)`,
          filmcraftEffect: removable.map((r) => r.effect).join("+") || effect.id,
          clipId: String(items[0]!.clip),
          clipName,
          index: maxIdx,
          indices: removable,
          midpointSec,
          appliedAt: Date.now(),
          recipe: true,
        };
        setAppliedFilmcraft((prev) => [grouped, ...prev].slice(0, 25));
        return;
      }
      const added: AppliedFilmCraftEntry[] = items.map((item, idx) => ({
        uid: `${Date.now()}-${idx}-${item.clip}-${item.index}`,
        effectId: effect.id,
        name: effect.name,
        filmcraftEffect: item.effect || effect.id,
        clipId: String(item.clip),
        clipName,
        index: Number(item.index),
        midpointSec,
        appliedAt: Date.now(),
        recipe: isRecipe,
      }));
      setAppliedFilmcraft((prev) => [...added, ...prev].slice(0, 25));
    },
    []
  );

  const applyEffect = useCallback(
    (effect: EffectEntry) => {
      if (!selectedLayer) return;
      const res = dispatchCommand({
        type: "apply_effect",
        effectId: effect.id,
        name: effect.name,
        params: paramTracksForEffect(effect),
      });
      if (res.ok) {
        const layer = store.getState().layers.find((l) => l.id === selectedLayer.id);
        const applied = layer?.effects?.[layer.effects.length - 1];
        if (applied) setSelectedEffectId(applied.id);
      }
      const nextRecents = [effect.id, ...recentIds.filter((id) => id !== effect.id)].slice(0, 24);
      setRecentIds(nextRecents);
      try {
        pushRecent(effect.id);
      } catch {
        /* ignore */
      }
      persistPrefs(favorites, nextRecents, reducedFlash);
      openTweak(effect);
    },
    [selectedLayer, recentIds, favorites, reducedFlash, persistPrefs, openTweak]
  );

  const handleApplyToFilmCraft = useCallback(
    async (effect: EffectEntry) => {
      applyEffect(effect);
      const resolved = resolvePresetApplyConfig(
        effect,
        perPresetOverridesRef.current,
        reducedFlash,
        applyPosition
      );
      const { sliders, durationSec: dur, easing: ease, intensity } = resolved;

      try {
        if (isFilmCraftRecipe(effect.id)) {
          logEvent(
            "info",
            "filmcraft",
            `[ACTION] Applying keyframe recipe ${effect.id} (${dur}s, ${ease}, sliders=${JSON.stringify(sliders)})`
          );
          const res = await filmcraftApplyRecipe({
            recipeId: effect.id,
            clipIds: hostContext.selectedClip ? [hostContext.selectedClip] : null,
            durationSec: dur,
            easing: ease,
            intensity,
            reducedFlash,
            applyPosition,
            sliders,
          });
          const actualClipId = res?.clipId ?? (res?.applied?.[0]?.clip ? String(res.applied[0].clip) : null) ?? hostContext.selectedClip ?? "active";
          const actualClipName = res?.clipName ?? hostContext.selectedClipName;
          const midSec = typeof res?.effectMidSec === "number" ? res.effectMidSec : undefined;
          recordApplied(effect, res?.applied ?? [], true, midSec, actualClipName);
          if (actualClipId !== "active") {
            setHostContext((prev) => ({
              ...prev,
              selectedClip: actualClipId,
              selectedClipName: actualClipName ?? prev.selectedClipName,
              playheadSec: midSec ?? prev.playheadSec,
            }));
          }
          const clipLabel = actualClipName ? `"${actualClipName}" (${actualClipId})` : `clip ${actualClipId}`;
          const msg = `✓ Applied ${effect.name} (${res?.keyframesWritten ?? 0} keyframes, 0 B .mov) to ${clipLabel}${res?.verifiedApplied === false ? " [unverified]" : ""}`;
          logEvent("info", "filmcraft", `[OK] ${msg}`);
          setStatus(msg);
          showToast(msg, "ok");
          return;
        }

        const mapped = mapToFilmCraftEffect(effect.id);
        if (mapped) {
          logEvent("info", "filmcraft", `[ACTION] Applying ${effect.id} -> ${mapped} with sliders`);
          const res = await filmcraftEffectsApplyWithSliders(
            effect.id,
            sliders,
            hostContext.selectedClip ? [hostContext.selectedClip] : null
          );
          const actualClipId = res?.clipId ?? (res?.applied?.[0]?.clip ? String(res.applied[0].clip) : null) ?? hostContext.selectedClip ?? "active";
          const actualClipName = res?.clipName ?? hostContext.selectedClipName;
          const midSec = typeof res?.effectMidSec === "number" ? res.effectMidSec : undefined;
          recordApplied(effect, res?.applied ?? [], false, midSec, actualClipName);
          if (actualClipId !== "active") {
            setHostContext((prev) => ({
              ...prev,
              selectedClip: actualClipId,
              selectedClipName: actualClipName ?? prev.selectedClipName,
              playheadSec: midSec ?? prev.playheadSec,
            }));
          }
          const clipLabel = actualClipName ? `"${actualClipName}" (${actualClipId})` : `clip ${actualClipId}`;
          const msg = `✓ Applied ${effect.name} (${mapped}) to ${clipLabel}${res?.paramsApplied ? ` · ${res.paramsApplied} params synced` : ""}`;
          logEvent("info", "filmcraft", `[OK] ${msg}`);
          setStatus(msg);
          showToast(msg, "ok");
          return;
        }

        const msg = `${effect.name} has no native FilmCraft effect — baking onto selected clip…`;
        logEvent("info", "filmcraft", msg);
        setStatus(msg);
        const baked = await filmcraftBakeToClip({
          effectId: effect.id,
          sliders,
          clipId: hostContext.selectedClip,
          clipPath: selectedLayer?.srcPath ?? null,
        });
        await refreshCacheStats();
        const doneMsg = `✓ Baked ${effect.name} -> ${baked.path}${baked.imported ? " (imported to FilmCraft)" : ""}`;
        setStatus(doneMsg);
        showToast(doneMsg, "ok");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logEvent("error", "filmcraft", `[ERROR] Apply ${effect.id} failed: ${msg}`);
        setStatus(msg);
        showToast(msg, "error");
      }
    },
    [
      applyEffect,
      hostContext.selectedClip,
      hostContext.selectedClipName,
      reducedFlash,
      selectedLayer?.srcPath,
      applyPosition,
      recordApplied,
      refreshCacheStats,
      showToast,
    ]
  );

  const handleRemoveFromFilmCraft = useCallback(
    async (item: AppliedFilmCraftEntry) => {
      const toRemove = (item.indices && item.indices.length > 0
        ? [...item.indices].sort((a, b) => b.index - a.index).map((r) => r.index)
        : item.index >= 0
          ? [item.index]
          : []
      ).filter((idx) => idx >= 0);
      if (toRemove.length === 0) return;
      logEvent("info", "filmcraft", `[ACTION] Removing ${item.filmcraftEffect} from clip ${item.clipId} (indices=${toRemove.join(",")})`);
      try {
        for (const idx of toRemove) {
          await filmcraftEffectsRemove(item.clipId, idx);
        }
        setAppliedFilmcraft((prev) =>
          prev
            .filter((entry) => entry.uid !== item.uid)
            .map((entry) => {
              if (entry.clipId !== item.clipId) return entry;
              let shifted = entry.index;
              for (const removedIdx of toRemove) {
                if (shifted > removedIdx) shifted -= 1;
              }
              return { ...entry, index: shifted };
            })
        );
        const msg = `Removed ${item.name} from clip ${item.clipId}`;
        setStatus(msg);
        showToast(msg, "ok");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logEvent("error", "filmcraft", `[ERROR] Remove ${item.name} failed: ${msg}`);
        showToast(msg, "error");
      }
    },
    [showToast]
  );

  const handleBakeToClip = useCallback(
    async (effect: EffectEntry) => {
      openTweak(effect);
      const sliders = buildCurrentSliders(effect);
      if (isDesktop()) {
        try {
          const baked = await filmcraftBakeToClip({
            effectId: effect.id,
            sliders,
            clipId: hostContext.selectedClip,
            clipPath: selectedLayer?.srcPath ?? null,
          });
          await refreshCacheStats();
          const msg = `✓ Baked ${effect.name} -> ${baked.path}`;
          setStatus(msg);
          showToast(msg, "ok");
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setStatus(msg);
          showToast(msg, "warn");
          return;
        }
      }
      const msg = `Click "Import Video/Image" in Tools or connect FilmCraft to bake ${effect.name}`;
      setStatus(msg);
      showToast(msg, "warn");
    },
    [openTweak, buildCurrentSliders, hostContext.selectedClip, selectedLayer?.srcPath, refreshCacheStats, showToast]
  );

  const handleApplyToClipTarget = useCallback(
    (effect: EffectEntry) => {
      if (nleMode === "Concat") {
        const blend = recommendedBlendMode(effect);
        void exportEffect(effect, buildCurrentSliders(effect))
          .then(async (p) => {
            saveStoredExportDir(p);
            await refreshCacheStats();
            const imp = await concatImportMedia(p);
            const msg = imp.imported
              ? `✓ Sent to Concat (Blend: ${blend}) -> ${p}`
              : `✓ Concat overlay ready (Blend: ${blend}) -> ${p}`;
            setStatus(msg);
            showToast(msg, "ok");
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            setStatus(msg);
            showToast(msg, "error");
          });
        return;
      }
      if (nleMode === "AfterEffects") {
        const resolved = resolvePresetApplyConfig(
          effect,
          perPresetOverridesRef.current,
          reducedFlash,
          applyPosition
        );
        const blend = recommendedBlendMode(effect);
        void aeApplyEffect(effect, resolved.sliders, resolved.durationSec, fps)
          .then((res) => {
            const msg = res.executed
              ? `✓ Applied ${effect.name} in After Effects (Blend: ${res.blendMode})`
              : `✓ AE .jsx ready (Blend: ${blend}) -> ${res.scriptPath}`;
            setStatus(msg);
            showToast(msg, "ok");
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            setStatus(msg);
            showToast(msg, "error");
          });
        return;
      }
      if (filmcraftLive) {
        void handleApplyToFilmCraft(effect);
      } else if (isPlayableFileDraggable(effect, nleMode) && isDesktop()) {
        void exportEffect(effect, buildCurrentSliders(effect)).then(async (p) => {
          await refreshCacheStats();
          const msg = `✓ Rendered ${effect.name} -> ${p}`;
          setStatus(msg);
          showToast(msg, "ok");
        });
      } else {
        void handleBakeToClip(effect);
      }
    },
    [nleMode, fps, reducedFlash, applyPosition, filmcraftLive, handleApplyToFilmCraft, handleBakeToClip, buildCurrentSliders, refreshCacheStats, showToast]
  );

  const handleApplyToCutTarget = useCallback(
    async (effect: EffectEntry) => {
      const tr = mapToFilmCraftTransition(effect.id);
      const resolved = resolvePresetApplyConfig(
        effect,
        perPresetOverridesRef.current,
        reducedFlash,
        applyPosition
      );
      if (filmcraftLive && tr) {
        try {
          await filmcraftApplyTransition({
            transitionId: effect.id,
            clipId: hostContext.selectedClip,
            durationSec: resolved.durationSec,
            edge: "in",
          });
          const msg = `✓ Applied transition '${tr}' to FilmCraft clip ${hostContext.selectedClip ?? "active"}`;
          setStatus(msg);
          showToast(msg, "ok");
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (isFilmCraftRecipe(effect.id)) {
            await handleApplyToFilmCraft(effect);
            return;
          }
          showToast(msg, "error");
          return;
        }
      }
      await handleApplyToFilmCraft(effect);
    },
    [filmcraftLive, hostContext.selectedClip, reducedFlash, applyPosition, handleApplyToFilmCraft, showToast]
  );

  const handleApplyToPlayheadTarget = useCallback(
    async (effect: EffectEntry) => {
      if (!isPlayableFileDraggable(effect, nleMode)) {
        const msg = `${effect.name} is a pixel filter — Blank-Overlay Rule blocks empty .mov export`;
        setStatus(msg);
        showToast(msg, "warn");
        return;
      }
      try {
        const path = await exportEffect(effect, buildCurrentSliders(effect));
        await refreshCacheStats();
        if (filmcraftLive) {
          await filmcraftPlaceProresOverlay(path, hostContext.playheadSec || 0);
          const msg = `✓ Placed ${effect.name} ProRes 4444 .mov at ${(hostContext.playheadSec || 0).toFixed(1)}s`;
          setStatus(msg);
          showToast(msg, "ok");
        } else {
          const msg = `✓ Exported ProRes 4444 .mov -> ${path}`;
          setStatus(msg);
          showToast(msg, "ok");
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStatus(msg);
        showToast(msg, "error");
      }
    },
    [nleMode, filmcraftLive, hostContext.playheadSec, buildCurrentSliders, refreshCacheStats, showToast]
  );

  const handleJumpToFilmCraftEffect = useCallback(
    async (item: AppliedFilmCraftEntry) => {
      if (typeof item.midpointSec !== "number") return;
      logEvent("info", "ui", `Click Jump to Effect '${item.name}' -> ${item.midpointSec.toFixed(2)}s`);
      try {
        await filmcraftPlayheadSet(item.midpointSec);
        setHostContext((prev) => ({ ...prev, playheadSec: item.midpointSec! }));
        showToast(`▶ Playhead moved to ${item.midpointSec.toFixed(2)}s (${item.name})`, "ok");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logEvent("warn", "filmcraft", `Jump playhead failed: ${msg}`);
        showToast(msg, "warn");
      }
    },
    [showToast]
  );

  const handleDragStart = useCallback(
    (effect: EffectEntry): Promise<void> =>
      (async () => {
        if (!isPlayableFileDraggable(effect, nleMode)) {
          logEvent(
            "info",
            "ui",
            `Drag attempted on native/keyframe card '${effect.id}' (mode=${nleMode}, reason=native_one_click_only)`
          );
          const msg = "Native FilmCraft effects apply with 1 click — click ⚡ Apply to Clip (or double-click card)";
          setStatus(msg);
          showToast(msg, "warn");
          return;
        }
        logEvent("info", "ui", `Drag started on playable overlay '${effect.id}' (mode=${nleMode})`);
        try {
          showToast("Ready to drop overlay into editor", "ok");
          const path = await startNativeDrag(effect, buildCurrentSliders(effect));
          await refreshCacheStats();
          setStatus(`Drag file: ${path}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logEvent("warn", "ui", `Drag blocked/failed for '${effect.id}': ${msg}`);
          setStatus(msg);
          showToast(msg, "warn");
        }
      })(),
    [nleMode, buildCurrentSliders, refreshCacheStats, showToast]
  );

  const handleFilmCraftDragStart = useCallback(
    (effect: EffectEntry, x: number, y: number) => {
      fcDraggingActiveRef.current = true;
      fcDragPollAtRef.current = 0;
      setFcDragState({ effect, x, y, overFilmCraft: false });
      logEvent("info", "ui", `Drag started on FilmCraft card '${effect.id}' (mode=${nleMode})`);
      void checkCursorOverFilmCraft().then((hit) => {
        if (!fcDraggingActiveRef.current) return;
        setFcDragState((prev) =>
          prev && prev.effect.id === effect.id ? { ...prev, overFilmCraft: hit.overFilmCraft } : prev
        );
      });
    },
    [nleMode]
  );

  const handleFilmCraftDragMove = useCallback((x: number, y: number) => {
    setFcDragState((prev) => (prev ? { ...prev, x, y } : prev));
    const now = performance.now();
    if (now - fcDragPollAtRef.current < 75) return;
    fcDragPollAtRef.current = now;
    void checkCursorOverFilmCraft().then((hit) => {
      if (!fcDraggingActiveRef.current) return;
      setFcDragState((prev) => (prev ? { ...prev, overFilmCraft: hit.overFilmCraft } : prev));
    });
  }, []);

  const handleFilmCraftDragEnd = useCallback(
    (effect: EffectEntry, _x: number, _y: number, cancelled: boolean) => {
      fcDraggingActiveRef.current = false;
      setFcDragState(null);
      if (cancelled) {
        logEvent("info", "ui", `Drag cancelled outside FilmCraft (${effect.id})`);
        return;
      }
      void (async () => {
        const hit = await checkCursorOverFilmCraft();
        if (hit.overFilmCraft) {
          logEvent("info", "ui", `Dropped '${effect.id}' onto FilmCraft window -> applied`);
          await handleApplyToFilmCraft(effect);
        } else {
          logEvent("info", "ui", `Drag cancelled outside FilmCraft (${effect.id})`);
        }
      })();
    },
    [handleApplyToFilmCraft]
  );

  const handleCopyFile = useCallback(async (effect: EffectEntry) => {
    try {
      const path = await exportEffect(effect, defaultSliders(effect));
      await refreshCacheStats();
      await copyFilePath(path);
      setStatus(`Copied: ${path}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }, [refreshCacheStats]);

  const handleRevealFile = useCallback(async (effect: EffectEntry) => {
    try {
      const path = await exportEffect(effect, defaultSliders(effect));
      await refreshCacheStats();
      await revealInExplorer(path);
      setStatus(`Revealed: ${path}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }, [refreshCacheStats]);

  const handleHoverWarm = useCallback((effect: EffectEntry) => {
    void prewarmEffect(effect, defaultSliders(effect));
  }, []);

  const handleClearCache = useCallback(async () => {
    try {
      const stats = await clearAllCache();
      if (stats) setCacheStats(stats);
      const msg = "✓ Cleared render & thumbnail disk cache (0 MB)";
      setStatus(msg);
      showToast(msg, "ok");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    }
  }, [showToast]);

  const handleSaveUserPreset = useCallback(
    async (effect: EffectEntry) => {
      const resolved = resolvePresetApplyConfig(
        effect,
        perPresetOverridesRef.current,
        reducedFlash,
        applyPosition
      );
      const base = effectToPresetDefinition(effect);
      const nextId = `user_${effect.id}_${Date.now().toString(36).slice(-4)}`;
      const mergedParams: Record<string, (typeof base.parameters)[string]> = {};
      for (const [k, def] of Object.entries(base.parameters)) {
        const liveVal = resolved.sliders[k] ?? selectedEffect?.params[k]?.value;
        mergedParams[k] = { ...def, default: typeof liveVal === "number" ? liveVal : def.default };
      }
      const nextPreset = {
        ...base,
        id: nextId,
        name: `${effect.name} (Custom)`,
        version: 1 as const,
        durationSeconds: resolved.durationSec,
        easing: resolved.easing,
        parameters: mergedParams,
        license: "user-custom",
      };
      await saveUserPreset(nextPreset as unknown as Record<string, unknown>);
      setUserPresets((prev) => [presetToEffectEntry(nextPreset), ...prev]);
      const msg = `✓ Saved "${nextPreset.name}"`;
      setStatus(msg);
      showToast(msg, "ok");
    },
    [reducedFlash, applyPosition, selectedEffect, showToast]
  );

  const toggleFavorite = useCallback(
    (id: string) => {
      try {
        persistFavorite(id);
      } catch {
        /* ignore */
      }
      setFavorites((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        persistPrefs(next, recentIds, reducedFlash);
        return next;
      });
    },
    [recentIds, reducedFlash, persistPrefs]
  );

  const applyTemplate = useCallback(
    (template: FxTemplate, values: Record<string, string | number>) => {
      if (!selectedLayer) return;
      for (const id of template.effectIds) {
        const effect = ALL_EFFECTS[id];
        if (!effect) continue;
        dispatchCommand({ type: "apply_effect", effectId: effect.id, name: effect.name, params: paramTracksForEffect(effect) });
      }
      void values;
      setStatus(`Applied template: ${template.name}`);
    },
    [selectedLayer]
  );

  const sliderLogTimerRef = useRef<number | null>(null);
  const setParam = useCallback(
    (key: string, value: number) => {
      const targetId = selectedTweak?.id;
      if (targetId) {
        updateScopedPresetOverride(targetId, (prev) => ({
          ...prev,
          sliders: { ...(prev.sliders ?? {}), [key]: value },
        }));
      }
      if (selectedEffect) {
        dispatchCommand({ type: "set_param", effectInstanceId: selectedEffect.id, paramKey: key, value });
      }
      if (sliderLogTimerRef.current !== null) window.clearTimeout(sliderLogTimerRef.current);
      sliderLogTimerRef.current = window.setTimeout(() => {
        logEvent("info", "ui", `Slider '${key}' -> ${value}`);
      }, 180);
    },
    [selectedTweak?.id, selectedEffect, updateScopedPresetOverride]
  );

  const addKeyframe = useCallback(
    (key: string, value: number) => {
      if (!selectedEffect) return;
      dispatchCommand({ type: "add_keyframe", effectInstanceId: selectedEffect.id, paramKey: key, frame: Math.round(frame), value });
      setTimelineOpen(true);
    },
    [selectedEffect, frame]
  );

  const resetParam = useCallback(() => {
    if (selectedEffect) dispatchCommand({ type: "reset_effect", effectInstanceId: selectedEffect.id });
    if (selectedTweak) {
      setPerPresetOverrides((prev) => {
        const next = { ...prev };
        delete next[selectedTweak.id];
        perPresetOverridesRef.current = next;
        return next;
      });
      openTweak(selectedTweak);
    }
  }, [selectedEffect, selectedTweak, openTweak]);

  const setEasing = useCallback((key: TimelineKey, interp: Interp) => {
    dispatchCommand({ type: "set_keyframe_interp", effectInstanceId: key.effectInstanceId, paramKey: key.paramKey, keyframeId: key.id, interp });
  }, []);

  const saveAnimatedPreset = useCallback(() => {
    const state = store.getState();
    void saveLook(`${selectedCatalogEffect?.name ?? "Look"} (animated)`, state).then(() => {
      setRailTab("looks");
      setStatus("Saved animated preset to Looks.");
    });
  }, [selectedCatalogEffect]);

  const applyDocument = useCallback((next: DocumentState) => {
    resetDocument(next);
    setStatus("Restored snapshot.");
  }, []);

  const runExport = useCallback(
    async (sel: ExportSelection) => {
      setExporting(true);
      setExportProgress({ done: 0, total: 1 });
      try {
        const activeEffect = selectedCatalogEffect ?? ALL_EFFECTS.blur_gaussian;
        const sliders = buildCurrentSliders(activeEffect);
        if (sel.format === "cube") {
          const path = await bridgeExportLut(activeEffect, sliders, sel.fps);
          saveStoredExportDir(path);
          setStatus(`LUT exported: ${path}`);
        } else if (sel.format === "mlt") {
          const path = await bridgeExportMlt(activeEffect, sliders, sel.fps);
          saveStoredExportDir(path);
          setStatus(`MLT exported: ${path}`);
        } else if (sel.format === "prfpset") {
          const path = await materializeNleArtifact(activeEffect, sliders, "Premiere", "prfpset", sel.fps);
          saveStoredExportDir(path);
          setStatus(`Preset exported: ${path}`);
        } else {
          const opts: CompositionExportOptions = {
            format: sel.format,
            durationSeconds: sel.duration,
            fps: sel.fps,
            quality: sel.quality,
            name: sel.name,
            alpha: sel.format === "webm" || sel.format === "mov",
            backgroundMode: sel.format === "mp4" && sel.blackBackground ? "black" : undefined,
          };
          const result = await exportComposition(store.getState(), opts, (done, total) => setExportProgress({ done, total }));
          saveStoredExportDir(result.path);
          setStatus(`Exported ${result.frames} frames: ${result.path}`);
        }
        await refreshCacheStats();
      } catch (err) {
        setStatus(`Export failed: ${String(err)}`);
      } finally {
        setExporting(false);
        setExportProgress(null);
        setExportOpen(false);
      }
    },
    [selectedCatalogEffect, buildCurrentSliders, refreshCacheStats]
  );

  useEffect(() => {
    const now = Date.now();
    if (now - lastSnapshotRef.current < 1200) return;
    lastSnapshotRef.current = now;
    void saveHistory("Auto snapshot", doc).catch((): undefined => undefined);
  }, [doc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setRailTab("effects");
        requestAnimationFrame(() => searchRef.current?.focus());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---- Phase B automation hooks (verify-nle-matrix / live checks) ---- */
  useEffect(() => {
    const api = {
      getState: () => JSON.parse(JSON.stringify(store.getState())),
      setDocument: (next: DocumentState) => resetDocument(next),
      undoDepth: () => (window as unknown as { __fxTest?: { undoDepth(): number } }).__fxTest?.undoDepth() ?? 0,
      easingModes: () => ["linear", "sine", "ease_in_out", "bezier", "elastic"],
      setEasing: (k: TimelineKey, i: Interp) => setEasing(k, i),
      setRailTab: (t: RailTab) => setRailTab(t),
      setConsoleOpen: (v: boolean) => setConsoleOpen(v),
      isConsoleOpen: () => consoleOpen,
      getConsoleLogs: () => getLogs(),
      clearConsoleLogs: () => clearLogs(),
      setTimelineOpen: (v: boolean) => setTimelineOpen(v),
      setRecording: (_v?: boolean): void => undefined,
      applyTemplate: (id: string) => {
        const t = TEMPLATE_BY_ID[id];
        if (t) applyTemplate(t, { text: "TEST", intensity: 0.7, accent: "#4C8DFF", speed: 1 });
      },
      templates: () => Object.keys(TEMPLATE_BY_ID),
      saveAnimatedPreset,
      lottie: () => toLottieDocument(store.getState()),
      liveHash: (f: number) => frameHash(renderFrame(store.getState(), null, f, 320, 180, 620)),
      alphaCorner: (f: number) => {
        const c = renderAlphaFrame(store.getState(), f, 320, 180);
        const ctx = c.getContext("2d", { willReadFrequently: true });
        return ctx ? ctx.getImageData(0, 0, 1, 1).data[3] : -1;
      },
      cacheRoundtrip: async () => {
        const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
        const path = await cachePut("preview", "gate-asset.png", png);
        const value = await cacheGet("preview", "gate-asset.png");
        return { path, value };
      },
      resolveAsset: (p: string) => assetUrl(p),
      rendererInfo: () => rendererInfo(),
      thumbUrl: (id: string) => thumbnailUrl(id),
      bakeThumb: async (id: string) => {
        const url = await ensureThumbnail(id);
        return { url, info: rendererInfo() };
      },
      exportComposition: async (format: ExportSelection["format"], name = `gate-${format}`) => {
        const opts: CompositionExportOptions = {
          format,
          durationSeconds: 2,
          fps: 30,
          quality: "Better",
          name,
          alpha: format === "webm" || format === "mov",
        };
        const result = await exportComposition(store.getState(), opts);
        return result.path;
      },
      setFrame: (f: number) => setFrame(f),
      setPreviewMode: (m: PreviewBgMode) => setPreviewMode(m),
      getPreviewMode: () => previewMode,
      setNleMode: (m: NleMode) => selectNleMode(m),
      getNleMode: () => getNleMode(),
      bakeHaldLut: (effectId: string, params: Record<string, number> = {}, t?: number) => bakeHaldLut(effectId, params, t),
      verifyIdentityHaldWebGL: () => verifyIdentityHaldWebGL(),
      readKernelStraightRgba: (
        effectId: string,
        sourceCanvas: HTMLCanvasElement,
        t = 0.65,
        bgMode: KernelBackgroundMode = "transparent"
      ) => {
        const spec = (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[effectId];
        if (!spec) return null;
        return readKernelStraightRgba(spec, sourceCanvas, {
          t,
          phase: 0.3,
          time: 2.4,
          progress: 0.5,
          dynamicSource: true,
          backgroundMode: bgMode,
        });
      },
      renderAlphaStats: (f = 0, bgMode: "transparent" | "black" = "transparent") => {
        const c = renderAlphaFrame(store.getState(), f, 320, 180, bgMode);
        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;
        const d = ctx.getImageData(0, 0, 320, 180).data;
        let nonZeroAlpha = 0, translucent = 0, maxAlpha = 0, brightTranslucent = 0;
        for (let i = 0; i < d.length; i += 4) {
          const a = d[i + 3];
          if (a > 0) nonZeroAlpha++;
          if (a > maxAlpha) maxAlpha = a;
          if (a > 10 && a < 245) {
            translucent++;
            if (d[i] > 180 || d[i + 1] > 180 || d[i + 2] > 180) brightTranslucent++;
          }
        }
        return { width: c.width, height: c.height, cornerAlpha: d[3], nonZeroAlpha, translucent, brightTranslucent, maxAlpha };
      },
    };
    (window as unknown as { __fxB?: typeof api; __fxPhaseB?: typeof api }).__fxB = api;
    (window as unknown as { __fxPhaseB?: typeof api }).__fxPhaseB = api;
    return () => {
      delete (window as unknown as { __fxB?: typeof api }).__fxB;
      delete (window as unknown as { __fxPhaseB?: typeof api }).__fxPhaseB;
    };
  }, [setEasing, applyTemplate, saveAnimatedPreset, previewMode, selectNleMode, consoleOpen, setPreviewMode]);

  const cacheMb = cacheStats ? (cacheStats.totalBytes / (1024 * 1024)).toFixed(1) : "0.0";
  const concernsCount = getConcerns().length;

  return (
    <div style={appStyle}>
      <style>{PARAM_CSS}</style>

      {/* Compact 48px Studio Top Bar (NO Always-on-Top / Pin button) */}
      <header
        data-testid="studio-topbar"
        style={{
          height: 48,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "0 12px",
          borderBottom: `1px solid ${studio.border}`,
          background: studio.surface0,
        }}
      >
        <span data-brand="insane-effects" style={{ fontWeight: 800, fontSize: 13, letterSpacing: "0.07em", color: studio.text, whiteSpace: "nowrap" }}>
          INSANE-<span style={{ color: studio.accent }}>EFFECTS</span>
        </span>

        {/* Live Host Status Pill */}
        <button
          type="button"
          data-action="filmcraft-status"
          data-testid="host-status-bar"
          onClick={() => {
            void filmcraftContext().then((ctx) => {
              const live = Boolean(ctx?.live);
              setFilmcraftLive(live);
              if (ctx) setHostContext(ctx);
              if (live && !manualModeOverrideRef.current) selectNleMode("FilmCraft", false);
            });
          }}
          title="Refresh FilmCraft :9886 connection context"
          style={{
            height: 28,
            padding: "0 10px",
            borderRadius: 999,
            border: `1px solid ${filmcraftLive === true ? "rgba(52,211,153,0.5)" : studio.border}`,
            background: filmcraftLive === true ? "rgba(52,211,153,0.12)" : studio.surface2,
            color: filmcraftLive === true ? studio.ok : studio.muted,
            fontSize: 11,
            fontWeight: 600,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            whiteSpace: "nowrap",
          }}
        >
          <span>{filmcraftLive === true ? "🟢" : "⚪"}</span>
          <span>
            {filmcraftLive === true
              ? `FilmCraft · ${hostContext.sequenceName ?? "Active Seq"} · ${hostContext.fps || fps}fps`
              : "Offline (Export)"}
          </span>
        </button>

        {/* Clean Mode Switch + NLE target pills */}
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            borderRadius: 7,
            border: `1px solid ${studio.border}`,
            background: studio.surface1,
            padding: 2,
            gap: 2,
          }}
        >
          {(["FilmCraft", "Concat", "Universal", "Premiere", "Kdenlive", "CapCut"] as const).map((m) => {
            const active = nleMode === m;
            return (
              <button
                key={m}
                type="button"
                data-nle-mode={m}
                data-active={active ? "true" : "false"}
                onClick={() => selectNleMode(m, true)}
                title={NLE_CAPABILITIES[m].note}
                style={{
                  height: 22,
                  padding: "0 7px",
                  borderRadius: 5,
                  border: "none",
                  background: active ? studio.accent : "transparent",
                  color: active ? "#fff" : studio.muted,
                  fontSize: 10,
                  fontWeight: active ? 700 : 500,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                {m === "FilmCraft" ? "FilmCraft Live" : m === "Concat" ? "Concat" : m === "Universal" ? "Export" : m}
              </button>
            );
          })}
        </div>

        {/* Prominent Search Box */}
        <div style={{ flex: "1 1 140px", minWidth: 120, maxWidth: 300, position: "relative", overflow: "hidden" }}>
          <input
            ref={searchRef}
            data-testid="effects-search"
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (railTab !== "effects") setRailTab("effects");
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearchQuery("");
            }}
            placeholder="Search shake, whip, glitch, velocity… (Ctrl+K)"
            aria-label="Search effects"
            style={{
              boxSizing: "border-box",
              width: "100%",
              height: 30,
              borderRadius: 7,
              border: `1px solid ${searchQuery ? studio.accent : studio.border}`,
              background: studio.surface2,
              color: studio.text,
              padding: "0 26px 0 10px",
              fontSize: 11.5,
              outline: "none",
            }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              style={{
                position: "absolute",
                right: 6,
                top: 5,
                border: "none",
                background: "transparent",
                color: studio.muted,
                cursor: "pointer",
                fontSize: 12,
              }}
            >
              ✕
            </button>
          )}
        </div>

        {/* Cache Meter + Clear Cache */}
        <div
          data-testid="cache-meter"
          style={{
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            height: 28,
            padding: "0 8px",
            borderRadius: 7,
            border: `1px solid ${studio.border}`,
            background: studio.surface1,
            fontSize: 10,
            color: studio.muted,
            whiteSpace: "nowrap",
          }}
        >
          <span>Cache: {cacheMb} MB</span>
          <button
            type="button"
            data-action="clear-cache"
            onClick={() => void handleClearCache()}
            style={{
              border: "none",
              borderRadius: 4,
              background: studio.surface2,
              color: studio.text,
              fontSize: 9.5,
              fontWeight: 700,
              padding: "2px 6px",
              cursor: "pointer",
            }}
          >
            Clear
          </button>
        </div>

        {/* Compact Drawer Buttons */}
        <button
          type="button"
          onClick={() => setRailTab(railTab === "extras" ? "effects" : "extras")}
          style={{
            height: 28,
            padding: "0 9px",
            borderRadius: 7,
            border: `1px solid ${railTab === "extras" ? studio.accent : studio.border}`,
            background: railTab === "extras" ? "rgba(76,141,255,0.18)" : studio.surface2,
            color: studio.text,
            fontSize: 10.5,
            fontWeight: 600,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          Power Tools
        </button>

        <button
          type="button"
          onClick={() => {
            setRailTab("extras");
            patchWorkspaceState({ activeTab: "extras", extrasTab: "bundle" });
          }}
          style={{
            height: 28,
            padding: "0 9px",
            borderRadius: 7,
            border: `1px solid ${studio.border}`,
            background: studio.surface2,
            color: studio.cyan,
            fontSize: 10.5,
            fontWeight: 700,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          Export Bundle
        </button>

        <button
          type="button"
          data-action="toggle-console"
          data-testid="console-toggle"
          onClick={() => setConsoleOpen((v) => !v)}
          style={{
            height: 28,
            padding: "0 9px",
            borderRadius: 7,
            border: `1px solid ${consoleOpen ? studio.accent : concernsCount > 0 || logCounts.errors > 0 ? studio.danger : studio.border}`,
            background: consoleOpen ? "rgba(76,141,255,0.18)" : studio.surface2,
            color: studio.text,
            fontSize: 10.5,
            fontWeight: 600,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            whiteSpace: "nowrap",
          }}
        >
          <span>Console</span>
          {(concernsCount > 0 || logCounts.errors > 0) && (
            <span
              data-testid="status-concern-count"
              style={{
                background: studio.danger,
                color: "#fff",
                borderRadius: 999,
                padding: "0 5px",
                fontSize: 9,
                fontWeight: 700,
              }}
            >
              {concernsCount + logCounts.errors}
            </span>
          )}
        </button>
      </header>

      {/* Main 3-Pane Studio Body */}
      <div style={{ flex: 1, minHeight: 0, display: "flex", position: "relative" }}>
        {/* Compact Icon Tool Rail */}
        <nav
          data-panel="rail"
          style={{
            width: 54,
            flexShrink: 0,
            borderRight: `1px solid ${studio.border}`,
            background: studio.surface1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            paddingTop: 8,
            gap: 4,
          }}
        >
          {RAIL.map((item) => {
            const active = railTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-left-tab={item.legacy ?? item.id}
                data-rail-tab={item.id}
                aria-label={item.label}
                title={item.label}
                onClick={() => {
                  setRailTab(item.id);
                  patchWorkspaceState({ activeTab: item.id });
                }}
                style={{
                  ...railButton,
                  color: active ? studio.accent : studio.muted,
                  background: active ? "rgba(76,141,255,0.14)" : "transparent",
                }}
              >
                <Icon name={item.icon} size={17} active={active} />
                <span>{item.label}</span>
              </button>
            );
          })}
          <span style={{ flex: 1 }} />
          <button
            type="button"
            data-action="toggle-timeline"
            title="Toggle keyframe timeline"
            onClick={() => setTimelineOpen((v) => !v)}
            style={{ ...railButton, color: timelineOpen ? studio.keyframe : studio.muted }}
          >
            <Icon name="keyframe" size={17} />
            <span>Keys</span>
          </button>
        </nav>

        {/* Center Studio Stage (EffectsPanel has Left Category Rail + 3-Col Grid) */}
        <main
          data-panel="center"
          style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", minHeight: 0, position: "relative" }}
        >
          <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
            {railTab === "effects" && (
              <EffectsPanel
                scene="portrait"
                favorites={favorites}
                recentIds={recentIds}
                selectedEffectId={selectedTweak?.id ?? null}
                activeCategory={activeCategory}
                onCategoryChange={setActiveCategory}
                searchQuery={searchQuery}
                onSearchQueryChange={setSearchQuery}
                onToggleFavorite={toggleFavorite}
                onHover={handleHover}
                onApply={(eff) => handleApplyToClipTarget(eff)}
                onOpenTweak={openTweak}
                onCopyFile={handleCopyFile}
                onRevealFile={handleRevealFile}
                onDragStart={handleDragStart}
                onHoverWarm={handleHoverWarm}
                searchRef={searchRef}
                filmcraftLive={filmcraftLive === true}
                nleMode={nleMode}
                extraEffects={userPresets}
                onApplyToFilmCraft={(eff) => void handleApplyToFilmCraft(eff)}
                onBakeToClip={handleBakeToClip}
                onFilmCraftDragStart={handleFilmCraftDragStart}
                onFilmCraftDragMove={handleFilmCraftDragMove}
                onFilmCraftDragEnd={handleFilmCraftDragEnd}
              />
            )}
            {railTab === "animations" && <div style={{ flex: 1, padding: 12, overflowY: "auto" }}><AnimationsPanel onStatus={setStatus} /></div>}
            {railTab === "templates" && <div style={{ flex: 1, padding: 12, overflowY: "auto" }}><TemplatesPanel onApply={applyTemplate} /></div>}
            {railTab === "looks" && <div style={{ flex: 1, padding: 12, overflowY: "auto" }}><LooksPanel doc={doc} onApply={applyDocument} /></div>}
            {railTab === "batch" && <div style={{ flex: 1, padding: 12, overflowY: "auto" }}><BatchPanel doc={doc} onStatus={setStatus} /></div>}
            {railTab === "history" && <div style={{ flex: 1, padding: 12, overflowY: "auto" }}><HistoryPanel doc={doc} onApply={applyDocument} /></div>}
            {railTab === "extras" && (
              <div style={{ flex: 1, overflowY: "auto" }}>
                <ExtrasPanel
                  onStatus={setStatus}
                  doc={doc}
                  selectedEffect={selectedEffect}
                  frame={frame}
                  onScrub={setFrame}
                  onToggleKf={() => setTimelineOpen(true)}
                  filmcraftLive={filmcraftLive === true}
                  hostContext={hostContext}
                  workspaceState={workspaceState}
                  onWorkspacePatch={patchWorkspaceState}
                  nleMode={nleMode}
                />
              </div>
            )}
          </div>

          {status && (
            <div
              data-status-line
              style={{
                padding: "4px 12px",
                borderTop: `1px solid ${studio.border}`,
                background: studio.surface1,
                fontSize: 10,
                color: studio.muted,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {status}
            </div>
          )}

          {timelineOpen && (
            <div style={{ height: 160, flexShrink: 0, borderTop: `1px solid ${studio.border}` }}>
              <TimelinePanel
                doc={doc}
                frame={frame}
                playing={playing}
                loop={false}
                onScrub={setFrame}
                onTogglePlay={() => setPlaying((p) => !p)}
                onToggleLoop={() => undefined}
                onSetEasing={setEasing}
                onAddKeyframe={() => {
                  if (!selectedEffect) return;
                  const key = Object.keys(selectedEffect.params)[0];
                  if (key) addKeyframe(key, selectedEffect.params[key].value);
                }}
              />
            </div>
          )}

          {consoleOpen && (
            <div style={{ height: 210, flexShrink: 0, borderTop: `1px solid ${studio.border}` }}>
              <ConsolePanel onClose={() => setConsoleOpen(false)} />
            </div>
          )}

          {toast && (
            <div
              data-testid="fx-toast"
              role="status"
              style={{
                position: "absolute",
                bottom: 14,
                left: "50%",
                transform: "translateX(-50%)",
                zIndex: 40,
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 14px",
                borderRadius: 8,
                border: `1px solid ${toast.tone === "ok" ? studio.ok : toast.tone === "error" ? studio.danger : studio.amber}`,
                background: "rgba(14, 16, 20, 0.95)",
                color: studio.text,
                fontSize: 12,
                fontWeight: 600,
                boxShadow: "0 8px 24px rgba(0,0,0,0.5)",
                maxWidth: "88%",
              }}
            >
              <span>{toast.message}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                aria-label="Dismiss notification"
                style={{ border: "none", background: "transparent", color: studio.muted, cursor: "pointer" }}
              >
                ✕
              </button>
            </div>
          )}
        </main>

        {/* Right Fixed-Width Inspector */}
        <aside
          data-panel="right"
          style={{
            width: 336,
            flexShrink: 0,
            borderLeft: `1px solid ${studio.border}`,
            minHeight: 0,
          }}
        >
          <Inspector
            effect={selectedTweak}
            instance={selectedEffect}
            doc={doc}
            frame={frame}
            playing={playing}
            previewMode={previewMode}
            onPreviewModeChange={setPreviewMode}
            onTogglePlay={() => setPlaying((p) => !p)}
            onSetPlaying={setPlaying}
            fps={fps}
            nleMode={nleMode}
            filmcraftLive={filmcraftLive === true}
            selectedClipId={hostContext.selectedClip}
            selectedClipName={hostContext.selectedClipName}
            playheadSec={hostContext.playheadSec}
            applyPosition={applyPosition}
            onApplyPositionChange={setApplyPosition}
            reducedFlash={reducedFlash}
            presetDurationSec={activePresetConfig?.durationSec}
            presetEasing={activePresetConfig?.easing}
            sliderOverrides={activePresetConfig?.sliders ?? {}}
            appliedFilmcraft={appliedFilmcraft}
            onRemoveFromFilmCraft={(item) => void handleRemoveFromFilmCraft(item)}
            onJumpToEffect={(item) => void handleJumpToFilmCraftEffect(item)}
            onSliderOverrideChange={(key, value) => setParam(key, value)}
            onReducedFlashChange={(next) => {
              setReducedFlash(next);
              persistPrefs(favorites, recentIds, next);
            }}
            onPresetDurationChange={(sec) => {
              if (!selectedTweak) return;
              updateScopedPresetOverride(selectedTweak.id, (prev) => ({ ...prev, durationSec: sec }));
            }}
            onPresetEasingChange={(easing) => {
              if (!selectedTweak) return;
              updateScopedPresetOverride(selectedTweak.id, (prev) => ({ ...prev, easing }));
            }}
            onScrubFrame={setFrame}
            onApplyToClipTarget={handleApplyToClipTarget}
            onApplyToCutTarget={(eff) => void handleApplyToCutTarget(eff)}
            onApplyToPlayheadTarget={(eff) => void handleApplyToPlayheadTarget(eff)}
            onSaveUserPreset={(eff) => void handleSaveUserPreset(eff)}
            onClose={() => setSelectedTweak(null)}
            onSelectEffect={setSelectedEffectId}
            onToggleEffect={(id) => dispatchCommand({ type: "toggle_effect", effectInstanceId: id })}
            onSetParam={setParam}
            onAddKeyframe={addKeyframe}
            onResetParam={resetParam}
            onSaveAnimatedPreset={saveAnimatedPreset}
          />
        </aside>
      </div>

      <ExportModal
        open={exportOpen}
        nleMode={nleMode}
        onNleModeChange={(m) => selectNleMode(m, true)}
        progress={exporting ? exportProgress : null}
        onClose={() => (exporting ? undefined : setExportOpen(false))}
        onExport={(sel) => void runExport(sel)}
        onOpenUniversalBundle={() => {
          patchWorkspaceState({ activeTab: "extras", extrasTab: "bundle" });
          setRailTab("extras");
        }}
      />

      {fcDragState && (
        <div
          data-testid="filmcraft-drag-pill"
          data-over-filmcraft={fcDragState.overFilmCraft ? "true" : "false"}
          style={{
            position: "fixed",
            left: Math.min(window.innerWidth - 240, Math.max(8, fcDragState.x + 14)),
            top: Math.min(window.innerHeight - 44, Math.max(8, fcDragState.y + 14)),
            zIndex: 9999,
            pointerEvents: "none",
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "6px 12px",
            borderRadius: 999,
            border: `1px solid ${fcDragState.overFilmCraft ? studio.ok : studio.cyan}`,
            background: fcDragState.overFilmCraft ? "rgba(6, 78, 59, 0.95)" : "rgba(14, 18, 28, 0.95)",
            color: fcDragState.overFilmCraft ? "#A7F3D0" : "#E0F2FE",
            fontSize: 11,
            fontWeight: 700,
            boxShadow: "0 10px 26px rgba(0,0,0,0.55)",
            whiteSpace: "nowrap",
          }}
        >
          <span>⚡ {fcDragState.effect.name}</span>
          <span style={{ opacity: 0.9 }}>
            {fcDragState.overFilmCraft ? "✓ Release to Drop on FilmCraft" : "↗ Drag onto FilmCraft…"}
          </span>
        </div>
      )}
    </div>
  );
};

export default App;

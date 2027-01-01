import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ALL_EFFECTS, type EffectEntry } from "../catalog/index";
import {
  getFavorites,
  toggleFavorite as persistFavorite,
} from "../catalog/views";
import {
  getNleMode,
  setNleMode as setAdapterNleMode,
  type NleMode,
} from "../engine/nleAdapter";
import {
  P0_P1_EFFECT_ENTRIES,
  effectToPresetDefinition,
} from "../engine/presetEngine";
import {
  defaultSliders,
  isDesktop,
  concatStatus,
  filmcraftStatus,
  concatImportMedia,
  concatApplyEffect,
  prepareOverlayForDrag,
  startNativeDrag,
  startNativeEffectDrag,
  subscribeNativeDragEvents,
  recommendedBlendMode,
  generateBackdropMp4,
  generateTransitionSfx,
  revealInExplorer,
  startFileDrag,
  setWindowAlwaysOnTop,
  setWindowDockMode,
  snapWindowEdge,
  type ConcatStatus,
  type FilmCraftStatusInfo,
  type NativeDragHoverEvent,
  type SliderMap,
} from "../engine/tauriBridge";
import {
  filmcraftApplyRecipe,
  filmcraftApplyTransition,
  filmcraftEffectsApplyWithSliders,
  filmcraftPlaceProresOverlay,
  filmcraftContext,
  loadFxPreferences,
  saveFxPreferences,
} from "../engine/fxExtrasBridge";
import {
  isFilmCraftRecipe,
  isPlayableFileDraggable,
  mapToFilmCraftTransition,
} from "../engine/filmcraftSupport";
import { searchEffects } from "../engine/search";
import { MediaPreview } from "./MediaPreview";

export type DockCategoryId =
  | "viral"
  | "transitions"
  | "motion"
  | "glow_looks"
  | "retro"
  | "overlays"
  | "text"
  | "tools"
  | "favorites";

const DOCK_CATEGORIES: Array<{ id: DockCategoryId; label: string }> = [
  { id: "viral", label: "Viral" },
  { id: "transitions", label: "Transitions" },
  { id: "motion", label: "Motion" },
  { id: "glow_looks", label: "Glow & Looks" },
  { id: "retro", label: "Retro" },
  { id: "overlays", label: "Overlays" },
  { id: "text", label: "Text" },
  { id: "tools", label: "Tools" },
  { id: "favorites", label: "★" },
];

const FX_TARGET_STORAGE_KEY = "insane-fx.preferredTarget";
const FX_SFX_STORAGE_KEY = "insane-fx.includeSfx";

const DOCK_CSS = `
  .dock-scroll::-webkit-scrollbar { width: 5px; height: 5px; }
  .dock-scroll::-webkit-scrollbar-track { background: transparent; }
  .dock-scroll::-webkit-scrollbar-thumb { background: #2c3345; border-radius: 999px; }
  .dock-strip::-webkit-scrollbar { height: 0px; }
  .dock-card-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    align-content: start;
  }
  @media (min-width: 481px) and (max-width: 760px) {
    .dock-card-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  }
  @media (min-width: 761px) {
    .dock-card-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }
  .dock-card {
    background: #161922;
    border: 1px solid #232836;
    border-radius: 8px;
    padding: 5px;
    display: flex;
    flex-direction: column;
    min-width: 0;
    cursor: grab;
    transition: border-color 120ms ease, background 120ms ease;
    position: relative;
  }
  .dock-card:hover, .dock-card[data-active="true"] {
    border-color: #4c8dff;
    background: #1b202d;
  }
  .dock-card-actions {
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease;
  }
  .dock-card:hover .dock-card-actions,
  .dock-card:focus-within .dock-card-actions,
  .dock-card[data-active="true"] .dock-card-actions {
    opacity: 1;
    pointer-events: auto;
  }
  .dock-slider {
    width: 100%;
    accent-color: #4c8dff;
    cursor: pointer;
    height: 16px;
  }
`;

export interface DockTweakValues {
  intensity: number;
  durationSec: number;
  speed: number;
}

export interface DockViewProps {
  onEnterStudio: () => void;
}

function loadStoredTarget(): "Concat" | "FilmCraft" | null {
  try {
    const raw = window.localStorage.getItem(FX_TARGET_STORAGE_KEY);
    if (raw === "Concat" || raw === "FilmCraft") return raw;
  } catch {
    /* ignore */
  }
  return null;
}

function buildSlidersForEffect(effect: EffectEntry, tweak?: DockTweakValues): SliderMap {
  const base = defaultSliders(effect);
  if (!tweak) return base;
  const next: SliderMap = { ...base, intensity: tweak.intensity, duration: tweak.durationSec, speed: tweak.speed };
  for (const k of Object.keys(base)) {
    const kl = k.toLowerCase();
    if (kl.includes("strength") || kl.includes("amount") || kl.includes("mix") || kl.includes("opacity") || kl.includes("amplitude")) {
      next[k] = tweak.intensity;
    } else if (kl.includes("speed") || kl.includes("rate") || kl.includes("angle")) {
      next[k] = tweak.speed;
    }
  }
  return next;
}

export const DockView: React.FC<DockViewProps> = ({ onEnterStudio }) => {
  const initialStored = loadStoredTarget();
  const [target, setTarget] = useState<"Concat" | "FilmCraft">(() => {
    if (initialStored) return initialStored;
    const mode = getNleMode();
    return mode === "Concat" ? "Concat" : "FilmCraft";
  });
  const manualLockRef = useRef<boolean>(initialStored !== null);

  const [concatInfo, setConcatInfo] = useState<ConcatStatus | null>(null);
  const [fcInfo, setFcInfo] = useState<FilmCraftStatusInfo | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);

  const [isPill, setIsPill] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [snapSide, setSnapSide] = useState<"left" | "right">("right");

  const [category, setCategory] = useState<DockCategoryId>("viral");
  const [searchQuery, setSearchQuery] = useState("");
  const [includeSfx, setIncludeSfx] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(FX_SFX_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [favorites, setFavorites] = useState<Set<string>>(() => new Set(getFavorites()));

  const [tweaks, setTweaks] = useState<Record<string, DockTweakValues>>({});
  const [tweakEffectId, setTweakEffectId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const [dragHover, setDragHover] = useState<NativeDragHoverEvent | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: "ok" | "warn" | "error" } | null>(null);
  const [toolBusy, setToolBusy] = useState<string | null>(null);
  const [lastToolFile, setLastToolFile] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pointerDownRef = useRef<{ effect: EffectEntry; x: number; y: number; fired: boolean } | null>(null);

  const showToast = useCallback((message: string, tone: "ok" | "warn" | "error" = "ok") => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Sync adapter NleMode on target change
  useEffect(() => {
    setAdapterNleMode(target as NleMode);
  }, [target]);

  // Load persisted favorites once on desktop
  useEffect(() => {
    if (!isDesktop()) return;
    void loadFxPreferences().then((prefs) => {
      if (prefs?.favorites?.length) {
        setFavorites((prev) => new Set([...prev, ...prefs.favorites]));
      }
    });
  }, []);

  // Poll Concat & FilmCraft (<100ms fast timeout) + auto-select whichever bridge is live
  const refreshStatus = useCallback(async () => {
    if (!isDesktop()) return;
    const [ccRes, fcRes] = await Promise.allSettled([concatStatus(), filmcraftStatus()]);
    const cc = ccRes.status === "fulfilled" ? ccRes.value : null;
    const fc = fcRes.status === "fulfilled" ? fcRes.value : null;
    if (cc) setConcatInfo(cc);
    if (fc) setFcInfo(fc);

    if (!manualLockRef.current) {
      const ccLive = Boolean(cc?.bridgeLive ?? cc?.live);
      const fcLive = Boolean(fc?.bridgeLive ?? fc?.live);
      setTarget((cur): "Concat" | "FilmCraft" => {
        if (cur === "FilmCraft" && !fcLive && ccLive) return "Concat";
        if (cur === "Concat" && !ccLive && fcLive) return "FilmCraft";
        if (!fcLive && !ccLive && cc?.processRunning && !fc?.processRunning) return "Concat";
        if (!ccLive && !fcLive && fc?.processRunning && !cc?.processRunning) return "FilmCraft";
        return cur;
      });
    }
  }, []);

  useEffect(() => {
    if (!isDesktop()) return;
    void refreshStatus();
    const id = window.setInterval((): void => {
      void refreshStatus();
    }, 8000);
    return () => window.clearInterval(id);
  }, [refreshStatus]);

  // Subscribe to Win32 cross-window drag hover & drop results
  useEffect(() => {
    if (!isDesktop()) return;
    let unsub: (() => void) | undefined;
    void subscribeNativeDragEvents(
      (ev) => setDragHover(ev),
      (res) => {
        setDragHover(null);
        if (res.cancelled) return;
        showToast(res.message, res.ok ? "ok" : res.offline ? "warn" : "error");
      }
    ).then((fn) => {
      unsub = fn;
    });
    return () => unsub?.();
  }, [showToast]);

  const allEffects = useMemo(() => {
    const map = new Map<string, EffectEntry>();
    for (const e of P0_P1_EFFECT_ENTRIES) map.set(e.id, e);
    for (const e of Object.values(ALL_EFFECTS)) map.set(e.id, e);
    return Array.from(map.values());
  }, []);

  const hasSearch = searchQuery.trim().length > 0;

  const visibleEffects = useMemo(() => {
    if (hasSearch) return searchEffects(allEffects, searchQuery);
    switch (category) {
      case "viral":
        return allEffects.filter(
          (e) =>
            e.id.startsWith("viral_") ||
            e.id.startsWith("fc_") ||
            e.id.startsWith("p1_") ||
            Boolean(e.viralGroup)
        );
      case "transitions":
        return allEffects.filter(
          (e) =>
            e.viralGroup === "Transitions" ||
            e.id.startsWith("p0_cross") ||
            e.id.startsWith("p0_dip") ||
            e.id.startsWith("p0_slide") ||
            e.id.startsWith("p0_push") ||
            e.id.startsWith("p0_wipe") ||
            e.id.includes("whip_pan") ||
            e.id.includes("cross_zoom") ||
            e.id.includes("zoom_blur") ||
            e.id.includes("swish_rotation") ||
            e.id.includes("spin_zoom") ||
            e.id.includes("match_cut") ||
            e.id.includes("smooth_slide")
        );
      case "motion":
        return allEffects.filter(
          (e) =>
            e.viralGroup === "Shake & Velocity" ||
            e.viralGroup === "Motion & Shake" ||
            e.category === "transform_motion" ||
            e.id.includes("shake") ||
            e.id.includes("zoom") ||
            e.id.includes("velocity") ||
            e.id.includes("speed_ramp") ||
            e.id.includes("pop") ||
            e.id.includes("parallax")
        );
      case "glow_looks":
        return allEffects.filter(
          (e) =>
            e.viralGroup === "Glow & Film" ||
            e.category === "light_glow" ||
            e.category === "color_correction" ||
            e.category === "blur_focus" ||
            e.id.includes("glow") ||
            e.id.includes("halation") ||
            e.id.includes("pro_mist") ||
            e.id.includes("chromatic")
        );
      case "retro":
        return allEffects.filter(
          (e) =>
            e.id.includes("vhs") ||
            e.id.includes("crt") ||
            e.id.includes("scanline") ||
            e.id.includes("grain") ||
            e.id.includes("vintage") ||
            e.id.includes("film_damage") ||
            e.id.includes("flicker")
        );
      case "overlays":
        return allEffects.filter((e) => isPlayableFileDraggable(e, target));
      case "text":
        return allEffects.filter(
          (e) =>
            e.viralGroup === "Text & Overlays" ||
            e.category === "viral_text" ||
            e.id.startsWith("fc_kinetic") ||
            e.id.startsWith("fc_typewriter") ||
            e.id.startsWith("fc_tracking") ||
            e.id.startsWith("fc_glow_flicker")
        );
      case "favorites":
        return allEffects.filter((e) => favorites.has(e.id));
      case "tools":
        return [];
      default:
        return allEffects;
    }
  }, [allEffects, category, favorites, hasSearch, searchQuery, target]);

  // Reset scroll to top on category/search switch
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [category, searchQuery]);

  const getCardTweak = useCallback(
    (effect: EffectEntry): DockTweakValues => {
      const existing = tweaks[effect.id];
      if (existing) return existing;
      const preset = effectToPresetDefinition(effect);
      const base = defaultSliders(effect);
      return {
        intensity: typeof base.intensity === "number" ? base.intensity : 0.75,
        durationSec: preset.durationSeconds || 0.45,
        speed: typeof base.speed === "number" ? base.speed : 1.0,
      };
    },
    [tweaks]
  );

  const toggleFavorite = useCallback((id: string) => {
    persistFavorite(id);
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      void saveFxPreferences({ favorites: Array.from(next), recents: [], reducedFlash: false });
      return next;
    });
  }, []);

  const handleApplyCard = useCallback(
    async (effect: EffectEntry) => {
      const tw = getCardTweak(effect);
      const sliders = buildSlidersForEffect(effect, tw);
      const isOverlay = isPlayableFileDraggable(effect, target);

      if (!isDesktop()) {
        showToast(`Ready to apply "${effect.name}" (${target})`, "ok");
        return;
      }

      if (target === "Concat") {
        if (isOverlay) {
          try {
            const blend = recommendedBlendMode(effect);
            const path = await prepareOverlayForDrag(effect, sliders);
            const imp = await concatImportMedia(path);
            showToast(
              imp.imported
                ? `✓ Sent ${effect.name} to Concat (Blend: ${blend})`
                : `✓ Overlay ready (Blend: ${blend}) -> ${path.split(/[\\/]/).pop()}`,
              imp.imported ? "ok" : "warn"
            );
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err), "error");
          }
          return;
        }
        try {
          const res = await concatApplyEffect(effect.id, sliders, tw.durationSec);
          showToast(
            res.applied
              ? res.message
              : concatInfo?.processRunning
                ? "Concat is open, enable Settings > Automation > Scripts and apps"
                : "Open Concat or drop an Overlay card",
            res.applied ? "ok" : "warn"
          );
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
        }
        return;
      }

      // FilmCraft target
      try {
        if (isOverlay) {
          const path = await prepareOverlayForDrag(effect, sliders);
          if (fcInfo?.live) {
            const ctx = await filmcraftContext();
            await filmcraftPlaceProresOverlay(path, ctx?.playheadSec || 0);
            showToast(`✓ Placed ${effect.name} on FilmCraft timeline`, "ok");
          } else {
            showToast(`✓ Overlay ready -> ${path.split(/[\\/]/).pop()}`, "ok");
          }
          return;
        }
        if (!fcInfo?.live) {
          showToast(
            fcInfo?.processRunning
              ? "FilmCraft is open — restart with --control 9886 to apply directly"
              : "Open FilmCraft (--control 9886) or Concat to apply native transitions",
            "warn"
          );
          return;
        }
        if (isFilmCraftRecipe(effect.id)) {
          await filmcraftApplyRecipe({
            recipeId: effect.id,
            durationSec: tw.durationSec,
            sliders,
          });
        } else if (mapToFilmCraftTransition(effect.id)) {
          await filmcraftApplyTransition({
            transitionId: effect.id,
            durationSec: tw.durationSec,
            edge: "in",
          });
        } else {
          await filmcraftEffectsApplyWithSliders(effect.id, sliders);
        }
        showToast(`✓ Applied ${effect.name} in FilmCraft`, "ok");
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [target, getCardTweak, concatInfo?.processRunning, fcInfo?.live, fcInfo?.processRunning, showToast]
  );

  // Pointer-down pre-materializes overlays; >6px move dispatches Path 1 OLE drag or Path 2 Win32 tracker
  const handleCardPointerDown = useCallback(
    (effect: EffectEntry, e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest("button")) return;
      if (e.button !== 0) return;
      pointerDownRef.current = { effect, x: e.clientX, y: e.clientY, fired: false };
      if (isDesktop() && isPlayableFileDraggable(effect, target)) {
        const sliders = buildSlidersForEffect(effect, getCardTweak(effect));
        void prepareOverlayForDrag(effect, sliders).catch((): undefined => undefined);
      }
    },
    [target, getCardTweak]
  );

  const handleCardPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const pd = pointerDownRef.current;
      if (!pd || pd.fired) return;
      if (Math.hypot(e.clientX - pd.x, e.clientY - pd.y) < 6) return;
      pd.fired = true;

      const effect = pd.effect;
      const tw = getCardTweak(effect);
      const sliders = buildSlidersForEffect(effect, tw);

      if (isPlayableFileDraggable(effect, target)) {
        if (!isDesktop()) {
          showToast(`Overlay file drag "${effect.name}" ready in desktop app`, "ok");
          return;
        }
        showToast(`Dragging ${effect.name} file… drop onto ${target} timeline`, "ok");
        void startNativeDrag(effect, sliders).catch((err) => {
          showToast(err instanceof Error ? err.message : String(err), "warn");
        });
      } else {
        if (!isDesktop()) {
          showToast(`Drag tracking "${effect.name}" (desktop Win32 hook)`, "ok");
          return;
        }
        void startNativeEffectDrag(effect.id, sliders, tw.durationSec, includeSfx).catch((err) => {
          showToast(err instanceof Error ? err.message : String(err), "error");
        });
      }
    },
    [target, getCardTweak, includeSfx, showToast]
  );

  const handleCardPointerUp = useCallback(() => {
    pointerDownRef.current = null;
  }, []);

  const activeInfo = target === "Concat" ? concatInfo : fcInfo;
  const isBridgeLive = Boolean(activeInfo?.bridgeLive ?? activeInfo?.live);
  const isProcRunning = Boolean(activeInfo?.processRunning);
  const dotColor = isBridgeLive ? "#34D399" : isProcRunning ? "#F5B544" : "#64748B";
  const dotLabel = isBridgeLive ? "Connected" : isProcRunning ? "Running (Bridge Off)" : "Closed";

  const activeTweakEffect = useMemo(
    () => (tweakEffectId ? allEffects.find((e) => e.id === tweakEffectId) ?? null : null),
    [tweakEffectId, allEffects]
  );
  const activeTweakValues = activeTweakEffect ? getCardTweak(activeTweakEffect) : null;

  // Mini Pill Mode (~210x44 Always-on-Top): unmounts the entire grid & renders ONLY 1 draggable bar
  if (isPill) {
    return (
      <div
        data-testid="dock-pill-view"
        data-tauri-drag-region=""
        style={{
          height: "100vh",
          width: "100vw",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 8px",
          boxSizing: "border-box",
          background: "#0e1015",
          color: "#ffffff",
          border: "1px solid #262c3a",
          userSelect: "none",
          overflow: "hidden",
          gap: 6,
          fontFamily: "'Segoe UI', Tahoma, Arial, sans-serif",
        }}
      >
        <div
          data-tauri-drag-region=""
          style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: 999,
              background: dotColor,
              flexShrink: 0,
            }}
            title={`${target}: ${dotLabel}`}
          />
          <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.05em", whiteSpace: "nowrap" }}>
            INSANE-FX
          </span>
        </div>
        <button
          type="button"
          data-action="expand-dock"
          onClick={() => {
            setIsPill(false);
            void setWindowDockMode("compact");
            void setWindowAlwaysOnTop(pinned);
          }}
          style={{
            height: 24,
            padding: "0 9px",
            borderRadius: 5,
            border: "none",
            background: "#4c8dff",
            color: "#fff",
            fontSize: 10.5,
            fontWeight: 700,
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          Expand
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="dock-root"
      style={{
        height: "100vh",
        width: "100vw",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        background: "#0e1015",
        color: "#ffffff",
        userSelect: "none",
        boxSizing: "border-box",
        fontFamily: "'Segoe UI', Tahoma, Arial, sans-serif",
        position: "relative",
      }}
    >
      <style>{DOCK_CSS}</style>

      {/* Row 1 — Slim Top Header (shrink-0, height ~40px, zero horizontal overflow) */}
      <header
        data-testid="dock-header"
        style={{
          flexShrink: 0,
          height: 40,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 8px",
          gap: 4,
          borderBottom: "1px solid #222736",
          background: "#12151e",
          boxSizing: "border-box",
        }}
      >
        {/* Target Toggle [ Concat | FilmCraft ] + Clickable Diagnostic Status Dot */}
        <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
          <button
            type="button"
            data-testid="status-diagnostic-btn"
            onClick={() => {
              setDiagOpen((v) => !v);
              void refreshStatus();
            }}
            title={`${target}: ${dotLabel} — click for connection diagnostic`}
            style={{
              width: 20,
              height: 24,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 6,
              border: `1px solid ${diagOpen ? "#4c8dff" : "#262c3a"}`,
              background: "#191d28",
              cursor: "pointer",
              padding: 0,
              flexShrink: 0,
            }}
          >
            <span
              data-status-dot={isBridgeLive ? "green" : isProcRunning ? "amber" : "gray"}
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: dotColor,
                boxShadow: isBridgeLive ? "0 0 6px #34D399" : undefined,
              }}
            />
          </button>

          <div
            data-testid="target-toggle"
            style={{
              display: "inline-flex",
              alignItems: "center",
              borderRadius: 6,
              border: "1px solid #262c3a",
              background: "#0e1015",
              padding: 2,
              gap: 2,
            }}
          >
            {(["Concat", "FilmCraft"] as const).map((ed) => {
              const active = target === ed;
              const info = ed === "Concat" ? concatInfo : fcInfo;
              const live = Boolean(info?.bridgeLive ?? info?.live);
              return (
                <button
                  key={ed}
                  type="button"
                  data-nle-mode={ed}
                  data-active={active ? "true" : "false"}
                  onClick={() => {
                    manualLockRef.current = true;
                    try {
                      window.localStorage.setItem(FX_TARGET_STORAGE_KEY, ed);
                    } catch {
                      /* ignore */
                    }
                    setTarget(ed);
                    void refreshStatus();
                  }}
                  title={`Target ${ed} (${live ? "connected" : "click dot for status"})`}
                  style={{
                    height: 22,
                    padding: "0 7px",
                    borderRadius: 4,
                    border: "none",
                    background: active ? "#4c8dff" : "transparent",
                    color: active ? "#ffffff" : "#8a94a6",
                    fontSize: 10.5,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {ed}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Window Controls: Pin On Top, Snap L/R, Mini Pill, Studio Mode */}
        <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
          <button
            type="button"
            data-action="pin-top"
            data-active={pinned ? "true" : "false"}
            onClick={() => {
              const next = !pinned;
              setPinned(next);
              void setWindowAlwaysOnTop(next);
            }}
            title={pinned ? "Unpin Always on Top" : "Pin Always on Top"}
            style={iconBtnStyle(pinned)}
          >
            📌
          </button>
          <button
            type="button"
            data-action="snap-edge"
            onClick={() => {
              const next = snapSide === "right" ? "left" : "right";
              setSnapSide(next);
              void snapWindowEdge(next);
            }}
            title={`Snap Dock ${snapSide === "right" ? "Left" : "Right"}`}
            style={iconBtnStyle(false)}
          >
            {snapSide === "right" ? "◧" : "◨"}
          </button>
          <button
            type="button"
            data-action="collapse-pill"
            onClick={() => {
              setIsPill(true);
              setDiagOpen(false);
              setTweakEffectId(null);
              void setWindowDockMode("pill");
            }}
            title="Collapse to Mini Pill (210×44 Always on Top)"
            style={iconBtnStyle(false)}
          >
            ▬
          </button>
          <button
            type="button"
            data-action="enter-studio"
            onClick={() => {
              void setWindowDockMode("studio");
              onEnterStudio();
            }}
            title="Expand to Full Studio Mode (1180×760)"
            style={{
              ...iconBtnStyle(false),
              width: "auto",
              padding: "0 6px",
              fontSize: 10,
              fontWeight: 700,
              color: "#67e8f9",
            }}
          >
            ⊞ Studio
          </button>
        </div>
      </header>

      {/* Diagnostic Popover (shown when status dot clicked) */}
      {diagOpen && (
        <div
          data-testid="status-diagnostic-popover"
          style={{
            flexShrink: 0,
            margin: "6px 8px 0",
            padding: "8px 10px",
            borderRadius: 8,
            border: `1px solid ${dotColor}`,
            background: "#161b26",
            fontSize: 10.5,
            lineHeight: 1.45,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
            <strong style={{ color: dotColor }}>
              {target}: {dotLabel}
            </strong>
            <button
              type="button"
              onClick={() => setDiagOpen(false)}
              style={{ border: "none", background: "transparent", color: "#8a94a6", cursor: "pointer", fontSize: 12 }}
            >
              ✕
            </button>
          </div>
          <div style={{ color: "#cbd5e1", wordBreak: "break-all" }}>
            <strong>PID:</strong> {activeInfo?.pid ?? "None detected"} ·{" "}
            <strong>Endpoint:</strong>{" "}
            {target === "Concat" ? concatInfo?.address ?? "not serving" : fcInfo?.endpoint ?? "127.0.0.1:9886"}
          </div>
          <div style={{ color: "#94a3b8", fontSize: 9.5, wordBreak: "break-all", marginTop: 2 }}>
            <strong>Checked:</strong> {activeInfo?.configPathChecked ?? "(local probe)"}
          </div>
          <div style={{ color: "#fde68a", marginTop: 4 }}>
            {activeInfo?.reason ?? "Click refresh after opening editor."}
          </div>
        </div>
      )}

      {/* Row 2 — Search + +SFX + Single-Line Horizontally Scrollable Category Strip */}
      <div
        style={{
          flexShrink: 0,
          borderBottom: "1px solid #222736",
          background: "#10131b",
          padding: "6px 8px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
            <input
              data-testid="effects-search"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setSearchQuery("");
              }}
              placeholder="Search transitions, glow, shake..."
              aria-label="Search effects"
              style={{
                boxSizing: "border-box",
                width: "100%",
                height: 28,
                borderRadius: 6,
                border: `1px solid ${searchQuery ? "#4c8dff" : "#262c3a"}`,
                background: "#181c26",
                color: "#fff",
                padding: "0 24px 0 9px",
                fontSize: 11.5,
                outline: "none",
              }}
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
                style={{
                  position: "absolute",
                  right: 5,
                  top: 4,
                  border: "none",
                  background: "transparent",
                  color: "#8a94a6",
                  cursor: "pointer",
                  fontSize: 11,
                }}
              >
                ✕
              </button>
            )}
          </div>
          <button
            type="button"
            data-action="toggle-transition-sfx"
            data-active={includeSfx ? "true" : "false"}
            onClick={() => {
              const next = !includeSfx;
              setIncludeSfx(next);
              try {
                window.localStorage.setItem(FX_SFX_STORAGE_KEY, next ? "1" : "0");
              } catch {
                /* ignore */
              }
            }}
            title="Auto-attach transition whoosh/impact SFX WAV when dropping onto editor"
            style={{
              height: 28,
              padding: "0 8px",
              borderRadius: 6,
              border: `1px solid ${includeSfx ? "#22d3ee" : "#262c3a"}`,
              background: includeSfx ? "rgba(34,211,238,0.16)" : "#181c26",
              color: includeSfx ? "#67e8f9" : "#8a94a6",
              fontSize: 10.5,
              fontWeight: 700,
              cursor: "pointer",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            +SFX
          </button>
        </div>

        <div
          data-testid="dock-category-strip"
          className="dock-strip"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            overflowX: "auto",
            overflowY: "hidden",
            whiteSpace: "nowrap",
          }}
        >
          {DOCK_CATEGORIES.map((tab) => {
            const active = !hasSearch && category === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-view-tab={tab.id}
                data-active={active ? "true" : "false"}
                onClick={() => {
                  if (hasSearch) setSearchQuery("");
                  setCategory(tab.id);
                }}
                style={{
                  height: 24,
                  padding: "0 9px",
                  borderRadius: 999,
                  border: `1px solid ${active ? "#4c8dff" : "#262c3a"}`,
                  background: active ? "rgba(76,141,255,0.22)" : "#171b24",
                  color: active ? "#ffffff" : "#8a94a6",
                  fontSize: 10.5,
                  fontWeight: active ? 700 : 500,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Row 3 — THE ONLY SCROLL CONTAINER (flex-1 min-h-0 overflow-y-auto overflow-x-hidden) */}
      <div
        ref={scrollRef}
        data-testid="dock-scroll-container"
        className="dock-scroll"
        style={{
          flex: "1 1 0%",
          minHeight: 0,
          overflowY: "auto",
          overflowX: "hidden",
          padding: "8px 8px 16px",
        }}
      >
        {!hasSearch && category === "tools" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={toolBoxStyle}>
              <div style={{ fontSize: 11.5, fontWeight: 700 }}>Animated Backdrops (1080p MP4)</div>
              <div style={{ fontSize: 10, color: "#94a3b8", marginTop: 2 }}>
                Generate `yuv420p` MP4 backgrounds for {target}.
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                {(["grid", "gradient"] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    disabled={toolBusy !== null || !isDesktop()}
                    onClick={() => {
                      setToolBusy(kind);
                      void generateBackdropMp4(kind, 4)
                        .then((p) => {
                          if (!p) return;
                          setLastToolFile(p);
                          showToast(`✓ Backdrop ready: ${p.split(/[\\/]/).pop()}`, "ok");
                        })
                        .catch((e) => showToast(e instanceof Error ? e.message : String(e), "error"))
                        .finally(() => setToolBusy(null));
                    }}
                    style={toolBtnStyle}
                  >
                    {toolBusy === kind ? "Rendering…" : kind === "grid" ? "Cyan Grid MP4" : "Gradient MP4"}
                  </button>
                ))}
              </div>
            </div>

            <div style={toolBoxStyle}>
              <div style={{ fontSize: 11.5, fontWeight: 700 }}>Transition SFX (48 kHz WAV)</div>
              <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                {(["whoosh", "riser", "impact", "glitch"] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    disabled={toolBusy !== null || !isDesktop()}
                    onClick={() => {
                      setToolBusy(kind);
                      void generateTransitionSfx(kind)
                        .then((p) => {
                          if (!p) return;
                          setLastToolFile(p);
                          showToast(`✓ SFX ready: ${p.split(/[\\/]/).pop()}`, "ok");
                        })
                        .catch((e) => showToast(e instanceof Error ? e.message : String(e), "error"))
                        .finally(() => setToolBusy(null));
                    }}
                    style={{ ...toolBtnStyle, textTransform: "capitalize" }}
                  >
                    {toolBusy === kind ? "…" : kind}
                  </button>
                ))}
              </div>
            </div>

            {lastToolFile && (
              <div style={{ ...toolBoxStyle, borderColor: "rgba(34,211,238,0.45)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <span style={{ fontSize: 10.5, color: "#67e8f9", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {lastToolFile.split(/[\\/]/).pop()}
                </span>
                <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                  <button type="button" onClick={() => void startFileDrag(lastToolFile)} style={{ ...toolBtnStyle, background: "#22d3ee", color: "#0b1020", border: "none" }}>
                    Drag
                  </button>
                  <button type="button" onClick={() => void revealInExplorer(lastToolFile)} style={toolBtnStyle}>
                    Open
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : visibleEffects.length === 0 ? (
          <div
            data-empty="effects"
            style={{
              padding: 16,
              borderRadius: 8,
              border: "1px dashed #262c3a",
              color: "#8a94a6",
              fontSize: 11.5,
              textAlign: "center",
            }}
          >
            {hasSearch
              ? `No effects match "${searchQuery.trim()}". Try "whip", "shake", "glow", "vhs", or "flash".`
              : "No favorite cards starred yet."}
          </div>
        ) : (
          <div className="dock-card-grid" data-testid="dock-card-grid">
            {visibleEffects.map((effect) => {
              const isOverlay = isPlayableFileDraggable(effect, target);
              const isHovered = hoveredId === effect.id;
              const isFav = favorites.has(effect.id);
              const isTweaking = tweakEffectId === effect.id;
              return (
                <div
                  key={effect.id}
                  className="dock-card"
                  data-testid="effect-card"
                  data-effect-id={effect.id}
                  data-active={isTweaking ? "true" : "false"}
                  onMouseEnter={() => setHoveredId(effect.id)}
                  onMouseLeave={() => setHoveredId((prev): string | null => (prev === effect.id ? null : prev))}
                  onPointerDown={(e) => handleCardPointerDown(effect, e)}
                  onPointerMove={handleCardPointerMove}
                  onPointerUp={handleCardPointerUp}
                  onPointerCancel={handleCardPointerUp}
                  onDoubleClick={() => void handleApplyCard(effect)}
                >
                  <div style={{ aspectRatio: "16 / 9", width: "100%", overflow: "hidden", borderRadius: 6, position: "relative" }}>
                    <MediaPreview effect={effect} previewing={isHovered} disableWebglFallback />

                    {/* Type Pill */}
                    <span
                      data-card-type={isOverlay ? "Overlay" : "Apply"}
                      style={{
                        position: "absolute",
                        top: 4,
                        right: 4,
                        zIndex: 4,
                        padding: "1px 5px",
                        borderRadius: 999,
                        background: "rgba(11,14,20,0.86)",
                        border: `1px solid ${isOverlay ? "rgba(34,211,238,0.6)" : "rgba(76,141,255,0.65)"}`,
                        color: isOverlay ? "#67e8f9" : "#93c5fd",
                        fontSize: 8.5,
                        fontWeight: 700,
                        pointerEvents: "none",
                      }}
                    >
                      {isOverlay ? "Overlay" : "Apply"}
                    </span>

                    {/* Hover Actions: Apply | Gear | Star */}
                    <div
                      className="dock-card-actions"
                      style={{
                        position: "absolute",
                        left: 4,
                        right: 4,
                        bottom: 4,
                        zIndex: 6,
                        display: "flex",
                        alignItems: "center",
                        gap: 4,
                      }}
                    >
                      <button
                        type="button"
                        data-action="apply-effect"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleApplyCard(effect);
                        }}
                        style={{
                          flex: 1,
                          height: 22,
                          borderRadius: 5,
                          border: "none",
                          background: "rgba(76,141,255,0.95)",
                          color: "#fff",
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        Apply
                      </button>
                      <button
                        type="button"
                        data-action="tune-effect"
                        aria-label={`Tune ${effect.name}`}
                        title="Quick Tweak Intensity, Duration & Speed"
                        onClick={(e) => {
                          e.stopPropagation();
                          setTweakEffectId((prev) => (prev === effect.id ? null : effect.id));
                        }}
                        style={miniCardActionBtn(isTweaking)}
                      >
                        ⚙
                      </button>
                      <button
                        type="button"
                        data-action="favorite-effect"
                        aria-label={isFav ? "Unfavorite" : "Favorite"}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFavorite(effect.id);
                        }}
                        style={{
                          ...miniCardActionBtn(false),
                          color: isFav ? "#fbbf24" : "#cbd5e1",
                        }}
                      >
                        ★
                      </button>
                    </div>
                  </div>

                  <div
                    style={{
                      marginTop: 5,
                      fontSize: 11,
                      fontWeight: 600,
                      color: "#e2e8f0",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                    title={effect.name}
                  >
                    {effect.name}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact 340px-Safe Quick-Tweak Popover */}
      {activeTweakEffect && activeTweakValues && (
        <div
          data-testid="quick-tweak-popover"
          style={{
            position: "absolute",
            left: 8,
            right: 8,
            bottom: 8,
            zIndex: 40,
            borderRadius: 10,
            border: "1px solid #4c8dff",
            background: "rgba(18, 22, 32, 0.98)",
            boxShadow: "0 -6px 24px rgba(0,0,0,0.65)",
            padding: "10px",
            boxSizing: "border-box",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              ⚙ {activeTweakEffect.name}
            </span>
            <button
              type="button"
              data-action="close-tweak"
              onClick={() => setTweakEffectId(null)}
              style={{ border: "none", background: "transparent", color: "#8a94a6", cursor: "pointer", fontSize: 13 }}
            >
              ✕
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <label style={sliderLabelStyle}>
              <div style={sliderHeadStyle}>
                <span>Intensity</span>
                <span data-testid="tweak-intensity-val">{Math.round(activeTweakValues.intensity * 100)}%</span>
              </div>
              <input
                data-testid="tweak-intensity-slider"
                className="dock-slider"
                type="range"
                min={0.1}
                max={1.5}
                step={0.05}
                value={activeTweakValues.intensity}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setTweaks((prev) => ({
                    ...prev,
                    [activeTweakEffect.id]: { ...activeTweakValues, intensity: val },
                  }));
                }}
              />
            </label>

            <label style={sliderLabelStyle}>
              <div style={sliderHeadStyle}>
                <span>Duration</span>
                <span data-testid="tweak-duration-val">{activeTweakValues.durationSec.toFixed(2)}s</span>
              </div>
              <input
                data-testid="tweak-duration-slider"
                className="dock-slider"
                type="range"
                min={0.15}
                max={3.0}
                step={0.05}
                value={activeTweakValues.durationSec}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setTweaks((prev) => ({
                    ...prev,
                    [activeTweakEffect.id]: { ...activeTweakValues, durationSec: val },
                  }));
                }}
              />
            </label>

            <label style={sliderLabelStyle}>
              <div style={sliderHeadStyle}>
                <span>Direction / Speed</span>
                <span data-testid="tweak-speed-val">{activeTweakValues.speed.toFixed(2)}×</span>
              </div>
              <input
                data-testid="tweak-speed-slider"
                className="dock-slider"
                type="range"
                min={-2.0}
                max={2.0}
                step={0.1}
                value={activeTweakValues.speed}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setTweaks((prev) => ({
                    ...prev,
                    [activeTweakEffect.id]: { ...activeTweakValues, speed: val },
                  }));
                }}
              />
            </label>
          </div>

          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <button
              type="button"
              onClick={() => {
                setTweaks((prev) => {
                  const next = { ...prev };
                  delete next[activeTweakEffect.id];
                  return next;
                });
              }}
              style={{ ...toolBtnStyle, flex: 1 }}
            >
              Reset
            </button>
            <button
              type="button"
              onClick={() => void handleApplyCard(activeTweakEffect)}
              style={{
                ...toolBtnStyle,
                flex: 2,
                background: "#4c8dff",
                borderColor: "#4c8dff",
                color: "#fff",
              }}
            >
              Apply to {target}
            </button>
          </div>
        </div>
      )}

      {/* Win32 Cross-Window Drag Live Feedback Bar */}
      {dragHover && (
        <div
          data-testid="native-drag-status"
          style={{
            position: "absolute",
            left: 8,
            right: 8,
            bottom: 8,
            zIndex: 45,
            padding: "7px 10px",
            borderRadius: 8,
            border: `1px solid ${dragHover.bridgeLive ? "#34d399" : "#f5b544"}`,
            background: "rgba(11, 15, 23, 0.96)",
            color: dragHover.bridgeLive ? "#a7f3d0" : "#fde68a",
            fontSize: 11,
            fontWeight: 700,
            pointerEvents: "none",
          }}
        >
          {dragHover.targetLabel}: {dragHover.reason}
        </div>
      )}

      {/* Compact Non-Intrusive Toast */}
      {toast && (
        <div
          data-testid="fx-toast"
          role="status"
          style={{
            position: "absolute",
            left: 8,
            right: 8,
            bottom: 8,
            zIndex: 50,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "7px 10px",
            borderRadius: 8,
            border: `1px solid ${toast.tone === "ok" ? "#34d399" : toast.tone === "error" ? "#f87171" : "#f5b544"}`,
            background: "rgba(14, 16, 20, 0.96)",
            color: "#ffffff",
            fontSize: 11,
            fontWeight: 600,
            boxShadow: "0 8px 24px rgba(0,0,0,0.55)",
          }}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            style={{ border: "none", background: "transparent", color: "#8a94a6", cursor: "pointer", flexShrink: 0 }}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
};

function iconBtnStyle(active: boolean): React.CSSProperties {
  return {
    width: 24,
    height: 24,
    borderRadius: 5,
    border: `1px solid ${active ? "#4c8dff" : "#262c3a"}`,
    background: active ? "rgba(76,141,255,0.22)" : "#181c26",
    color: active ? "#ffffff" : "#cbd5e1",
    fontSize: 11,
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    flexShrink: 0,
  };
}

function miniCardActionBtn(active: boolean): React.CSSProperties {
  return {
    width: 22,
    height: 22,
    borderRadius: 5,
    border: `1px solid ${active ? "#4c8dff" : "rgba(255,255,255,0.18)"}`,
    background: active ? "#4c8dff" : "rgba(13,15,19,0.92)",
    color: "#ffffff",
    fontSize: 11,
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    flexShrink: 0,
  };
}

const toolBoxStyle: React.CSSProperties = {
  padding: "10px",
  borderRadius: 8,
  border: "1px solid #232836",
  background: "#161922",
};

const toolBtnStyle: React.CSSProperties = {
  height: 26,
  padding: "0 9px",
  borderRadius: 6,
  border: "1px solid #262c3a",
  background: "#1d2230",
  color: "#e2e8f0",
  fontSize: 10.5,
  fontWeight: 600,
  cursor: "pointer",
};

const sliderLabelStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  fontSize: 10.5,
  color: "#cbd5e1",
};

const sliderHeadStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  fontSize: 10,
  color: "#94a3b8",
};

export default DockView;

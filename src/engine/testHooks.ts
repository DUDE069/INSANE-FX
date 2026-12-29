/**
 * Programmatic test hooks for the Spec 008 gate harness (S1).
 *
 * `installTestHooks(store)` publishes window.__fxTest. S2 calls it from App;
 * the CDP harness reads it to drive commands, hover isolation checks, frame
 * hashes, export and drag-timing measurements.
 *
 * Everything that touches native IPC is best-effort: the bridge is imported
 * dynamically and each capability is detected by name, so a browser build (or
 * a bridge that has not shipped a command yet) degrades to `null` instead of
 * throwing.
 */
import type { Command, CommandResult, DocumentState } from "../store/types";
import {
  dispatch as dispatchDocument,
  getHoverPreview,
  getState,
  setHoverPreview,
} from "../store/documentStore";
import { registry } from "../store/commandRegistry";
import {
  clearFrameCache,
  frameHash as hashCanvas,
  renderFrame,
} from "./renderFrame";
import { defaultParamValues } from "../catalog/views";
import { ALL_EFFECTS } from "../catalog/index";
import type { EffectEntry } from "../catalog/index";

/** Minimal store surface the hooks drive. */
export interface FxTestStore {
  getState(): DocumentState;
  dispatch(command: Command): CommandResult;
}

/** Hook surface published as window.__fxTest. */
export interface FxTestApi {
  getState(): DocumentState;
  dispatch(command: Command): CommandResult;
  undoDepth(): number;
  redoDepth(): number;
  hoverEffect(effectId: string | null): void;
  unhover(): void;
  /** Hover an effect, render the playhead frame and return its hash. */
  frameHash(effectId: string): number;
  /** Hash of the rendered frame at `frame` with the current hover. */
  renderAt(frame: number): number;
  setPlayhead(frame: number): void;
  getPlayhead(): number;
  clearFrameCache(): void;
  exportOverlay(effectId: string, params?: Record<string, number>, format?: string): Promise<string | null>;
  exportLut(effectId: string, params?: Record<string, number>): Promise<string | null>;
  exportClip(srcPath: string, fps?: number): Promise<string | null>;
  dragMaterialize(effectId: string, params?: Record<string, number>, format?: string): Promise<string | null>;
  /** Cache-hit materialize time in ms (performance.now around the second call). */
  measureDragPrep(effectId?: string, format?: string): Promise<number | null>;
}

declare global {
  interface Window {
    __fxTest?: FxTestApi;
  }
}

/** Ephemeral playhead used by the hooks (the document has no playhead field). */
let playhead = 0;

export function setPlayhead(frame: number): void {
  playhead = Math.max(0, Math.round(Number.isFinite(frame) ? frame : 0));
}

export function getPlayhead(): number {
  return playhead;
}

/* ----------------------------- bridge helpers ----------------------------- */

type BridgeModule = Record<string, unknown>;

async function loadBridge(): Promise<BridgeModule | null> {
  try {
    return (await import("./tauriBridge")) as unknown as BridgeModule;
  } catch {
    return null;
  }
}

function bridgeIsDesktop(bridge: BridgeModule): boolean {
  const probe = bridge.isDesktop as (() => boolean) | undefined;
  if (typeof probe !== "function") return true; // assume desktop when unguarded
  try {
    return probe();
  } catch {
    return false;
  }
}

function paramsFor(effectId: string): Record<string, number> {
  return defaultParamValues(effectId);
}

/* --------------------------------- hooks ---------------------------------- */

/**
 * Install window.__fxTest. Returns the API object (also useful in tests).
 * Safe to call once from App's bootstrap effect.
 */
export function installTestHooks(store: FxTestStore = { getState, dispatch: dispatchDocument }): FxTestApi {
  const api: FxTestApi = {
    getState: () => JSON.parse(JSON.stringify(store.getState())) as DocumentState,
    dispatch: (command) => store.dispatch(command),
    undoDepth: () => registry.depth().undo,
    redoDepth: () => registry.depth().redo,
    hoverEffect: (effectId) => setHoverPreview(effectId),
    unhover: () => setHoverPreview(null),
    frameHash: (effectId) => {
      setHoverPreview(effectId);
      return hashCanvas(renderFrame(store.getState(), effectId, playhead));
    },
    renderAt: (frame) => hashCanvas(renderFrame(store.getState(), getHoverPreview(), frame)),
    setPlayhead,
    getPlayhead,
    clearFrameCache,

    exportOverlay: async (effectId, params, format = "webm") => {
      const bridge = await loadBridge();
      if (!bridge || !bridgeIsDesktop(bridge)) return null;
      const sliders = params ?? paramsFor(effectId);
      const direct = bridge.exportOverlay as
        | ((args: { effectId: string; params: Record<string, number>; format: string }) => Promise<string>)
        | undefined;
      if (typeof direct === "function") return direct({ effectId, params: sliders, format });
      const exportEffect = bridge.exportEffect as
        | ((effect: EffectEntry, sliders: Record<string, number>, format?: string) => Promise<string>)
        | undefined;
      const effect = ALL_EFFECTS[effectId];
      if (typeof exportEffect === "function" && effect) {
        return exportEffect(effect, sliders, format);
      }
      return null;
    },

    exportLut: async (effectId, params) => {
      const bridge = await loadBridge();
      if (!bridge || !bridgeIsDesktop(bridge)) return null;
      const sliders = params ?? paramsFor(effectId);
      const direct = bridge.exportLut as
        | ((args: { effectId: string; params: Record<string, number> }) => Promise<string>)
        | undefined;
      if (typeof direct === "function") return direct({ effectId, params: sliders });
      const exportEffect = bridge.exportEffect as
        | ((effect: EffectEntry, sliders: Record<string, number>, format?: string) => Promise<string>)
        | undefined;
      const effect = ALL_EFFECTS[effectId];
      if (typeof exportEffect === "function" && effect) {
        return exportEffect(effect, sliders, "lut");
      }
      return null;
    },

    exportClip: async (srcPath, fps) => {
      const bridge = await loadBridge();
      if (!bridge || !bridgeIsDesktop(bridge)) return null;
      const direct = bridge.exportClip as
        | ((args: { srcPath: string; docJson: string; fps: number }) => Promise<string>)
        | undefined;
      if (typeof direct !== "function") return null; // not shipped yet
      const doc = store.getState();
      return direct({
        srcPath,
        docJson: JSON.stringify(doc),
        fps: fps ?? doc.fps,
      });
    },

    dragMaterialize: async (effectId, params, format) => {
      const bridge = await loadBridge();
      if (!bridge || !bridgeIsDesktop(bridge)) return null;
      const sliders = params ?? paramsFor(effectId);
      const direct = bridge.dragMaterialize as
        | ((args: { effectId: string; params: Record<string, number>; format?: string }) => Promise<string>)
        | undefined;
      if (typeof direct === "function") return direct({ effectId, params: sliders, format });
      const materialize = bridge.materializeEffect as
        | ((effect: EffectEntry, sliders: Record<string, number>, format?: string) => Promise<string>)
        | undefined;
      const effect = ALL_EFFECTS[effectId];
      if (typeof materialize === "function" && effect) {
        return materialize(effect, sliders, format);
      }
      return null;
    },

    measureDragPrep: async (effectId = "blur_gaussian", format) => {
      const bridge = await loadBridge();
      if (!bridge || !bridgeIsDesktop(bridge)) return null;
      const materialize = bridge.materializeEffect as
        | ((effect: EffectEntry, sliders: Record<string, number>, format?: string) => Promise<string>)
        | undefined;
      const effect = ALL_EFFECTS[effectId] ?? Object.values(ALL_EFFECTS)[0];
      if (typeof materialize !== "function" || !effect) return null;
      const sliders = paramsFor(effect.id);
      await materialize(effect, sliders, format); // warm the Rust cache
      const started = typeof performance !== "undefined" ? performance.now() : Date.now();
      await materialize(effect, sliders, format); // cache hit
      const finished = typeof performance !== "undefined" ? performance.now() : Date.now();
      return finished - started;
    },
  };

  if (typeof window !== "undefined") window.__fxTest = api;
  return api;
}

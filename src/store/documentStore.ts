/**
 * Module document store (Spec 008, S1).
 *
 * Owns the live DocumentState, a monotonic revision counter (used by the
 * renderFrame LRU key) and the strictly ephemeral hover-preview slice.
 *
 * Hover isolation is structural:
 *   - hoverEffectId lives in this module, never inside DocumentState;
 *   - no Command exists for it, so it can never enter undo history;
 *   - setHoverPreview() does NOT bump the document revision.
 *
 * `dispatch` delegates to the singleton CommandRegistry (commandRegistry.ts).
 * The two modules import each other; both only touch state at call time, never
 * during module evaluation, so the ESM cycle is safe.
 */
import type { Command, CommandResult, DocumentState, Layer, LayerTransform } from "./types";
import { registry } from "./commandRegistry";
import { logEvent } from "../services/consoleLog";

/** Identity transform: centered pivot, 100% scale, opaque. */
export function defaultTransform(): LayerTransform {
  return {
    anchor: { x: 0, y: 0 },
    scale: 1,
    rotation: 0,
    position: { x: 0, y: 0 },
    opacity: 1,
  };
}

/** Fresh text layer with an identity transform. */
export function createTextLayer(id: string, text: string, name?: string): Layer {
  return {
    id,
    kind: "text",
    name: name ?? (text.trim() || "Text Layer"),
    text,
    transform: defaultTransform(),
    effects: [],
  };
}

/** Initial document: one text layer, 90 frames at 30 fps (3 s). */
export function createInitialDocument(): DocumentState {
  const layer = createTextLayer("layer_text_1", "Text Layer");
  return {
    version: 1,
    fps: 30,
    durationFrames: 90,
    layers: [layer],
    selectedLayerId: layer.id,
  };
}

let current: DocumentState = createInitialDocument();
let revision = 0;
const listeners = new Set<(state: DocumentState, revision: number) => void>();

let hoverEffectId: string | null = null;
const hoverListeners = new Set<(effectId: string | null) => void>();

/** Current document (never mutate the returned object; dispatch commands). */
export function getState(): DocumentState {
  return current;
}

/** Subscribe to document changes; returns an unsubscribe function. */
export function subscribe(listener: (state: DocumentState, revision: number) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Monotonic revision: increments on every commit (dispatch/undo/redo). */
export function getRevision(): number {
  return revision;
}

/**
 * Replace the document (used by the registry for dispatch/undo/redo and by
 * tests). Bumps the revision and notifies subscribers.
 */
export function commitState(next: DocumentState): void {
  current = next;
  revision += 1;
  listeners.forEach((listener) => listener(current, revision));
}

/** Dispatch a command through the singleton registry. */
export function dispatch(command: Command): CommandResult {
  const res = registry.dispatch(command);
  if (res.ok) {
    logEvent("info", "store", `dispatch ${command.type}`, JSON.stringify(command).slice(0, 180));
  } else {
    logEvent("error", "store", `dispatch ${command.type} failed: ${res.error ?? "unknown error"}`);
  }
  return res;
}

/** Set (or clear) the ephemeral hover preview. Never touches history/revision. */
export function setHoverPreview(effectId: string | null): void {
  const next = effectId || null;
  if (next === hoverEffectId) return;
  hoverEffectId = next;
  hoverListeners.forEach((listener) => listener(hoverEffectId));
}

/** Current hover preview effect id (null when idle). */
export function getHoverPreview(): string | null {
  return hoverEffectId;
}

/** Subscribe to hover changes (does not fire on document changes). */
export function subscribeHover(listener: (effectId: string | null) => void): () => void {
  hoverListeners.add(listener);
  return () => {
    hoverListeners.delete(listener);
  };
}

/** Replace the whole document (test/debug helper); bumps the revision. */
export function resetDocument(next: DocumentState = createInitialDocument()): void {
  commitState(next);
}

/** Convenience namespace mirroring the module exports. */
export const documentStore = {
  getState,
  subscribe,
  dispatch,
  getRevision,
  setHoverPreview,
  getHoverPreview,
  subscribeHover,
  resetDocument,
};

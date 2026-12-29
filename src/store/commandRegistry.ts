/**
 * Command registry: the single mutation path for the document (Spec 008, S1).
 *
 * Every user action is a Command (store/types.ts). dispatch() applies it to a
 * copy-on-write clone, snapshots the previous state into the undo stack (cap
 * 100) and commits the new state through documentStore. Consecutive edits of
 * the same parameter within 500 ms collapse into one history entry.
 *
 * Undo/redo, clipboard and preset storage live here too; the UI never mutates
 * DocumentState directly.
 */
import type {
  Command,
  CommandResult,
  DocumentState,
  EffectInstance,
  EffectZone,
  HistoryEntry,
  Interp,
  Keyframe,
  Layer,
  ParamTrack,
  RegistryDepth,
} from "./types";
import {
  commitState,
  createTextLayer,
  getState as getDocumentState,
  subscribe as subscribeDocument,
} from "./documentStore";
import { evaluateTrack } from "../engine/keyframes";
import { effectParamSchema } from "../catalog/views";

/** Undo history cap (frozen by the brief). */
export const HISTORY_LIMIT = 100;
/** set_param coalescing window in milliseconds (frozen by the brief). */
export const COALESCE_WINDOW_MS = 500;
/** localStorage key for saved presets (frozen by the brief). */
export const PRESETS_STORAGE_KEY = "insane-fx-presets";

/* --------------------------------- helpers -------------------------------- */

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Copy-on-write clone (structuredClone with a JSON fallback). */
export function cloneDocument<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Deterministic unique id: prefix_1, prefix_2, ... skipping taken ids. */
function uniqueId(prefix: string, taken: Set<string>): string {
  let n = 1;
  let id = `${prefix}_${n}`;
  while (taken.has(id)) {
    n += 1;
    id = `${prefix}_${n}`;
  }
  taken.add(id);
  return id;
}

/** Every id currently in the document (layers, effects, keyframes). */
function collectIds(doc: DocumentState): Set<string> {
  const ids = new Set<string>();
  for (const layer of doc.layers) {
    ids.add(layer.id);
    for (const effect of layer.effects) {
      ids.add(effect.id);
      for (const track of Object.values(effect.params)) {
        for (const keyframe of track.keyframes) ids.add(keyframe.id);
      }
    }
  }
  return ids;
}

/** Selected layer, or the first layer when nothing is selected. */
function targetLayer(doc: DocumentState): Layer | null {
  if (doc.selectedLayerId) {
    const found = doc.layers.find((l) => l.id === doc.selectedLayerId);
    if (found) return found;
  }
  return doc.layers.length > 0 ? doc.layers[0] : null;
}

interface EffectLocation {
  layer: Layer;
  effect: EffectInstance;
  index: number;
}

function findEffect(doc: DocumentState, effectInstanceId: string): EffectLocation | null {
  for (const layer of doc.layers) {
    const index = layer.effects.findIndex((e) => e.id === effectInstanceId);
    if (index >= 0) return { layer, effect: layer.effects[index], index };
  }
  return null;
}

function trackOf(effect: EffectInstance, paramKey: string): ParamTrack | null {
  return effect.params[paramKey] ?? null;
}

function clampToTrack(track: ParamTrack, value: number): number {
  if (!Number.isFinite(value)) return track.value;
  const lo = Math.min(track.min, track.max);
  const hi = Math.max(track.min, track.max);
  return clamp(value, lo, hi);
}

/**
 * Build default ParamTracks from an effect's schema (used by apply_effect when
 * the command carries no params).
 */
export function createParamTracks(effectId: string): Record<string, ParamTrack> {
  const out: Record<string, ParamTrack> = {};
  effectParamSchema(effectId).forEach((schema) => {
    out[schema.key] = {
      value: schema.default,
      keyframes: [],
      min: schema.min,
      max: schema.max,
      step: schema.step,
      label: schema.label,
      defaultValue: schema.default,
    };
  });
  return out;
}

/** One entry of the "insane-fx-presets" localStorage array. */
export interface SavedPreset {
  name: string;
  effects: Array<{
    effectId: string;
    name: string;
    enabled: boolean;
    params: Record<string, ParamTrack>;
    zone?: EffectZone;
  }>;
  createdAt: number;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Read saved presets from localStorage ([] when unavailable/corrupt). */
export function readPresets(): SavedPreset[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(PRESETS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as SavedPreset[]) : [];
  } catch {
    return [];
  }
}

/* -------------------------------- outcomes -------------------------------- */

interface ReduceOutcome {
  /** New document, when the command changes it. */
  state?: DocumentState;
  /** Error message: the command is rejected. */
  error?: string;
  /** Whether the change should create an undo entry. */
  history: boolean;
  /** Coalescing key (set_param only). */
  coalesceKey?: string;
  /** History label. */
  label: string;
}

const ok = (label: string, state?: DocumentState, history = true, coalesceKey?: string): ReduceOutcome => ({
  label,
  state,
  history,
  coalesceKey,
});
const fail = (label: string, error: string): ReduceOutcome => ({ label, error, history: false });

/* -------------------------------- registry -------------------------------- */

export interface CommandRegistry {
  dispatch(command: Command): CommandResult;
  undo(): CommandResult;
  redo(): CommandResult;
  canUndo(): boolean;
  canRedo(): boolean;
  depth(): RegistryDepth;
  subscribe(listener: (state: DocumentState) => void): () => void;
  getState(): DocumentState;
  /** Read-only history snapshot (undo stack, newest last) for tests/debug. */
  history(): HistoryEntry[];
}

export interface RegistryOptions {
  historyLimit?: number;
  coalesceMs?: number;
}

/**
 * Create an independent CommandRegistry (own history stacks, shared document
 * state from documentStore). The app uses the singleton `registry`.
 */
export function createRegistry(options: RegistryOptions = {}): CommandRegistry {
  const historyLimit = options.historyLimit ?? HISTORY_LIMIT;
  const coalesceMs = options.coalesceMs ?? COALESCE_WINDOW_MS;

  const undoStack: HistoryEntry[] = [];
  const redoStack: HistoryEntry[] = [];
  let lastCoalesce: { key: string; timestamp: number } | null = null;
  let historyCounter = 0;

  // Module-level clipboard buffer for copy/paste settings (not in history).
  let clipboard: { effectId: string; params: Record<string, ParamTrack> } | null = null;

  const nextHistoryId = (): string => {
    historyCounter += 1;
    return `hist_${historyCounter}`;
  };

  function pushUndo(
    before: DocumentState,
    label: string,
    command: Command["type"],
    coalesceKey?: string
  ): void {
    const now = Date.now();
    if (
      coalesceKey &&
      lastCoalesce &&
      lastCoalesce.key === coalesceKey &&
      now - lastCoalesce.timestamp < coalesceMs
    ) {
      // Fold into the previous history entry: keep the older before-state.
      lastCoalesce.timestamp = now;
      return;
    }
    undoStack.push({
      id: nextHistoryId(),
      label,
      command,
      state: cloneDocument(before),
      timestamp: now,
    });
    if (undoStack.length > historyLimit) undoStack.shift();
    redoStack.length = 0;
    lastCoalesce = coalesceKey ? { key: coalesceKey, timestamp: now } : null;
  }

  function undo(): CommandResult {
    lastCoalesce = null;
    const entry = undoStack.pop();
    if (!entry) return { ok: false, error: "Nothing to undo" };
    redoStack.push({
      id: nextHistoryId(),
      label: entry.label,
      command: entry.command,
      state: cloneDocument(getDocumentState()),
      timestamp: Date.now(),
    });
    commitState(cloneDocument(entry.state));
    return { ok: true };
  }

  function redo(): CommandResult {
    lastCoalesce = null;
    const entry = redoStack.pop();
    if (!entry) return { ok: false, error: "Nothing to redo" };
    undoStack.push({
      id: nextHistoryId(),
      label: entry.label,
      command: entry.command,
      state: cloneDocument(getDocumentState()),
      timestamp: Date.now(),
    });
    commitState(cloneDocument(entry.state));
    return { ok: true };
  }

  function dispatch(command: Command): CommandResult {
    if (!command || typeof command !== "object" || typeof command.type !== "string") {
      return { ok: false, error: "Invalid command" };
    }
    if (command.type === "undo") return undo();
    if (command.type === "redo") return redo();

    const before = getDocumentState();
    const outcome = reduce(cloneDocument(before), command);
    if (outcome.error) return { ok: false, error: outcome.error };
    if (outcome.state) {
      if (outcome.history) pushUndo(before, outcome.label, command.type, outcome.coalesceKey);
      commitState(outcome.state);
    }
    return { ok: true };
  }

  /* ------------------------------- reducer -------------------------------- */

  function reduce(doc: DocumentState, cmd: Command): ReduceOutcome {
    switch (cmd.type) {
      case "apply_effect": {
        const layer = targetLayer(doc);
        if (!layer) return fail(cmd.type, "No layer to apply the effect to");
        const ids = collectIds(doc);
        const hasParams = cmd.params && Object.keys(cmd.params).length > 0;
        const instance: EffectInstance = {
          id: uniqueId("fx", ids),
          effectId: cmd.effectId,
          name: cmd.name || cmd.effectId,
          enabled: true,
          params: hasParams ? cloneDocument(cmd.params) : createParamTracks(cmd.effectId),
        };
        layer.effects.push(instance);
        return ok(cmd.type, doc);
      }

      case "toggle_effect": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        found.effect.enabled = !found.effect.enabled;
        return ok(cmd.type, doc);
      }

      case "set_param": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        const track = trackOf(found.effect, cmd.paramKey);
        if (!track) return fail(cmd.type, `Parameter not found: ${cmd.paramKey}`);
        if (!Number.isFinite(cmd.value)) return fail(cmd.type, "Parameter value must be finite");
        track.value = clampToTrack(track, cmd.value);
        return ok(
          cmd.type,
          doc,
          true,
          `set_param|${cmd.effectInstanceId}|${cmd.paramKey}`
        );
      }

      case "reset_effect": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        Object.values(found.effect.params).forEach((track) => {
          track.value = track.defaultValue ?? track.value;
          track.keyframes = [];
        });
        found.effect.enabled = true;
        return ok(cmd.type, doc);
      }

      case "delete_effect": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        found.layer.effects.splice(found.index, 1);
        return ok(cmd.type, doc);
      }

      case "duplicate_effect": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        const ids = collectIds(doc);
        const copy: EffectInstance = {
          ...cloneDocument(found.effect),
          id: uniqueId("fx", ids),
          name: `${found.effect.name} Copy`,
        };
        found.layer.effects.splice(found.index + 1, 0, copy);
        return ok(cmd.type, doc);
      }

      case "reorder_effect": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        const target = found.index + cmd.delta;
        if (target < 0 || target >= found.layer.effects.length) {
          return fail(cmd.type, "Effect is already at the edge of the stack");
        }
        const [moved] = found.layer.effects.splice(found.index, 1);
        found.layer.effects.splice(target, 0, moved);
        return ok(cmd.type, doc);
      }

      case "copy_settings": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        clipboard = {
          effectId: found.effect.effectId,
          params: cloneDocument(found.effect.params),
        };
        return { label: cmd.type, history: false };
      }

      case "paste_settings": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        if (!clipboard) return fail(cmd.type, "Clipboard is empty");
        Object.entries(clipboard.params).forEach(([key, source]) => {
          const existing = found.effect.params[key];
          if (!existing) {
            found.effect.params[key] = cloneDocument(source);
            return;
          }
          existing.value = clampToTrack(existing, source.value);
          existing.keyframes = cloneDocument(source.keyframes).map((kf) => ({
            ...kf,
            value: clampToTrack(existing, kf.value),
          }));
        });
        return ok(cmd.type, doc);
      }

      case "save_preset": {
        const layer = targetLayer(doc);
        if (!layer) return fail(cmd.type, "No layer to save");
        const store = storage();
        if (store) {
          const presets = readPresets();
          presets.unshift({
            name: cmd.name,
            effects: layer.effects.map((effect) => ({
              effectId: effect.effectId,
              name: effect.name,
              enabled: effect.enabled,
              params: cloneDocument(effect.params),
              zone: effect.zone ? { ...effect.zone } : undefined,
            })),
            createdAt: Date.now(),
          });
          try {
            store.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets));
          } catch {
            /* storage full: preset is dropped, command still succeeds */
          }
        }
        return { label: cmd.type, history: false };
      }

      case "add_keyframe": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        const track = trackOf(found.effect, cmd.paramKey);
        if (!track) return fail(cmd.type, `Parameter not found: ${cmd.paramKey}`);
        const frame = Math.max(0, Math.round(cmd.frame));
        const value =
          cmd.value !== undefined && Number.isFinite(cmd.value)
            ? clampToTrack(track, cmd.value)
            : evaluateTrack(track, frame);
        const interp: Interp = cmd.interp ?? "linear";
        const existing = track.keyframes.find((kf) => kf.frame === frame);
        if (existing) {
          existing.value = value;
          existing.interp = interp;
        } else {
          const ids = collectIds(doc);
          track.keyframes.push({ id: uniqueId("kf", ids), frame, value, interp });
          track.keyframes.sort((a, b) => a.frame - b.frame);
        }
        track.value = value;
        return ok(cmd.type, doc);
      }

      case "delete_keyframe": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        const track = trackOf(found.effect, cmd.paramKey);
        if (!track) return fail(cmd.type, `Parameter not found: ${cmd.paramKey}`);
        const index = track.keyframes.findIndex((kf) => kf.id === cmd.keyframeId);
        if (index < 0) return fail(cmd.type, `Keyframe not found: ${cmd.keyframeId}`);
        track.keyframes.splice(index, 1);
        return ok(cmd.type, doc);
      }

      case "set_keyframe_interp": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        const track = trackOf(found.effect, cmd.paramKey);
        if (!track) return fail(cmd.type, `Parameter not found: ${cmd.paramKey}`);
        const keyframe = track.keyframes.find((kf) => kf.id === cmd.keyframeId);
        if (!keyframe) return fail(cmd.type, `Keyframe not found: ${cmd.keyframeId}`);
        keyframe.interp = cmd.interp;
        // Graph-editor handle drags persist the bezier control points too.
        const bz = (cmd as { bezier?: { x1: number; y1: number; x2: number; y2: number } }).bezier;
        if (bz) keyframe.bezier = { ...bz };
        return ok(cmd.type, doc);
      }

      case "bake_curve_keys": {
        const found = findEffect(doc, cmd.effectInstanceId);
        if (!found) return fail(cmd.type, `Effect not found: ${cmd.effectInstanceId}`);
        const track = trackOf(found.effect, cmd.paramKey);
        if (!track) return fail(cmd.type, `Parameter not found: ${cmd.paramKey}`);
        if (!Array.isArray(cmd.keys) || cmd.keys.length === 0) {
          return fail(cmd.type, "No baked keys supplied");
        }
        // Replace-not-stack: drop prior keys carrying the same bake tag.
        const kept = track.keyframes.filter((kf) => kf.tag !== cmd.tag);
        // Any hand key on the exact same frame as a baked key is replaced too.
        const bakedFrames = new Set(cmd.keys.map((k) => Math.max(0, Math.round(k.frame))));
        const survivors = kept.filter((kf) => !bakedFrames.has(kf.frame));
        const ids = collectIds(doc);
        const inserted: Keyframe[] = cmd.keys.map((k) => ({
          id: uniqueId("kf", ids),
          frame: Math.max(0, Math.round(k.frame)),
          value: clampToTrack(track, k.value),
          interp: k.interp ?? "linear",
          tag: cmd.tag,
        }));
        track.keyframes = [...survivors, ...inserted].sort((a, b) => a.frame - b.frame);
        return ok(cmd.type, doc);
      }

      case "move_keyframes": {
        if (!Array.isArray(cmd.moves) || cmd.moves.length === 0) {
          return fail(cmd.type, "No keyframe moves supplied");
        }
        const touched = new Set<ParamTrack>();
        for (const move of cmd.moves) {
          const found = findEffect(doc, move.effectInstanceId);
          if (!found) return fail(cmd.type, `Effect not found: ${move.effectInstanceId}`);
          const track = trackOf(found.effect, move.paramKey);
          if (!track) return fail(cmd.type, `Parameter not found: ${move.paramKey}`);
          const keyframe = track.keyframes.find((kf) => kf.id === move.keyframeId);
          if (!keyframe) return fail(cmd.type, `Keyframe not found: ${move.keyframeId}`);
          keyframe.frame = Math.max(0, Math.round(move.frame));
          touched.add(track);
        }
        // Collapse frames that landed on the same spot (last move wins).
        touched.forEach((track) => {
          const byFrame = new Map<number, Keyframe>();
          [...track.keyframes]
            .sort((a, b) => a.frame - b.frame)
            .forEach((kf) => byFrame.set(kf.frame, kf));
          track.keyframes = Array.from(byFrame.values()).sort((a, b) => a.frame - b.frame);
        });
        return ok(cmd.type, doc);
      }

      case "set_transform": {
        const layer = targetLayer(doc);
        if (!layer) return fail(cmd.type, "No layer selected");
        switch (cmd.field) {
          case "anchor":
          case "position": {
            const value = cmd.value;
            if (
              typeof value !== "object" ||
              value === null ||
              !Number.isFinite(value.x) ||
              !Number.isFinite(value.y)
            ) {
              return fail(cmd.type, `${cmd.field} requires a finite { x, y }`);
            }
            layer.transform[cmd.field] = { x: value.x, y: value.y };
            return ok(cmd.type, doc);
          }
          case "scale":
          case "rotation":
          case "opacity": {
            const value = cmd.value;
            if (typeof value !== "number" || !Number.isFinite(value)) {
              return fail(cmd.type, `${cmd.field} requires a finite number`);
            }
            if (cmd.field === "opacity") layer.transform.opacity = clamp(value, 0, 1);
            else layer.transform[cmd.field] = value;
            return ok(cmd.type, doc);
          }
          default:
            return fail(cmd.type, `Unknown transform field: ${String(cmd.field)}`);
        }
      }

      case "apply_animation": {
        const layer = targetLayer(doc);
        if (!layer) return fail(cmd.type, "No layer selected");
        if (!cmd.animationId) {
          // Empty id = explicit removal (Animation Controls "Remove").
          layer.animationId = undefined;
          layer.animationParams = undefined;
          return ok(cmd.type, doc);
        }
        layer.animationId = cmd.animationId;
        layer.animationParams = { ...cmd.params };
        return ok(cmd.type, doc);
      }

      case "add_text_layer": {
        const ids = collectIds(doc);
        const text = typeof cmd.text === "string" ? cmd.text : "";
        const layer = createTextLayer(uniqueId("layer", ids), text, text.trim() || "Text Layer");
        doc.layers.push(layer); // top of the stack
        doc.selectedLayerId = layer.id;
        return ok(cmd.type, doc);
      }

      case "set_clip": {
        const layer = targetLayer(doc);
        if (!layer) return fail(cmd.type, "No layer selected");
        if (cmd.kind !== "video" && cmd.kind !== "image") {
          return fail(cmd.type, `Unsupported clip kind: ${String(cmd.kind)}`);
        }
        if (!cmd.srcPath) return fail(cmd.type, "Clip path is empty");
        layer.kind = cmd.kind;
        layer.srcPath = cmd.srcPath;
        const base = cmd.srcPath.split(/[\\/]/).pop();
        if (base) layer.name = base;
        return ok(cmd.type, doc);
      }

      case "select_layer": {
        if (cmd.layerId !== null && !doc.layers.some((l) => l.id === cmd.layerId)) {
          return fail(cmd.type, `Layer not found: ${cmd.layerId}`);
        }
        doc.selectedLayerId = cmd.layerId;
        // Selection is not undoable (kept out of history on purpose).
        return { label: cmd.type, state: doc, history: false };
      }

      case "undo":
      case "redo":
        // Handled by dispatch() before the reducer.
        return { label: cmd.type, history: false };

      default:
        return fail("unknown", `Unknown command: ${(cmd as { type?: string }).type}`);
    }
  }

  return {
    dispatch,
    undo,
    redo,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    depth: () => ({ undo: undoStack.length, redo: redoStack.length }),
    subscribe: (listener) => subscribeDocument(listener),
    getState: getDocumentState,
    history: () => [...undoStack],
  };
}

/** Singleton registry used by the app, documentStore and test hooks. */
export const registry: CommandRegistry = createRegistry();

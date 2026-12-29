/**
 * Shared studio helpers (Spec 008, S2).
 *
 * Everything here is defensive: S1's engine/store modules are the frozen
 * contract, but their runtime shapes are normalised here so a partial or
 * evolving implementation can never crash the UI. No store state is ever
 * mutated directly - mutations only go through `store.dispatch`.
 */
import type { EffectEntry } from "../catalog/index";
import { ALL_EFFECTS, CATEGORIES } from "../catalog/index";
import { invoke } from "@tauri-apps/api/core";
import * as tauriBridgeModule from "../engine/tauriBridge";
import { isDesktop } from "../engine/tauriBridge";
import { ANIMATIONS } from "../engine/animations";
import { evaluateTrack } from "../engine/keyframes";
import { effectParamSchema, getViews } from "../catalog/views";
import { documentStore as store } from "../store/documentStore";
import type { Command, EffectInstance, Interp, Keyframe, ParamTrack } from "../store/types";

/* ------------------------------- math -------------------------------- */

export const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v));

export const clamp01 = (v: number): number => clamp(v, 0, 1);

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/* ------------------------------ labels ------------------------------- */

export function prettyName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatNumber(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return "0";
  return Number(v.toFixed(digits)).toString();
}

/* ------------------------------- time -------------------------------- */

export function frameToSeconds(frame: number, fps: number): number {
  return fps > 0 ? frame / fps : 0;
}

export function secondsToFrame(seconds: number, fps: number): number {
  return Math.round(seconds * Math.max(1, fps));
}

/* ------------------------------ tracks ------------------------------- */

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function cloneTrack(track: ParamTrack): ParamTrack {
  return {
    value: num(track?.value, 0),
    keyframes: Array.isArray(track?.keyframes)
      ? track.keyframes.map((k) => ({
          id: String(k.id ?? ""),
          frame: num(k.frame, 0),
          value: num(k.value, 0),
          interp: (k.interp ?? "linear") as Interp,
          ...(k.bezier ? { bezier: { ...k.bezier } } : {}),
        }))
      : [],
    min: num(track?.min, 0),
    max: num(track?.max, 1),
    step: num(track?.step, 0.01),
    label: typeof track?.label === "string" && track.label ? track.label : "Amount",
  };
}

function trackFromSchema(def: Record<string, unknown>, key: string): ParamTrack {
  const min = num(def.min, 0);
  const max = num(def.max, 1);
  const fallback = min + (max - min) / 2;
  return {
    value: num(def.default ?? def.value, fallback),
    keyframes: Array.isArray(def.keyframes) ? (def.keyframes as Keyframe[]) : [],
    min,
    max,
    step: num(def.step, 0.01),
    label:
      (typeof def.label === "string" && def.label) ||
      (typeof def.name === "string" && def.name) ||
      prettyName(key),
  };
}

/**
 * Build the initial ParamTrack map for an effect from S1's schema, falling
 * back to the catalog's parametric sliders and finally a single Amount track.
 * Everything is cloned so no schema object is ever shared with the document.
 */
export function paramTracksForEffect(effect: EffectEntry): Record<string, ParamTrack> {
  const out: Record<string, ParamTrack> = {};
  const preferCatalogSliders =
    !(effect.id in ALL_EFFECTS) && (effect.parametric_sliders?.length ?? 0) > 0;
  if (preferCatalogSliders) {
    for (const slider of effect.parametric_sliders ?? []) {
      out[slider.name] = {
        value: slider.default,
        keyframes: [],
        min: slider.min,
        max: slider.max,
        step: slider.step,
        label: prettyName(slider.name),
      };
    }
    return out;
  }

  let schema: unknown = null;
  try {
    schema = effectParamSchema(effect.id) as unknown;
  } catch {
    schema = null;
  }

  if (Array.isArray(schema)) {
    for (const item of schema) {
      if (!item || typeof item !== "object") continue;
      const d = item as Record<string, unknown>;
      const key = String(d.key ?? d.name ?? d.id ?? "");
      if (!key) continue;
      out[key] = trackFromSchema(d, key);
    }
  } else if (schema && typeof schema === "object") {
    for (const [key, item] of Object.entries(schema as Record<string, unknown>)) {
      if (!item || typeof item !== "object") continue;
      const d = item as Record<string, unknown>;
      if ("keyframes" in d || "value" in d || "min" in d || "max" in d) {
        out[key] = "keyframes" in d || "value" in d ? cloneTrack(d as unknown as ParamTrack) : trackFromSchema(d, key);
      } else {
        out[key] = trackFromSchema(d, key);
      }
    }
  }

  if (Object.keys(out).length === 0) {
    for (const slider of effect.parametric_sliders ?? []) {
      out[slider.name] = {
        value: slider.default,
        keyframes: [],
        min: slider.min,
        max: slider.max,
        step: slider.step,
        label: prettyName(slider.name),
      };
    }
  }
  if (Object.keys(out).length === 0) {
    out.amount = { value: 0.5, keyframes: [], min: 0, max: 1, step: 0.01, label: "Amount" };
  }
  return out;
}

/** Current numeric value of every param at a frame (animated when keyed). */
export function paramsAt(instance: EffectInstance, frame: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, track] of Object.entries(instance.params ?? {})) {
    try {
      out[key] = track.keyframes?.length ? evaluateTrack(track, frame) : num(track.value, 0);
    } catch {
      out[key] = num(track.value, 0);
    }
  }
  return out;
}

export function valueAt(track: ParamTrack, frame: number): number {
  try {
    if (track.keyframes?.length) return evaluateTrack(track, frame);
  } catch {
    /* fall through to the base value */
  }
  return num(track.value, 0);
}

export function sortedKeyframes(track: ParamTrack): Keyframe[] {
  return [...(track.keyframes ?? [])].sort((a, b) => a.frame - b.frame);
}

/* ----------------------------- commands ------------------------------ */

/** Dispatch a command through S1's registry; never throws into React. */
export function dispatchCommand(cmd: unknown): { ok: boolean; error?: string } {
  try {
    return store.dispatch(cmd as Command);
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * Call a Spec 008 IPC command. Prefers S3's bridge wrapper when it exists,
 * falling back to the frozen IPC contract (`invoke`) so the UI builds and runs
 * regardless of the wrapper landing order.
 */
export async function callIpc<T>(
  name: string,
  args: Record<string, unknown>,
  bridgeName?: string,
  bridgeArgs?: unknown[]
): Promise<T> {
  if (!isDesktop()) throw new Error("desktop app required");
  const bridge = tauriBridgeModule as unknown as Record<string, unknown>;
  const fn = bridgeName ? bridge[bridgeName] : undefined;
  if (typeof fn === "function") {
    try {
      return (await (fn as (...a: unknown[]) => Promise<T>)(...(bridgeArgs ?? [args]))) as T;
    } catch {
      /* wrapper signature mismatch - fall through to the raw IPC contract */
    }
  }
  return invoke<T>(name, args);
}

/* -------------------------- keyframe ids ----------------------------- */

export function kfFullId(instanceId: string, paramKey: string, keyframeId: string): string {
  return `${instanceId}|${paramKey}|${keyframeId}`;
}

export function parseKfFullId(
  full: string
): { instanceId: string; paramKey: string; keyframeId: string } | null {
  const parts = full.split("|");
  if (parts.length !== 3) return null;
  return { instanceId: parts[0], paramKey: parts[1], keyframeId: parts[2] };
}

export const INTERP_OPTIONS: ReadonlyArray<{ value: Interp; label: string }> = [
  { value: "linear", label: "Linear" },
  { value: "hold", label: "Hold" },
  { value: "ease_in", label: "Ease In" },
  { value: "ease_out", label: "Ease Out" },
  { value: "ease_in_out", label: "Ease In-Out" },
  { value: "bezier", label: "Bezier" },
];

/* ---------------------------- animations ----------------------------- */

export interface StudioAnimation {
  id: string;
  name: string;
  group: "in" | "out" | "loop";
}

export function normalizeAnimations(raw: unknown): StudioAnimation[] {
  if (!Array.isArray(raw)) return [];
  const out: StudioAnimation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const d = item as Record<string, unknown>;
    const id = String(d.id ?? d.name ?? "");
    if (!id) continue;
    out.push({
      id,
      name: String(d.name ?? d.id ?? prettyName(id)),
      group: d.group === "out" ? "out" : d.group === "loop" ? "loop" : "in",
    });
  }
  return out;
}

let animationCache: StudioAnimation[] | null = null;

export function studioAnimations(): StudioAnimation[] {
  if (animationCache) return animationCache;
  animationCache = normalizeAnimations(ANIMATIONS as unknown);
  return animationCache;
}

/**
 * Reduce whatever evaluateAnimation returns to one representative number
 * (progress / scale / x / the value itself) for the animated card previews.
 */
export function animationPreviewValue(raw: unknown, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (raw && typeof raw === "object") {
    const d = raw as Record<string, unknown>;
    for (const key of ["progress", "scale", "positionX", "positionY", "rotation", "x", "value", "amount", "opacity"]) {
      const v = d[key];
      if (typeof v === "number" && Number.isFinite(v)) return v;
    }
  }
  return fallback;
}

/* ------------------------------ views -------------------------------- */

export interface StudioView {
  id: string;
  name: string;
  category: string | null;
  effectIds: string[] | null;
}

function normalizeView(item: unknown): StudioView | null {
  if (typeof item === "string") return { id: item, name: prettyName(item), category: item, effectIds: null };
  if (!item || typeof item !== "object") return null;
  const d = item as Record<string, unknown>;
  const id = String(d.id ?? d.category ?? d.name ?? d.label ?? "");
  if (!id) return null;
  const rawList = d.effects ?? d.effectIds ?? d.items;
  let effectIds: string[] | null = null;
  if (Array.isArray(rawList)) {
    effectIds = rawList
      .map((entry) =>
        typeof entry === "string"
          ? entry
          : entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
            ? (entry as { id: string }).id
            : ""
      )
      .filter((entry): entry is string => !!entry);
  }
  return {
    id,
    name: String(d.name ?? d.label ?? prettyName(id)),
    category: typeof d.category === "string" ? d.category : id,
    effectIds,
  };
}

let viewCache: StudioView[] | null = null;

export function studioViews(): StudioView[] {
  if (viewCache && viewCache.length) return viewCache;
  const sources: unknown[] = [];
  try {
    sources.push(getViews());
  } catch {
    /* S1 view registry unavailable - fall back to catalogue categories */
  }
  sources.push(CATEGORIES.map((c) => c.name));
  for (const source of sources) {
    if (!Array.isArray(source)) continue;
    const views = source.map(normalizeView).filter((v): v is StudioView => v !== null);
    if (views.length) {
      viewCache = views;
      return views;
    }
  }
  viewCache = [];
  return viewCache;
}

export function viewMatches(view: StudioView, effect: EffectEntry): boolean {
  if (view.effectIds) return view.effectIds.includes(effect.id);
  if (view.category) return effect.category === view.category;
  return true;
}

/** Stable pseudo-random "popularity" for the Trending tab. */
export function trendingScore(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

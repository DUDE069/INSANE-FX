/**
 * Non-destructive document model for the INSANE-FX studio (Spec 008, S1).
 *
 * These are the coordinator-frozen contracts from
 * `.specify/specs/008-fx-10ref-loop-engineered-studio/spec.md` §Frozen contracts.
 * Only additive fields are allowed on top of the frozen shape:
 *   - ParamTrack.defaultValue  (needed so `reset_effect` can restore a slider)
 *   - Layer.transformTracks    (optional keyframed transform lanes)
 * Nothing has been removed or renamed.
 *
 * Invariants:
 *   - DocumentState is immutable-by-convention: every Command produces a new
 *     document (copy-on-write, see commandRegistry.ts).
 *   - Hover preview state is NOT part of DocumentState (see documentStore.ts).
 */

/** Keyframe interpolation modes (frozen). */
export type Interp =
  | "linear"
  | "hold"
  | "ease_in"
  | "ease_out"
  | "ease_in_out"
  | "bezier"
  /** Sine (half-cosine) ease, Lottie / effect.app parity. */
  | "sine"
  /** Overshooting elastic bounce, Lottie / effect.app parity. */
  | "elastic";

/** Cubic-bezier control points (CSS cubic-bezier semantics). */
export interface BezierHandle {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** A single animated value sample on a parameter track (frozen). */
export interface Keyframe {
  id: string;
  frame: number;
  value: number;
  interp: Interp;
  bezier?: BezierHandle;
  /** Additive field: replace tag, e.g. `insane.curve:<instanceId>:<property>`. */
  tag?: string;
}

/**
 * One animatable parameter track (frozen + `defaultValue`).
 * `value` is the static value used when `keyframes` is empty.
 */
export interface ParamTrack {
  value: number;
  keyframes: Keyframe[];
  min: number;
  max: number;
  step: number;
  label: string;
  /** Additive field: schema default so `reset_effect` can restore it. */
  defaultValue?: number;
}

/** Per-effect time zone on the timeline (frozen, optional). */
export interface EffectZone {
  inFrame: number;
  outFrame: number | null;
}

/** An applied effect in a layer stack (frozen). */
export interface EffectInstance {
  id: string;
  effectId: string;
  name: string;
  enabled: boolean;
  params: Record<string, ParamTrack>;
  zone?: EffectZone;
}

/** 2D point used by anchor/position (frozen). */
export interface Point2 {
  x: number;
  y: number;
}

/**
 * 2D transform hierarchy (frozen): Anchor -> Scale -> Rotation -> Position -> Opacity
 * (Friction/Olive ordering, see renderFrame.ts for the exact composition).
 */
export interface LayerTransform {
  anchor: Point2;
  scale: number;
  rotation: number;
  position: Point2;
  opacity: number;
}

/** Transform lanes that may be keyframed (additive field on Layer). */
export type TransformTrackKey =
  | "scale"
  | "rotation"
  | "opacity"
  | "positionX"
  | "positionY"
  | "anchorX"
  | "anchorY";

/** One composited layer (frozen + `transformTracks`). */
export interface Layer {
  id: string;
  kind: "video" | "image" | "text";
  name: string;
  text?: string;
  srcPath?: string;
  transform: LayerTransform;
  effects: EffectInstance[];
  animationId?: string;
  animationParams?: Record<string, number>;
  /** Additive field: optional keyframed transform lanes (override base values). */
  transformTracks?: Partial<Record<TransformTrackKey, ParamTrack>>;
}

/** The whole non-destructive document (frozen). */
export interface DocumentState {
  version: 1;
  fps: number;
  durationFrames: number;
  layers: Layer[];
  selectedLayerId: string | null;
}

/** Every user action flows through this union (frozen). */
export type Command =
  | { type: "apply_effect"; effectId: string; name: string; params: Record<string, ParamTrack> }
  | { type: "toggle_effect"; effectInstanceId: string }
  | { type: "set_param"; effectInstanceId: string; paramKey: string; value: number }
  | { type: "reset_effect"; effectInstanceId: string }
  | { type: "delete_effect"; effectInstanceId: string }
  | { type: "duplicate_effect"; effectInstanceId: string }
  | { type: "reorder_effect"; effectInstanceId: string; delta: -1 | 1 }
  | { type: "copy_settings"; effectInstanceId: string }
  | { type: "paste_settings"; effectInstanceId: string }
  | { type: "save_preset"; name: string }
  | { type: "add_keyframe"; effectInstanceId: string; paramKey: string; frame: number; value?: number; interp?: Interp }
  | { type: "delete_keyframe"; effectInstanceId: string; paramKey: string; keyframeId: string }
  | { type: "set_keyframe_interp"; effectInstanceId: string; paramKey: string; keyframeId: string; interp: Interp; bezier?: { x1: number; y1: number; x2: number; y2: number } }
  | { type: "move_keyframes"; moves: Array<{ effectInstanceId: string; paramKey: string; keyframeId: string; frame: number }> }
  | { type: "bake_curve_keys"; effectInstanceId: string; paramKey: string; tag: string; keys: Array<{ frame: number; value: number; interp: Interp }> }
  | { type: "set_transform"; field: keyof LayerTransform; value: number | { x: number; y: number } }
  | { type: "apply_animation"; animationId: string; params: Record<string, number> }
  | { type: "add_text_layer"; text: string }
  | { type: "set_clip"; srcPath: string; kind: "video" | "image" }
  | { type: "select_layer"; layerId: string | null }
  | { type: "undo" }
  | { type: "redo" };

/** One undo/redo snapshot (copy-on-write). */
export interface HistoryEntry {
  id: string;
  /** Human readable command label, e.g. "set_param". */
  label: string;
  /** Command type that produced this entry ("init" for the seed snapshot). */
  command: Command["type"] | "init";
  /** Full document snapshot. For undo entries this is the state BEFORE the command. */
  state: DocumentState;
  /** Wall-clock timestamp (ms); used for 500 ms set_param coalescing. */
  timestamp: number;
}

/** Result of a dispatched command (frozen shape: { ok, error? }). */
export interface CommandResult {
  ok: boolean;
  error?: string;
}

/** Undo/redo stack depths. */
export interface RegistryDepth {
  undo: number;
  redo: number;
}

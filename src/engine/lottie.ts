/**
 * Declarative Lottie-style keyframe document (Phase B).
 *
 * Keyframe tracks are exported as a plain JSON document: `v`, `fr`, `ip`,
 * `op`, `layers[].ks` with per-property keyframe arrays carrying the effect.app
 * easing family in `i`/`o` handles. The evaluator stays in `keyframes.ts`;
 * this is only the transport format used by Saved Animated Presets.
 */
import type { DocumentState } from "../store/types";

export interface LottieKeyframe {
  t: number;
  s: number[];
  i?: { x: number[]; y: number[] };
  o?: { x: number[]; y: number[] };
  interp?: string;
}

const EASE_HANDLES: Record<string, { x: number; y: number }> = {
  linear: { x: 0.333, y: 0.333 },
  sine: { x: 0.37, y: 0 },
  ease_in_out: { x: 0.42, y: 0 },
  bezier: { x: 0.42, y: 0 },
  elastic: { x: 0.16, y: 1 },
  ease_in: { x: 0.7, y: 0 },
  ease_out: { x: 0.3, y: 0 },
  hold: { x: 1, y: 1 },
};

export function toLottieDocument(doc: DocumentState): unknown {
  const fr = doc.fps || 30;
  const op = doc.durationFrames || 90;
  const layers = (doc.layers ?? []).map((layer, index) => {
    const ks: Record<string, LottieKeyframe[]> = {};
    for (const fx of layer.effects ?? []) {
      for (const [key, track] of Object.entries(fx.params ?? {})) {
        if (!track.keyframes?.length) continue;
        ks[`${fx.effectId}.${key}`] = [...track.keyframes]
          .sort((a, b) => a.frame - b.frame)
          .map((kf) => {
            const h = EASE_HANDLES[kf.interp] ?? EASE_HANDLES.linear;
            return {
              t: kf.frame,
              s: [kf.value],
              i: { x: [h.x], y: [h.y] },
              o: { x: [1 - h.x], y: [1 - h.y] },
              interp: kf.interp,
            };
          });
      }
    }
    for (const [key, track] of Object.entries(layer.transformTracks ?? {})) {
      if (!track?.keyframes?.length) continue;
      ks[key] = track.keyframes.map((kf) => ({
        t: kf.frame,
        s: [kf.value],
        interp: kf.interp,
      }));
    }
    return {
      ddd: 0,
      ind: index + 1,
      ty: layer.kind === "text" ? 5 : 4,
      nm: layer.name,
      ip: 0,
      op,
      st: 0,
      ks,
    };
  });
  return { v: "5.12.2", fr, ip: 0, op, w: 320, h: 180, nm: "INSANE-EFFECTS composition", ddd: 0, layers };
}

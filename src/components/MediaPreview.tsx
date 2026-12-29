import React, { useEffect, useRef, useState } from "react";
import type { EffectEntry } from "../catalog/index";
import {
  ensureKernelRenderer,
  hoverAnimation,
  isKernelRendererReady,
  onKernelReady,
  renderKernel,
} from "../engine/kernels/render";
import {
  ensureScenes,
  isSceneLoaded,
  onSceneLoaded,
  sceneCanvasSync,
  sceneUrl,
} from "../engine/kernels/scenes";
import { ensureThumbnail, onThumbnailChange, resolveThumbSpec, thumbnailUrl } from "../engine/kernels/thumbs";
import { logEvent } from "../services/consoleLog";

/** Each distinct preview URL is logged once (a card remount must not spam). */
const loggedPreviewUrls = new Set<string>();

function logPreviewOnce(
  level: "info" | "warn",
  kind: string,
  effectId: string,
  url: string,
  note?: string
): void {
  const key = `${kind}|${url}`;
  if (loggedPreviewUrls.has(key)) return;
  loggedPreviewUrls.add(key);
  if (loggedPreviewUrls.size > 600) {
    const oldest = loggedPreviewUrls.values().next().value;
    if (oldest) loggedPreviewUrls.delete(oldest);
  }
  logEvent(
    level,
    "preview",
    `[${level === "warn" ? "ERROR" : "OK"}] preview ${kind} ${effectId} <- ${url || "(empty)"}${note ? ` -> ${note}` : ""}`
  );
}

/**
 * Effect card preview (Spec 010 Phase A).
 *
 * Resting state: ONE baked hero thumbnail per effect slug (processed by its
 * real GPU kernel over its assigned CC0 scene at heroU), loaded lazily and
 * served from the bounded RAM LRU / desktop preview cache. Before the bake
 * completes the assigned scene photograph itself is shown, so every card is
 * never "same-same" and no per-card video decoder element exists.
 *
 * Hover state: a single 2D display canvas on the hovered card only, fed by
 * the ONE shared PixiJS WebGL renderer at a capped 30 fps; the rAF loop stops
 * the moment the pointer leaves (idle CPU = 0).
 */
const wrapStyle: React.CSSProperties = {
  position: "relative",
  width: "100%",
  aspectRatio: "16 / 9",
  overflow: "hidden",
  borderRadius: "6px",
  background: "#0E1014",
  border: "1px solid rgba(255,255,255,0.06)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

const mediaFillStyle: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  objectFit: "cover",
  display: "block",
};

const badgeStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: "6px",
  maxWidth: "92%",
  padding: "4px 9px",
  borderRadius: "999px",
  border: "1px solid rgba(59,130,246,0.55)",
  background: "rgba(59,130,246,0.12)",
  color: "#93c5fd",
  fontSize: "10px",
  lineHeight: 1.2,
  textAlign: "center",
  userSelect: "none",
};

const downloadIconStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: "14px",
  height: "14px",
  borderRadius: "50%",
  background: "rgba(59,130,246,0.25)",
  color: "#bfdbfe",
  fontSize: "10px",
  flexShrink: 0,
};

export interface MediaPreviewProps {
  effect: EffectEntry;
  /** Card hover state: true runs the shared live GPU preview at 30 fps. */
  previewing?: boolean;
  /** Optional content rendered when the effect has no registry kernel. */
  fallback?: React.ReactNode;
}

export const MediaPreview: React.FC<MediaPreviewProps> = ({ effect, previewing = false, fallback }) => {
  const spec = resolveThumbSpec(effect.id);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [thumb, setThumb] = useState<string | null>(() => effect.previewUrl ?? thumbnailUrl(effect.id));
  const [sceneReady, setSceneReady] = useState(false);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [kernelReady, setKernelReady] = useState(() => isKernelRendererReady());
  const [readyTick, setReadyTick] = useState(0);

  // Ask for the resting thumbnail + kernel/scene readiness (lazy, bounded).
  useEffect(() => {
    if (!spec) return;
    let alive = true;
    setThumb(effect.previewUrl ?? thumbnailUrl(effect.id));
    setSceneFailed(false);
    setSceneReady(isSceneLoaded(spec.scene));
    setKernelReady(isKernelRendererReady());

    const requestBake = () => {
      void ensureThumbnail(effect.id).then((url) => {
        if (alive && url && !effect.previewUrl) setThumb(url);
      });
    };
    requestBake();
    void ensureKernelRenderer();
    if (!isSceneLoaded(spec.scene)) void ensureScenes([spec.scene]);

    const offThumb = onThumbnailChange(() => {
      if (!alive) return;
      if (!effect.previewUrl) setThumb(thumbnailUrl(effect.id));
    });
    const offKernel = onKernelReady(() => {
      if (!alive) return;
      setKernelReady(isKernelRendererReady());
      setReadyTick((v) => v + 1);
    });
    const offScene = onSceneLoaded(() => {
      if (!alive) return;
      setSceneReady(isSceneLoaded(spec.scene));
      setReadyTick((v) => v + 1);
    });
    return () => {
      alive = false;
      offThumb();
      offKernel();
      offScene();
    };
  }, [effect.id, spec, effect.previewUrl]);

  // Hover-only live preview: capped at 30 fps and fully torn down on leave.
  useEffect(() => {
    if (!previewing || !spec) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let last = 0;
    const start = performance.now();

    const draw = (elapsedMs: number) => {
      if (!isKernelRendererReady()) {
        void ensureKernelRenderer();
        return;
      }
      const anim = hoverAnimation(elapsedMs);
      const out = renderKernel(spec, sceneCanvasSync(spec.scene), {
        t: anim.t,
        phase: anim.phase,
        time: anim.time,
      });
      if (!out) return;
      ctx.drawImage(out, 0, 0, canvas.width, canvas.height);
      canvas.dataset.previewProgress = anim.t.toFixed(3);
    };

    draw(0);
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < 33.4) return;
      last = t;
      draw(t - start);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [previewing, spec, kernelReady, readyTick]);

  const sceneSrc = spec && !sceneFailed ? sceneUrl(spec.scene) : null;

  return (
    <div
      data-preview-wrap="media"
      data-preview-effect={effect.id}
      data-preview-slug={spec?.scene}
      style={wrapStyle}
    >
      {spec ? (
        thumb ? (
          <img
            data-preview="thumb"
            data-preview-slug={spec.scene}
            src={thumb}
            alt=""
            draggable={false}
            style={mediaFillStyle}
            onLoad={(e) => logPreviewOnce("info", "load", effect.id, e.currentTarget.src)}
            onError={(e) => {
              // Broken external previewUrl or baked thumbnail: fall back to
              // scene source or offline badge instead of showing a broken icon.
              const failedUrl = e.currentTarget.src;
              const fallbackTo = !effect.previewUrl && sceneSrc ? "scene" : "offline badge";
              logPreviewOnce(
                "warn",
                "onError",
                effect.id,
                failedUrl,
                `fallback -> ${fallbackTo}`
              );
              e.currentTarget.src = "";
              if (!effect.previewUrl && sceneSrc) {
                setThumb(sceneSrc);
              } else if (effect.previewUrl) {
                setThumb(null);
              }
            }}
          />
        ) : sceneSrc ? (
          <img
            key={`${spec.scene}|${readyTick}`}
            data-preview="scene"
            data-preview-slug={spec.scene}
            data-preview-loaded={sceneReady ? "true" : "false"}
            src={sceneSrc}
            alt=""
            draggable={false}
            onLoad={(e) => logPreviewOnce("info", "scene", effect.id, e.currentTarget.src)}
            onError={(e) => {
              logPreviewOnce(
                "warn",
                "scene onError",
                effect.id,
                e.currentTarget.src,
                "fallback -> offline badge"
              );
              setSceneFailed(true);
              setThumb(null);
            }}
            style={mediaFillStyle}
          />
        ) : (
          <div
            data-preview-badge="offline"
            style={badgeStyle}
            title="No preview scene available for this effect yet."
          >
            <span aria-hidden style={downloadIconStyle}>
              &#8595;
            </span>
            <span>Preview unavailable</span>
          </div>
        )
      ) : fallback ? (
        <>{fallback}</>
      ) : (
        <div
          data-preview-badge="offline"
          style={badgeStyle}
          title="No preview scene available for this effect yet."
        >
          <span aria-hidden style={downloadIconStyle}>
            &#8595;
          </span>
          <span>Preview unavailable</span>
        </div>
      )}

      {previewing && spec && (
        <canvas
          ref={canvasRef}
          width={320}
          height={180}
          data-preview="card-canvas"
          data-preview-live="true"
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            display: "block",
          }}
        />
      )}
    </div>
  );
};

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
import {
  ensurePreviewManifestLoaded,
  onPreviewManifestChange,
  resolvePreviewAsset,
  warmRemotePreview,
  type ResolvedPreviewAsset,
} from "../engine/previewManifest";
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
 * Effect card preview — Pre-Rendered Preview Asset Pipeline (Phase 1.1).
 *
 * Primary path:
 *  - Loads looping `.webm` (VP9), `.mp4` (H.264), or `.gif` previews from
 *    `preview_manifest.json`, drop-in cache (`$LOCALDATA/INSANE-FX/preview-cache/`),
 *    or `<exe>/previews/` with zero custom PixiJS/WebGL shader execution.
 *  - At rest, renders a lightweight poster or metadata-only frame (zero decode loop).
 *  - On hover (`previewing === true`), plays the looping `.webm`/`.mp4`/`.gif`.
 *
 * Optional fallback:
 *  - Only when no pre-made preview asset exists for `effect.id`, falls back to the
 *    legacy PixiJS `renderKernel` thumbnail/hover canvas.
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
  /** Card hover state: true plays the pre-made preview (or fallback kernel at 30 fps). */
  previewing?: boolean;
  /** Disable PixiJS/WebGL kernel fallback (e.g. inside zero-WebGL Dock Mode). */
  disableWebglFallback?: boolean;
  /** Optional content rendered when neither pre-made preview nor kernel exists. */
  fallback?: React.ReactNode;
}

export const MediaPreview: React.FC<MediaPreviewProps> = ({
  effect,
  previewing = false,
  disableWebglFallback = false,
  fallback,
}) => {
  const [premade, setPremade] = useState<ResolvedPreviewAsset | null>(() =>
    resolvePreviewAsset(effect.id, effect.previewUrl)
  );
  const [premadeFailed, setPremadeFailed] = useState(false);

  const spec = resolveThumbSpec(effect.id);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [thumb, setThumb] = useState<string | null>(() => effect.previewUrl ?? thumbnailUrl(effect.id));
  const [sceneReady, setSceneReady] = useState(false);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [kernelReady, setKernelReady] = useState(() => isKernelRendererReady());
  const [readyTick, setReadyTick] = useState(0);

  // Sync with Drop-In Preview Registry (`preview_manifest.json` + local cache).
  useEffect(() => {
    let alive = true;
    setPremadeFailed(false);
    setPremade(resolvePreviewAsset(effect.id, effect.previewUrl));
    void ensurePreviewManifestLoaded().then(() => {
      if (!alive) return;
      const found = resolvePreviewAsset(effect.id, effect.previewUrl);
      setPremade(found);
      if (found && /^https?:\/\//i.test(found.url)) {
        warmRemotePreview(effect.id);
      }
    });
    const offManifest = onPreviewManifestChange(() => {
      if (!alive) return;
      setPremadeFailed(false);
      setPremade(resolvePreviewAsset(effect.id, effect.previewUrl));
    });
    return () => {
      alive = false;
      offManifest();
    };
  }, [effect.id, effect.previewUrl]);

  const usePremade = Boolean(premade && !premadeFailed);

  // Lazy-load & clean decoder teardown off-hover so scrolling 200+ cards never leaks decoders.
  useEffect(() => {
    if (!usePremade || !premade || premade.kind === "gif") return;
    const video = videoRef.current;
    if (!video) return;
    if (previewing) {
      video.currentTime = 0;
      const p = video.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          /* autoplay policy fallback */
        });
      }
    }
    return () => {
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch {
        /* ignore cleanup errors */
      }
    };
  }, [usePremade, premade, previewing]);

  // Optional PixiJS fallback ONLY when no pre-made preview exists AND WebGL fallback is enabled.
  useEffect(() => {
    if (usePremade || !spec || disableWebglFallback) return;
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
      if (alive && !effect.previewUrl) setThumb(thumbnailUrl(effect.id));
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
  }, [usePremade, effect.id, spec, effect.previewUrl]);

  // Fallback PixiJS hover canvas ONLY when no pre-made preview exists AND WebGL fallback is enabled.
  useEffect(() => {
    if (usePremade || !previewing || !spec || disableWebglFallback) return;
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
  }, [usePremade, previewing, spec, kernelReady, readyTick]);

  const sceneSrc = spec && !sceneFailed ? sceneUrl(spec.scene) : null;

  return (
    <div
      data-preview-wrap="media"
      data-preview-effect={effect.id}
      data-preview-mode={usePremade ? "premade" : "fallback-kernel"}
      data-preview-slug={spec?.scene}
      style={wrapStyle}
    >
      {usePremade && premade ? (
        premade.kind === "gif" ? (
          <img
            data-preview="premade-gif"
            src={!previewing && premade.posterUrl ? premade.posterUrl : premade.url}
            alt=""
            draggable={false}
            style={mediaFillStyle}
            onLoad={(e) => logPreviewOnce("info", "premade-gif", effect.id, e.currentTarget.src)}
            onError={(e) => {
              logPreviewOnce("warn", "premade-gif-error", effect.id, e.currentTarget.src, "fallback -> kernel");
              setPremadeFailed(true);
            }}
          />
        ) : previewing ? (
          <>
            {premade.posterUrl && (
              <img
                data-preview="premade-poster"
                src={premade.posterUrl}
                alt=""
                draggable={false}
                style={mediaFillStyle}
              />
            )}
            <video
              ref={videoRef}
              data-preview="premade-video"
              src={premade.url}
              poster={premade.posterUrl ?? thumb ?? sceneSrc ?? undefined}
              autoPlay
              loop
              muted
              playsInline
              preload="auto"
              draggable={false}
              style={mediaFillStyle}
              onLoadedData={(e) =>
                logPreviewOnce("info", `premade-${premade.kind}`, effect.id, e.currentTarget.currentSrc || premade.url)
              }
              onError={(e) => {
                logPreviewOnce(
                  "warn",
                  `premade-${premade.kind}-error`,
                  effect.id,
                  e.currentTarget.currentSrc || premade.url,
                  "fallback -> kernel"
                );
                setPremadeFailed(true);
              }}
            />
          </>
        ) : (
          <img
            data-preview="premade-video-idle"
            src={premade.posterUrl ?? thumb ?? sceneSrc ?? "/scenes/city_neon.webp"}
            alt=""
            loading="lazy"
            draggable={false}
            style={mediaFillStyle}
          />
        )
      ) : spec ? (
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
              const failedUrl = e.currentTarget.src;
              const fallbackTo = !effect.previewUrl && sceneSrc ? "scene" : "offline badge";
              logPreviewOnce("warn", "onError", effect.id, failedUrl, `fallback -> ${fallbackTo}`);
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
              logPreviewOnce("warn", "scene onError", effect.id, e.currentTarget.src, "fallback -> offline badge");
              setSceneFailed(true);
              setThumb(null);
            }}
            style={mediaFillStyle}
          />
        ) : (
          <div data-preview-badge="offline" style={badgeStyle} title="No preview available yet.">
            <span aria-hidden style={downloadIconStyle}>
              &#8595;
            </span>
            <span>Preview unavailable</span>
          </div>
        )
      ) : fallback ? (
        <>{fallback}</>
      ) : (
        <div data-preview-badge="offline" style={badgeStyle} title="No preview available yet.">
          <span aria-hidden style={downloadIconStyle}>
            &#8595;
          </span>
          <span>Preview unavailable</span>
        </div>
      )}

      {!usePremade && previewing && spec && !disableWebglFallback && (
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

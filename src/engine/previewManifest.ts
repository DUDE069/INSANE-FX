/**
 * Pre-Rendered Preview Asset Registry (Drop-In Manifest + Cache Resolution)
 *
 * Resolves pre-made looping `.webm` (VP9), `.mp4` (H.264), or `.gif` previews
 * for effect cards without executing custom WebGL/PixiJS preview shaders.
 *
 * Resolution priority:
 *  1. User drop-in files discovered in `$LOCALDATA/INSANE-FX/preview-cache/`,
 *     `<exe_dir>/previews/`, or `<app>/public/previews/` (`<effect_id>.webm|.mp4|.gif`)
 *  2. Entries declared in `public/previews/preview_manifest.json` (or user-dropped
 *     `preview_manifest.json` in `preview-cache/`), supporting local paths and
 *     cached remote open-source CDN URLs.
 *  3. Optional `effect.previewUrl` on the catalog item itself.
 *
 * If none exist, `resolvePreviewAsset()` returns `null` so `MediaPreview` can
 * optionally fall back to the legacy PixiJS kernel renderer.
 */
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { logEvent } from "../services/consoleLog";

export type PreviewAssetKind = "webm" | "mp4" | "gif";

export interface PreviewManifestEntry {
  effectId: string;
  src: string;
  kind?: PreviewAssetKind;
  poster?: string;
  blendHint?: string;
  source?: string;
}

export interface PreviewManifestFile {
  version: number;
  generatedAt?: string;
  previews: Record<
    string,
    | string
    | {
        src: string;
        kind?: PreviewAssetKind;
        poster?: string;
        blendHint?: string;
        source?: string;
      }
  >;
}

export interface ResolvedPreviewAsset {
  effectId: string;
  url: string;
  kind: PreviewAssetKind;
  posterUrl?: string;
  origin: "dropin" | "manifest" | "remote-cached" | "catalog";
}

interface RustDropinPreviewItem {
  effectId: string;
  path: string;
  kind: PreviewAssetKind;
  posterPath?: string | null;
}

const dropinMap = new Map<string, ResolvedPreviewAsset>();
const manifestMap = new Map<string, ResolvedPreviewAsset>();
const remoteUrlMap = new Map<string, { url: string; kind: PreviewAssetKind; posterUrl?: string }>();
const inFlightRemote = new Set<string>();
const listeners = new Set<() => void>();

let manifestLoaded = false;
let loadPromise: Promise<void> | null = null;

function isDesktopEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function notify(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      /* listener error */
    }
  }
}

export function onPreviewManifestChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function inferPreviewKind(src: string, explicit?: PreviewAssetKind): PreviewAssetKind {
  if (explicit === "webm" || explicit === "mp4" || explicit === "gif") return explicit;
  const lower = src.split("?")[0]!.toLowerCase();
  if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "mp4";
  if (lower.endsWith(".gif")) return "gif";
  return "webm";
}

function normalizeLocalUrl(rawSrc: string): string {
  if (/^(https?:|data:|blob:|asset:|\/|\.\/)/i.test(rawSrc)) {
    if (rawSrc.startsWith("./")) return rawSrc;
    return rawSrc;
  }
  return `./previews/${rawSrc.replace(/^\/+/, "")}`;
}

function registerManifestData(data: PreviewManifestFile): void {
  if (!data || typeof data.previews !== "object" || !data.previews) return;
  for (const [effectId, raw] of Object.entries(data.previews)) {
    if (!effectId) continue;
    const entry =
      typeof raw === "string"
        ? { src: raw }
        : raw && typeof raw === "object"
          ? raw
          : null;
    if (!entry || !entry.src) continue;
    const kind = inferPreviewKind(entry.src, entry.kind);
    const posterUrl = entry.poster ? normalizeLocalUrl(entry.poster) : undefined;
    if (/^https?:\/\//i.test(entry.src)) {
      remoteUrlMap.set(effectId, { url: entry.src, kind, posterUrl });
      manifestMap.set(effectId, {
        effectId,
        url: entry.src,
        kind,
        posterUrl,
        origin: "manifest",
      });
    } else {
      manifestMap.set(effectId, {
        effectId,
        url: normalizeLocalUrl(entry.src),
        kind,
        posterUrl,
        origin: "manifest",
      });
    }
  }
}

async function fetchPublicManifest(): Promise<void> {
  try {
    const res = await fetch("./previews/preview_manifest.json", { cache: "no-store" });
    if (!res.ok) return;
    const json = (await res.json()) as PreviewManifestFile;
    registerManifestData(json);
  } catch {
    /* optional manifest */
  }
}

async function refreshRustDropins(): Promise<void> {
  if (!isDesktopEnv()) return;
  try {
    const items = await invoke<RustDropinPreviewItem[]>("resolve_dropin_previews");
    if (Array.isArray(items)) {
      dropinMap.clear();
      for (const item of items) {
        if (!item?.effectId || !item?.path) continue;
        const url = convertFileSrc(item.path);
        const posterUrl = item.posterPath ? convertFileSrc(item.posterPath) : undefined;
        dropinMap.set(item.effectId, {
          effectId: item.effectId,
          url,
          kind: inferPreviewKind(item.path, item.kind),
          posterUrl,
          origin: "dropin",
        });
      }
    }
    const overrideRaw = await invoke<string | null>("read_dropin_preview_manifest");
    if (overrideRaw) {
      const parsed = JSON.parse(overrideRaw) as PreviewManifestFile;
      registerManifestData(parsed);
    }
  } catch {
    /* running in browser or command unavailable */
  }
}

export async function ensurePreviewManifestLoaded(force = false): Promise<void> {
  if (manifestLoaded && !force) return;
  if (loadPromise && !force) return loadPromise;
  loadPromise = (async () => {
    await Promise.all([fetchPublicManifest(), refreshRustDropins()]);
    manifestLoaded = true;
    logEvent(
      "info",
      "preview",
      `Preview registry ready (${dropinMap.size} drop-in, ${manifestMap.size} manifest)`
    );
    notify();
  })().finally(() => {
    loadPromise = null;
  });
  return loadPromise;
}

export async function refreshDropinPreviews(): Promise<number> {
  await refreshRustDropins();
  notify();
  return dropinMap.size;
}

/** Cache a remote open-source CDN preview into `$LOCALDATA/INSANE-FX/preview-cache/`. */
export function warmRemotePreview(effectId: string): void {
  if (!isDesktopEnv()) return;
  const remote = remoteUrlMap.get(effectId);
  if (!remote || inFlightRemote.has(effectId)) return;
  if (dropinMap.has(effectId)) return;
  inFlightRemote.add(effectId);
  void invoke<string>("cache_remote_preview", {
    effectId,
    url: remote.url,
    ext: remote.kind,
  })
    .then((localPath) => {
      if (!localPath) return;
      dropinMap.set(effectId, {
        effectId,
        url: convertFileSrc(localPath),
        kind: remote.kind,
        posterUrl: remote.posterUrl,
        origin: "remote-cached",
      });
      notify();
    })
    .catch(() => {
      /* keep direct URL fallback */
    })
    .finally(() => {
      inFlightRemote.delete(effectId);
    });
}

/**
 * Synchronously resolve a pre-made preview asset if registered in drop-in cache,
 * `preview_manifest.json`, or `catalogPreviewUrl`. Returns `null` if none exists.
 */
export function resolvePreviewAsset(
  effectId: string,
  catalogPreviewUrl?: string
): ResolvedPreviewAsset | null {
  const dropin = dropinMap.get(effectId);
  if (dropin) return dropin;

  const manifest = manifestMap.get(effectId);
  if (manifest) return manifest;

  if (catalogPreviewUrl && /\.(webm|mp4|m4v|gif)(\?|$)/i.test(catalogPreviewUrl)) {
    return {
      effectId,
      url: catalogPreviewUrl,
      kind: inferPreviewKind(catalogPreviewUrl),
      origin: "catalog",
    };
  }
  return null;
}

export function getPreviewRegistryStats(): { dropinCount: number; manifestCount: number } {
  return {
    dropinCount: dropinMap.size,
    manifestCount: manifestMap.size,
  };
}

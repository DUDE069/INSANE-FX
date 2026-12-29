import React, { useEffect, useState } from "react";
import {
  base64ToUtf8,
  cacheGet,
  cachePut,
  utf8ToBase64,
} from "../engine/tauriBridge";

/**
 * Header "Sync catalog" button (Spec 007).
 *
 * Fetches the Concat repository tree from the GitHub API on demand (manual
 * click only, never on a timer), counts `effect.toml` package manifests and
 * reports the result in the header. The raw JSON response is cached through
 * the Rust preview cache so the last known count is available offline on the
 * next start; a failed fetch shows a clear offline state instead of throwing.
 */
const CONCAT_TREE_URL =
  "https://api.github.com/repos/jub0t/Concat/git/trees/main?recursive=1";
const CACHE_NAMESPACE = "preview" as const;
const CACHE_NAME = "concat-tree.json";

interface TreeEntry {
  path?: string;
  type?: string;
}

type SyncState =
  | { phase: "idle" }
  | { phase: "syncing" }
  | { phase: "online"; count: number }
  | { phase: "offline"; count: number; message?: string };

/** Count `.../packages/.../effect.toml` manifests in a GitHub tree payload. */
export function countEffectManifests(tree: TreeEntry[]): number {
  return tree.reduce((n, entry) => {
    if (!entry || entry.type === "tree" || typeof entry.path !== "string") return n;
    return /(^|\/)packages\/.*effect\.toml$/.test(entry.path) ? n + 1 : n;
  }, 0);
}

function parseTreeCount(text: string): number | null {
  try {
    const json = JSON.parse(text) as { tree?: TreeEntry[] };
    return countEffectManifests(Array.isArray(json.tree) ? json.tree : []);
  } catch {
    return null;
  }
}

const syncButtonStyle: React.CSSProperties = {
  padding: "4px 10px",
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: "20px",
  fontSize: "12px",
  cursor: "pointer",
  background: "#1B1F2A",
  color: "#8B95A7",
  whiteSpace: "nowrap",
};

const syncOnlineStyle: React.CSSProperties = {
  ...syncButtonStyle,
  border: "1px solid #06B6D4",
  color: "#67e8f9",
};

const syncOfflineStyle: React.CSSProperties = {
  ...syncButtonStyle,
  border: "1px solid #f59e0b",
  color: "#fbbf24",
};

export const CatalogSyncButton: React.FC = () => {
  const [state, setState] = useState<SyncState>({ phase: "idle" });
  const [cachedCount, setCachedCount] = useState(0);

  // Load the last cached tree on start (offline-friendly); no network here.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const base64 = await cacheGet(CACHE_NAMESPACE, CACHE_NAME);
      if (!base64 || cancelled) return;
      const count = parseTreeCount(base64ToUtf8(base64));
      if (count !== null && !cancelled) setCachedCount(count);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSync = async () => {
    setState({ phase: "syncing" });
    try {
      const response = await fetch(CONCAT_TREE_URL, {
        headers: { Accept: "application/vnd.github+json" },
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`GitHub API ${response.status}`);
      const text = await response.text();
      const count = parseTreeCount(text);
      if (count === null) throw new Error("unexpected GitHub tree payload");
      setCachedCount(count);
      setState({ phase: "online", count });
      // Cache the raw JSON for offline starts (no-op outside the desktop app).
      void cachePut(CACHE_NAMESPACE, CACHE_NAME, utf8ToBase64(text)).catch((): undefined => undefined);
    } catch (err) {
      setState({ phase: "offline", count: cachedCount, message: String(err) });
    }
  };

  const label =
    state.phase === "syncing"
      ? "Syncing…"
      : state.phase === "online"
      ? `Online · ${state.count} packages`
      : state.phase === "offline"
      ? `Offline · ${state.count ? `${state.count} cached` : "no cache"}`
      : cachedCount
      ? `Sync catalog · ${cachedCount} cached`
      : "Sync catalog";

  const style =
    state.phase === "online"
      ? syncOnlineStyle
      : state.phase === "offline"
      ? syncOfflineStyle
      : syncButtonStyle;

  return (
    <button
      type="button"
      data-catalog-sync={state.phase}
      data-concat-count={cachedCount}
      style={style}
      disabled={state.phase === "syncing"}
      onClick={() => void handleSync()}
      title={
        state.phase === "offline"
          ? `Could not reach the Concat repository (${state.message ?? "offline"}). Showing the cached count.`
          : "Fetch the Concat package tree from GitHub (manual sync)."
      }
    >
      {label}
    </button>
  );
};

/**
 * Collapsible runtime & boot console drawer (hidden by default until triggered).
 * Shows all captured JS console messages, uncaught errors, Tauri IPC calls,
 * store dispatches, WebGL/LUT/export events, and Rust backend logs from t=0.
 */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  clearConcerns,
  clearLogs,
  formatLogsText,
  getConcerns,
  getConsoleFrequency,
  getLogCounts,
  getLogs,
  resolveConcern,
  subscribeLogs,
  type ConsoleConcern,
  type ConsoleLogEntry,
  type LogLevel,
} from "../services/consoleLog";
import { studio, timecodeStyle } from "../styles/studioTheme";
import { Icon } from "./Icons";

export type ConsoleFilter = "all" | "error" | "warn";

export interface ConsolePanelProps {
  onClose: () => void;
}

const levelBadgeColor: Record<LogLevel, { bg: string; fg: string; label: string }> = {
  error: { bg: "rgba(248,113,113,0.16)", fg: studio.danger, label: "ERR" },
  warn: { bg: "rgba(245,181,68,0.16)", fg: studio.amber, label: "WARN" },
  info: { bg: "rgba(34,211,238,0.12)", fg: studio.cyan, label: "INFO" },
  log: { bg: "rgba(138,148,166,0.14)", fg: studio.muted, label: "LOG" },
};

export const ConsolePanel: React.FC<ConsolePanelProps> = ({ onClose }) => {
  const entries = useSyncExternalStore(subscribeLogs, getLogs, getLogs);
  const counts = useSyncExternalStore(subscribeLogs, getLogCounts, getLogCounts);
  const [concerns, setConcerns] = useState<ConsoleConcern[]>(getConcerns());
  const [frequency, setFrequency] = useState<Record<string, number>>(getConsoleFrequency());

  useEffect(() => {
    const unsub = subscribeLogs(() => {
      setConcerns(getConcerns());
      setFrequency(getConsoleFrequency());
    });
    return unsub;
  }, []);

  const [filter, setFilter] = useState<ConsoleFilter>("all");
  const [query, setQuery] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [concernsOpen, setConcernsOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo<readonly ConsoleLogEntry[]>(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter === "error" && entry.level !== "error") return false;
      if (filter === "warn" && entry.level !== "warn" && entry.level !== "error") return false;
      if (!q) return true;
      return (
        entry.message.toLowerCase().includes(q) ||
        entry.source.toLowerCase().includes(q) ||
        (entry.detail ? entry.detail.toLowerCase().includes(q) : false)
      );
    });
  }, [entries, filter, query]);

  useEffect(() => {
    if (!autoScroll || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [filtered.length, autoScroll]);

  const handleCopy = async () => {
    const text = formatLogsText(filtered);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      } finally {
        document.body.removeChild(ta);
      }
    }
  };

  return (
    <section
      data-panel="console"
      aria-label="Runtime console"
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        background: studio.surface1,
        color: studio.text,
      }}
    >
      {/* Toolbar */}
      <div
        style={{
          height: 34,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "0 10px",
          borderBottom: `1px solid ${studio.border}`,
          background: studio.surface0,
        }}
      >
        <Icon name="console" size={13} style={{ color: studio.accent }} />
        <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.03em" }}>Console</span>
        <span style={{ fontSize: 10, color: studio.muted, ...timecodeStyle }}>
          ({filtered.length}/{counts.total})
        </span>
        {concerns.length > 0 && (
          <button
            type="button"
            data-action="console-concerns-toggle"
            onClick={() => setConcernsOpen(!concernsOpen)}
            title={`Active concerns: ${concerns.length}`}
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 4,
              border: `1px solid ${studio.danger}`,
              background: "rgba(248,113,113,0.12)",
              color: studio.danger,
              fontSize: 10,
              fontWeight: 700,
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              marginLeft: 6,
            }}
          >
            <Icon name="warning" size={11} />
            <span>Concern{concerns.length === 1 ? "" : "s"} ({concerns.length})</span>
          </button>
        )}

        {/* Filter pills */}
        <div style={{ display: "flex", alignItems: "center", gap: 4, marginLeft: 4 }}>
          {(
            [
              { id: "all", label: `All (${counts.total})`, activeColor: studio.accent },
              { id: "error", label: `Errors (${counts.errors})`, activeColor: studio.danger },
              { id: "warn", label: `Warnings (${counts.warnings})`, activeColor: studio.amber },
            ] as const
          ).map((f) => {
            const active = filter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                data-console-filter={f.id}
                data-active={active ? "true" : "false"}
                onClick={() => setFilter(f.id)}
                style={{
                  height: 20,
                  padding: "0 7px",
                  borderRadius: 4,
                  border: `1px solid ${active ? f.activeColor : studio.border}`,
                  background: active ? "rgba(76,141,255,0.14)" : studio.surface2,
                  color: active ? studio.text : studio.muted,
                  fontSize: 10,
                  fontWeight: active ? 600 : 400,
                  cursor: "pointer",
                }}
              >
                {f.label}
              </button>
            );
          })}
        </div>

        {/* Search */}
        <div style={{ position: "relative", flex: 1, maxWidth: 240, marginLeft: 6 }}>
          <input
            type="text"
            data-console-search
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter logs…"
            aria-label="Filter console logs"
            style={{
              width: "100%",
              boxSizing: "border-box",
              height: 22,
              borderRadius: 4,
              border: `1px solid ${studio.border}`,
              background: studio.surface1,
              color: studio.text,
              fontSize: 10,
              padding: "0 8px",
            }}
          />
        </div>

        <span style={{ flex: 1 }} />

        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontSize: 10,
            color: studio.muted,
            cursor: "pointer",
            userSelect: "none",
          }}
        >
          <input
            type="checkbox"
            data-console-autoscroll
            checked={autoScroll}
            onChange={(e) => setAutoScroll(e.target.checked)}
          />
          Auto-scroll
        </label>

        <button
          type="button"
          data-action="console-copy"
          onClick={() => void handleCopy()}
          title="Copy visible logs"
          style={{
            height: 22,
            padding: "0 8px",
            borderRadius: 4,
            border: `1px solid ${studio.border}`,
            background: studio.surface2,
            color: copied ? studio.ok : studio.text,
            fontSize: 10,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          <Icon name="copy" size={11} />
          {copied ? "Copied" : "Copy"}
        </button>

        <button
          type="button"
          data-action="console-clear"
          onClick={() => clearLogs()}
          title="Clear console logs"
          style={{
            height: 22,
            padding: "0 8px",
            borderRadius: 4,
            border: `1px solid ${studio.border}`,
            background: studio.surface2,
            color: studio.muted,
            fontSize: 10,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          <Icon name="trash" size={11} />
          Clear
        </button>

        <button
          type="button"
          data-action="console-close"
          onClick={onClose}
          title="Minimize console"
          aria-label="Minimize console"
          style={{
            height: 22,
            width: 22,
            borderRadius: 4,
            border: `1px solid ${studio.border}`,
            background: studio.surface2,
            color: studio.muted,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="close" size={11} />
        </button>
      </div>

      {/* Concerns & Frequency panel (collapsible, compact) */}
      {(concerns.length > 0 || Object.keys(frequency).length > 0) && (
        <div
          style={{
            flexShrink: 0,
            border: `1px solid ${studio.border}`,
            borderTop: "none",
            background: studio.surface0,
            overflow: "hidden",
          }}
        >
          <button
            type="button"
            onClick={() => setConcernsOpen(!concernsOpen)}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "6px 10px",
              background: "transparent",
              border: "none",
              color: studio.text,
              fontSize: 10,
              fontWeight: 700,
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            <span>
              <Icon name="warning" size={11} style={{ marginRight: 6 }} />
              Concerns & Frequency
            </span>
            <span style={{ color: studio.muted, fontWeight: 400 }}>
              {concerns.length} active{concernsOpen ? " · ▲" : " · ▼"}
            </span>
          </button>
          {concernsOpen && (
            <div style={{ padding: "4px 10px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
              {/* Frequency histogram */}
              <div>
                <div style={{ fontSize: 9, color: studio.muted, marginBottom: 4 }}>
                  Top recurring source:level
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {Object.entries(frequency)
                    .sort(([, a], [, b]) => b - a)
                    .slice(0, 8)
                    .map(([key, count]) => {
                      const [source, level] = key.split(":");
                      const color =
                        level === "error"
                          ? studio.danger
                          : level === "warn"
                          ? studio.amber
                          : studio.accent;
                      return (
                        <span
                          key={key}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            padding: "2px 7px",
                            borderRadius: 10,
                            border: `1px solid ${color}`,
                            background: `${color}12`,
                            color: studio.text,
                            fontSize: 9,
                            fontWeight: 600,
                          }}
                        >
                          <span style={{ color: color, fontWeight: 800 }}>{source}</span>
                          :{level} <span>×{count}</span>
                        </span>
                      );
                    })}
                </div>
              </div>

              {/* Concerns list */}
              <div style={{ marginTop: 2 }}>
                <div style={{ fontSize: 9, color: studio.muted, marginBottom: 4 }}>
                  Active broken items (concern locks)
                </div>
                {concerns.map((c) => (
                  <div
                    key={c.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "3px 6px",
                      borderRadius: 4,
                      border: `1px solid ${studio.danger}`,
                      background: "rgba(248,113,113,0.08)",
                      fontSize: 10,
                    }}
                  >
                    <span style={{ color: studio.danger, fontWeight: 800, fontSize: 9 }}>
                      ERR
                    </span>
                    <span style={{ flex: 1, minWidth: 0, color: studio.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={`${c.source}: ${c.message}`}>
                      [{c.source}] {c.message}
                    </span>
                    <span style={{ color: studio.muted, fontSize: 9, flexShrink: 0 }}>{c.time}</span>
                    <button
                      type="button"
                      onClick={() => resolveConcern(c.id)}
                      title="Resolve concern"
                      style={{
                        height: 20,
                        padding: "0 6px",
                        borderRadius: 4,
                        border: `1px solid ${studio.border}`,
                        background: studio.surface2,
                        color: studio.text,
                        fontSize: 9,
                        cursor: "pointer",
                      }}
                    >
                      Resolve
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => clearConcerns()}
                  title="Clear all concerns"
                  style={{
                    height: 20,
                    padding: "0 8px",
                    borderRadius: 4,
                    border: `1px solid ${studio.border}`,
                    background: studio.surface2,
                    color: studio.muted,
                    fontSize: 9,
                    cursor: "pointer",
                    marginTop: 2,
                  }}
                >
                  Clear all
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Log stream */}
      <div
        ref={listRef}
        data-console-list
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "4px 8px",
          fontFamily: "'Cascadia Code', 'SFMono-Regular', Consolas, monospace",
          fontSize: 11,
          lineHeight: 1.45,
        }}
      >
        {filtered.length === 0 ? (
          <div style={{ padding: "18px 8px", textAlign: "center", color: studio.muted, fontSize: 11 }}>
            No log entries match the current filter.
          </div>
        ) : (
          filtered.map((entry) => {
            const badge = levelBadgeColor[entry.level];
            return (
              <div
                key={entry.id}
                data-console-entry
                data-level={entry.level}
                data-source={entry.source}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 6,
                  padding: "3px 4px",
                  borderBottom: `1px solid rgba(38,44,58,0.45)`,
                  background: entry.level === "error" ? "rgba(248,113,113,0.05)" : "transparent",
                }}
              >
                <span style={{ color: studio.muted, fontSize: 10, flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
                  {entry.time}
                </span>
                <span
                  style={{
                    flexShrink: 0,
                    fontSize: 9,
                    fontWeight: 700,
                    padding: "1px 5px",
                    borderRadius: 3,
                    background: badge.bg,
                    color: badge.fg,
                    minWidth: 32,
                    textAlign: "center",
                  }}
                >
                  {badge.label}
                </span>
                <span
                  style={{
                    flexShrink: 0,
                    fontSize: 10,
                    color: studio.accent,
                    maxWidth: 110,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={entry.source}
                >
                  [{entry.source}]
                </span>
                <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>
                  <span style={{ color: entry.level === "error" ? "#fca5a5" : entry.level === "warn" ? "#fde68a" : studio.text }}>
                    {entry.message}
                  </span>
                  {entry.detail && (
                    <div style={{ color: studio.muted, fontSize: 10, marginTop: 1, whiteSpace: "pre-wrap" }}>
                      {entry.detail}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
};

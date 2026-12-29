/**
 * Boot-time console & backend log capture service.
 *
 * Imported at line 1 of `src/main.tsx` so capture begins at millisecond 0
 * before any UI tab or panel mounts:
 *  - Intercepts console.log / info / warn / error (preserving native output)
 *  - Captures window error & unhandledrejection events
 *  - Records structured subsystem events (tauri, store, webgl, export, lut, ui)
 *  - Pulls pre-WebView Rust startup logs via `get_backend_logs` and listens
 *    to live `"fx-log"` Tauri events on desktop
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type LogLevel = "log" | "info" | "warn" | "error";

export interface ConsoleLogEntry {
  id: number;
  ts: number;
  time: string;
  level: LogLevel;
  source: string;
  message: string;
  detail?: string;
}

export interface ConsoleLogCounts {
  total: number;
  errors: number;
  warnings: number;
}

interface RustAppLogEntry {
  seq: number;
  ts_ms: number;
  level: string;
  source: string;
  message: string;
}

const MAX_LOGS = 1000;

interface DiskLogPayload {
  time: string;
  level: string;
  source: string;
  message: string;
  detail?: string;
}

const pendingDiskLogs: DiskLogPayload[] = [];
let diskFlushTimer: number | null = null;

function flushDiskLogs(): void {
  if (diskFlushTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(diskFlushTimer);
    diskFlushTimer = null;
  }
  if (pendingDiskLogs.length === 0) return;
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    pendingDiskLogs.length = 0;
    return;
  }
  const batch = pendingDiskLogs.splice(0, pendingDiskLogs.length);
  void invoke("append_frontend_logs", { entries: batch }).catch((): undefined => undefined);
}

function enqueueDiskLog(entry: ConsoleLogEntry): void {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  if (entry.source.startsWith("rust:") || entry.source === "rust") return;
  pendingDiskLogs.push({
    time: entry.time,
    level: entry.level,
    source: entry.source,
    message: entry.message,
    ...(entry.detail ? { detail: entry.detail } : {}),
  });
  if (entry.level === "error" || pendingDiskLogs.length >= 25) {
    flushDiskLogs();
    return;
  }
  if (diskFlushTimer === null) {
    diskFlushTimer = window.setTimeout(flushDiskLogs, 120);
  }
}

let initialized = false;
let bridgeStarted = false;
let nextId = 1;
let entriesSnapshot: readonly ConsoleLogEntry[] = [];
let countsSnapshot: ConsoleLogCounts = { total: 0, errors: 0, warnings: 0 };
const listeners = new Set<() => void>();
const seenRustSeqs = new Set<number>();

/** Per source+level frequency histogram, e.g. "filmcraft:error" -> 3. */
const frequency = new Map<string, number>();

/** Concern locks: error entries flagged so broken items can be identified. */
export interface ConsoleConcern {
  id: number;
  ts: number;
  time: string;
  level: LogLevel;
  source: string;
  message: string;
  detail?: string;
  resolved: boolean;
}
const concerns = new Map<number, ConsoleConcern>();

type ConsoleMethod = (...args: unknown[]) => void;
let origConsole: {
  log: ConsoleMethod;
  info: ConsoleMethod;
  warn: ConsoleMethod;
  error: ConsoleMethod;
} | null = null;
let capturingConsole = false;

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

function safeStringify(val: unknown): string {
  if (val instanceof Error) {
    return val.stack || `${val.name}: ${val.message}`;
  }
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean" || val == null) return String(val);
  try {
    const json = JSON.stringify(val);
    return json.length > 400 ? `${json.slice(0, 400)}…` : json;
  } catch {
    return String(val);
  }
}

function formatArgs(args: unknown[]): { message: string; detail?: string } {
  if (args.length === 0) return { message: "" };
  const parts = args.map(safeStringify);
  const message = parts[0] ?? "";
  const rest = parts.slice(1).join(" ");
  if (args[0] instanceof Error && args[0].stack) {
    return {
      message: `${args[0].name}: ${args[0].message}`,
      detail: [args[0].stack, rest].filter(Boolean).join("\n"),
    };
  }
  return rest ? { message, detail: rest } : { message };
}

function recomputeCounts(list: readonly ConsoleLogEntry[]): ConsoleLogCounts {
  let errors = 0;
  let warnings = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i].level === "error") errors++;
    else if (list[i].level === "warn") warnings++;
  }
  return { total: list.length, errors, warnings };
}

function notify(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      /* listener failure must never break log capture */
    }
  }
}

function bumpFrequency(source: string, level: LogLevel): void {
  const key = `${source}:${level}`;
  frequency.set(key, (frequency.get(key) ?? 0) + 1);
}

function maybeLockConcern(entry: ConsoleLogEntry): void {
  const isCriticalWarn =
    entry.level === "warn" &&
    (entry.source === "preview" ||
      /collapsed|verifiedapplied=false|missing keyframed|ignored/i.test(entry.message));
  if ((entry.level === "error" || isCriticalWarn) && !concerns.has(entry.id)) {
    concerns.set(entry.id, {
      id: entry.id,
      ts: entry.ts,
      time: entry.time,
      level: entry.level,
      source: entry.source,
      message: entry.message,
      detail: entry.detail,
      resolved: false,
    });
  }
}

function appendEntry(
  level: LogLevel,
  source: string,
  message: string,
  detail?: string,
  ts: number = Date.now()
): void {
  const entry: ConsoleLogEntry = {
    id: nextId++,
    ts,
    time: formatTime(ts),
    level,
    source,
    message,
    detail,
  };
  const next = entriesSnapshot.length >= MAX_LOGS
    ? [...entriesSnapshot.slice(entriesSnapshot.length - MAX_LOGS + 1), entry]
    : [...entriesSnapshot, entry];
  entriesSnapshot = next;
  countsSnapshot = recomputeCounts(next);
  bumpFrequency(entry.source, entry.level);
  maybeLockConcern(entry);
  enqueueDiskLog(entry);
  notify();
}

function normalizeRustLevel(raw: string): LogLevel {
  const l = raw.toLowerCase();
  if (l === "error") return "error";
  if (l === "warn" || l === "warning") return "warn";
  return "info";
}

function ingestRustEntry(raw: RustAppLogEntry): void {
  if (!raw || typeof raw.seq !== "number") return;
  if (seenRustSeqs.has(raw.seq)) return;
  seenRustSeqs.add(raw.seq);
  const ts = raw.ts_ms > 0 ? raw.ts_ms : Date.now();
  appendEntry(
    normalizeRustLevel(raw.level),
    raw.source ? `rust:${raw.source}` : "rust",
    raw.message,
    undefined,
    ts
  );
}

function startDesktopBridge(): void {
  if (bridgeStarted) return;
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  bridgeStarted = true;

  void listen<RustAppLogEntry>("fx-log", (event) => {
    if (event?.payload) ingestRustEntry(event.payload);
  }).catch((err) => {
    appendEntry("warn", "console", "Failed to subscribe to fx-log events", safeStringify(err));
  });

  void invoke<RustAppLogEntry[]>("get_backend_logs")
    .then((rows) => {
      if (Array.isArray(rows)) {
        for (const row of rows) ingestRustEntry(row);
      }
    })
    .catch((err) => {
      appendEntry("warn", "console", "Failed to fetch pre-WebView backend logs", safeStringify(err));
    });
}

/** Initialize boot-time capture (idempotent; auto-runs on import). */
export function initConsoleLog(): void {
  if (initialized) {
    startDesktopBridge();
    return;
  }
  initialized = true;

  if (typeof console !== "undefined") {
    origConsole = {
      log: console.log.bind(console),
      info: console.info.bind(console),
      warn: console.warn.bind(console),
      error: console.error.bind(console),
    };

    const wrap =
      (level: LogLevel, target: ConsoleMethod): ConsoleMethod =>
      (...args: unknown[]) => {
        target(...args);
        if (capturingConsole) return;
        capturingConsole = true;
        try {
          const { message, detail } = formatArgs(args);
          appendEntry(level, "console", message, detail);
        } finally {
          capturingConsole = false;
        }
      };

    console.log = wrap("log", origConsole.log);
    console.info = wrap("info", origConsole.info);
    console.warn = wrap("warn", origConsole.warn);
    console.error = wrap("error", origConsole.error);
  }

  if (typeof window !== "undefined") {
    window.addEventListener("error", (ev: ErrorEvent) => {
      const loc = ev.filename ? `${ev.filename}:${ev.lineno}:${ev.colno}` : "";
      const detail = ev.error instanceof Error && ev.error.stack
        ? ev.error.stack
        : loc || undefined;
      appendEntry("error", "window", ev.message || "Uncaught window error", detail);
    });

    window.addEventListener("unhandledrejection", (ev: PromiseRejectionEvent) => {
      const reason = ev.reason;
      const msg = reason instanceof Error ? `${reason.name}: ${reason.message}` : safeStringify(reason);
      const detail = reason instanceof Error ? reason.stack : undefined;
      appendEntry("error", "promise", `Unhandled rejection: ${msg}`, detail);
    });
  }

  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", () => flushDiskLogs());
  }

  appendEntry("info", "boot", "INSANE-EFFECTS console capture initialized");
  startDesktopBridge();
  flushDiskLogs();
}

/** Log a structured application event without spamming native console.error. */
export function logEvent(level: LogLevel, source: string, message: string, detail?: string): void {
  if (!initialized) initConsoleLog();
  appendEntry(level, source, message, detail);
}

export function getLogs(): readonly ConsoleLogEntry[] {
  return entriesSnapshot;
}

export function getLogCounts(): ConsoleLogCounts {
  return countsSnapshot;
}

/** Frequency histogram keyed by "source:level", e.g. {"filmcraft:error": 3}. */
export function getConsoleFrequency(): Record<string, number> {
  return Object.fromEntries(frequency);
}

/** All currently open (unresolved) concern locks — broken items to investigate. */
export function getConcerns(): ConsoleConcern[] {
  return Array.from(concerns.values()).filter((c) => !c.resolved);
}

/** All concern locks, resolved or not. */
export function getAllConcerns(): ConsoleConcern[] {
  return Array.from(concerns.values());
}

/** Mark a concern as resolved or open. */
export function markConcern(id: number, resolved = false): void {
  const c = concerns.get(id);
  if (c) {
    concerns.set(id, { ...c, resolved });
    notify();
  }
}

/** Resolve (clear) a concern lock once the broken item is fixed. */
export function resolveConcern(id: number): void {
  markConcern(id, true);
}

export function clearConcerns(): void {
  concerns.clear();
  notify();
}

export function subscribeLogs(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function clearLogs(): void {
  entriesSnapshot = [];
  countsSnapshot = { total: 0, errors: 0, warnings: 0 };
  seenRustSeqs.clear();
  frequency.clear();
  concerns.clear();
  notify();
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    void invoke("clear_backend_logs").catch((): undefined => undefined);
  }
}

export function formatLogsText(list: readonly ConsoleLogEntry[] = entriesSnapshot): string {
  return list
    .map((e) => {
      const head = `[${e.time}] [${e.level.toUpperCase()}] [${e.source}] ${e.message}`;
      return e.detail ? `${head}\n  ${e.detail.replace(/\n/g, "\n  ")}` : head;
    })
    .join("\n");
}

// Auto-start immediately when this module is imported at line 1 of src/main.tsx.
initConsoleLog();

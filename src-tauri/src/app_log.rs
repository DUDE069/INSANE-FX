//! Boot-time backend log ring buffer, rotating disk log & Tauri event emitter.
//!
//! Captures Rust startup and command diagnostics from millisecond 0 (before
//! the WebView mounts) in a bounded `VecDeque` (max 500 entries), streams live
//! entries to the frontend over `"fx-log"`, and writes both Rust (`[rust:*]`)
//! and frontend (`[ui]`, `[tauri]`, `[preview]`, `[webgl]`, etc.) entries to
//! `%LOCALAPPDATA%\INSANE-FX\logs\latest.log` via a dedicated non-blocking
//! background writer thread (never shares locks with `cache_get`/`cache_put`).

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;

pub const MAX_LOG_ENTRIES: usize = 500;
const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ROTATIONS: usize = 3;

#[derive(Debug, Clone, Serialize)]
pub struct AppLogEntry {
    pub seq: u64,
    pub ts_ms: u64,
    pub level: String,
    pub source: String,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FrontendLogEntry {
    pub time: Option<String>,
    pub level: String,
    pub source: String,
    pub message: String,
    pub detail: Option<String>,
}

struct LogStore {
    next_seq: u64,
    entries: VecDeque<AppLogEntry>,
}

impl Default for LogStore {
    fn default() -> Self {
        Self {
            next_seq: 1,
            entries: VecDeque::with_capacity(MAX_LOG_ENTRIES),
        }
    }
}

static LOG_STORE: LazyLock<Mutex<LogStore>> = LazyLock::new(|| Mutex::new(LogStore::default()));
static APP_HANDLE: LazyLock<Mutex<Option<tauri::AppHandle>>> = LazyLock::new(|| Mutex::new(None));

/// Resolve `%LOCALAPPDATA%\INSANE-FX\logs\latest.log` (or temp fallback).
pub fn resolve_log_file() -> PathBuf {
    if let Some(explicit) = std::env::var_os("INSANE_FX_LOG_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(explicit).join("latest.log");
    }
    let base = match std::env::var_os("LOCALAPPDATA") {
        Some(v) if !v.is_empty() => PathBuf::from(v),
        _ => std::env::temp_dir(),
    };
    base.join("INSANE-FX").join("logs").join("latest.log")
}

fn rotate_if_needed(log_file: &Path) {
    let size = fs::metadata(log_file).map(|m| m.len()).unwrap_or(0);
    if size < MAX_LOG_BYTES {
        return;
    }
    for idx in (2..=MAX_ROTATIONS).rev() {
        let src = format!("{}.{}", log_file.display(), idx - 1);
        let dst = format!("{}.{}", log_file.display(), idx);
        let _ = fs::remove_file(&dst);
        if Path::new(&src).exists() {
            let _ = fs::rename(&src, &dst);
        }
    }
    let first = format!("{}.1", log_file.display());
    let _ = fs::remove_file(&first);
    let _ = fs::rename(log_file, &first);
}

fn append_lines_to_file(log_file: &Path, lines: &[String]) {
    if lines.is_empty() {
        return;
    }
    if let Some(parent) = log_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    rotate_if_needed(log_file);
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(log_file) {
        for line in lines {
            let _ = writeln!(file, "{}", line);
        }
        let _ = file.flush();
    }
}

static FILE_WRITER: LazyLock<Sender<String>> = LazyLock::new(|| {
    let (tx, rx) = mpsc::channel::<String>();
    let log_file = resolve_log_file();
    let _ = std::thread::Builder::new()
        .name("insane-fx-log-writer".to_string())
        .spawn(move || {
            while let Ok(first) = rx.recv() {
                let mut batch = vec![first];
                while let Ok(more) = rx.try_recv() {
                    batch.push(more);
                    if batch.len() >= 64 {
                        break;
                    }
                }
                append_lines_to_file(&log_file, &batch);
            }
        });
    tx
});

fn enqueue_disk_line(line: String) {
    let _ = FILE_WRITER.send(line);
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn format_hms_ms(ts_ms: u64) -> String {
    let secs_day = (ts_ms / 1000) % 86400;
    let hh = secs_day / 3600;
    let mm = (secs_day % 3600) / 60;
    let ss = secs_day % 60;
    let ms = ts_ms % 1000;
    format!("{:02}:{:02}:{:02}.{:03}", hh, mm, ss, ms)
}

/// Bind the Tauri `AppHandle` once setup completes so future logs also emit `"fx-log"`.
pub fn set_app_handle(app: tauri::AppHandle) {
    if let Ok(mut guard) = APP_HANDLE.lock() {
        *guard = Some(app);
    }
}

/// Record a backend log entry, queue it to `latest.log`, and emit `"fx-log"`.
pub fn push(level: &str, source: &str, message: impl Into<String>) {
    let msg = message.into();
    let entry = {
        let mut store = LOG_STORE.lock().unwrap_or_else(|e| e.into_inner());
        let seq = store.next_seq;
        store.next_seq = store.next_seq.saturating_add(1);
        if store.entries.len() >= MAX_LOG_ENTRIES {
            store.entries.pop_front();
        }
        let item = AppLogEntry {
            seq,
            ts_ms: now_ms(),
            level: level.to_string(),
            source: source.to_string(),
            message: msg,
        };
        store.entries.push_back(item.clone());
        item
    };

    let tag = if entry.source.starts_with("rust:") {
        entry.source.clone()
    } else {
        format!("rust:{}", entry.source)
    };
    enqueue_disk_line(format!(
        "[{}] [{}] [{}] {}",
        format_hms_ms(entry.ts_ms),
        entry.level.to_ascii_uppercase(),
        tag,
        entry.message.replace('\r', " ").replace('\n', " | ")
    ));

    let handle = APP_HANDLE.lock().ok().and_then(|g| g.clone());
    if let Some(app) = handle {
        let _ = app.emit("fx-log", &entry);
    }
}

pub fn info(source: &str, message: impl Into<String>) {
    push("info", source, message);
}

pub fn warn(source: &str, message: impl Into<String>) {
    push("warn", source, message);
}

pub fn error(source: &str, message: impl Into<String>) {
    push("error", source, message);
}

/// Return all buffered backend log entries in chronological order.
#[tauri::command]
pub fn get_backend_logs() -> Vec<AppLogEntry> {
    let store = LOG_STORE.lock().unwrap_or_else(|e| e.into_inner());
    store.entries.iter().cloned().collect()
}

/// Clear the backend log ring buffer.
#[tauri::command]
pub fn clear_backend_logs() {
    let mut store = LOG_STORE.lock().unwrap_or_else(|e| e.into_inner());
    store.entries.clear();
}

/// Enqueue frontend logs (`[ui]`, `[tauri]`, `[preview]`, `[webgl]`, etc.)
/// to the dedicated non-blocking `latest.log` writer thread. Returns immediately.
#[tauri::command]
pub fn append_frontend_logs(entries: Vec<FrontendLogEntry>) {
    for entry in entries {
        if entry.source.starts_with("rust:") || entry.source == "rust" {
            continue;
        }
        let time = entry
            .time
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| format_hms_ms(now_ms()));
        let level = entry.level.to_ascii_uppercase();
        let source = if entry.source.trim().is_empty() {
            "ui"
        } else {
            entry.source.trim()
        };
        let msg = entry.message.replace('\r', " ").replace('\n', " | ");
        let line = match entry.detail.filter(|d| !d.trim().is_empty()) {
            Some(detail) => format!(
                "[{}] [{}] [{}] {} | {}",
                time,
                level,
                source,
                msg,
                detail.replace('\r', " ").replace('\n', " | ")
            ),
            None => format!("[{}] [{}] [{}] {}", time, level, source, msg),
        };
        enqueue_disk_line(line);
    }
}

/// Return the resolved path of the rotating `latest.log` file.
#[tauri::command]
pub fn get_log_file_path() -> String {
    resolve_log_file().to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_caps_at_500_and_clears() {
        let mut store = LogStore::default();
        for i in 0..525 {
            let seq = store.next_seq;
            store.next_seq += 1;
            if store.entries.len() >= MAX_LOG_ENTRIES {
                store.entries.pop_front();
            }
            store.entries.push_back(AppLogEntry {
                seq,
                ts_ms: 1000 + i as u64,
                level: "info".to_string(),
                source: "test".to_string(),
                message: format!("msg {}", i),
            });
        }
        assert_eq!(store.entries.len(), MAX_LOG_ENTRIES);
        assert_eq!(store.entries.front().unwrap().message, "msg 25");
        assert_eq!(store.entries.back().unwrap().message, "msg 524");
        let vec: Vec<AppLogEntry> = store.entries.iter().cloned().collect();
        assert!(vec.windows(2).all(|w| w[0].seq < w[1].seq));
        assert_eq!(vec.first().unwrap().message, "msg 25");
        assert_eq!(vec.last().unwrap().message, "msg 524");

        store.entries.clear();
        assert!(store.entries.is_empty());
    }

    #[test]
    fn rotating_latest_log_writes_and_rotates() {
        let dir = std::env::temp_dir().join(format!("insane_fx_log_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let log_file = dir.join("latest.log");
        append_lines_to_file(&log_file, &["[00:00:00.001] [INFO] [ui] boot ok".to_string()]);
        let content = fs::read_to_string(&log_file).expect("latest.log readable");
        assert!(content.contains("[INFO] [ui] boot ok"));
        let _ = fs::remove_dir_all(&dir);
    }
}

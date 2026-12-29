//! Preview/drag artifact cache (Spec 007 bridge contract).
//!
//! Roots: `%LOCALAPPDATA%\INSANE-FX\{preview-cache,drag-cache}\`
//! (namespace `"preview"` | `"drag"`). LRU pruning runs on every write:
//! preview 80 MiB, drag 100 MiB (Spec 008 R10 budgets), oldest mtime first.
//! Reads touch mtime so a frequently used entry survives pruning.
//!
//! Base64 is implemented here (standard alphabet, `=` padding) so no new
//! crate is required for the `dataBase64` bridge fields.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// LRU cap for `preview-cache` (80 MiB, Spec 008 R10).
pub const PREVIEW_CACHE_CAP_BYTES: u64 = 80 << 20;
/// LRU cap for `drag-cache` (100 MiB, Spec 008 R9/R10).
pub const DRAG_CACHE_CAP_BYTES: u64 = 100 << 20;
/// Combined hard cap across exports/, preview-cache/, drag-cache/, drag/ (150 MiB).
pub const COMBINED_CACHE_CAP_BYTES: u64 = 150 << 20;

/// Combined disk usage statistics across INSANE-FX caches.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub total_bytes: u64,
    pub exports_bytes: u64,
    pub preview_bytes: u64,
    pub drag_bytes: u64,
    pub file_count: usize,
    pub cap_bytes: u64,
}

const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// One cached artifact as returned by `cache_list`.
#[derive(Debug, Clone, Serialize)]
pub struct CacheEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
}

/// Minimal base64 encoder (standard alphabet, padded).
pub fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(B64_ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { B64_ALPHABET[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64_ALPHABET[n as usize & 63] as char } else { '=' });
    }
    out
}

/// Minimal base64 decoder (whitespace ignored, `=` terminates).
pub fn base64_decode(text: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for byte in text.bytes() {
        if byte.is_ascii_whitespace() {
            continue;
        }
        if byte == b'=' {
            break;
        }
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            other => return Err(format!("base64: invalid character 0x{:02x}", other)),
        } as u32;
        buf = (buf << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Ok(out)
}

/// Per-namespace LRU cap.
fn cap_for(namespace: &str) -> Result<u64, String> {
    match namespace {
        "preview" => Ok(PREVIEW_CACHE_CAP_BYTES),
        "drag" => Ok(DRAG_CACHE_CAP_BYTES),
        other => Err(format!(
            "cache: unsupported namespace '{}' (expected 'preview' or 'drag')",
            other
        )),
    }
}

/// `%LOCALAPPDATA%\INSANE-FX` (temp fallback when the env var is missing).
pub fn cache_base() -> PathBuf {
    match std::env::var_os("LOCALAPPDATA") {
        Some(v) if !v.is_empty() => PathBuf::from(v).join("INSANE-FX"),
        _ => std::env::temp_dir().join("INSANE-FX"),
    }
}

/// Default Tauri app-cache exports dir (`%LOCALAPPDATA%\com.insane-fx.desktop\exports`).
pub fn default_desktop_exports_dir() -> PathBuf {
    match std::env::var_os("LOCALAPPDATA") {
        Some(v) if !v.is_empty() => PathBuf::from(v).join("com.insane-fx.desktop").join("exports"),
        _ => std::env::temp_dir().join("com.insane-fx.desktop").join("exports"),
    }
}

/// Sum size and count of regular files under `dir` (recursively into `drag/` subdir).
pub fn dir_usage(dir: &Path) -> (u64, usize) {
    let mut bytes = 0u64;
    let mut count = 0usize;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(md) = entry.metadata() else { continue };
        if md.is_file() {
            bytes += md.len();
            count += 1;
        } else if md.is_dir() {
            let (b, c) = dir_usage(&path);
            bytes += b;
            count += c;
        }
    }
    (bytes, count)
}

/// Combined LRU prune across multiple cache directories (oldest mtime first).
/// `exclude` is never deleted.
pub fn prune_combined_dirs(dirs: &[&Path], cap_bytes: u64, exclude: Option<&Path>) {
    let exclude_canon = exclude.and_then(|p| std::fs::canonicalize(p).ok());
    let is_excluded = |p: &Path| -> bool {
        if let Some(ex) = exclude {
            if p == ex {
                return true;
            }
        }
        if let (Some(canon), Ok(pc)) = (&exclude_canon, std::fs::canonicalize(p)) {
            return &pc == canon;
        }
        false
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total = 0u64;

    fn collect(dir: &Path, out: &mut Vec<(PathBuf, u64, SystemTime)>, total: &mut u64) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(md) = entry.metadata() else { continue };
            if md.is_file() {
                *total += md.len();
                let modified = md.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                out.push((path, md.len(), modified));
            } else if md.is_dir() {
                collect(&path, out, total);
            }
        }
    }

    for dir in dirs {
        collect(dir, &mut files, &mut total);
    }
    if total <= cap_bytes {
        return;
    }
    files.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));
    for (path, len, _) in &files {
        if total <= cap_bytes {
            break;
        }
        if is_excluded(path) {
            continue;
        }
        if std::fs::remove_file(path).is_ok() {
            total = total.saturating_sub(*len);
        }
    }
}

/// Delete all regular files under `dir` (including subdirs like `exports/drag/`), leaving dirs intact.
pub fn clear_dir_files(dir: &Path) -> usize {
    let mut removed = 0usize;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(md) = entry.metadata() else { continue };
        if md.is_file() {
            if std::fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        } else if md.is_dir() {
            removed += clear_dir_files(&path);
        }
    }
    removed
}

/// Compute combined stats across exports + preview-cache + drag-cache.
pub fn collect_stats(exports_dir: &Path) -> CacheStats {
    let base = cache_base();
    let preview_dir = base.join("preview-cache");
    let drag_dir = base.join("drag-cache");
    let (exports_bytes, ec) = dir_usage(exports_dir);
    let (preview_bytes, pc) = dir_usage(&preview_dir);
    let (drag_bytes, dc) = dir_usage(&drag_dir);
    CacheStats {
        total_bytes: exports_bytes + preview_bytes + drag_bytes,
        exports_bytes,
        preview_bytes,
        drag_bytes,
        file_count: ec + pc + dc,
        cap_bytes: COMBINED_CACHE_CAP_BYTES,
    }
}

/// Directory for a namespace under `base`.
pub fn namespace_dir(base: &Path, namespace: &str) -> Result<PathBuf, String> {
    let sub = match namespace {
        "preview" => "preview-cache",
        "drag" => "drag-cache",
        other => {
            return Err(format!(
                "cache: unsupported namespace '{}' (expected 'preview' or 'drag')",
                other
            ))
        }
    };
    Ok(base.join(sub))
}

/// Names are single file names: no separators, no traversal, no drive/colon.
pub fn validate_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 255 {
        return Err("cache: name must be 1..=255 characters".to_string());
    }
    if name.starts_with('.') {
        return Err("cache: name must not start with '.'".to_string());
    }
    if name.contains("..") || name.contains('/') || name.contains('\\') || name.contains(':') {
        return Err(format!("cache: name '{}' must not contain path separators or '..'", name));
    }
    if let Some(bad) = name
        .chars()
        .find(|c| !(c.is_ascii_alphanumeric() || *c == '.' || *c == '_' || *c == '-'))
    {
        return Err(format!("cache: name '{}' contains unsupported character '{}'", name, bad));
    }
    Ok(())
}

/// LRU-prune `dir` to `cap_bytes` by mtime (oldest first). `exclude` (the
/// just-written file) is never deleted.
pub fn prune_dir(dir: &Path, cap_bytes: u64, exclude: Option<&Path>) {
    let entries = match std::fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(_) => return,
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total: u64 = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        let md = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !md.is_file() {
            continue;
        }
        total += md.len();
        let modified = md.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        files.push((path, md.len(), modified));
    }
    if total <= cap_bytes {
        return;
    }
    files.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));
    for (path, len, _) in &files {
        if total <= cap_bytes {
            break;
        }
        if let Some(ex) = exclude {
            if path == ex {
                continue;
            }
        }
        if std::fs::remove_file(path).is_ok() {
            total = total.saturating_sub(*len);
        }
    }
}

/// Best-effort mtime touch so reads count as LRU use.
fn touch(path: &Path) {
    if let Ok(file) = std::fs::OpenOptions::new().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

/// Write `data` as `root/name`, then prune `root` to `cap_bytes`. Returns the
/// absolute artifact path.
pub fn put_in(root: &Path, name: &str, data: &[u8], cap_bytes: u64) -> Result<PathBuf, String> {
    validate_name(name)?;
    std::fs::create_dir_all(root).map_err(|e| format!("cache: cannot create '{}': {}", root.display(), e))?;
    let path = root.join(name);
    let tmp = root.join(format!(".{}.{}.tmp", name, std::process::id()));
    std::fs::write(&tmp, data).map_err(|e| format!("cache: write failed: {}", e))?;
    if path.exists() {
        let _ = std::fs::remove_file(&path);
    }
    std::fs::rename(&tmp, &path).map_err(|e| format!("cache: rename failed: {}", e))?;
    prune_dir(root, cap_bytes, Some(&path));
    Ok(path)
}

/// Read `root/name` (touches its mtime for LRU). `None` when absent.
pub fn get_in(root: &Path, name: &str) -> Result<Option<Vec<u8>>, String> {
    validate_name(name)?;
    let path = root.join(name);
    if !path.is_file() {
        return Ok(None);
    }
    touch(&path);
    std::fs::read(&path).map(Some).map_err(|e| format!("cache: read failed: {}", e))
}

/// List regular cached files under `root` (dot-prefixed temp files skipped).
pub fn list_in(root: &Path) -> Result<Vec<CacheEntry>, String> {
    let mut out = Vec::new();
    let entries = match std::fs::read_dir(root) {
        Ok(rd) => rd,
        Err(_) => return Ok(out),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let md = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !md.is_file() {
            continue;
        }
        let name = match path.file_name() {
            Some(n) => n.to_string_lossy().into_owned(),
            None => continue,
        };
        if name.starts_with('.') || name.ends_with(".tmp") {
            continue;
        }
        out.push(CacheEntry {
            name,
            path: path.to_string_lossy().into_owned(),
            size: md.len(),
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

// ---------------------------------------------------------------------------
// Bridge commands
// ---------------------------------------------------------------------------

/// `cache_put { namespace, name, dataBase64 } -> path`
#[tauri::command]
pub fn cache_put(namespace: String, name: String, data_base64: String) -> Result<String, String> {
    let cap = cap_for(&namespace)?;
    validate_name(&name)?;
    let base = cache_base();
    let dir = namespace_dir(&base, &namespace)?;
    let data = base64_decode(&data_base64)?;
    let data_len = data.len();
    // Fire-and-forget tiny preview/history metadata JSON writes on a background thread so Apply UX stays <5ms.
    if namespace == "preview" && data_len <= 16_384 {
        let target_path = dir.join(&name);
        let out = target_path.to_string_lossy().into_owned();
        std::thread::spawn(move || {
            let _ = put_in(&dir, &name, &data, cap);
        });
        return Ok(out);
    }
    let path = put_in(&dir, &name, &data, cap)?;
    let preview_dir = base.join("preview-cache");
    let drag_dir = base.join("drag-cache");
    let exports_dir = default_desktop_exports_dir();
    prune_combined_dirs(&[&exports_dir, &preview_dir, &drag_dir], COMBINED_CACHE_CAP_BYTES, Some(&path));
    Ok(path.to_string_lossy().into_owned())
}

/// `cache_get { namespace, name } -> string|null` (base64)
#[tauri::command]
pub fn cache_get(namespace: String, name: String) -> Result<Option<String>, String> {
    let _ = cap_for(&namespace)?;
    let dir = namespace_dir(&cache_base(), &namespace)?;
    Ok(get_in(&dir, &name)?.map(|data| base64_encode(&data)))
}

/// `cache_list { namespace } -> [{ name, path, size }]`
#[tauri::command]
pub fn cache_list(namespace: String) -> Result<Vec<CacheEntry>, String> {
    let _ = cap_for(&namespace)?;
    let dir = namespace_dir(&cache_base(), &namespace)?;
    list_in(&dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join("insane-fx-cache-tests").join(tag);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn base64_roundtrip() {
        for len in 0..=8usize {
            let data: Vec<u8> = (0..len).map(|i| (i as u8).wrapping_mul(37).wrapping_add(11)).collect();
            let encoded = base64_encode(&data);
            assert_eq!(encoded.len() % 4, 0, "base64 output must be padded to 4");
            let decoded = base64_decode(&encoded).expect("decode");
            assert_eq!(decoded, data, "roundtrip failed for len {}", len);
        }
        assert_eq!(base64_encode(b"hello"), "aGVsbG8=");
        assert_eq!(base64_decode("aGVsbG8=").unwrap(), b"hello");
        assert!(base64_decode("aGVsbG8*").is_err());
    }

    #[test]
    fn put_get_list_roundtrip_and_prune() {
        let root = temp_root("roundtrip");
        let cap = 30u64;
        let a = put_in(&root, "a.bin", &[b'A'; 10], cap).unwrap();
        let b = put_in(&root, "b.bin", &[b'B'; 10], cap).unwrap();
        let c = put_in(&root, "c.bin", &[b'C'; 10], cap).unwrap();
        assert!(a.exists() && b.exists() && c.exists());

        // get returns the stored bytes (base64 bridge roundtrip).
        let got = get_in(&root, "b.bin").unwrap().expect("b.bin present");
        assert_eq!(base64_decode(&base64_encode(&got)).unwrap(), vec![b'B'; 10]);
        assert!(get_in(&root, "missing.bin").unwrap().is_none());

        // list reports all three before pruning pressure.
        let listed = list_in(&root).unwrap();
        assert_eq!(listed.len(), 3, "expected 3 entries, got {:?}", listed);
        assert_eq!(listed.iter().map(|e| e.size).sum::<u64>(), 30);

        // A 4th write pushes total to 40 > cap 30: oldest (a.bin) must go.
        let d = put_in(&root, "d.bin", &[b'D'; 10], cap).unwrap();
        let after = list_in(&root).unwrap();
        let total: u64 = after.iter().map(|e| e.size).sum();
        assert!(total <= cap, "prune must respect cap, total={}", total);
        assert!(d.exists(), "just-written artifact must survive pruning");
        assert!(!a.exists(), "oldest artifact must be pruned");
        println!("cache prune: {:?} -> total {} bytes", after.iter().map(|e| &e.name).collect::<Vec<_>>(), total);
    }

    #[test]
    fn namespace_caps_match_spec_008_budget() {
        assert_eq!(PREVIEW_CACHE_CAP_BYTES, 80 << 20, "preview-cache budget is 80 MB");
        assert_eq!(DRAG_CACHE_CAP_BYTES, 100 << 20, "drag-cache budget is 100 MB");
        assert_eq!(cap_for("preview").unwrap(), 80 << 20);
        assert_eq!(cap_for("drag").unwrap(), 100 << 20);
        // Small synthetic caps still evict correctly (same prune routine).
        let root = temp_root("budget_eviction");
        let cap = 25u64;
        for (name, byte) in [("a.bin", b'A'), ("b.bin", b'B'), ("c.bin", b'C')] {
            put_in(&root, name, &[byte; 10], cap).unwrap();
        }
        let total: u64 = list_in(&root).unwrap().iter().map(|e| e.size).sum();
        assert!(total <= cap, "eviction must honour the cap, total={}", total);
    }

    #[test]
    fn names_are_confined() {
        assert!(validate_name("preview_abc123.mp4").is_ok());
        for bad in ["", "..", "../evil", "a/b", "a\\b", "C:evil", ".hidden", "a b"] {
            assert!(validate_name(bad).is_err(), "'{}' must be rejected", bad);
        }
        assert!(namespace_dir(&cache_base(), "other").is_err());
    }

    #[test]
    fn combined_cache_cap_150mb_enforced() {
        assert_eq!(COMBINED_CACHE_CAP_BYTES, 150 << 20);
        let root = temp_root("combined_150mb_sim");
        let exp = root.join("exports");
        let prev = root.join("preview");
        std::fs::create_dir_all(&exp).unwrap();
        std::fs::create_dir_all(&prev).unwrap();
        let f1 = exp.join("old.mov");
        let f2 = prev.join("mid.webp");
        let f3 = exp.join("newest.mov");
        std::fs::write(&f1, vec![1u8; 40]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&f2, vec![2u8; 40]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&f3, vec![3u8; 40]).unwrap();

        prune_combined_dirs(&[&exp, &prev], 80, Some(&f3));
        let (b_exp, _) = dir_usage(&exp);
        let (b_prev, _) = dir_usage(&prev);
        assert!(b_exp + b_prev <= 80, "combined cap failed: {}", b_exp + b_prev);
        assert!(f3.exists(), "excluded newest file must remain");
        assert!(!f1.exists(), "oldest file across combined dirs must prune first");
    }
}

# Decision Card — Unify INSANE-EFFECTS FilmCraft Bridge onto HTTP :9886

**Status:** PASS

**Task:** Update INSANE-EFFECTS `filmcraft_bridge.rs` to match the unified FilmCraft bridge protocol (HTTP POST :9886 + Bearer auth) per `FILMCRAFT-LIVE-BRIDGE-CONTRACT.md`.

---

## What Changed

| File | Change |
|------|--------|
| `src-tauri/Cargo.toml` | Added `ureq = { version = "2", default-features = false, features = ["tls"] }` HTTP client dependency |
| `src-tauri/src/filmcraft_bridge.rs` | Rewrote `connect()` from raw TCP (`TcpStream`, plain-text `FILMCRAFT_CONTROL_TOKEN <token>\n` handshake on port 9876) to HTTP POST `http://127.0.0.1:9886/command` with `Authorization: Bearer <token>`; port resolved from `FILMCRAFT_CONTROL_PORT` env (default 9886); token resolved from `FILMCRAFT_CONTROL_TOKEN` or `FILMCRAFT_CONTROL_TOKEN_FILE`; token masked in logs (never logged raw); structured logging via `app_log::{info,warn}` with source `"filmcraft"`; graceful offline fallback (no crashes, `ConnectionStatus::Offline`) |

Public API preserved: `FilmCraftBridge`, `ConnectionStatus`, `ControlToken`, `FilmCraftConfig`, `new()`, `connect()`, `disconnect()`, `status()`, `last_error()`, `query_clip_ids()`, `offline_state()`, `install_preset()`, `default_bridge()`.

---

## Evidence / Proof

| Check | Command | Result |
|-------|---------|--------|
| `cargo test` | `cargo test` | PASS — 53/53 tests (5 filmcraft_bridge tests: creation, custom config, port default 9886, port override, offline state, query_clip_ids, install_preset) |
| `npm run typecheck` | `npm run typecheck` | PASS — no TS errors |
| `npm run build` | `npm run build` | PASS — 999 modules, 10.4s |
| `cargo build --release` | `cargo build --release` | PASS — 6m 0s |
| Binary: `insane-fx.exe` (target) | `Get-ChildItem` | 4,049,920 bytes (~3.86 MB), 23-12-2026 16:49:17 |
| Binary: `release\INSANE-EFFECTS.exe` | `Copy-Item` | Synced, 4,049,920 bytes |
| Binary: `DESKTOP-READY\INSANE-EFFECTS.exe` | `Copy-Item` | Synced, 4,049,920 bytes |
| `verify-nle-matrix.cjs` | `node scripts/verify-nle-matrix.cjs` | PASS — 41/41 checks (NLE selector all 6 modes, HALD LUT baking, alpha distribution/zero fringe, per-editor matrix, boot-time Console collapsed) |
| Rust cache purge | `Remove-Item target\release\build,incremental` | PASS — ~1.3 GB freed, release binaries intact |

---

## Risks & Unverified

- **No live FilmCraft instance available** for end-to-end HTTP handshake testing. The bridge was verified via unit tests (port resolution, token handling, offline state) and compiles cleanly. Actual `connect()` against a running FilmCraft control port on :9886 could not be exercised.
- **`ureq` TLS feature** added (`features = ["tls"]`) — increases binary size slightly but enables HTTPS if FilmCraft ever serves over TLS. For plain HTTP on localhost, TLS is unused but harmless.
- **`filmcraft_bridge` module is not yet exposed via Tauri `#[tauri::command]`** — it remains a standalone library module (same as before this change). The HTTP client is available for future command wiring.
- Frontend had **no references to port 9876** — no env docs or status labels needed updating.

---

## Architecture / Next Call

No further changes needed. INSANE-EFFECTS FilmCraft bridge now speaks the unified HTTP :9886 + Bearer protocol matching INSANE-CAPTIONS. All existing features preserved (194 catalog effects, HALD 33³ LUT baking, straight-alpha export, NLE capability matrix, boot-time Console tab).

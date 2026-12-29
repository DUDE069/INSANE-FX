# Spec 003 — FX Offline Bundle Fix & Size Optimization

## Root cause (proven)

`src-tauri/Cargo.toml:13` declares `tauri = { version = "2.11.6", features = [] }`
— the **`custom-protocol` feature is missing**. Without it, `tauri::generate_context!()`
does not embed `frontendDist` (`../dist`, present and fresh) into the binary;
in release the window instead falls back to `build.devUrl`
(`http://localhost:5173`, tauri.conf.json:8). With no dev server running,
WebView2 shows "localhost refused to connect". This also means the Spec-002
isolated-launch "proof" was a false positive: a window handle exists for the
error page too. Vite `base: "./"` is already correct; no window `url` is
hardcoded in conf or Rust.

## Requirements

- R1: Enable `features = ["custom-protocol"]` on the tauri dep (only Cargo.toml
  change besides [profile.release]); keep the 2.11.6/tauri-utils pins from 002.
- R2: Build order: `npm run build` (fresh dist) → `cargo build --release`.
  The `tauri build` CLI is not required; cargo + custom-protocol is the
  documented embedding pipeline.
- R3: `[profile.release]`: opt-level=z, lto=true, codegen-units=1, strip=true,
  panic="abort".
- R4: Proof, not vibes: (a) exe bytes contain dist/index.html + hashed asset
  names; (b) isolated-dir launch with **zero listeners on 5173** before/during;
  (c) WebView2 devtools `/json/list` shows the page URL on
  `tauri://localhost…` (not an error page / not http://localhost:5173);
  (d) clean close, zero orphans.
- R5: `check:catalog` (194) + `check:smoke` (21) still PASS; catalog/UI untouched.
- R6: Ship fixed+shrunk exe to `release\INSANE-FX.exe` and
  `DESKTOP-READY\INSANE-FX.exe` (hash recorded). Carry 002 UNCERTAINs forward.

## Acceptance

Mirrors FX `.gravitas/opencode-contract.json` (003).

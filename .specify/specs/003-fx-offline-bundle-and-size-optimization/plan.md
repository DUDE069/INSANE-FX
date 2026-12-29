# Plan 003 — INSANE-FX

1. Ground: Cargo.toml (tauri line, existing profile absence), tauri.conf.json
   (devUrl/frontendDist/windows), vite base, dist contents (asset hashes).
2. Edit Cargo.toml: `features = ["custom-protocol"]`; append [profile.release]
   (z/lto/codegen-units=1/strip/panic=abort).
3. `npm run build` → `cargo build --release` (src-tauri). Expect longer build
   (LTO + codegen-units=1); run in background.
4. Copy exe → `release\INSANE-FX.exe`; record size/hash (before: 8,935,424 B).
5. Embedded-bytes proof: python byte-search of exe for dist/index.html exact
   content signature + current hashed JS/CSS asset filenames.
6. Isolated launch proof in temp dir with ONLY the exe:
   - assert nothing listening on 5173 before launch;
   - env `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223`;
   - launch, wait for window, GET `http://127.0.0.1:9223/json/list` → page
     URL/title must be the app on tauri://localhost, not an error page;
   - assert zero TCP connections to 5173 owned by the tree during run;
   - CloseMainWindow → exited, orphans (insane-fx/ffmpeg) = 0; remove temp dir.
7. `npm run check:catalog`, `check:smoke` re-run; coordinator copy to
   DESKTOP-READY + hash verify; report section.

## Risks

- LTO/z build time and possible plugin-stack friction (002 pins) — if the
  custom-protocol resolve breaks the drag plugin stack, diagnose from cargo
  errors; do not silently drop the drag plugin (fallback: report blocker).
- `panic="abort"` changes crash behavior (no unwind) — accepted per brief for
  size; launch verification required after rebuild.
- Rollback: previous exe bytes/hash recorded in 002 report; git tracks Cargo.toml.

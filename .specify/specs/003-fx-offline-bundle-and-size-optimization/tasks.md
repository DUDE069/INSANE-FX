# Tasks 003 — INSANE-FX Offline Bundle Fix & Size Optimization

- [x] T1 Ground Cargo.toml/conf/vite/dist (DONE in audit: features=[] root cause; vite base ./ already correct; no window url hardcoded)
- [x] T2 Cargo.toml: `features = ["custom-protocol"]` on tauri 2.11.6 (drag plugin + tauri-utils pins untouched) + appended [profile.release] (z/lto/codegen-units=1/strip/panic=abort)
- [x] T3 npm run build PASS (fresh dist, asset index-DQiMhyNC.js) + cargo build --release PASS (attempt 1 disk-full exit 101 on D: → attempt 2 on C: temp target, exit 0, no resolve conflict, drag plugin retained)
- [x] T4 release\INSANE-FX.exe: 8,935,424 → 2,998,272 B (−66.4%), SHA256 4A4738B94D4F9D28F5EE6615F5A015BBA81B95DC8340CA71EC73E39604767C1E
- [x] T5 Embedded-bytes proof: asset keys plaintext in exe; brotli streams decompress BYTE-EXACT to dist/index.html (320 B) and dist/assets/index-DQiMhyNC.js (247,614 B) — specialist verified; coordinator re-verified key counts (1/1/4) + hash
- [x] T6 Isolated launch proof ×2 (specialist, incl. devtools): 5173 listeners 0 before/during/after; /json/list page = http://tauri.localhost/ title INSANE-FX (not error page, not localhost:5173); children = msedgewebview2 only; CloseMainWindow → exited <15 s, orphans 0. Coordinator corroborated: plain isolated launch loaded, 5173 zero, clean close, orphans 0. One transient launch failure during server-restart window flagged UNCERTAIN by specialist (not reproduced)
- [x] T7 check:catalog 194 PASS + check:smoke 21/21 PASS post-rebuild; git catalog clean
- [x] T8 DESKTOP-READY (coordinator): INSANE-FX.exe replaced, hash MATCH verified; D: target caches purged in Phase 3 (specialist's C: temp target also removed by coordinator)

## Carried UNCERTAIN from 002 (unchanged)

- Interactive drag-out onto a real editor and GUI click-through (preset-save/copy/reveal) still need one manual minute; panic=abort crash path unexercised.

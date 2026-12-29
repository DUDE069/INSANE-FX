# Checklist 003 (Analyze) — INSANE-FX Offline Bundle Fix

## Analysis questions

- [x] Root cause exact? Yes — Cargo.toml tauri `features = []` (no
  custom-protocol) → generate_context! never embeds ../dist → release
  window falls back to devUrl http://localhost:5173 → connection refused
  with no dev server. Fixed by enabling the feature; pins/plugin kept.
- [x] False-positive-proof? Yes — this time proof is (a) brotli-exact
  decompression of embedded index.html + JS from exe bytes, (b) devtools
  page URL http://tauri.localhost/ with app title, (c) zero 5173
  listeners/connections during isolated run. Window-handle-only checks
  from 002 explicitly not relied upon.
- [x] Scope/safety? Specialist writes confined to INSANE-FX (+ flagged
  C: temp build target, since removed). Catalog/UI/LUTs/templates
  untouched (git clean). Cargo.toml diff limited to feature + profile.
- [x] Fresh evidence? Specialist validators + coordinator independent
  re-checks (hash, asset keys, isolated launch, 5173 counts, orphans).
- [x] Size? 8,935,424 → 2,998,272 B (−66.4%) via z/LTO/strip/abort.

## Residual uncertainties (explicit)

- Interactive editor drop + GUI click-through: one manual minute for user.
- One transient isolated-launch failure (during server restart) flagged
  by specialist; not reproduced in two subsequent full PASS runs.
- panic="abort" crash-path behavior unexercised (normal paths verified).

## Verdict

VERDICT: PASS -- localhost-refused root cause fixed and proven offline (embedded bytes + tauri.localhost URL + zero 5173 activity); interactive drop/click-through remain flagged UNCERTAIN for manual confirmation.

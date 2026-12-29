# Checklist 001 (Analyze) — INSANE-FX

## Analysis questions

- [x] Were defects evidence-based, not assumed? Yes — audit found no path
  literals; the only gap was a pre-copy release binary.
- [x] Scope respected? Writes limited to build artifacts (`dist/`,
  `src-tauri/target/`), `start.bat`, `.gravitas/`, `.specify/specs/`.
- [x] Preservation? Effect catalog (194), LUTs, XML templates, presets,
  and UI untouched; `check:catalog` + `check:smoke` re-prove integrity.
- [x] Fresh evidence after final edit? Yes — npm build, catalog, smoke,
  cargo release, and launch smoke all ran after the last write relevant
  to each (start.bat/spec files do not affect the binary).
- [x] Space-safety? Launcher paths use `%~dp0` with quotes; Rust spawn
  calls use argv arrays.

## Residual risks

- Pre-existing unused-dependency warnings (5) left as-is; removing them is
  a separate dependency-hygiene task, not a copy repair.
- Release binary is unbundled (`bundle.active: false`) by project design;
  distribution packaging is out of scope.

## Verdict

VERDICT: PASS — all contract criteria for INSANE-FX met with fresh evidence.

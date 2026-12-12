# Project Instructions

<!-- GRAVITAS-OPENCODE-START: managed by `gravitas init --host opencode`. Edit inside freely; reruns preserve this block. -->

## GRAVITAS Invariants

1. Read the target, its tests, and its callers before editing.
2. Writes outside the declared task scope are denied -- amend the contract, not the route.
3. A criterion is done only when a Gravitas-owned validator passed after the last relevant mutation.
4. Never retry a failed approach byte-identically; change something first.
5. Acceptance criteria and required validators gate completion.
6. Mark unverifiable claims explicitly.

Load the `gravitas` skill for procedures (`/gravitas` or automatic discovery).
Use `gravitas validator` / `gravitas repro` / `gravitas summarize` for evidence.
High-stakes changes (migrations, deletions, auth, production config): load `gravitas-highstakes` first.

<!-- GRAVITAS-OPENCODE-END -->

## Always-On Workflow Rules

### Auto-Spec Flow
Follow `.specify/` (constitution -> specify -> plan -> tasks -> implement) automatically from plain English without requiring `/mode` or `/speckit.*`.

### Auto-Gravitas Verification
Read before editing, confine all writes strictly inside `D:\INSANE-FX`, and prove every phase with real typecheck/build/smoke-test outputs before claiming completion.

### Auto-REA Clean-Room Analysis
Use REA tools when studying external effect panels/websites for UX/layout patterns (clean-room only; never copy proprietary code).

### Strict Performance & UX Discipline (Learned from Prior Builds)
- **Never clutter the UI with bloated 600-line scrollable forms or duplicate error boxes.**
- **Never hardcode empty `overrides: {}` during export**—every user slider tweak MUST propagate cleanly into the dragged/exported `.prfpset`, `.cube`, `.mov`, or `.mp4`.
- **Never assume FFmpeg `libvpx` supports VP9 alpha on Windows**—probe real decoded pixel format (`ffprobe`) and automatically fall back to verified **ProRes 4444 (`yuva444p10le`/`yuva444p12le`)** for alpha overlays and **H.264 Screen/Add blend `.mp4`** for universal NLEs.
- **Zero idle CPU/heat**: static thumbnails at rest, hover-only micro-previews capped at 24–30 fps, and automatic `.cache/drag/` cleanup.

# INSANE-FX Initialization Report

## Step 1: Git & Prerequisites Check
- `git init` — branch `main` created ✅
- `.gitignore` created ignoring: `node_modules/`, `dist/`, `src-tauri/target/`, `.cache/`, `exports/`, `_refs/`, `.env` ✅
- **node**: v26.13.0 ✅
- **npm**: 11.20.0 ✅
- **rustc**: 1.99.1 ✅
- **cargo**: 1.99.1 ✅
- **ffmpeg**: ❌ Not on PATH
- **ffprobe**: ❌ Not on PATH
- **gravitas**: 4.0.0 ✅ (installed via pip, CLI accessible via `python -m gravitas_cli`)
- **specify**: 1.4.10.dev0 ✅

## Step 2: Wire Existing Toolchain Locally
- **gravitas init --host opencode --profile balanced** ✅ — verified with `gravitas doctor`
- **specify init . --integration opencode --ignore-agent-tools --force --non-interactive --script ps** ✅ — project ready
- REA MCP: confirmed globally registered, no duplicate project `opencode.json` ✅

## Step 3: Append Always-On Workflow Rules to `AGENTS.md`
- **Auto-Spec Flow**: Follow `.specify/` (constitution -> specify -> plan -> tasks -> implement) automatically ✅
- **Auto-Gravitas Verification**: Read before editing, confine writes strictly inside `D:\INSANE-FX`, prove every phase with real outputs ✅
- **Auto-REA Clean-Room Analysis**: Use REA tools for external UX/layout patterns (clean-room only) ✅
- **Strict Performance & UX Discipline**:
  - Never clutter UI with bloated 600-line scrollable forms or duplicate error boxes ✅
  - Never hardcode empty `overrides: {}` during export ✅
  - Never assume FFmpeg `libvpx` supports VP9 alpha on Windows—probe real pixel format and fall back to ProRes 4444 (`yuva444p10le`/`yuva444p12le`) for alpha, H.264 Screen/Add blend `.mp4` for universal NLEs ✅
  - Zero idle CPU/heat: static thumbnails at rest, hover-only micro-previews capped at 24–30 fps, automatic `.cache/drag/` cleanup ✅

## Step 4: Baseline Commit & Report
- ✅ `opencode.json` validated as valid JSON
- ✅ Initial commit: `chore: initialize D:\INSANE-FX toolchain and AGENTS.md`
- ✅ 73 files committed, 11365 insertions
- ✅ Ready to restart session for Master Build Prompt
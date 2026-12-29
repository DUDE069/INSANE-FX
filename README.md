# INSANE-EFFECTS (`INSANE-FX`)

An always-on-top, pinned floating visual effects and asset drawer for video editors—built to float cleanly over **FilmCraft, Filmora, Premiere Pro, DaVinci Resolve, CapCut, and After Effects** with live hover previews and real Windows drag-and-drop onto any timeline.

## Features

- **185+ Data-Driven Effects Across 12 Categories (`src/catalog/`):** Blur & Focus, Light & Glow, Color Correction, Distortion & Warp, Glitch & Digital, Stylize & Artistic, Noise & Texture, Transform & Motion, Shadow & Outline, Keying & Masking, Time-Based, and Generators & VFX.
- **Universal NLE Delivery Modes:**
  - **Native Presets (`.prfpset` & FilmCraft JSON):** Editable effect stacks with Bezier keyframe baking (`prfpset_gen.rs`, `keyframes.rs`, `filmcraft_bridge.rs`).
  - **3D Color LUTs (`.cube`):** Mathematically generated 33x33x33 `.cube` color grading files (`lut_gen.rs`).
  - **Alpha & Blend Overlays (`.mov` / `.mp4`):** ProRes 4444 (`yuva444p10le`) transparent alpha overlays and pure-black blend overlays (`overlay_gen.rs`).
  - **Real Windows Drag-Out:** Native OS file drag-and-drop (`@crabnebula/tauri-plugin-drag` / `drag_out.rs`) directly into NLE timelines and media bins.
- **Zero-Heat Hover Previews & Compact UI:** Static thumbnails at rest with hover-only animation, slim pinned drawer (`370x760`) or expanded browser mode, parametric Tweak Drawer, Graph Editor, and companion SFX tab.

## Quick Setup & Download

### Download Standalone Windows Build
Grab `INSANE-EFFECTS.exe` directly from the [GitHub Releases](https://github.com/DUDE069/INSANE-FX/releases) tab.

### Build & Run from Source
```powershell
git clone https://github.com/DUDE069/INSANE-FX.git
cd INSANE-FX
npm install
npm run typecheck
npm run check:catalog
npm run build
npx tauri dev
```
> **Note:** FFmpeg (`ffmpeg` / `ffprobe` on `PATH`) is used for procedural alpha/blend overlay rendering and Clip Lab baking.

## Tech Stack

- **Desktop Shell & Native Generators:** Tauri v2, Rust (`serde`, `rayon`, `rustfft`, `tauri-plugin-drag`, `windows-sys`)
- **Frontend & Preview Engine:** React 18, TypeScript, Vite, Tailwind CSS, PixiJS, `gl-transitions`

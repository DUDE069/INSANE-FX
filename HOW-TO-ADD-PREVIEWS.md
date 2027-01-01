# How to Add Drop-In Previews to INSANE-EFFECTS

INSANE-EFFECTS uses a zero-shader **Pre-Rendered Preview Asset Pipeline** for hover previews on every effect and preset card. You can add, override, or swap any preview clip without modifying source code or recompiling.

---

## 1. Where to Drop Preview Files

Drop your preview files into **any** of these folders (higher priority wins):

| Priority | Folder Path | Use Case |
| --- | --- | --- |
| 1 (Highest) | `%LOCALAPPDATA%\INSANE-FX\preview-cache\` | Cached remote CDN clips & mirrored user drop-ins |
| 2 | `%LOCALAPPDATA%\INSANE-FX\previews\` | User drop-in previews (preserved across app upgrades) |
| 3 | `<app-install-dir>\previews\` | Bundled overrides next to `INSANE-EFFECTS.exe` |
| 4 (Built-in) | `D:\INSANE-APPS\INSANE-FX\public\previews\` | Built-in pre-rendered pack (when building from source) |

*(Note: `%LOCALAPPDATA%` on Windows expands to `C:\Users\<YourName>\AppData\Local`.)*

---

## 2. File Naming & Supported Formats

Name every file after its exact `effect_id` in the catalog (`src/catalog/*.json` or `presets_viral.json`):

- **Supported Video / Animation Formats:**
  - `<effect_id>.webm` (VP9 recommended — smallest, fastest hover decode)
  - `<effect_id>.mp4` (H.264)
  - `<effect_id>.gif` (animated GIF)
- **Optional Static Resting Poster:**
  - `<effect_id>.webp`, `<effect_id>.png`, or `<effect_id>.jpg` in the same folder displays while the card is at rest so hover `<video>` decoders allocate only while hovering.

**Examples:**
- `fc_smooth_zoom_in.webm` -> automatically binds to **Smooth Zoom In**
- `viral_whip_pan_left.mp4` -> overrides **Whip Pan Left**
- `glow_standard.gif` + `glow_standard.webp` -> resting poster + hover animation for **Standard Glow**

---

## 3. Optional `preview_manifest.json`

For custom remote CDN URLs, aliases, or explicit poster mappings, place a `preview_manifest.json` inside `%LOCALAPPDATA%\INSANE-FX\previews\` (or `public\previews\`):

```json
{
  "version": 1,
  "previews": {
    "fc_smooth_zoom_in": {
      "src": "fc_smooth_zoom_in.webm",
      "kind": "webm",
      "poster": "fc_smooth_zoom_in.webp"
    },
    "viral_film_burn": {
      "url": "https://cdn.example.com/previews/film_burn.mp4",
      "kind": "mp4"
    }
  }
}
```

- Local `src` paths are resolved relative to the `previews/` folder.
- Remote `http://` / `https://` URLs are automatically cached locally into `%LOCALAPPDATA%\INSANE-FX\preview-cache\<effect_id>.<ext>`.
- Restart INSANE-EFFECTS (or reload the window) after dropping new files so the registry re-scans the folder.

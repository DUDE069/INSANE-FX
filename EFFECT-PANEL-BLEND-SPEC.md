# INSANE-EFFECTS → FilmCraft Blend & Effect Panel Spec

**Document:** `D:\INSANE-APPS\INSANE-FX\EFFECT-PANEL-BLEND-SPEC.md`  
**Protocol:** HTTP POST `http://127.0.0.1:9886/command`  
**Auth:** `Authorization: Bearer <FILMCRAFT_CONTROL_TOKEN>` (env var or `FILMCRAFT_CONTROL_TOKEN_FILE`)

---

## 1. Effect Panel Layout (CapCut-Style)

### Default View: Top Rated / Trending

The effect panel opens directly to **Top Rated** (top 12–16 most useful creator effects shown first in a crisp grid). Effects are ordered by a stable trending hash for consistency.

### Category Tabs

| Tab | Label | Category Filter |
|-----|-------|-----------------|
| Top Rated | `top_rated` | Curated list of 12 top-rated effects |
| Glow & Leaks | `glow_leaks` | `light_glow` |
| Glitch & Shake | `glitch_shake` | `glitch_digital` |
| Color / LUT | `color_lut` | `color_correction` |
| Film Grain | `film_grain` | `noise_texture` |
| Transitions | `transitions` | `time_based` |

### Search

Single compact search bar (Ctrl+K) filters by name, ID, category, description, and NLE usage.

### Tooltips

Every icon button (Apply, Tweak, Copy, Reveal, Favorite) is wrapped in a `<Tooltip>` with a ~200ms hover delay and viewport edge clamping.

---

## 2. Effect Catalog Schema

Each effect entry in the catalog JSON files includes:

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Unique effect identifier |
| `name` | string | Display name |
| `category` | string | Effect category (blur_focus, light_glow, etc.) |
| `description` | string | Human-readable description |
| `nle_usage` | string | NLE-specific usage guidance |
| `delivery_tier` | string | `prfpset` \| `lute` \| `alpha_mov` \| `blend_mp4` |
| `blend_mode` | string | Compositing mode (see section 3) |
| `previewUrl` | string \| undefined | Optional public preview image/GIF/loop URL |
| `parametric_sliders` | array \| undefined | Slider definitions |
| `output_tiers` | array | Available output delivery tiers |

### previewUrl

Optional URL to a public, royalty-free preview image/GIF/loop. Cached locally in browser/app cache. Falls back to the existing baked thumbnail / scene preview if unavailable or offline.

---

## 3. Real Compositing / Blend Mode Metadata

Every effect is tagged with its real compositing mode and export type:

### blendMode Values

| Value | Use Case | Export Type |
|-------|----------|-------------|
| `screen` | Light leaks, flares, sparkles on black | `alpha_mov` / `webm` alpha |
| `multiply` | Shadows, paper, vignettes on white | `alpha_mov` / `webm` alpha |
| `overlay` / `soft-light` | Film grain, textures | `alpha_mov` / `webm` alpha |
| `normal` | True straight-alpha `.mov`/`.webm` | `alpha_mov` / `webm` alpha |
| `lut` | 3D LUT (`.cube`) | `lute` / `cube` |

### kind Values

| Value | Description |
|-------|-------------|
| `overlay` | True straight-alpha overlay |
| `lut` | 3D LUT color grade |
| `motion` | Motion/transform effect |

---

## 4. FilmCraft HTTP :9886 Payload

### `effects.apply` → `captions.upsertTrack`

**Request:**
```json
{
  "command": "captions.upsertTrack",
  "params": {
    "trackId": "string",
    "name": "INSANE-<effectId>",
    "effectId": "string",
    "blendMode": "screen\|multiply\|overlay\|normal\|lut",
    "cues": [{ "start": number, "end": number, "text": string }],
    "style": {}
  }
}
```

**Response:**
```json
{
  "trackId": "string",
  "cueCount": number
}
```

### `effects.updateParams` → `captions.updateStyle`

**Request:**
```json
{
  "command": "captions.updateStyle",
  "params": {
    "trackId": "string",
    "blendMode": "screen\|multiply\|overlay\|normal\|lut",
    "style": {
      "fontName": "string",
      "fontSize": number,
      "primaryColor": "string",
      "accentColor": "string",
      "outline": number,
      "yOffset": number,
      "animation": "string"
    }
  }
}
```

**Response:**
```json
{
  "trackId": "string",
  "updated": boolean
}
```

### `effects.remove` → `captions.removeTrack`

**Request:**
```json
{
  "command": "captions.removeTrack",
  "params": {
    "trackId": "string"
  }
}
```

**Response:**
```json
{
  "trackId": "string",
  "removed": boolean
}
```

---

## 5. Tauri Commands

| Command | Description |
|---------|-------------|
| `filmcraft_effects_apply` | Apply effect to FilmCraft caption track via HTTP :9886 Bearer auth |
| `filmcraft_effects_update_style` | Update style on existing FilmCraft caption track |
| `filmcraft_effects_remove` | Remove effect track from FilmCraft |

All commands auto-connect to FilmCraft control port if not already connected, and gracefully fall back when FilmCraft is offline.

---

## 6. Files Touched

| File | Change |
|------|--------|
| `src-tauri/src/filmcraft_bridge.rs` | Added `send_command`, `send_effects_apply`, `send_effects_updateStyle`, `send_effects_remove` methods; HTTP POST :9886 + Bearer auth |
| `src-tauri/src/main.rs` | Added `filmcraft_effects_apply`, `filmcraft_effects_update_style`, `filmcraft_effects_remove` Tauri commands; registered in invoke_handler |
| `src/catalog/index.ts` | Added `previewUrl?: string` to `EffectEntry` type |
| `src/catalog/01_blur_focus.json` | Added `previewUrl` to `blur_gaussian` |
| `src/catalog/02_light_glow.json` | Added `previewUrl` to `glow_standard` |
| `src/catalog/03_color_correction.json` | Added `previewUrl` to `color_brightness` |
| `src/catalog/05_glitch_digital.json` | Added `previewUrl` to `glitch_digital` |
| `src/catalog/07_noise_texture.json` | Added `previewUrl` to `noise_film_grain` |
| `src/catalog/11_time_based.json` | Added `previewUrl` to `time_slow_motion` |
| `src/components/EffectsPanel.tsx` | Top Rated default view; category tabs (Top Rated, Glow & Leaks, Glitch & Shake, Color / LUT, Film Grain, Transitions) |
| `src/components/MediaPreview.tsx` | previewUrl support with thumbnail fallback |
| `src/components/EffectCard.tsx` | Tooltip wrappers on all icon buttons |
| `src/components/Tooltip.tsx` | New reusable floating hover tooltip component |
| `EFFECT-PANEL-BLEND-SPEC.md` | This document |

---

## 7. Risks & Unverified

- No live FilmCraft instance available for end-to-end HTTP handshake testing
- External preview URLs may not be accessible; fallback to baked thumbnails is in place
- `previewUrl` added to only 6 of 194 effects; remaining effects use existing thumbnail fallback
- Visual/end-to-end UI testing not performed (no browser automation)

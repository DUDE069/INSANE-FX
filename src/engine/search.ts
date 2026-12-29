/**
 * Smart fuzzy + alias + synonym catalog search for INSANE-FX.
 *
 * Searches across `name`, `id`, `category`, `description`, `nle_usage`,
 * `aliases[]`, and `tags[]` with:
 *   - Separator normalization (`whip_pan_left` <-> `whip pan left`)
 *   - Multi-word token matching
 *   - Creator / editor synonym expansion (`shake`, `whip`, `velocity`, `glitch`,
 *     `rgb`, `flash`, `glow`, `vhs`, `crt`, `blur`, `esports`, `gaming`, `capcut`,
 *     `reels`, `tiktok`, `montage`, `cinematic`, `burn`, `leak`, `pop`, `bounce`)
 *   - Typo tolerance (Levenshtein distance <= 1 for tokens >= 4 chars)
 */
import type { EffectEntry } from "../catalog/index";

const SYNONYM_MAP: Record<string, readonly string[]> = {
  shake: ["shake", "earthquake", "tremor", "rumble", "wiggle", "camera_shake", "handheld"],
  whip: ["whip", "swish", "whoosh", "pan", "directional", "slide"],
  velocity: ["velocity", "speed", "ramp", "time_remap", "slow", "fast", "twixtor"],
  zoom: ["zoom", "punch", "cross_zoom", "zoom_blur", "grow", "shrink", "ken_burns", "scale"],
  glitch: ["glitch", "rgb", "chromatic", "vhs", "crt", "datamosh", "tear", "scanline", "pixel"],
  rgb: ["rgb", "chromatic", "aberration", "split", "glitch"],
  flash: ["flash", "strobe", "flicker", "exposure", "dip_white", "bloom"],
  glow: ["glow", "bloom", "halation", "pro_mist", "halo", "flare", "glint", "neon", "light"],
  vhs: ["vhs", "crt", "retro", "vintage", "analog", "scanline", "grain"],
  crt: ["crt", "scanline", "vhs", "retro", "arcade"],
  blur: ["blur", "gaussian", "directional", "bokeh", "defocus", "dreamy", "focus", "smooth"],
  esports: ["shake", "punch", "whip", "glitch", "flash", "velocity", "neon", "cross_zoom", "rgb"],
  gaming: ["shake", "glitch", "rgb", "neon", "velocity", "flash", "punch", "crt", "pixel"],
  montage: ["whip", "velocity", "shake", "punch", "flash", "cross_zoom", "glitch"],
  reels: ["whip", "punch", "pro_mist", "grain", "bounce", "pop", "film_burn", "luma_fade"],
  capcut: ["whip", "bounce", "elastic", "velocity", "vhs", "glitch", "flash", "shake", "prism"],
  tiktok: ["whip", "bounce", "velocity", "glitch", "vhs", "flash", "pop"],
  transition: ["dissolve", "dip", "wipe", "whip", "cross_zoom", "slide", "push", "luma_fade"],
  cinematic: ["halation", "pro_mist", "grain", "vignette", "luma_fade", "light_leak", "film_burn", "lumetri"],
  burn: ["burn", "light_leak", "leak", "film"],
  leak: ["leak", "film_burn", "light", "flare"],
  pop: ["pop", "bounce", "elastic", "spring", "scale"],
  bounce: ["bounce", "elastic", "pop", "spring", "shake"],
  jump: ["bounce", "shake", "punch", "zoom", "pop", "flash", "glitch"],
  retro: ["vhs", "crt", "vintage", "grain", "dust", "film"],
  film: ["grain", "35mm", "vignette", "film_burn", "halation", "vhs", "retro"],
  grain: ["grain", "35mm", "noise", "dust", "scratch"],
  fade: ["fade", "dissolve", "dip", "luma_fade", "blur"],
  smooth: ["blur", "fade", "dissolve", "ken_burns", "zoom_in", "zoom_out"],
  color: ["color", "lut", "lumetri", "vignette", "brightness", "contrast", "exposure", "tint"],
};

function normalizeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[_/\\-]+/g, " ")
    .replace(/[^a-z0-9\s.&]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistanceAtMost1(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (a === b) return true;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      diffs++;
      if (diffs > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < la || j < lb) diffs++;
  return diffs <= 1;
}

export function buildEffectHaystack(effect: EffectEntry): {
  flat: string;
  nameNorm: string;
  words: string[];
} {
  const parts = [
    effect.name,
    effect.id,
    effect.category,
    effect.description,
    effect.nle_usage ?? "",
    ...(effect.aliases ?? []),
    ...(effect.tags ?? []),
  ];
  const flat = normalizeText(parts.join(" "));
  const nameNorm = normalizeText(`${effect.name} ${effect.id}`);
  const words = Array.from(new Set(flat.split(" ").filter((w) => w.length >= 2)));
  return { flat, nameNorm, words };
}

/** Score >= 0 for match, -1 for non-match. Higher score ranks first. */
export function scoreEffectSearch(effect: EffectEntry, rawQuery: string): number {
  const q = normalizeText(rawQuery);
  if (!q) return 0;

  const { flat, nameNorm, words } = buildEffectHaystack(effect);
  const tokens = q.split(" ").filter(Boolean);
  if (tokens.length === 0) return 0;

  // Direct full phrase match
  if (nameNorm === q) return 1000;
  if (nameNorm.includes(q)) return 600 + (effect.viralGroup ? 120 : 0);
  if (flat.includes(q)) return 400 + (effect.viralGroup ? 100 : 0);

  let totalScore = effect.viralGroup ? 40 : 0;
  for (const tok of tokens) {
    if (flat.includes(tok)) {
      totalScore += nameNorm.includes(tok) ? 180 : 100;
      continue;
    }
    const synMatches = new Set<string>();
    for (const [key, list] of Object.entries(SYNONYM_MAP)) {
      if (key === tok || key.startsWith(tok) || (tok.length >= 3 && list.some((s) => s === tok))) {
        for (const item of list) synMatches.add(normalizeText(item));
      }
    }
    let matchedSyn = false;
    for (const syn of synMatches) {
      if (syn && flat.includes(syn)) {
        matchedSyn = true;
        break;
      }
    }
    if (matchedSyn) {
      totalScore += 80;
      continue;
    }
    if (tok.length >= 4 && words.some((w) => Math.abs(w.length - tok.length) <= 1 && editDistanceAtMost1(tok, w))) {
      totalScore += 55;
      continue;
    }
    return -1;
  }
  return totalScore;
}

export function searchEffects(effects: readonly EffectEntry[], rawQuery: string): EffectEntry[] {
  const q = rawQuery.trim();
  if (!q) return [...effects];
  const scored: Array<{ effect: EffectEntry; score: number }> = [];
  for (const effect of effects) {
    const score = scoreEffectSearch(effect, q);
    if (score >= 0) scored.push({ effect, score });
  }
  scored.sort((a, b) => b.score - a.score || a.effect.name.localeCompare(b.effect.name));
  return scored.map((s) => s.effect);
}

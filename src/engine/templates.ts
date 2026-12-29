/**
 * Phase B Templates (MOGRT-style frozen recipes).
 *
 * A template hides all shader/keyframe complexity behind 3-5 outcome-language
 * fields. The heavy lifting is done by the SAME generated kernel registry and
 * shared PixiJS renderer from Phase A - templates never introduce a second
 * renderer, and each bakes its own unique resting thumbnail.
 */
import { ALL_EFFECTS, type EffectEntry } from "../catalog/index";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "./kernels/registry.generated";
import { renderKernel } from "./kernels/render";
import { ensureScenes, sceneCanvasSync } from "./kernels/scenes";

export interface TemplateField {
  key: "text" | "accent" | "speed" | "intensity" | "media";
  label: string;
  kind: "text" | "color" | "number";
  default: string | number;
  min?: number;
  max?: number;
}

export interface FxTemplate {
  id: string;
  name: string;
  blurb: string;
  /** Registry effect ids that make up the frozen recipe (real GPU shaders). */
  effectIds: string[];
  /** Hero frame for the unique baked thumbnail. */
  heroU: number;
  fields: TemplateField[];
  /** Keyframe recipe: primary parameter values at 0 / 45 / 90 frames. */
  motion: [number, number, number];
  accent: string;
}

export const TEMPLATES: FxTemplate[] = [
  {
    id: "kinetic_title",
    name: "Kinetic Title",
    blurb: "Bold title with a soft bloom and a snap-in move.",
    effectIds: ["glow_standard"],
    heroU: 0.47,
    fields: [
      { key: "text", label: "Text", kind: "text", default: "KINETIC" },
      { key: "accent", label: "Accent", kind: "color", default: "#4C8DFF" },
      { key: "speed", label: "Speed", kind: "number", default: 1.0, min: 0.2, max: 3 },
      { key: "intensity", label: "Intensity", kind: "number", default: 0.6, min: 0, max: 1 },
    ],
    motion: [0.15, 0.92, 0.78],
    accent: "#4C8DFF",
  },
  {
    id: "rgb_glitch_opener",
    name: "RGB Glitch Opener",
    blurb: "Chromatic punch that tears open on the first beat.",
    effectIds: ["glitch_rgb", "glow_standard"],
    heroU: 0.52,
    fields: [
      { key: "text", label: "Text", kind: "text", default: "SIGNAL" },
      { key: "accent", label: "Accent", kind: "color", default: "#FF3B6B" },
      { key: "intensity", label: "Intensity", kind: "number", default: 0.72, min: 0, max: 1 },
    ],
    motion: [0.05, 1.0, 0.35],
    accent: "#FF3B6B",
  },
  {
    id: "film_burn_transition",
    name: "Film Burn Transition",
    blurb: "Warm flash and grain, timed for a hard cut.",
    effectIds: ["generators_lightning", "noise_film_grain"],
    heroU: 0.41,
    fields: [
      { key: "accent", label: "Accent", kind: "color", default: "#F5B544" },
      { key: "speed", label: "Speed", kind: "number", default: 1.4, min: 0.2, max: 3 },
      { key: "intensity", label: "Intensity", kind: "number", default: 0.8, min: 0, max: 1 },
    ],
    motion: [0.1, 1.0, 0.1],
    accent: "#F5B544",
  },
  {
    id: "impact_shake",
    name: "Impact Shake",
    blurb: "A sharp scale-and-rotate hit with an electric rim.",
    effectIds: ["transform_transform", "glow_neon"],
    heroU: 0.45,
    fields: [
      { key: "text", label: "Text", kind: "text", default: "IMPACT" },
      { key: "accent", label: "Accent", kind: "color", default: "#22D3EE" },
      { key: "intensity", label: "Intensity", kind: "number", default: 0.85, min: 0, max: 1 },
    ],
    motion: [0.1, 1.0, 0.55],
    accent: "#22D3EE",
  },
  {
    id: "minimal_lower_third",
    name: "Minimal Lower Third",
    blurb: "A quiet, legible name plate with subtle depth.",
    effectIds: ["blur_gaussian", "noise_film_grain"],
    heroU: 0.55,
    fields: [
      { key: "text", label: "Text", kind: "text", default: "YOUR NAME" },
      { key: "accent", label: "Accent", kind: "color", default: "#A3E635" },
      { key: "speed", label: "Speed", kind: "number", default: 0.8, min: 0.2, max: 3 },
    ],
    motion: [0.02, 0.9, 0.9],
    accent: "#A3E635",
  },
];

export const TEMPLATE_BY_ID: Record<string, FxTemplate> = TEMPLATES.reduce(
  (acc, t) => {
    acc[t.id] = t;
    return acc;
  },
  {} as Record<string, FxTemplate>
);

export function templateEffects(template: FxTemplate): EffectEntry[] {
  return template.effectIds.map((id) => ALL_EFFECTS[id]).filter(Boolean);
}

function specOf(id: string): GeneratedKernelSpec | null {
  return (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[id] ?? null;
}

/** Initial field values for a template (all 3-5 exposed fields). */
export function templateValues(template: FxTemplate): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const f of template.fields) out[f.key] = f.default;
  return out;
}

/**
 * Bake a unique resting thumbnail by running the template's FIRST real GPU
 * kernel over its assigned CC0 scene at its hero frame, then stamping the
 * accent + title. Returns null until the renderer/scene are warm.
 */
export async function renderTemplateThumbnail(
  template: FxTemplate
): Promise<HTMLCanvasElement | null> {
  const spec = specOf(template.effectIds[0]);
  if (!spec) return null;
  await ensureScenes([spec.scene]);
  const out = renderKernel(spec, sceneCanvasSync(spec.scene), {
    t: 0.42 + (template.heroU - 0.4) * 1.4,
    phase: template.heroU,
    time: template.heroU * 8,
  });
  if (!out) return null;
  const c = document.createElement("canvas");
  c.width = 320;
  c.height = 180;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(out, 0, 0, 320, 180);
  ctx.fillStyle = "rgba(8,10,14,0.46)";
  ctx.fillRect(0, 122, 320, 58);
  ctx.fillStyle = template.accent;
  ctx.fillRect(0, 122, 4, 58);
  ctx.fillStyle = "#F1F5F9";
  ctx.font = "600 17px 'Segoe UI', sans-serif";
  ctx.textBaseline = "middle";
  const label = template.fields.find((f) => f.key === "text")?.default ?? template.name.toUpperCase();
  ctx.fillText(String(label).slice(0, 22), 12, 144);
  ctx.fillStyle = "rgba(241,245,249,0.62)";
  ctx.font = "10px 'Segoe UI', sans-serif";
  ctx.fillText(template.name.toUpperCase(), 12, 163);
  return c;
}

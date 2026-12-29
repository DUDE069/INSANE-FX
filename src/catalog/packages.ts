/**
 * Concat-style package catalog for INSANE-FX (Spec 007, S1).
 *
 * This module adopts the *schema and engineering patterns* of the Concat
 * effect packages (github.com/jub0t/Concat, AGPL-3.0-or-later) without copying
 * any Concat code, WGSL or text:
 *   - `FxPackage` mirrors `[effect]` / `[[param]]` / `[wgsl]` / `[transition]`.
 *   - `toFxPackage` adapts the existing 194-effect INSANE-FX catalogue,
 *     preserving delivery_tier / output_tiers / parametric_sliders.
 *   - `normalizeConcatManifest` converts a Concat `effect.toml`-like record
 *     (raw TOML text or pre-parsed JSON) into an `FxPackage`.
 *   - `loadConcatPackages` reads an optional, coordinator-supplied
 *     `concat-snapshot.json` and returns [] when it is absent.
 *
 * Nothing in this module touches the network or the filesystem directly.
 */
import { ALL_EFFECTS } from "./index";
import type { DeliveryTier, EffectEntry, ParametricSlider } from "./index";
import { KERNEL_SPECS, type GeneratedKernelSpec } from "../engine/kernels/registry.generated";

/* ------------------------------ package schema ------------------------------ */

export type PackageKind =
  | "effect"
  | "filter"
  | "transition"
  | "animation_in"
  | "animation_out"
  | "animation_combo";

export interface ParamDef {
  key: string;
  label: string;
  unit?: string;
  min: number;
  max: number;
  step: number;
  default: number;
  type?: "float" | "int" | "enum" | "bool" | string;
  values?: number[];
  labels?: string[];
  /** INSANE-FX catalogue slider description (preserved when adapting). */
  description?: string;
}

export interface FxPackage {
  id: string;
  name: string;
  kind: PackageKind;
  category: string;
  params: ParamDef[];
  description?: string;
  previewUrl?: string;
  source: "insane" | "concat";
  shaderOrFilterSpec?: string;
  /* ---- preserved INSANE-FX catalogue metadata (insane source only) ---- */
  deliveryTier?: DeliveryTier;
  outputTiers?: DeliveryTier[];
  nleUsage?: string;
  parametricSliders?: ParametricSlider[];
}

/* ------------------------- INSANE-FX -> FxPackage -------------------------- */

/** Human label for a snake_case key ("zoom_amount" -> "Zoom Amount"). */
export function prettyParamLabel(name: string): string {
  return name
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Package kind for an existing catalogue entry. Rules (Spec 007):
 *  - transition: id contains "transition";
 *  - animation_*: transform_motion category or ids starting animation_/transform_,
 *    split In/Out/Combo by id suffix (default In);
 *  - filter: color_correction (also shown in the Color LUTs tab);
 *  - effect: everything else.
 */
export function kindForEffect(entry: EffectEntry): PackageKind {
  const id = entry.id.toLowerCase();
  const spec = (KERNEL_SPECS as Record<string, GeneratedKernelSpec | undefined>)[entry.id];
  if (spec && spec.engine === "transition") return "transition";
  const isAnimation =
    entry.category === "transform_motion" ||
    id.startsWith("animation_") ||
    id.startsWith("transform_");
  if (isAnimation) {
    if (/(^|_)combo($|_)/.test(id)) return "animation_combo";
    if (/(^|_)out($|_)/.test(id)) return "animation_out";
    // "_in" suffix and unsuffixed ids both land in the In bucket.
    return "animation_in";
  }
  if (entry.category === "color_correction") return "filter";
  return "effect";
}

/** Adapt one INSANE-FX catalogue entry, preserving tier + slider metadata. */
export function toFxPackage(entry: EffectEntry): FxPackage {
  const params: ParamDef[] = (entry.parametric_sliders ?? []).map((slider) => ({
    key: slider.name,
    label: prettyParamLabel(slider.name),
    min: slider.min,
    max: slider.max,
    step: slider.step,
    default: slider.default,
    type: "float",
    description: slider.description,
  }));
  return {
    id: entry.id,
    name: entry.name,
    kind: kindForEffect(entry),
    category: entry.category,
    params,
    description: entry.description,
    source: "insane",
    deliveryTier: entry.delivery_tier,
    outputTiers: entry.output_tiers,
    nleUsage: entry.nle_usage,
    parametricSliders: entry.parametric_sliders,
  };
}

/** All 194 existing effects, in catalogue order. */
export const ALL_PACKAGES: FxPackage[] = Object.values(ALL_EFFECTS).map(toFxPackage);

export const PACKAGE_BY_ID: Record<string, FxPackage> = ALL_PACKAGES.reduce(
  (acc, pkg) => {
    acc[pkg.id] = pkg;
    return acc;
  },
  {} as Record<string, FxPackage>
);

/* --------------------------------- package tabs ---------------------------- */

export const PACKAGE_TABS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "pkg:effects", label: "Effects" },
  { id: "pkg:anim_in", label: "Animations In" },
  { id: "pkg:anim_out", label: "Animations Out" },
  { id: "pkg:anim_combo", label: "Animations Combo" },
  { id: "pkg:transitions", label: "Transitions" },
  { id: "pkg:luts", label: "Color LUTs" },
];

/** True when a package belongs to the given package tab (other tabs pass). */
export function matchesPackageTab(pkg: FxPackage, tab: string): boolean {
  switch (tab) {
    case "pkg:effects":
      return pkg.kind === "effect" || pkg.kind === "filter";
    case "pkg:anim_in":
      return pkg.kind === "animation_in";
    case "pkg:anim_out":
      return pkg.kind === "animation_out";
    case "pkg:anim_combo":
      return pkg.kind === "animation_combo";
    case "pkg:transitions":
      return pkg.kind === "transition";
    case "pkg:luts":
      // color_correction is shown under Color LUTs AND under Effects.
      return pkg.category === "color_correction";
    default:
      return true;
  }
}

/** Number of catalogue effects in a package tab (for the sidebar counters). */
export function countPackagesForTab(tab: string): number {
  return ALL_PACKAGES.reduce((n, pkg) => n + (matchesPackageTab(pkg, tab) ? 1 : 0), 0);
}

/** True for animation package kinds (used by the Active Clip / drag flow). */
export function isAnimationKind(kind: PackageKind | undefined): boolean {
  return (
    kind === "animation_in" || kind === "animation_out" || kind === "animation_combo"
  );
}

/* ----------------------------- TOML subset parser -------------------------- */

export type TomlScalar = string | number | boolean;
export type TomlValue = TomlScalar | TomlValue[] | TomlTable;
export interface TomlTable {
  [key: string]: TomlValue;
}

function stripTomlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && quote === '"') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function unescapeDoubleQuoted(text: string): string {
  return text.replace(/\\([nt"\\])/g, (_m, c: string) => {
    switch (c) {
      case "n":
        return "\n";
      case "t":
        return "\t";
      case '"':
        return '"';
      default:
        return "\\";
    }
  });
}

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && quote === '"') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[") depth++;
    else if (ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function parseTomlValue(raw: string): TomlValue {
  const s = raw.trim();
  if (!s) return "";
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return unescapeDoubleQuoted(s.slice(1, -1));
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1);
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    return splitTopLevel(s.slice(1, -1)).map(parseTomlValue);
  }
  if (s === "true") return true;
  if (s === "false") return false;
  const n = Number(s);
  if (!Number.isNaN(n)) return n;
  return s;
}

function asTable(value: TomlValue | undefined): TomlTable | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as TomlTable)
    : null;
}

function ensureTable(root: TomlTable, path: string[]): TomlTable {
  let cur = root;
  for (const key of path) {
    if (!key) continue;
    const next = cur[key];
    if (Array.isArray(next)) {
      const last = next[next.length - 1];
      if (last && typeof last === "object" && !Array.isArray(last)) {
        cur = last as TomlTable;
      } else {
        const table: TomlTable = {};
        next.push(table);
        cur = table;
      }
    } else if (next && typeof next === "object") {
      cur = next as TomlTable;
    } else {
      const table: TomlTable = {};
      cur[key] = table;
      cur = table;
    }
  }
  return cur;
}

function pushArrayTable(root: TomlTable, path: string[]): TomlTable {
  if (path.length === 0) return root;
  const parent = ensureTable(root, path.slice(0, -1));
  const key = path[path.length - 1];
  const table: TomlTable = {};
  const existing = parent[key];
  if (Array.isArray(existing)) existing.push(table);
  else parent[key] = [table];
  return table;
}

/**
 * Tiny TOML subset parser: comments, [table], [[array-table]], dotted table
 * paths and scalar / inline-array values. Enough for Concat effect.toml files.
 */
export function parseTomlSubset(text: string): TomlTable {
  const root: TomlTable = {};
  let current = root;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    if (line.startsWith("[[") && line.endsWith("]]")) {
      current = pushArrayTable(
        root,
        line
          .slice(2, -2)
          .split(".")
          .map((p) => p.trim())
          .filter(Boolean)
      );
    } else if (line.startsWith("[") && line.endsWith("]")) {
      current = ensureTable(
        root,
        line
          .slice(1, -1)
          .split(".")
          .map((p) => p.trim())
          .filter(Boolean)
      );
    } else {
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim().replace(/^"|"$/g, "");
      current[key] = parseTomlValue(line.slice(eq + 1));
    }
  }
  return root;
}

/* ------------------------ Concat manifest -> FxPackage --------------------- */

function str(value: TomlValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function num(value: TomlValue | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function numArray(value: TomlValue | undefined): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.filter((v): v is number => typeof v === "number");
  return out.length ? out : undefined;
}

function strArray(value: TomlValue | undefined): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.filter((v): v is string => typeof v === "string");
  return out.length ? out : undefined;
}

function mapConcatKind(kind: string, id: string, name: string): PackageKind {
  // Exact token matching (no substring dispatch): manifest kind keywords are
  // matched as whole words so e.g. "retransitioned" never collides.
  const k = kind.toLowerCase().trim();
  if (/^(transitions?)$/.test(k)) return "transition";
  if (/^(filters?)$/.test(k)) return "filter";
  const hay = `${id} ${name}`.toLowerCase();
  if (/^(animations?)$/.test(k) || /(^|[^a-z])animation([^a-z]|$)/.test(hay)) {
    if (/(^|[^a-z])combo([^a-z]|$)/.test(hay)) return "animation_combo";
    if (/(^|_)out($|_)/.test(hay)) return "animation_out";
    return "animation_in";
  }
  return "effect";
}

function paramFromConcat(table: TomlTable, index: number): ParamDef {
  const key = str(table.key) ?? `param_${index}`;
  const min = num(table.min, 0);
  const maxRaw = num(table.max, min + 1);
  const max = maxRaw > min ? maxRaw : min + 1;
  const values = numArray(table.values);
  const labels = strArray(table.labels);
  const typeRaw = str(table.type);
  const def = num(table.default, min);
  return {
    key,
    label: str(table.label) ?? prettyParamLabel(key),
    unit: str(table.unit),
    min,
    max,
    step: num(table.step, values ? 1 : 0.01),
    default: Math.min(max, Math.max(min, def)),
    type: values ? "enum" : typeRaw ?? "float",
    values,
    labels,
  };
}

/**
 * Convert a Concat effect.toml-like record into an FxPackage.
 * Accepts raw TOML text or a pre-parsed JSON object (coordinator snapshot).
 * Returns null when the record has no `[effect] id`.
 */
export function normalizeConcatManifest(input: string | TomlTable): FxPackage | null {
  const doc: TomlTable = typeof input === "string" ? parseTomlSubset(input) : input;
  const effect = asTable(doc.effect);
  if (!effect) return null;
  const id = str(effect.id);
  if (!id) return null;

  const name = str(effect.name) ?? id;
  const category = str(effect.category) ?? "imported";
  const kind = mapConcatKind(str(effect.kind) ?? "effect", id, name);

  const paramsRaw = Array.isArray(doc.param) ? doc.param : [];
  const params = paramsRaw
    .map((p) => asTable(p))
    .filter((p): p is TomlTable => p !== null)
    .map((p, i) => paramFromConcat(p, i));

  const spec: string[] = [];
  const wgsl = asTable(doc.wgsl);
  if (wgsl) {
    const entry = str(wgsl.entry);
    if (entry) spec.push(`wgsl:${entry}`);
    const passes = Array.isArray(wgsl.pass) ? wgsl.pass : [];
    passes.forEach((pass) => {
      const p = asTable(pass);
      if (!p) return;
      const target = str(p.target);
      const shrink = p.shrink;
      if (target) spec.push(`pass:${target}`);
      if (typeof shrink === "number") spec.push(`shrink:${shrink}`);
    });
  }
  const transition = asTable(doc.transition);
  if (transition) {
    const entry = str(transition.entry);
    const fallback = str(transition.fallback);
    if (entry) spec.push(`transition:${entry}`);
    if (fallback) spec.push(`fallback:${fallback}`);
  }

  return {
    id,
    name,
    kind,
    category,
    params,
    description: str(effect.description),
    source: "concat",
    shaderOrFilterSpec: spec.length ? spec.join(" | ") : undefined,
  };
}

/**
 * Load coordinator-supplied Concat packages from
 * `src/catalog/concat-snapshot.json` (JSON array of manifest objects).
 * Uses Vite's glob so the file may be absent: returns [] gracefully.
 */
export function loadConcatPackages(): FxPackage[] {
  try {
    const modules = import.meta.glob("./concat-snapshot.json", {
      eager: true,
    }) as Record<string, unknown>;
    const out: FxPackage[] = [];
    for (const mod of Object.values(modules)) {
      const data =
        mod && typeof mod === "object" && "default" in (mod as Record<string, unknown>)
          ? (mod as { default: unknown }).default
          : mod;
      const records = Array.isArray(data) ? data : [data];
      for (const record of records) {
        if (record && typeof record === "object") {
          const pkg = normalizeConcatManifest(record as unknown as TomlTable);
          if (pkg) out.push(pkg);
        }
      }
    }
    return out;
  } catch {
    // Snapshot missing or malformed: the INSANE-FX catalogue still works.
    return [];
  }
}

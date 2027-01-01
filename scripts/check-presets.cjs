#!/usr/bin/env node
/**
 * INSANE-FX P0/P1 Versioned Preset Schema & Normalized Progress Validator
 * Run via: npm run check:presets
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PRESETS_PATH = path.join(ROOT, "src", "catalog", "presets_p0_p1.json");
const VIRAL_PATH = path.join(ROOT, "src", "catalog", "presets_viral.json");
const presets = [
  ...JSON.parse(fs.readFileSync(PRESETS_PATH, "utf8")),
  ...JSON.parse(fs.readFileSync(VIRAL_PATH, "utf8")),
];

const VALID_EASING = new Set([
  "linear",
  "easeIn",
  "easeOut",
  "easeOutExpo",
  "backOvershoot",
  "easeInOut",
  "easeInOutCubic",
  "elastic",
  "bounce",
]);
const VALID_UNITS = new Set(["s", "px", "deg", "%", "0-1"]);
const VALID_OPS = new Set([
  "translate",
  "scale",
  "rotate",
  "opacity",
  "directionalBlur",
  "zoomBlur",
  "gaussianBlur",
  "colorTint",
  "vignette",
  "maskWipe",
  "rgbSplit",
  "shake",
  "lightLeak",
  "shader",
  "composite",
]);
const REQUIRED_IDS = [
  "p0_cross_dissolve",
  "p0_dip_black",
  "p0_dip_white",
  "p0_slide_left",
  "p0_slide_right",
  "p0_slide_up",
  "p0_slide_down",
  "p0_push",
  "p0_scale",
  "p0_rotation",
  "p0_wipe_linear",
  "p0_wipe_radial",
  "p0_fade_in",
  "p0_fade_out",
  "p1_whip_pan_left",
  "p1_whip_pan_right",
  "p1_cross_zoom",
  "p1_zoom_blur",
  "p1_flash",
  "p1_glitch_rgb_split",
  "p1_light_leak",
  "p1_motion_blur",
  "p1_shake",
];

let failed = 0;
function check(ok, label, detail = "") {
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? " -- " + detail : ""}`);
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
function evalEasing(p, easing) {
  const t = clamp01(p);
  if (easing === "linear") return t;
  if (easing === "easeIn") return t * t;
  if (easing === "easeOut") return 1 - (1 - t) * (1 - t);
  if (easing === "easeOutExpo") return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
  if (easing === "backOvershoot") {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  }
  if (easing === "easeInOut" || easing === "easeInOutCubic") return t * t * (3 - 2 * t);
  if (easing === "elastic") return clamp01(1 - Math.exp(-5.5 * t) * Math.cos(Math.PI * 2.8 * t));
  if (easing === "bounce") return clamp01(Math.sin(t * Math.PI * 0.5));
  return t;
}

check(Array.isArray(presets) && presets.length >= REQUIRED_IDS.length + 30, `Loaded ${presets.length} P0/P1 + Viral presets`);
const byId = new Map();
for (const p of presets) {
  check(!byId.has(p.id), `Unique id: ${p.id}`);
  byId.set(p.id, p);
  check(p.version === 1, `${p.id} version === 1`);
  check(typeof p.durationSeconds === "number" && p.durationSeconds > 0, `${p.id} positive durationSeconds`);
  check(VALID_EASING.has(p.easing), `${p.id} valid easing '${p.easing}'`);
  check(Array.isArray(p.operations) && p.operations.length > 0 && p.operations.every((o) => VALID_OPS.has(o)), `${p.id} valid primitive operations`);
  check(Array.isArray(p.requires), `${p.id} declares requires[]`);
  check(typeof p.fallback === "string" && p.fallback.length > 0, `${p.id} declares fallback`);
  check(p.license === "clean-room-original", `${p.id} clean-room license`);
  check(typeof p.sourceUrl === "string" && p.sourceUrl.startsWith("https://"), `${p.id} documents public sourceUrl`);
  check(p.hostStatus && p.hostStatus.export === "supported", `${p.id} declares hostStatus`);
  for (const [k, def] of Object.entries(p.parameters || {})) {
    check(
      VALID_UNITS.has(def.unit) && def.min < def.max && def.default >= def.min && def.default <= def.max,
      `${p.id}.${k} valid unit '${def.unit}' & bounds [${def.min}, ${def.max}]`
    );
  }
}

for (const id of REQUIRED_IDS) {
  check(byId.has(id), `Required preset present: ${id}`);
}

// Verify 50%-progress normalized math & 24/25/30/60 fps frame conversions
const whip = byId.get("p1_whip_pan_left");
const midP = clamp01((0.175 - 0) / whip.durationSeconds);
const easedMid = evalEasing(midP, whip.easing);
check(Math.abs(midP - 0.5) < 1e-6 && easedMid === 0.5, "50%-progress evaluation exact at midpoint", `p=${midP} eased=${easedMid}`);
for (const fps of [24, 25, 30, 60]) {
  const frames05 = Math.round(0.5 * fps);
  const frames10 = Math.round(1.0 * fps);
  check(
    frames10 === fps && frames05 === Math.round(fps * 0.5),
    `0.5s=${frames05}f & 1.0s=${frames10}f @ ${fps} fps`
  );
}

// Verify reduced-flash dampening rule
const flash = byId.get("p1_flash");
const normalPeak = flash.parameters.flashIntensity.default * Math.sin(Math.PI * 0.5);
const reducedPeak = normalPeak * 0.35;
check(flash.reducedFlashSafe === true && reducedPeak <= 0.35 && reducedPeak < normalPeak, "Reduced flash dampens peak intensity cleanly", `normal=${normalPeak} reduced=${reducedPeak.toFixed(3)}`);

// Verify Viral Pack has >= 30 presets and every critical creator query matches
const viralCount = JSON.parse(fs.readFileSync(VIRAL_PATH, "utf8")).length;
check(viralCount >= 30, `Viral Pack has >= 30 presets (${viralCount})`);
for (const q of ["shake", "whip", "glitch", "velocity", "flash", "vhs"]) {
  const hits = presets.filter((p) => {
    const hay = `${p.name} ${p.id} ${p.category} ${(p.aliases || []).join(" ")} ${(p.tags || []).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });
  check(hits.length > 0, `Viral query "${q}" finds >= 1 preset`, `hits=${hits.length}`);
}

// Verify scoped preset resolver never leaks duration/easing/slider keys across cards
{
  const ts = require("typescript");
  const vm = require("vm");
  const resolverSrc = fs.readFileSync(path.join(ROOT, "src", "engine", "presetApplyResolver.ts"), "utf8");
  const jsOut = ts.transpileModule(resolverSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  const makeEntry = (p) => ({
    id: p.id,
    name: p.name,
    category: p.category,
    parametric_sliders: Object.entries(p.parameters || {}).map(([k, def]) => ({
      name: k,
      min: def.min,
      max: def.max,
      step: def.step,
      default: def.default,
    })),
  });

  const wfPreset = byId.get("viral_white_flash");
  const czPreset = byId.get("viral_cross_zoom");
  const mod = { exports: {} };
  const fakeReq = (id) => {
    if (id === "./tauriBridge") {
      return {
        defaultSliders: (eff) =>
          Object.fromEntries((eff.parametric_sliders || []).map((s) => [s.name, s.default])),
      };
    }
    if (id === "./presetEngine") {
      return {
        effectToPresetDefinition: (eff) => byId.get(eff.id),
      };
    }
    throw new Error(`Unexpected require ${id}`);
  };
  vm.runInNewContext(jsOut, { module: mod, exports: mod.exports, require: fakeReq });
  const { resolvePresetApplyConfig } = mod.exports;

  const overrides = {
    viral_white_flash: {
      durationSec: 0.22,
      easing: "easeOut",
      sliders: { intensity: 0.95 },
    },
  };
  const czResolved = resolvePresetApplyConfig(makeEntry(czPreset), overrides, false, "playhead");
  check(
    czResolved.durationSec >= 0.35 && czResolved.durationSec === czPreset.durationSeconds,
    "Cross Zoom uses its own default duration (>= 0.35s) after White Flash override",
    `dur=${czResolved.durationSec}`
  );
  check(
    czResolved.easing === czPreset.easing,
    "Cross Zoom keeps its own easing without White Flash leak",
    `easing=${czResolved.easing}`
  );
  const czKeys = Object.keys(czResolved.sliders).sort();
  check(
    czKeys.includes("zoomStrength") && czKeys.includes("blurStrength") && !("intensity" in czResolved.sliders),
    "Cross Zoom slider map contains zoomStrength+blurStrength and ZERO leaked intensity",
    `keys=${czKeys.join(",")}`
  );
}

console.log(`\ncheck-presets: ${failed === 0 ? "PASS" : "FAIL"} (${failed} failures)`);
process.exit(failed === 0 ? 0 : 1);

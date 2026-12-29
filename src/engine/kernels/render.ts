/**
 * GPU kernel runtime (Spec 010 Phase A).
 *
 * ONE shared PixiJS WebGLRenderer (320x180, preserveDrawingBuffer) renders
 * every catalogue effect. Dispatch is by the generated `GeneratedKernelSpec`
 * only - there is no substring matching and no hash bias anywhere below.
 *
 * Three engine families:
 *   pixi       18 pixi-filters instances, one per effect signature, driven by
 *              the effect's `look` vector and the primary control `t`
 *   glsl       14 custom GLSL family shaders (Film Grain, Halation, Halftone,
 *              Paper, Vignette, Duotone, grade, stylize, warp, key, mask,
 *              shadow, transform, procedural) selected by `uMode`
 *   transition 12 gl-transitions GLSL files compiled over one input texture
 *              (shimmed getFromColor / getToColor, clamped progress)
 *
 * `renderKernel()` synchronously renders one frame into the shared renderer
 * canvas and returns it; callers must copy it before the next call. It returns
 * null until the renderer is ready or when WebGL is unavailable - callers fall
 * back to the raw source instead of crashing.
 */
import "pixi.js/unsafe-eval";
import { Container, Filter, GlProgram, Sprite, Texture, Ticker, WebGLRenderer } from "pixi.js";
import {
  AdjustmentFilter,
  AdvancedBloomFilter,
  AsciiFilter,
  BulgePinchFilter,
  ColorMapFilter,
  CRTFilter,
  GlitchFilter,
  GlowFilter,
  GodrayFilter,
  HslAdjustmentFilter,
  KawaseBlurFilter,
  MotionBlurFilter,
  OldFilmFilter,
  PixelateFilter,
  RGBSplitFilter,
  ShockwaveFilter,
  TiltShiftFilter,
  ZoomBlurFilter,
} from "pixi-filters";
import fadeSrc from "gl-transitions/transitions/Fade.glsl?raw";
import crossWarpSrc from "gl-transitions/transitions/CrossWarp.glsl?raw";
import simpleFlipSrc from "gl-transitions/transitions/SimpleFlip.glsl?raw";
import leftRightSrc from "gl-transitions/transitions/LeftRight.glsl?raw";
import bowTieSrc from "gl-transitions/transitions/BowTieHorizontal.glsl?raw";
import noiseDissolveSrc from "gl-transitions/transitions/NoiseDissolve.glsl?raw";
import dreamySrc from "gl-transitions/transitions/Dreamy.glsl?raw";
import windowBlindsSrc from "gl-transitions/transitions/WindowBlinds.glsl?raw";
import flashFadeSrc from "gl-transitions/transitions/FlashFade.glsl?raw";
import horizontalOpenSrc from "gl-transitions/transitions/HorizontalOpen.glsl?raw";
import glitchDisplaceSrc from "gl-transitions/transitions/GlitchDisplace.glsl?raw";
import tangentMotionBlurSrc from "gl-transitions/transitions/TangentMotionBlur.glsl?raw";
import { familyFragment, FILTER_VERT } from "./shaders";
import { KERNEL_H, KERNEL_W, onSceneLoaded } from "./scenes";
import type { GeneratedKernelSpec } from "./registry.generated";
import { logEvent } from "../../services/consoleLog";

const W = KERNEL_W;
const H = KERNEL_H;

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyFilter = Filter & Record<string, any>;

/* ------------------------------ renderer state ----------------------------- */

interface KernelRendererState {
  renderer: WebGLRenderer;
  stage: Container;
  sprite: Sprite;
}

let state: KernelRendererState | null = null;
let initPromise: Promise<boolean> | null = null;
let initFailed = false;
let initError = "";
let activeFilter: AnyFilter | null = null;
let activeTexture: Texture | null = null;

const readyListeners = new Set<() => void>();

function notifyReady(): void {
  for (const cb of readyListeners) {
    try {
      cb();
    } catch {
      /* a listener must never break the renderer */
    }
  }
}

/** Subscribe to renderer-ready + scene-loaded events. Returns unsubscribe. */
export function onKernelReady(cb: () => void): () => void {
  readyListeners.add(cb);
  return () => {
    readyListeners.delete(cb);
  };
}

onSceneLoaded(notifyReady);

/** Lazily create the single shared WebGL renderer. Never rejects. */
export function ensureKernelRenderer(): Promise<boolean> {
  if (state) return Promise.resolve(true);
  if (initPromise) return initPromise;
  if (initFailed) return Promise.resolve(false);
  initPromise = (async (): Promise<boolean> => {
    try {
      if (typeof document === "undefined") throw new Error("no document");
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const renderer = new WebGLRenderer();
      await renderer.init({
        canvas,
        width: W,
        height: H,
        preference: "webgl",
        preserveDrawingBuffer: true,
        antialias: false,
        // Always initialize WebGL with an alpha channel so renderKernel can
        // switch dynamically between transparent, pure black, and opaque modes.
        backgroundAlpha: 0,
        backgroundColor: 0x000000,
        resolution: 1,
        autoDensity: false,
      } as any);
      const stage = new Container();
      const sprite = new Sprite(Texture.WHITE);
      sprite.width = W;
      sprite.height = H;
      stage.addChild(sprite);
      state = { renderer, stage, sprite };
      activeFilter = null;
      activeTexture = null;
      logEvent("info", "webgl", `WebGL kernel renderer initialized (${W}x${H})`);
      notifyReady();
      return true;
    } catch (err) {
      initFailed = true;
      initError = String(err && (err as Error).message ? (err as Error).message : err);
      logEvent("error", "webgl", `WebGL kernel renderer init failed: ${initError}`);
      return false;
    }
  })();
  return initPromise;
}

export function isKernelRendererReady(): boolean {
  return state !== null;
}

/**
 * Every frame in this app is drawn synchronously by renderKernel(); nothing
 * relies on Pixi's shared ticker. Pixi starts it automatically as soon as a
 * listener is attached (filters/textures attach one during the first render),
 * which leaves a 60 fps rAF loop spinning forever at rest. Stop it here and
 * disable auto-start so idle CPU stays at zero. Source updates are already
 * driven explicitly by textureFor(..., true).
 */
Ticker.shared.autoStart = false;
Ticker.shared.stop();

export function rendererInfo(): {
  ready: boolean;
  failed: boolean;
  error: string;
  width: number;
  height: number;
  filters: number;
  programs: number;
} {
  return {
    ready: state !== null,
    failed: initFailed,
    error: initError,
    width: W,
    height: H,
    filters: filterCache.size,
    programs: programCount,
  };
}

/* ------------------------------ texture cache ------------------------------ */

const textureByCanvas = new WeakMap<HTMLCanvasElement, Texture>();

function textureFor(canvas: HTMLCanvasElement, dynamic: boolean, nearest = false): Texture {
  let tex = textureByCanvas.get(canvas);
  if (!tex) {
    tex = Texture.from(canvas);
    textureByCanvas.set(canvas, tex);
  }
  if (tex.source) {
    const mode = nearest ? "nearest" : "linear";
    if (tex.source.magFilter !== mode) tex.source.magFilter = mode;
    if (tex.source.minFilter !== mode) tex.source.minFilter = mode;
    if (dynamic && typeof (tex.source as any).update === "function") {
      (tex.source as any).update();
    }
  }
  return tex;
}

/* --------------------------- custom filter factory ------------------------- */

let programCount = 0;

function makeUniformFilter(name: string, fragment: string, extra?: Record<string, any>): AnyFilter {
  const glProgram = GlProgram.from({ vertex: FILTER_VERT, fragment, name });
  programCount += 1;
  const extraUniforms: Record<string, any> = {};
  if (extra) {
    for (const key of Object.keys(extra)) {
      extraUniforms[key] = extra[key];
    }
  }
  const filter = new Filter({
    glProgram,
    resources: {
      kernelUniforms: {
        uT: { value: 0.5, type: "f32" },
        uU: { value: 0, type: "f32" },
        uMode: { value: 0, type: "f32" },
        uLook: { value: new Float32Array(4), type: "vec4<f32>" },
        uColA: { value: new Float32Array(3), type: "vec3<f32>" },
        uColB: { value: new Float32Array(3), type: "vec3<f32>" },
        uTexel: { value: new Float32Array([1 / W, 1 / H]), type: "vec2<f32>" },
        uTime: { value: 0, type: "f32" },
        uBgMode: { value: 2, type: "f32" },
        ...extraUniforms,
      },
    },
  }) as AnyFilter;
  return filter;
}

function hexOf(rgb: number[]): number {
  return ((rgb[0] & 255) << 16) | ((rgb[1] & 255) << 8) | (rgb[2] & 255);
}

function makeColorMapTexture(spec: GeneratedKernelSpec): Texture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 1;
  const x = c.getContext("2d");
  if (x) {
    const a = spec.rgbA;
    const b = spec.rgbB;
    const g = x.createLinearGradient(0, 0, 256, 0);
    g.addColorStop(0, `rgb(${Math.round(a[0] * 0.12)},${Math.round(a[1] * 0.12)},${Math.round(a[2] * 0.12)})`);
    g.addColorStop(0.32, `rgb(${a[0]},${a[1]},${a[2]})`);
    g.addColorStop(0.68, `rgb(${b[0]},${b[1]},${b[2]})`);
    g.addColorStop(1, `rgb(${Math.round(b[0] + (255 - b[0]) * 0.45)},${Math.round(b[1] + (255 - b[1]) * 0.45)},${Math.round(b[2] + (255 - b[2]) * 0.45)})`);
    x.fillStyle = g;
    x.fillRect(0, 0, 256, 1);
  }
  return Texture.from(c);
}

/* ------------------------------ filter cache ------------------------------- */

const filterCache = new Map<string, AnyFilter>();

function createPixiFilter(kernel: string, spec: GeneratedKernelSpec): AnyFilter {
  const l = spec.look;
  let f: AnyFilter;
  switch (kernel) {
    case "kawase_blur":
      f = new KawaseBlurFilter({ strength: 4, quality: 4 }) as AnyFilter;
      break;
    case "motion_blur":
      f = new MotionBlurFilter({ velocity: { x: 24, y: 0 }, kernelSize: 9, offset: 0 }) as AnyFilter;
      break;
    case "zoom_blur":
      f = new ZoomBlurFilter({ strength: 0.16, center: { x: 0.5, y: 0.5 }, innerRadius: 0, radius: -1, maxKernelSize: 30 }) as AnyFilter;
      break;
    case "advanced_bloom":
      f = new AdvancedBloomFilter({ threshold: 0.45, bloomScale: 0.9, brightness: 1, blur: 4, quality: 4 }) as AnyFilter;
      break;
    case "tilt_shift":
      f = new TiltShiftFilter({
        blur: 6,
        gradientBlur: 60,
        start: { x: 0, y: H / 2 },
        end: { x: W, y: H / 2 },
      }) as AnyFilter;
      break;
    case "rgb_split":
      f = new RGBSplitFilter({
        red: [6, 0],
        green: [0, 0],
        blue: [-6, 1],
      }) as AnyFilter;
      break;
    case "glow":
      f = new GlowFilter({
        distance: 12,
        outerStrength: 2,
        innerStrength: 0.4,
        color: hexOf(spec.rgbA),
        alpha: 0.85,
        quality: 0.3,
        knockout: false,
      }) as AnyFilter;
      break;
    case "godray":
      f = new GodrayFilter({
        angle: 25,
        parallel: false,
        center: { x: 0.7, y: 0.15 },
        gain: 0.6,
        lacunarity: 2.4,
        time: 0,
        alpha: 0.6,
      }) as AnyFilter;
      break;
    case "adjustment":
      f = new AdjustmentFilter({ gamma: 1, contrast: 1, saturation: 1.2, brightness: 1, red: 1, green: 1, blue: 1, alpha: 1 }) as AnyFilter;
      break;
    case "hsl_adjustment":
      f = new HslAdjustmentFilter({ hue: 20 + l[0] * 140, saturation: 0.2, lightness: 0.04, colorize: false, alpha: 1 }) as AnyFilter;
      break;
    case "color_map": {
      const mapTexture = makeColorMapTexture(spec);
      f = new ColorMapFilter({ colorMap: mapTexture, mix: 0.75, nearest: false }) as AnyFilter;
      break;
    }
    case "shockwave":
      f = new ShockwaveFilter({ center: { x: 0.5, y: 0.5 }, speed: 220, amplitude: 16, wavelength: 100, brightness: 1.05, radius: -1, time: 0 }) as AnyFilter;
      break;
    case "bulge_pinch":
      f = new BulgePinchFilter({ center: { x: 0.5, y: 0.5 }, radius: 160, strength: 0.6 }) as AnyFilter;
      break;
    case "glitch":
      f = new GlitchFilter({
        slices: 8,
        offset: 60,
        direction: 20,
        fillMode: 0,
        average: false,
        seed: 0,
        red: { x: 3, y: 0 },
        green: { x: 0, y: 0 },
        blue: { x: -3, y: 0 },
        minSize: 6,
        sampleSize: 256,
      }) as AnyFilter;
      break;
    case "crt":
      f = new CRTFilter({ curvature: 2.2, lineWidth: 1.4, lineContrast: 0.25, verticalLine: false, time: 0, noise: 0.2, noiseSize: 1.2, seed: 0, vignetting: 0.3, vignettingAlpha: 0.8, vignettingBlur: 0.3 }) as AnyFilter;
      break;
    case "pixelate":
      f = new PixelateFilter(8) as AnyFilter;
      break;
    case "ascii":
      f = new AsciiFilter({ size: 7, color: hexOf(spec.rgbA), replaceColor: true }) as AnyFilter;
      break;
    case "old_film":
      f = new OldFilmFilter({ sepia: 0.45, noise: 0.3, noiseSize: 1.2, scratch: 0.5, scratchDensity: 0.25, scratchWidth: 1.2, vignetting: 0.4, vignettingAlpha: 0.8, vignettingBlur: 0.35, seed: 0 }) as AnyFilter;
      break;
    case "kawase_blur_unused":
    default:
      throw new Error("unbound pixi kernel: " + kernel);
  }
  return f;
}

function createFilter(spec: GeneratedKernelSpec): AnyFilter {
  const key = spec.signature;
  const hit = filterCache.get(key);
  if (hit) return hit;
  let f: AnyFilter;
  if (spec.engine === "pixi") {
    f = createPixiFilter(spec.kernel, spec);
  } else if (spec.engine === "glsl") {
    const fragment = familyFragment(spec.kernel);
    if (!fragment) throw new Error("missing GLSL family: " + spec.kernel);
    f = makeUniformFilter("fx-glsl-" + spec.kernel, fragment);
  } else {
    f = makeTransitionFilter(spec.kernel.replace(/^tr:/, ""));
  }
  filterCache.set(key, f);
  return f;
}

/* ------------------------------ gl-transitions ----------------------------- */

const TRANSITION_SOURCES: Record<string, string> = {
  Fade: fadeSrc,
  CrossWarp: crossWarpSrc,
  SimpleFlip: simpleFlipSrc,
  LeftRight: leftRightSrc,
  BowTieHorizontal: bowTieSrc,
  NoiseDissolve: noiseDissolveSrc,
  Dreamy: dreamySrc,
  WindowBlinds: windowBlindsSrc,
  FlashFade: flashFadeSrc,
  HorizontalOpen: horizontalOpenSrc,
  GlitchDisplace: glitchDisplaceSrc,
  TangentMotionBlur: tangentMotionBlurSrc,
};

function cleanTransitionSource(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    // FlashFade declares `uniform vec3 color`; bind it to the effect palette.
    .replace(/uniform\s+vec3\s+color\s*;/g, "vec3 color = uColA * 0.55 + uColB * 0.55;")
    // Any other leftover uniform declaration would be unbound: neutralise it.
    .replace(/^\s*uniform\s+[^;]+;/gm, "")
    // Pixi's WebGL1 compat prefix does `#define in varying`, which breaks the
    // `in vec2 x` parameter qualifiers some gl-transitions use. They are
    // redundant in GLSL anyway, so strip them.
    .replace(/\bin\s+(?=(?:vec[234]|float|int|mat[234]|bool|sampler\w*)\b)/g, "");
}

function transitionFragment(name: string): string {
  const raw = TRANSITION_SOURCES[name];
  if (!raw) throw new Error("unknown gl-transition: " + name);
  const body = cleanTransitionSource(raw);
  return `in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform float uT;
uniform float uU;
uniform float uMode;
uniform vec4 uLook;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec2 uTexel;
uniform float uTime;
uniform float uBgMode;
uniform float uProgressOverride;
float progress;
float ratio;
#define getFromColor(c) texture(uTexture, clamp((c), 0.001, 0.999))
vec4 getToColor(vec2 c){
  vec4 t = texture(uTexture, clamp(vec2(1.0 - c.x, c.y) * 0.86 + 0.07, 0.001, 0.999));
  return t * 0.70 + vec4(uColB * 0.34 * t.a, 0.0);
}
${body}
void main(){
  ratio = ${(W / H).toFixed(5)};
  float prog = uProgressOverride >= 0.0 ? uProgressOverride : clamp(0.02 + 0.96 * uT, 0.02, 0.98);
  prog = clamp(prog, 0.02, 0.98);
  progress = abs(prog - 0.5) < 0.004 ? prog + 0.0051 : prog;
  vec4 c = transition(vTextureCoord);
  if (uBgMode < 0.5) {
    float outA = clamp(c.a, 0.0, 1.0);
    vec3 straight = outA > 0.001 ? clamp(c.rgb / outA, 0.0, 1.0) : vec3(0.0);
    finalColor = vec4(straight * outA, outA);
  } else if (uBgMode < 1.5) {
    float outA = clamp(c.a, 0.0, 1.0);
    vec3 straight = outA > 0.001 ? clamp(c.rgb / outA, 0.0, 1.0) : vec3(0.0);
    finalColor = vec4(straight * outA, 1.0);
  } else {
    finalColor = vec4(clamp(c.rgb, 0.0, 1.0), 1.0);
  }
}`;
}

function makeTransitionFilter(name: string): AnyFilter {
  return makeUniformFilter("fx-tr-" + name, transitionFragment(name), {
    uProgressOverride: { value: -1, type: "f32" },
  });
}

/* ------------------------------ pixi parameter bind ------------------------ */

function bindPixi(f: AnyFilter, spec: GeneratedKernelSpec, t: number, ph: number, time: number): void {
  const L = spec.look;
  const tau = Math.PI * 2;
  switch (spec.kernel) {
    case "kawase_blur":
      f.strength = 0.6 + t * (8 + L[0] * 8) + Math.sin(ph * tau) * 0.5;
      f.quality = 4;
      break;
    case "motion_blur": {
      const ang = L[0] * tau + ph * 0.9;
      const mag = 6 + t * (34 + L[1] * 22);
      f.velocity = { x: Math.cos(ang) * mag, y: Math.sin(ang) * mag };
      f.kernelSize = 5 + Math.round(t * 12 + L[2] * 4);
      f.offset = 0;
      break;
    }
    case "zoom_blur":
      f.strength = 0.035 + t * (0.2 + L[0] * 0.12);
      f.center = { x: 0.5 + 0.1 * Math.cos(ph * tau + L[1] * 5), y: 0.48 + 0.09 * Math.sin(ph * tau) };
      f.innerRadius = 0;
      f.radius = -1;
      break;
    case "advanced_bloom":
      f.threshold = 0.28 + L[0] * 0.24;
      f.bloomScale = 0.3 + t * (1.05 + L[1] * 0.5);
      f.brightness = 0.95 + t * 0.25;
      f.blur = 2 + t * (6 + L[2] * 3);
      f.quality = 4;
      break;
    case "tilt_shift": {
      const lineY = H * 0.5 + Math.sin(ph * tau + L[0] * 4) * 22;
      f.blur = 3 + L[1] * 4 + t * 9;
      f.gradientBlur = 34 + L[0] * 44;
      f.start = { x: 0, y: lineY };
      f.end = { x: W, y: lineY };
      f.updateDelta?.();
      break;
    }
    case "rgb_split": {
      const off = 2 + t * (14 + L[0] * 8);
      const ang = L[1] * tau + Math.sin(ph * tau) * 0.4;
      f.red = { x: Math.cos(ang) * off, y: Math.sin(ang) * off };
      f.green = { x: Math.sin(ph * tau + L[2] * 6) * 2, y: 0 };
      f.blue = { x: -Math.cos(ang) * off, y: -Math.sin(ang) * off };
      break;
    }
    case "glow":
      f.distance = 4 + t * (10 + L[0] * 9);
      f.outerStrength = 0.4 + t * (3.2 + L[1] * 1.2);
      f.innerStrength = 0.15 + t * 1.3;
      f.color = hexOf(spec.rgbA);
      f.alpha = 0.4 + t * 0.6;
      f.quality = 0.3;
      f.knockout = false;
      break;
    case "godray":
      f.angle = 10 + L[0] * 50 + Math.sin(ph * tau) * 14;
      f.parallel = false;
      f.center = { x: 0.74 + 0.08 * Math.cos(ph * tau), y: 0.12 + 0.08 * Math.sin(ph * tau) };
      f.gain = 0.15 + t * (0.75 + L[1] * 0.4);
      f.lacunarity = 2.2 + L[2];
      f.alpha = 0.25 + t * 0.55;
      f.time = time * (4 + L[3] * 6) + ph * 8;
      break;
    case "adjustment":
      f.gamma = 0.7 + L[0] * 0.9;
      f.contrast = 0.75 + t * (0.9 + L[1] * 0.4);
      f.saturation = 0.3 + t * (1.7 + L[2] * 0.5);
      f.brightness = 0.82 + t * (0.45 + L[0] * 0.2);
      f.red = 0.86 + L[1] * 0.3 + (t - 0.5) * 0.12;
      f.green = 0.88 + L[2] * 0.22;
      f.blue = 0.9 + L[3] * 0.2 - (t - 0.5) * 0.1;
      f.alpha = 1;
      break;
    case "hsl_adjustment":
      f.hue = (L[0] * 180 + (t - 0.5) * 200 + ph * 30) % 360;
      f.saturation = (0.25 + L[1] * 0.4) + t * 0.75;
      f.lightness = (t - 0.5) * (0.45 + L[2] * 0.2);
      f.colorize = false;
      f.alpha = 1;
      break;
    case "color_map":
      f.mix = 0.25 + t * 0.75;
      break;
    case "shockwave":
      f.center = { x: 0.5 + 0.14 * Math.cos(ph * tau + L[0] * 5), y: 0.5 + 0.1 * Math.sin(ph * tau) };
      f.speed = 150 + L[0] * 260;
      f.amplitude = 4 + t * (26 + L[1] * 10);
      f.wavelength = 50 + L[2] * 70;
      f.brightness = 1 + t * 0.35;
      f.radius = -1;
      f.time = ph * (1.6 + L[3] * 1.4);
      break;
    case "bulge_pinch": {
      const pinch = L[2] > 0.5;
      f.center = { x: 0.5 + 0.12 * Math.cos(ph * tau + L[0] * 4), y: 0.47 + 0.08 * Math.sin(ph * tau) };
      f.radius = 110 + L[1] * 130;
      f.strength = (0.25 + t * 1.15) * (pinch ? -1 : 1);
      break;
    }
    case "glitch": {
      const seed = Math.floor(ph * 40);
      f.slices = 4 + Math.round(L[0] * 10);
      f.offset = 20 + t * (80 + L[1] * 40);
      f.direction = (L[2] * 360) % 360;
      f.fillMode = 0;
      f.average = L[3] > 0.7;
      f.minSize = 6;
      f.sampleSize = 256;
      f.red = { x: 2 + t * (8 + L[0] * 4), y: 0 };
      f.green = { x: 0, y: t * 2 };
      f.blue = { x: -(2 + t * (8 + L[0] * 4)), y: 0 };
      if (f.seed !== seed) {
        f.seed = seed;
        f.refresh();
      }
      break;
    }
    case "crt":
      f.curvature = 0.8 + L[0] * 2.4 + t * 1.2;
      f.lineWidth = 1 + L[1] * 1.5;
      f.lineContrast = 0.12 + t * 0.35;
      f.verticalLine = L[2] > 0.55;
      f.noise = 0.08 + t * (0.45 + L[3] * 0.15);
      f.noiseSize = 1 + L[0];
      f.seed = Math.floor(ph * 24);
      f.time = time + ph * 4;
      f.vignetting = 0.2 + t * 0.45;
      f.vignettingAlpha = 0.7 + L[1] * 0.3;
      f.vignettingBlur = 0.25 + L[2] * 0.3;
      break;
    case "pixelate": {
      const size = 2 + t * (10 + L[0] * 12);
      f.size = { x: size * (1 + L[1] * 0.6), y: size };
      break;
    }
    case "ascii":
      f.size = 4 + t * (8 + L[0] * 8);
      f.color = hexOf(spec.rgbA);
      f.replaceColor = L[1] > 0.35;
      break;
    case "old_film": {
      const seed = Math.floor(ph * 20);
      f.sepia = 0.15 + t * (0.55 + L[0] * 0.2);
      f.noise = 0.08 + t * (0.5 + L[1] * 0.2);
      f.noiseSize = 1 + L[0];
      f.scratch = 0.15 + t * 0.75;
      f.scratchDensity = 0.08 + L[2] * 0.3;
      f.scratchWidth = 1 + L[3];
      f.vignetting = 0.15 + t * 0.5;
      f.vignettingAlpha = 0.6 + L[1] * 0.4;
      f.vignettingBlur = 0.2 + L[2] * 0.4;
      if (f.seed !== seed) f.seed = seed;
      break;
    }
    default:
      break;
  }
  void spec;
}

/* --------------------------------- public ---------------------------------- */

export type KernelBackgroundMode = "transparent" | "black" | "opaque";

export interface KernelRenderOptions {
  /** Primary control normalised to [0,1] (slider value or hover sweep). */
  t: number;
  /** Loopable time phase [0,1) for temporal kernels. */
  phase?: number;
  /** Seconds; defaults to phase * 8. */
  time?: number;
  /** Transitions only: explicit progress (hero frame). */
  progress?: number;
  /** Source canvas is mutated between calls, re-upload it. */
  dynamicSource?: boolean;
  /** Background mode: "transparent" (alpha=0), "black" (#000000), or "opaque" (0x0e1014). */
  backgroundMode?: KernelBackgroundMode;
  /** Use nearest-neighbor texture sampling (e.g., 3D HALD LUT baking). */
  nearest?: boolean;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
}

/**
 * Un-premultiply RGBA bytes in-place so WebGL readPixels produces exact
 * straight RGBA with zero black fringe.
 */
export function unpremultiplyRgba(data: Uint8ClampedArray | Uint8Array): void {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0) {
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
    } else if (a < 255) {
      data[i] = Math.min(255, Math.round((data[i] * 255) / a));
      data[i + 1] = Math.min(255, Math.round((data[i + 1] * 255) / a));
      data[i + 2] = Math.min(255, Math.round((data[i + 2] * 255) / a));
    }
  }
}

/**
 * Render one frame of a kernel into the SHARED renderer canvas. Returns null
 * when the renderer is not ready (caller should fall back to the raw source).
 */
export function renderKernel(
  spec: GeneratedKernelSpec,
  source: HTMLCanvasElement,
  opts: KernelRenderOptions
): HTMLCanvasElement | null {
  if (!state) {
    void ensureKernelRenderer();
    return null;
  }
  let filter: AnyFilter;
  try {
    filter = createFilter(spec);
  } catch (err) {
    logEvent("error", "webgl", `Shader/filter compile failed for ${spec.id} (${spec.kernel}): ${String(err)}`);
    return null;
  }
  const t = clamp01(opts.t);
  const phase = (((opts.phase ?? 0) % 1) + 1) % 1;
  const time = opts.time ?? phase * 8;
  const bgMode: KernelBackgroundMode = opts.backgroundMode ?? "opaque";
  const bgCode = bgMode === "transparent" ? 0 : bgMode === "black" ? 1 : 2;
  const s = state;
  const tex = textureFor(source, !!opts.dynamicSource, !!opts.nearest);

  try {
    if (bgMode === "transparent") {
      s.renderer.background.color = 0x000000;
      s.renderer.background.alpha = 0;
    } else if (bgMode === "black") {
      s.renderer.background.color = 0x000000;
      s.renderer.background.alpha = 1;
    } else {
      s.renderer.background.color = 0x0e1014;
      s.renderer.background.alpha = 1;
    }

    if (activeFilter !== filter) {
      s.sprite.filters = [filter];
      activeFilter = filter;
    }
    if (activeTexture !== tex) {
      s.sprite.texture = tex;
      activeTexture = tex;
    }
    s.sprite.width = W;
    s.sprite.height = H;

    if (spec.engine === "pixi") {
      bindPixi(filter, spec, t, phase, time);
    } else {
      const uni = filter.resources.kernelUniforms.uniforms;
      uni.uT = t;
      uni.uU = phase;
      uni.uMode = spec.mode;
      const look = uni.uLook as Float32Array;
      for (let i = 0; i < 4; i++) look[i] = spec.look[i] ?? 0.5;
      const a = uni.uColA as Float32Array;
      const b = uni.uColB as Float32Array;
      for (let i = 0; i < 3; i++) {
        a[i] = spec.rgbA[i] / 255;
        b[i] = spec.rgbB[i] / 255;
      }
      (uni.uTexel as Float32Array)[0] = 1 / W;
      (uni.uTexel as Float32Array)[1] = 1 / H;
      uni.uTime = time;
      uni.uBgMode = bgCode;
      if (spec.engine === "transition") {
        uni.uProgressOverride = opts.progress === undefined ? -1 : clamp01(opts.progress);
      }
    }

    s.renderer.render(s.stage);
    return s.renderer.canvas as HTMLCanvasElement;
  } catch (err) {
    logEvent("error", "webgl", `renderKernel failed for ${spec.id}: ${String(err)}`);
    return null;
  }
}

/**
 * Render one kernel frame and read back straight (un-premultiplied) top-down
 * RGBA pixels directly from WebGL (or 2D fallback) with zero black-fringe halo.
 */
export function readKernelStraightRgba(
  spec: GeneratedKernelSpec,
  source: HTMLCanvasElement,
  opts: KernelRenderOptions
): Uint8ClampedArray | null {
  const canvas = renderKernel(spec, source, opts);
  if (!canvas || !state) return null;
  const gl = ((state.renderer as any).gl ??
    canvas.getContext("webgl2") ??
    canvas.getContext("webgl")) as WebGLRenderingContext | null;
  if (gl && typeof gl.readPixels === "function") {
    const raw = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    const topDown = new Uint8ClampedArray(W * H * 4);
    const rowBytes = W * 4;
    for (let y = 0; y < H; y++) {
      const srcOff = (H - 1 - y) * rowBytes;
      topDown.set(raw.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
    }
    unpremultiplyRgba(topDown);
    return topDown;
  }
  const tmp = document.createElement("canvas");
  tmp.width = W;
  tmp.height = H;
  const ctx = tmp.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(canvas, 0, 0, W, H);
  return ctx.getImageData(0, 0, W, H).data;
}

/**
 * Render a raw source canvas through the shared PixiJS WebGLRenderer with no
 * filter applied (identity pass) and read back straight RGBA pixels.
 */
export function readIdentityWebGLRgba(
  source: HTMLCanvasElement,
  nearest = true
): Uint8ClampedArray | null {
  if (!state) return null;
  const s = state;
  const tex = textureFor(source, true, nearest);
  try {
    s.renderer.background.color = 0x000000;
    s.renderer.background.alpha = 1;
    if (activeFilter !== null) {
      s.sprite.filters = [];
      activeFilter = null;
    }
    if (activeTexture !== tex) {
      s.sprite.texture = tex;
      activeTexture = tex;
    }
    s.sprite.width = W;
    s.sprite.height = H;
    s.renderer.render(s.stage);
    const canvas = s.renderer.canvas as HTMLCanvasElement;
    const gl = ((s.renderer as any).gl ??
      canvas.getContext("webgl2") ??
      canvas.getContext("webgl")) as WebGLRenderingContext | null;
    if (gl && typeof gl.readPixels === "function") {
      const raw = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      const topDown = new Uint8ClampedArray(W * H * 4);
      const rowBytes = W * 4;
      for (let y = 0; y < H; y++) {
        const srcOff = (H - 1 - y) * rowBytes;
        topDown.set(raw.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
      }
      unpremultiplyRgba(topDown);
      return topDown;
    }
    return null;
  } catch {
    return null;
  }
}

/** Copy the kernel output into a caller-owned 2D canvas (w x h). */
export function drawKernelInto(
  spec: GeneratedKernelSpec,
  source: HTMLCanvasElement,
  target: CanvasRenderingContext2D,
  w: number,
  h: number,
  opts: KernelRenderOptions
): boolean {
  const out = renderKernel(spec, source, opts);
  if (!out) return false;
  target.drawImage(out, 0, 0, w, h);
  return true;
}

/* ------------------------- hover animation helper -------------------------- */

export interface HoverAnim {
  /** Primary control sweep: 0.05 -> 0.98 -> 0.05 over 2.2 s. */
  t: number;
  /** Loopable phase [0,1) over 1.6 s. */
  phase: number;
  /** Elapsed seconds. */
  time: number;
}

export function hoverAnimation(elapsedMs: number): HoverAnim {
  const sweep = ((elapsedMs % 2200) + 2200) % 2200 / 2200;
  const t = 0.05 + 0.93 * (0.5 - 0.5 * Math.cos(sweep * Math.PI * 2));
  const phase = (((elapsedMs % 1600) + 1600) % 1600) / 1600;
  return { t, phase, time: elapsedMs / 1000 };
}

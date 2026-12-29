#!/usr/bin/env node
/**
 * INSANE-FX Spec 011 Verification Suite (NLE Compositor, Straight Alpha, HALD LUT & Editor Matrix)
 * Runs against the compiled release binary over WebView2 CDP + ffprobe/ffmpeg.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn, spawnSync, execFileSync } = require("child_process");
const { chromium } = require("playwright-core");

const ROOT = path.resolve(__dirname, "..");
const EXE = process.env.GATE_EXE || path.join(ROOT, "src-tauri", "target", "release", "insane-fx.exe");
const CDP_PORT = Number(process.env.GATE_CDP || 9229);
const USER_DATA = path.join(os.tmpdir(), "insane-fx-nle-matrix-webview2");
const FFMPEG = process.env.FFMPEG || "ffmpeg";
const FFPROBE = process.env.FFPROBE || "ffprobe";

const results = [];
function check(ok, label, detail = "") {
  results.push({ ok: !!ok, label, detail: String(detail) });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  -- " + detail : ""}`);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function cmd(program, args, opts = {}) {
  return spawnSync(program, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
}
function ffprobe(file) {
  const r = cmd(FFPROBE, ["-v", "error", "-select_streams", "v:0", "-show_streams", "-of", "json", file]);
  try { return JSON.parse(r.stdout).streams[0] || null; } catch { return null; }
}
function rawFrame(file, frameIndex, w, h, extraInputArgs = []) {
  const vf = `select=eq(n\\,${frameIndex})`;
  const r = cmd(
    FFMPEG,
    ["-v", "error", ...extraInputArgs, "-i", file, "-vf", vf, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
    { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }
  );
  const buf = r.stdout && Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout || "");
  return buf.length >= w * h * 4 ? buf : null;
}

async function waitCdp() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      if (r.ok) return await r.json();
    } catch { /* retry */ }
    await sleep(250);
  }
  return null;
}

async function main() {
  console.log("=== INSANE-FX Spec 011 NLE Matrix & Straight-Alpha Verification ===");
  const stat = fs.existsSync(EXE) ? fs.statSync(EXE) : null;
  check(!!stat, "compiled release .exe exists", EXE);
  if (!stat) return finish();
  check(stat.size <= 10 * 1024 * 1024, "stripped release .exe compact size", `${(stat.size / 1048576).toFixed(2)} MB`);

  const env = {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT} --remote-allow-origins=*`,
    WEBVIEW2_USER_DATA_FOLDER: USER_DATA,
  };
  const child = spawn(EXE, [], { env, stdio: "ignore", windowsHide: true });
  let browser = null;

  try {
    const version = await waitCdp();
    check(!!version, "WebView2 CDP endpoint ready", version ? version.Browser : "missing");
    if (!version) return finish();

    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
    const context = browser.contexts()[0] || (await browser.newContext());
    const page = context.pages().find((p) => !p.url().startsWith("devtools")) || (await context.newPage());

    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

    await page.waitForSelector('[data-panel="rail"]', { timeout: 60000 });
    await page.waitForSelector('[data-testid="preview-canvas"]', { timeout: 60000 });
    await sleep(1000);

    /* ---------- 1. Preview Toggle & NLE Mode Selector ---------- */
    console.log("\n[1] Live Preview Toggle & Target NLE Selector");
    for (const mode of ["Universal", "FilmForth", "Kdenlive", "Premiere", "CapCut", "FilmCraft"]) {
      await page.click(`[data-nle-mode="${mode}"]`);
      const active = await page.evaluate(() => window.__fxPhaseB.getNleMode());
      check(active === mode, `NLE selector switches to ${mode}`, active);
    }
    for (const pm of ["checkerboard", "black", "split", "reference"]) {
      await page.click(`[data-testid="preview-mode-${pm}"]`);
      await sleep(80);
      const got = await page.evaluate(() => ({
        mode: window.__fxPhaseB.getPreviewMode(),
        attr: document.querySelector('[data-testid="preview-canvas"]')?.getAttribute("data-preview-bg"),
      }));
      check(got.mode === pm && got.attr === pm, `Preview background toggle -> ${pm}`, JSON.stringify(got));
    }

    /* ---------- 2. HALD 33^3 .cube LUT Baking ---------- */
    console.log("\n[2] HALD 33x33x33 WebGL LUT Baking (Identity + Color Shader)");
    const haldRes = await page.evaluate(async () => {
      const idCheck = await window.__fxPhaseB.verifyIdentityHaldWebGL();
      const expected = [];
      for (let b = 0; b < 33; b++) {
        const bb = Math.round((b * 255) / 32);
        for (let g = 0; g < 33; g++) {
          const gb = Math.round((g * 255) / 32);
          for (let r = 0; r < 33; r++) {
            const rb = Math.round((r * 255) / 32);
            expected.push([rb / 255, gb / 255, bb / 255]);
          }
        }
      }

      // Color shader bake: color_rgb_curves (GLSL grade_glsl#0)
      const baked = await window.__fxPhaseB.bakeHaldLut("color_rgb_curves", { rgb_curve: 0.7 }, 0.7);
      let outOfBounds = 0;
      let diffCount = 0;
      if (baked) {
        for (let i = 0; i < baked.triplets.length; i++) {
          const [r, g, b] = baked.triplets[i];
          if (r < 0 || r > 1 || g < 0 || g > 1 || b < 0 || b > 1) outOfBounds++;
          if (
            Math.abs(r - expected[i][0]) > 0.01 ||
            Math.abs(g - expected[i][1]) > 0.01 ||
            Math.abs(b - expected[i][2]) > 0.01
          ) {
            diffCount++;
          }
        }
      }
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      const cubePath = baked && invoke
        ? await invoke("export_baked_lut", {
            effectId: "color_rgb_curves",
            blendMode: "normal",
            fps: 30,
            triplets: baked.triplets,
          })
        : null;
      return {
        maxIdErr: idCheck ? idCheck.maxErr : 999,
        idCount: idCheck ? idCheck.count : 0,
        count: baked?.triplets.length ?? 0,
        outOfBounds,
        diffCount,
        cubePath,
      };
    });
    check(haldRes.idCount === 35937 && haldRes.maxIdErr < 1e-3, "HALD WebGL identity roundtrip |out - in| < 1e-3", `count=${haldRes.idCount} maxErr=${haldRes.maxIdErr}`);
    check(haldRes.count === 35937 && haldRes.outOfBounds === 0, "HALD color_rgb_curves has 35,937 valid [0,1] rows", `count=${haldRes.count} oob=${haldRes.outOfBounds}`);
    check(haldRes.diffCount > 10000, "HALD color shader transforms RGB lattice", `changed=${haldRes.diffCount}/35937`);
    check(!!haldRes.cubePath && fs.existsSync(haldRes.cubePath), "Baked .cube LUT written via export_baked_lut", haldRes.cubePath || "missing");
    if (haldRes.cubePath && fs.existsSync(haldRes.cubePath)) {
      const cubeTxt = fs.readFileSync(haldRes.cubePath, "utf8");
      const rows = cubeTxt.trim().split(/\r?\n/).slice(4);
      check(
        cubeTxt.includes("LUT_3D_SIZE 33") && rows.length === 35937 && path.basename(haldRes.cubePath) === "color_rgb_curves_30fps_LUT.cube",
        "Baked .cube filename & 35,937 rows valid",
        `${path.basename(haldRes.cubePath)} rows=${rows.length}`
      );
    }

    /* ---------- 3. Straight-Alpha + Zero Black-Fringe Audit (Glow + gl-transition) ---------- */
    console.log("\n[3] 3 Representative Effects: Alpha Distribution, Zero Black Fringe & Container Metadata");
    const makeDoc = (effectId, name, paramKey) => ({
      version: 1,
      fps: 30,
      durationFrames: 30,
      selectedLayerId: "l1",
      layers: [{
        id: "l1",
        kind: "text",
        name: "GlowTitle",
        text: "INSANE FX",
        transform: { anchor: { x: 0, y: 0 }, scale: 1, rotation: 0, position: { x: 0, y: 0 }, opacity: 1 },
        effects: [{
          id: "fx1",
          effectId,
          name,
          enabled: true,
          params: {
            [paramKey]: {
              value: 0.75, min: 0, max: 1, step: 0.01, label: paramKey,
              keyframes: [
                { id: "k0", frame: 0, value: 0.35, interp: "linear" },
                { id: "k1", frame: 29, value: 0.9, interp: "linear" },
              ],
            },
          },
        }],
      }],
    });

    // Effect 2: Alpha/Glow overlay (glow_halo - GLSL halation#1)
    await page.evaluate((d) => window.__fxPhaseB.setDocument(d), makeDoc("glow_halo", "Halo", "radius"));
    await sleep(250);
    const haloStats = await page.evaluate(() => window.__fxPhaseB.renderAlphaStats(10, "transparent"));
    check(
      haloStats && haloStats.cornerAlpha === 0 && haloStats.nonZeroAlpha > 500 && haloStats.translucent > 100 && haloStats.brightTranslucent > 20,
      "glow_halo transparent straight-alpha has outer halo & zero black fringe",
      JSON.stringify(haloStats)
    );

    // Check WebGL readPixels + unpremultiplyRgba on glow_halo directly
    const webglHaloCheck = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 320; c.height = 180;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(110, 60, 100, 60);
      const rgba = window.__fxPhaseB.readKernelStraightRgba("glow_halo", c, 0.8, "transparent");
      if (!rgba) return null;
      let haloBright = 0, haloTotal = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const a = rgba[i + 3];
        if (a > 10 && a < 220) {
          haloTotal++;
          if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) >= 160) haloBright++;
        }
      }
      return { cornerA: rgba[3], haloTotal, haloBright };
    });
    check(
      webglHaloCheck && webglHaloCheck.cornerA === 0 && webglHaloCheck.haloTotal > 50 && webglHaloCheck.haloBright > 20,
      "WebGL readPixels + unpremultiplyRgba preserves bright translucent glow without black halo",
      JSON.stringify(webglHaloCheck)
    );

    const haloWebm = await page.evaluate(() => window.__fxPhaseB.exportComposition("webm", "nle-halo-webm"));
    const haloMov = await page.evaluate(() => window.__fxPhaseB.exportComposition("mov", "nle-halo-mov"));
    const wp = ffprobe(haloWebm);
    const mp = ffprobe(haloMov);
    const wpAlphaTag = wp?.tags?.alpha_mode ?? wp?.tags?.ALPHA_MODE;
    check(
      wp && /vp9/i.test(wp.codec_name || "") && (wp.pix_fmt === "yuva420p" || Number(wpAlphaTag) === 1),
      "glow_halo WebM VP9 alpha_mode=1 / yuva420p",
      JSON.stringify({ codec: wp?.codec_name, pix_fmt: wp?.pix_fmt, alpha_mode: wpAlphaTag })
    );
    check(
      mp && /prores/i.test(mp.codec_name || "") && (mp.pix_fmt || "").startsWith("yuva444p"),
      "glow_halo ProRes 4444 .mov yuva444p* alpha",
      JSON.stringify({ codec: mp?.codec_name, pix_fmt: mp?.pix_fmt })
    );
    const movFrame0 = rawFrame(haloMov, 0, 320, 180);
    if (movFrame0) {
      let nz = 0;
      for (let i = 3; i < movFrame0.length; i += 4) if (movFrame0[i] > 0) nz++;
      check(movFrame0[3] === 0 && nz > 500, "ProRes 4444 decoded frame preserves alpha=0 corner & non-zero glow", `cornerA=${movFrame0[3]} nonZero=${nz}`);
    } else {
      check(false, "ProRes 4444 decoded frame check", "decode failed");
    }

    // Effect 3: gl-transition (time_fast_motion -> tr:CrossWarp#0)
    await page.evaluate((d) => window.__fxPhaseB.setDocument(d), makeDoc("time_fast_motion", "Fast Motion", "speed"));
    await sleep(250);
    const trStats = await page.evaluate(() => window.__fxPhaseB.renderAlphaStats(12, "transparent"));
    check(
      trStats && trStats.nonZeroAlpha > 200 && trStats.nonZeroAlpha < 320 * 180 && trStats.translucent > 1000,
      "gl-transition (time_fast_motion) outputs partial transparent alpha mask",
      JSON.stringify(trStats)
    );
    const trWebm = await page.evaluate(() => window.__fxPhaseB.exportComposition("webm", "nle-transition-webm"));
    const trProbe = ffprobe(trWebm);
    check(
      trProbe && /vp9/i.test(trProbe.codec_name || "") && (trProbe.pix_fmt === "yuva420p" || Number(trProbe?.tags?.alpha_mode ?? trProbe?.tags?.ALPHA_MODE) === 1),
      "gl-transition exported WebM VP9 alpha valid",
      JSON.stringify({ codec: trProbe?.codec_name, pix_fmt: trProbe?.pix_fmt })
    );

    /* ---------- 4. Per-Editor Capability Matrix & Native NLE Exporters ---------- */
    console.log("\n[4] Per-Editor Capability Matrix (Premiere, Kdenlive, FilmForth, CapCut)");
    const matrixOut = await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      if (!invoke) return null;
      const prfpsetPath = await invoke("materialize_nle_artifact", {
        effectId: "blur_gaussian",
        tier: "prfpset",
        blendMode: "normal",
        sliders: { intensity: 0.72, radius: 14, speed: 1.0, duration: 3.0 },
        targetNle: "Premiere",
        fps: 30,
      });
      const mltPath = await invoke("materialize_nle_artifact", {
        effectId: "glow_standard",
        tier: "prfpset",
        blendMode: "screen",
        sliders: { intensity: 0.85, radius: 18, duration: 3.0 },
        targetNle: "Kdenlive",
        fps: 30,
      });
      const filmforthPath = await invoke("materialize_nle_artifact", {
        effectId: "glow_standard",
        tier: "alpha_mov",
        blendMode: "screen",
        sliders: { intensity: 0.8, duration: 1.0 },
        targetNle: "FilmForth",
        fps: 30,
      });
      const capcutPath = await invoke("materialize_nle_artifact", {
        effectId: "glow_standard",
        tier: "alpha_mov",
        blendMode: "screen",
        sliders: { intensity: 0.8, duration: 1.0 },
        targetNle: "CapCut",
        fps: 30,
      });
      return { prfpsetPath, mltPath, filmforthPath, capcutPath };
    });

    check(!!matrixOut, "NLE capability matrix commands executed", "");
    if (matrixOut) {
      const prfXml = fs.readFileSync(matrixOut.prfpsetPath, "utf8");
      check(
        path.basename(matrixOut.prfpsetPath) === "blur_gaussian_30fps_NORMAL.prfpset" &&
          prfXml.includes('<PremiereData Version="3">') &&
          prfXml.includes("ObjectID=") &&
          prfXml.includes("ObjectRef="),
        "Premiere .prfpset uses <PremiereData Version=\"3\"> with ObjectID/ObjectRef",
        path.basename(matrixOut.prfpsetPath)
      );

      const mltXml = fs.readFileSync(matrixOut.mltPath, "utf8");
      check(
        path.basename(matrixOut.mltPath) === "glow_standard_30fps_SCREEN.mlt" &&
          mltXml.includes("<mlt ") &&
          mltXml.includes("<producer ") &&
          (mltXml.includes("frei0r.") || mltXml.includes("avfilter.")) &&
          mltXml.includes("qtblend"),
        "Kdenlive .mlt contains <mlt>, <producer>, filter, and qtblend transition",
        path.basename(matrixOut.mltPath)
      );

      const ffProbe = ffprobe(matrixOut.filmforthPath);
      check(
        path.basename(matrixOut.filmforthPath) === "glow_standard_30fps_SCREEN.mp4" &&
          ffProbe && ffProbe.codec_name === "h264" && ffProbe.pix_fmt === "yuv420p",
        "FilmForth primary materializes H.264 SCREEN MP4",
        `${path.basename(matrixOut.filmforthPath)} (${ffProbe?.codec_name}/${ffProbe?.pix_fmt})`
      );

      const ccProbe = ffprobe(matrixOut.capcutPath);
      check(
        path.basename(matrixOut.capcutPath) === "glow_standard_30fps_ALPHA.mov" &&
          ccProbe && ccProbe.codec_name === "prores" && (ccProbe.pix_fmt || "").startsWith("yuva444p"),
        "CapCut primary materializes ProRes 4444 ALPHA MOV",
        `${path.basename(matrixOut.capcutPath)} (${ccProbe?.codec_name}/${ccProbe?.pix_fmt})`
      );
    }

    check(errors.length === 0, "Zero console/page errors during NLE matrix verification", errors[0] || "clean");

    /* ---------- 5. Rebrand (INSANE-EFFECTS) & Boot-Time Console Capture ---------- */
    console.log("\n[5] INSANE-EFFECTS Rebrand & Collapsed-by-Default Boot-Time Console");
    const brandState = await page.evaluate(() => ({
      title: document.title,
      brand: document.querySelector('[data-brand="insane-effects"]')?.textContent?.trim() || "",
      consoleInitiallyOpen: !!document.querySelector('[data-panel="console"]'),
    }));
    check(brandState.title === "INSANE-EFFECTS", "Window document.title is INSANE-EFFECTS", brandState.title);
    check(brandState.brand === "INSANE-EFFECTS", "Header brand displays INSANE-EFFECTS", brandState.brand);
    check(!brandState.consoleInitiallyOpen, "Console panel is collapsed by default at startup", String(brandState.consoleInitiallyOpen));

    await page.click('[data-testid="console-toggle"]');
    await page.waitForSelector('[data-panel="console"]', { timeout: 5000 });
    await sleep(150);

    const consoleAudit = await page.evaluate(() => {
      const panel = document.querySelector('[data-panel="console"]');
      const entries = Array.from(document.querySelectorAll('[data-console-entry]')).map((el) => ({
        level: el.getAttribute("data-level") || "",
        source: el.getAttribute("data-source") || "",
        text: el.textContent || "",
      }));
      return {
        panelOpen: !!panel,
        count: entries.length,
        hasBoot: entries.some((e) => e.source === "boot" && e.text.includes("INSANE-EFFECTS")),
        hasRustBoot: entries.some((e) => e.source === "rust:main" && e.text.includes("booting")),
        hasWebgl: entries.some((e) => e.source === "webgl"),
        hasTauri: entries.some((e) => e.source === "tauri"),
        hasExport: entries.some((e) => e.source === "export"),
        hasUi: entries.some((e) => e.source === "ui"),
      };
    });
    check(consoleAudit.panelOpen && consoleAudit.count >= 5, "Console tab opens and lists captured logs", `entries=${consoleAudit.count}`);
    check(consoleAudit.hasBoot, "Boot-time JS log captured before Console tab was opened", String(consoleAudit.hasBoot));
    check(consoleAudit.hasRustBoot, "Pre-WebView Rust startup log pulled via get_backend_logs", String(consoleAudit.hasRustBoot));
    check(consoleAudit.hasWebgl && consoleAudit.hasTauri && consoleAudit.hasExport && consoleAudit.hasUi, "Live WebGL/Tauri/Export/UI triggers logged", JSON.stringify(consoleAudit));

    await page.fill('[data-console-search]', 'rust:main');
    await sleep(80);
    const filteredCount = await page.evaluate(() => document.querySelectorAll('[data-console-entry]').length);
    check(filteredCount >= 1 && filteredCount < consoleAudit.count, "Console search filter narrows log entries", `${filteredCount}/${consoleAudit.count}`);
    await page.fill('[data-console-search]', '');
    await page.click('[data-console-filter="error"]');
    await sleep(60);
    const errFilterActive = await page.getAttribute('[data-console-filter="error"]', 'data-active');
    check(errFilterActive === "true", "Console Errors filter pill activates", String(errFilterActive));
    await page.click('[data-console-filter="all"]');

    await page.click('[data-action="console-close"]');
    await sleep(80);
    const closedAfterClick = await page.evaluate(() => !document.querySelector('[data-panel="console"]'));
    check(closedAfterClick, "Console minimize/close button collapses drawer", String(closedAfterClick));
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    try { child.kill(); } catch { /* ignore */ }
    await sleep(400);
    try { execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* ignore */ }
  }

  finish();
}

function finish() {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length === 0 ? "NLE MATRIX VERIFICATION: PASS" : "NLE MATRIX VERIFICATION: FAIL"} (${results.length - failed.length}/${results.length} checks)`);
  for (const f of failed) console.log(`  FAILED: ${f.label} -- ${f.detail}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error("VERIFY ERROR:", e && e.stack ? e.stack : e);
  process.exitCode = 2;
});

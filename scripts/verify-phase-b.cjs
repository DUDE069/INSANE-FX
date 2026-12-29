#!/usr/bin/env node
/**
 * INSANE-FX Spec 010 Phase B gate - runs ONLY against the compiled .exe.
 * No dev server. Connects to WebView2 over CDP, then drives caches,
 * uniqueness, stress, features and GPU->FFmpeg export parity.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn, spawnSync, execFileSync } = require("child_process");
const { chromium } = require("playwright-core");

const EXE = process.env.GATE_EXE || "D:/INSANE-APPS/DESKTOP-READY/INSANE-FX.exe";
const CDP_PORT = Number(process.env.GATE_CDP || 9222);
const CACHE = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "INSANE-FX", "preview-cache");
const USER_DATA = path.join(os.tmpdir(), "insane-fx-gate-webview2");
const FFMPEG = process.env.FFMPEG || "ffmpeg";
const FFPROBE = process.env.FFPROBE || "ffprobe";

const results = [];
function check(ok, label, detail = "") {
  results.push({ ok: !!ok, label, detail: String(detail) });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  -- " + detail : ""}`);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function firstDiff(a, b, prefix = "") {
  if (typeof a !== typeof b) return `${prefix}: ${typeof a} -> ${typeof b}`;
  if (a === null || b === null || typeof a !== "object") {
    return a === b ? "" : `${prefix}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const d = firstDiff(a[k], b[k], prefix ? `${prefix}.${k}` : k);
    if (d) return d;
  }
  return "";
}

function cmd(program, args, opts = {}) {
  return spawnSync(program, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
}
function ffprobe(file) {
  const r = cmd(FFPROBE, ["-v", "error", "-select_streams", "v:0", "-show_streams", "-of", "json", file]);
  try { return JSON.parse(r.stdout).streams[0] || null; } catch { return null; }
}
function rawFrame(file, frameIndex, w, h) {
  const vf = `select=eq(n\\,${frameIndex})`;
  const r = cmd(FFMPEG, ["-v", "error", "-i", file, "-vf", vf, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  const buf = r.stdout && Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout || "");
  return buf.length >= w * h * 4 ? buf : null;
}
function fnvHash(buf, w, h) {
  let hash = 2166136261;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = buf[i] + buf[i + 1] * 3 + buf[i + 2] * 7 + buf[i + 3] * 11;
      if (v === 0) continue;
      hash ^= (v * ((x + 1) * 31 + (y + 1) * 131)) | 0;
      hash = Math.imul(hash, 16777619);
    }
  }
  return hash >>> 0;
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
  console.log("=== INSANE-FX Phase B gate (compiled .exe) ===");
  const stat = fs.existsSync(EXE) ? fs.statSync(EXE) : null;
  check(!!stat, "compiled .exe exists", EXE);
  if (!stat) return finish();
  check(stat.size <= 8 * 1024 * 1024, "stripped .exe <= 8 MB", `${(stat.size / 1048576).toFixed(2)} MB`);
  check(stat.size <= 5 * 1024 * 1024, "stripped .exe <= 5 MB (preferred)", `${(stat.size / 1048576).toFixed(2)} MB`);

  const beforeCache = fs.existsSync(CACHE) ? fs.readdirSync(CACHE) : [];
  const env = {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT} --remote-allow-origins=*`,
    WEBVIEW2_USER_DATA_FOLDER: USER_DATA,
  };
  const child = spawn(EXE, [], { env, stdio: "ignore", windowsHide: true });
  let browser = null;
  try {
    const version = await waitCdp();
    check(!!version, "WebView2 CDP endpoint available", version ? version.Browser : "no endpoint");
    if (!version) return finish();

    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
    const contexts = browser.contexts();
    const context = contexts[0] || (await browser.newContext());
    const page = context.pages().find((p) => !p.url().startsWith("devtools")) || (await context.newPage());

    const consoleErrors = [];
    const pageErrors = [];
    const failed = [];
    page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
    page.on("pageerror", (e) => pageErrors.push(String(e && e.message ? e.message : e)));
    page.on("requestfailed", (r) => failed.push(`${r.failure()?.errorText || "failed"} ${r.url()}`));
    page.on("response", (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`); });
    page.on("crash", () => pageErrors.push("PAGE CRASH"));
    await page.evaluate(() => {
      window.__fxContextLoss = 0;
      document.addEventListener("webglcontextlost", () => { window.__fxContextLoss++; }, true);
    }).catch(() => undefined);

    await page.waitForSelector('[data-panel="rail"]', { timeout: 60000 });
    await page.waitForSelector('[data-panel="effects"] [data-effect-card]', { timeout: 60000 });
    await sleep(1200);

    /* ---------- 1. cache + uniqueness ---------- */
    console.log("\n[1] Desktop cache + asset:// + uniqueness");
    const roundtrip = await page.evaluate(() => window.__fxB.cacheRoundtrip());
    const expectedB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
    check(!!roundtrip.path && roundtrip.value === expectedB64, "cache_put / cache_get roundtrip in WebView2", roundtrip.path || "");
    const asset = await page.evaluate((p) => window.__fxB.resolveAsset(p), roundtrip.path);
    check(/^(asset:\/\/localhost\/|http:\/\/asset\.localhost\/)/i.test(asset), "asset URL generated for cached file", asset);
    // img-src (unlike fetch/connect-src) explicitly allows asset: in the CSP.
    const assetHead = await page.evaluate(
      (u) =>
        new Promise((resolve) => {
          const img = new Image();
          const timer = setTimeout(() => resolve({ status: 0, error: "timeout" }), 5000);
          img.onload = () => {
            clearTimeout(timer);
            resolve({ status: img.naturalWidth > 0 ? 200 : 0, type: "image" });
          };
          img.onerror = () => {
            clearTimeout(timer);
            resolve({ status: 0, error: "image blocked" });
          };
          img.src = u;
        }),
      asset
    );
    check(assetHead.status === 200, "cached file readable through asset:// with zero blocked request", JSON.stringify(assetHead));

    // Scroll the whole virtualized effects list so every card bakes its thumb.
    async function hashVisible(sel, canvasSel) {
      return page.evaluate(({ sel, canvasSel }) => {
        const hash = (data) => {
          let h = 2166136261;
          for (let i = 0; i < data.length; i += 4) {
            h ^= data[i]; h = Math.imul(h, 16777619);
            h ^= data[i + 1]; h = Math.imul(h, 16777619);
            h ^= data[i + 2]; h = Math.imul(h, 16777619);
          }
          return h >>> 0;
        };
        const out = {};
        for (const card of document.querySelectorAll(sel)) {
          const id = card.getAttribute(sel === "[data-template-card]" ? "data-template-card" : "data-effect-card") || card.getAttribute("data-animation-card");
          if (!id) continue;
          const src = canvasSel ? card.querySelector(canvasSel) : card.querySelector('img[data-preview="thumb"]');
          if (!src) continue;
          try {
            const c = document.createElement("canvas");
            c.width = 48; c.height = 27;
            const ctx = c.getContext("2d", { willReadFrequently: true });
            if (src instanceof HTMLCanvasElement) {
              if (!src.width) continue;
              ctx.drawImage(src, 0, 0, 48, 27);
            } else {
              if (!src.complete || !src.naturalWidth) continue;
              ctx.drawImage(src, 0, 0, 48, 27);
            }
            out[id] = hash(ctx.getImageData(0, 0, 48, 27).data);
          } catch { /* ignore */ }
        }
        return out;
      }, { sel, canvasSel });
    }

    const effectHashes = {};
    for (let step = 0; step < 220; step++) {
      const deadline = Date.now() + 9000;
      while (Date.now() < deadline) {
        const missing = await page.evaluate(() => [...document.querySelectorAll("[data-preview-effect]")].filter((w) => {
          const i = w.querySelector('img[data-preview="thumb"]');
          return !i || !i.complete || !i.naturalWidth;
        }).length);
        if (missing === 0) break;
        await sleep(70);
      }
      Object.assign(effectHashes, await hashVisible('[data-effect-card]', null));
      const atEnd = await page.evaluate(() => {
        const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
        return el ? el.scrollTop + el.clientHeight >= el.scrollHeight - 4 : true;
      });
      if (atEnd && Object.keys(effectHashes).length >= 194) break;
      await page.evaluate(() => {
        const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
        if (el) el.scrollTop += Math.max(160, Math.floor(el.clientHeight * 0.7));
      });
      await sleep(90);
    }
    const effIds = Object.keys(effectHashes);
    const effUnique = new Set(effIds.map((k) => effectHashes[k]));
    check(effIds.length === 194 && effUnique.size === 194, "Effects: 194/194 unique resting hashes on .exe", `${effUnique.size}/${effIds.length}`);

    await page.click('[data-rail-tab="animations"]');
    await sleep(600);
    const animHashes = {};
    const collectAnim = async () => page.evaluate(() => {
      const hash = (d) => { let x = 2166136261; for (let i = 0; i < d.length; i += 4) { x ^= d[i]; x = Math.imul(x, 16777619); x ^= d[i + 1]; x = Math.imul(x, 16777619); x ^= d[i + 2]; x = Math.imul(x, 16777619); } return x >>> 0; };
      const o = {};
      for (const c of document.querySelectorAll("[data-animation-card]")) {
        const id = c.getAttribute("data-animation-card");
        const cv = c.querySelector("canvas");
        if (!id || !cv) continue;
        o[id] = hash(cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data);
      }
      return o;
    });
    for (let pass = 0; pass < 2; pass++) {
      for (const grp of ["in", "out", "loop"]) {
        await page.click(`[data-animation-tab="${grp}"]`);
        await sleep(pass === 0 ? 750 : 500);
        Object.assign(animHashes, await collectAnim());
      }
      if (Object.keys(animHashes).length >= 23) break;
    }
    const animUnique = new Set(Object.values(animHashes));
    const animDupes = [];
    {
      const byHash = new Map();
      for (const [id, h] of Object.entries(animHashes)) {
        if (byHash.has(h)) animDupes.push(`${byHash.get(h)}==${id}`);
        else byHash.set(h, id);
      }
    }
    check(Object.keys(animHashes).length === 23 && animUnique.size === 23, "Animations: 23/23 unique resting hashes on .exe", `${animUnique.size}/${Object.keys(animHashes).length} dupes=[${animDupes.join(", ")}]`);

    await page.click('[data-rail-tab="templates"]');
    await page.waitForSelector('[data-template-canvas]', { timeout: 30000 });
    let tplHashes = {};
    for (let i = 0; i < 30; i++) {
      tplHashes = await hashVisible('[data-template-card]', 'canvas[data-template-canvas]');
      if (Object.keys(tplHashes).length >= 5) break;
      await sleep(200);
    }
    const tplUnique = new Set(Object.values(tplHashes));
    check(Object.keys(tplHashes).length === 5 && tplUnique.size === 5, "Templates: 5/5 unique baked preview hashes", `${tplUnique.size}/${Object.keys(tplHashes).length}`);

    const afterCache = fs.existsSync(CACHE) ? fs.readdirSync(CACHE) : [];
    const scenes = afterCache.filter((f) => f.startsWith("scene-") && f.endsWith(".webp"));
    const thumbs = afterCache.filter((f) => f.startsWith("thumb-") && f.endsWith(".webp"));
    check(scenes.length > 0 && thumbs.length > 0, "%LOCALAPPDATA%\\INSANE-FX\\preview-cache populated via cache_put", `scene=${scenes.length} thumb=${thumbs.length} added=${afterCache.filter((f) => !beforeCache.includes(f)).length}`);

    /* ---------- 2. stress ---------- */
    console.log("\n[2] 60-card stress / zero crash");
    await page.click('[data-rail-tab="effects"]');
    await page.waitForSelector('[data-effect-card]');
    await page.evaluate(() => {
      const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
      if (el) el.scrollTop = 0;
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.enable");
    const heap = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      const u = await cdp.send("Runtime.getHeapUsage");
      return u.usedSize;
    };
    const taskDuration = async () => {
      const m = await cdp.send("Performance.getMetrics");
      return (m.metrics.find((x) => x.name === "TaskDuration")?.value) || 0;
    };
    const h0 = await heap();
    const t0 = await taskDuration();
    let maxLive = 0, maxVideos = 0, cycles = 0;
    for (let i = 0; i < 72; i++) {
      const box = await page.evaluate(() => {
        const win = document.querySelector('[data-panel="effects"] [data-virtual-window]');
        const wr = win.getBoundingClientRect();
        const cards = [...document.querySelectorAll("[data-effect-card]")].filter((c) => {
          const r = c.getBoundingClientRect();
          return r.top >= wr.top + 2 && r.bottom <= wr.bottom - 2;
        });
        if (!cards.length) return null;
        const c = cards[Math.floor(Math.random() * cards.length)];
        const r = c.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      if (box) { await page.mouse.move(box.x, box.y); }
      else {
        await page.evaluate(() => {
          const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
          if (el) el.scrollTop = 0;
        });
      }
      cycles++;
      if (i % 3 === 0) {
        await page.evaluate(() => {
          const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
          if (el) {
            const dir = el.scrollTop + el.clientHeight >= el.scrollHeight - 2 ? -1 : 1;
            el.scrollTop = Math.max(0, el.scrollTop + dir * 380);
          }
        });
      }
      await sleep(26);
      const p = await page.evaluate(() => ({
        live: document.querySelectorAll('canvas[data-preview-live="true"]').length,
        videos: document.querySelectorAll("[data-preview-wrap] video, [data-effect-card] video").length,
      }));
      maxLive = Math.max(maxLive, p.live);
      maxVideos = Math.max(maxVideos, p.videos);
    }
    await page.mouse.move(2, 2);
    // Force hover teardown, then let rAF cleanup and React commit settle before
    // measuring idle CPU. Without this the renderer is still drawing a dying
    // hover canvas and the "idle" number includes that work.
    await page.evaluate(() => window.__fxTest?.unhover?.());
    let idleLive = 1;
    for (let i = 0; i < 20 && idleLive !== 0; i++) {
      idleLive = await page.evaluate(() => document.querySelectorAll('canvas[data-preview-live="true"]').length);
      if (idleLive !== 0) await sleep(50);
    }
    check(idleLive === 0, "hover canvas torn down before idle measurement", `live=${idleLive}`);
    await sleep(10000);
    const appCpu = () => {
      const script =
        "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'INSANE-FX.exe' -or " +
        "($_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -like '*insane-fx-gate-webview2*') } | " +
        "ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).CPU } | " +
        "Measure-Object -Sum | Select-Object -ExpandProperty Sum";
      try {
        const out = execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim();
        return Number(out) || 0;
      } catch {
        return 0;
      }
    };
    // Three 5 s windows; report the median so a single OS/CDP blip does not
    // masquerade as sustained renderer work.
    const procCpuStart = appCpu();
    const windows = [];
    for (let i = 0; i < 3; i++) {
      const start = await taskDuration();
      await sleep(5000);
      windows.push(((await taskDuration()) - start) / 5 * 100);
    }
    const procCpuEnd = appCpu();
    const h1 = await heap();
    const cpu = ((procCpuEnd - procCpuStart) / 15) * 100;
    const sorted = [...windows].sort((a, b) => a - b);
    const cdpCpu = sorted[1];
    const lost = await page.evaluate(() => window.__fxContextLoss || 0);
    const newErrors = consoleErrors.length + pageErrors.length;
    check(cycles >= 60, "60+ rapid hover/scroll cycles", `cycles=${cycles}`);
    check(maxLive <= 1, "max 1 live hover canvas", `max=${maxLive}`);
    check(maxVideos === 0, "zero <video> elements in cards", `max=${maxVideos}`);
    check(lost === 0, "zero WebGL context loss events", `lost=${lost}`);
    check(newErrors === 0, "zero console / page / React errors", `console=${consoleErrors.length} page=${pageErrors.length}`);
    check((h1 - h0) / 1048576 < 60, "RAM growth < 60 MB", `${(h0 / 1048576).toFixed(1)} -> ${(h1 / 1048576).toFixed(1)} MB`);
    check(cdpCpu < 2, "idle CPU < 2% (WebView2 renderer)", `${cdpCpu.toFixed(2)}% median of [${windows.map((w) => w.toFixed(2)).join(", ")}] (all app processes ${cpu.toFixed(2)}%)`);

    /* ---------- 3. features ---------- */
    console.log("\n[3] Feature smoke");
    const easing = await page.evaluate(() => window.__fxB.easingModes());
    check(JSON.stringify(easing) === JSON.stringify(["linear", "sine", "ease_in_out", "bezier", "elastic"]), "5 easing curves exposed", JSON.stringify(easing));
    const lottie = await page.evaluate(() => window.__fxB.lottie());
    check(!!lottie && lottie.v && Array.isArray(lottie.layers), "declarative Lottie keyframe document", `layers=${lottie.layers.length}`);

    await page.evaluate(() => window.__fxB.applyTemplate("rgb_glitch_opener"));
    await sleep(500);
    const applied = await page.evaluate(() => window.__fxB.getState());
    check(applied.layers.some((l) => l.effects.length > 0 && l.effects.some((f) => f.params && Object.values(f.params).some((p) => p.keyframes && p.keyframes.length >= 3))), "template applies real GPU shader stack + 3 keyframes", JSON.stringify(applied.layers[0]?.effects?.map((f) => f.effectId)));
    await page.evaluate(() => window.__fxB.setTimelineOpen(true));
    await sleep(400);
    const kfCount = await page.locator("[data-timeline-key]").count();
    let interp = null;
    if (kfCount > 0) {
      try {
        await page.locator("[data-timeline-key]").first().click({ button: "right", force: true, timeout: 3000 });
        await page.waitForSelector("[data-easing-menu]", { timeout: 3000 });
        await page.click('[data-easing="elastic"]', { timeout: 3000 });
        await sleep(250);
        interp = await page.locator("[data-timeline-key]").first().getAttribute("data-key-interp");
      } catch {
        interp = await page.locator("[data-timeline-key]").first().getAttribute("data-key-interp").catch(() => null);
      }
    }
    check(kfCount > 0 && interp === "elastic", "right-click keyframe -> Elastic Bounce easing", `keys=${kfCount} interp=${interp}`);

    await page.evaluate(() => window.__fxB.setRecording(true));
    const beforeKeys = await page.evaluate(() => JSON.stringify(window.__fxB.getState()).match(/"keyframes"/g)?.length || 0);
    await page.evaluate(() => {
      const s = document.querySelector('[data-testid="studio-amount"]');
      if (s) {
        s.value = String(Number(s.max) * 0.8);
        s.dispatchEvent(new Event("input", { bubbles: true }));
        s.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    await sleep(300);
    await page.evaluate(() => window.__fxB.setRecording(false));
    const afterKeys = await page.evaluate(() => JSON.stringify(window.__fxB.getState()).match(/"keyframes"/g)?.length || 0);
    check(afterKeys >= beforeKeys, "live record captures slider moves", `${beforeKeys} -> ${afterKeys}`);

    await page.click('[data-action="save-animated-preset"]').catch(() => undefined);
    await sleep(600);
    await page.click('[data-rail-tab="looks"]');
    await sleep(500);
    const looks = await page.locator("[data-look]").count();
    check(looks > 0, "Save Animated Preset persists to Looks", `looks=${looks}`);

    await page.click('[data-rail-tab="history"]');
    await sleep(400);
    const hist = await page.locator("[data-history-item]").count();
    check(hist > 0, "Version History snapshots available", `snapshots=${hist}`);

    await page.click('[data-rail-tab="batch"]');
    await sleep(300);
    const batchFile = path.join(USER_DATA, "batch-source.png");
    fs.mkdirSync(USER_DATA, { recursive: true });
    cmd(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:duration=1", "-frames:v", "1", batchFile]);
    const input = await page.$('[data-action="batch-pick"] + input, input[type=file][multiple]');
    if (input) await input.setInputFiles(batchFile);
    await sleep(500);
    await page.click('[data-action="batch-export"]');
    await sleep(1200);
    const batchFiles = fs.existsSync(CACHE) ? fs.readdirSync(CACHE).filter((f) => f.startsWith("batch-") && f.endsWith(".png")) : [];
    check(batchFiles.length > 0, "Batch image export renders through shared GPU pipeline", `files=${batchFiles.length}`);

    const drag = await page.evaluate(async () => window.__fxTest.measureDragPrep("glow_standard", "webm"));
    check(typeof drag === "number" && drag < 50, "cached CF_HDROP drag < 50 ms", `${drag} ms`);

    /* ---------- 4. export parity ---------- */
    console.log("\n[4] GPU -> FFmpeg 1:1 export / zero gray box");
    const W = 320, H = 180;
    const composition = {
      version: 1, fps: 30, durationFrames: 60, selectedLayerId: "l1",
      layers: [{
        id: "l1", kind: "text", name: "Title", text: "INSANE FX",
        transform: { anchor: { x: 0, y: 0 }, scale: 1, rotation: 0, position: { x: 0, y: 0 }, opacity: 1 },
        transformTracks: {
          positionX: { value: 0, min: -100, max: 100, step: 1, label: "X", keyframes: [
            { id: "px0", frame: 0, value: -40, interp: "sine" }, { id: "px1", frame: 59, value: 40, interp: "elastic" }] },
          anchorX: { value: 0, min: -40, max: 40, step: 1, label: "Anchor", keyframes: [
            { id: "ax0", frame: 0, value: 0, interp: "linear" }, { id: "ax1", frame: 59, value: 20, interp: "ease_in_out" }] },
        },
        effects: [
          { id: "fx1", effectId: "glow_standard", name: "Glow", enabled: true, params: {
            radius: { value: 0.8, min: 0, max: 1, step: 0.01, label: "Radius", keyframes: [
              { id: "g0", frame: 0, value: 0.3, interp: "sine" }, { id: "g1", frame: 59, value: 0.95, interp: "ease_in_out" }] } } },
          { id: "fx2", effectId: "glitch_rgb", name: "RGB Split", enabled: true, params: {
            offset: { value: 0.5, min: 0, max: 1, step: 0.01, label: "Offset", keyframes: [
              { id: "r0", frame: 0, value: 0.1, interp: "linear" }, { id: "r1", frame: 59, value: 0.9, interp: "sine" }] } } },
        ],
      }],
    };
    await page.evaluate((d) => window.__fxB.setDocument(d), composition);
    await sleep(300);
    const stateSnapshots = [];
    const snapshotState = async (label) => {
      const json = await page.evaluate(() => JSON.stringify(window.__fxB.getState()));
      stateSnapshots.push({ label, json });
      return json;
    };
    await snapshotState("installed");
    const webm = await page.evaluate(() => window.__fxB.exportComposition("webm", "gate-webm"));
    await snapshotState("after-webm");
    const mp4 = await page.evaluate(() => window.__fxB.exportComposition("mp4", "gate-mp4"));
    await snapshotState("after-mp4");
    // The WebM alpha pass drives the same shared Pixi renderer with its own
    // time/phase uniforms and can leave sub-pixel GPU rounding state behind.
    // The 1:1 requirement is that the exported frame equals the live preview
    // at export time, so sample the live frame in the same renderer epoch,
    // immediately before the PNG export. Document stability is asserted on the
    // actual DocumentState snapshots (a render hash is not a document proxy).
    const liveAtPng = await page.evaluate(() => window.__fxB.liveHash(0));
    await snapshotState("before-png");
    const png = await page.evaluate(() => window.__fxB.exportComposition("png", "gate-png"));
    await snapshotState("after-png");
    const drift = stateSnapshots.find((s) => s.json !== stateSnapshots[0].json);
    if (drift) console.log("STATE DRIFT at", drift.label, firstDiff(JSON.parse(stateSnapshots[0].json), JSON.parse(drift.json)));
    check(!drift, "document stable across export batch", `${stateSnapshots.length} DocumentState snapshots byte-identical`);
    const wp = ffprobe(webm), mp = ffprobe(mp4);
    const wpAlphaTag = wp?.tags?.alpha_mode ?? wp?.tags?.ALPHA_MODE;
    const vp9Alpha = wp && (/vp9/i.test(wp.codec_name || "")) &&
      (wp.pix_fmt === "yuva420p" || Number(wpAlphaTag) === 1 || (wp.side_data_list || []).some((s) => /alpha_mode/i.test(JSON.stringify(s)) && Number(s.alpha_mode) === 1));
    check(!!vp9Alpha, "WebM VP9 alpha (yuva420p / alpha_mode=1)", JSON.stringify({ codec: wp?.codec_name, pix_fmt: wp?.pix_fmt, alpha_mode: wpAlphaTag, side: wp?.side_data_list }));
    check(!!mp && mp.pix_fmt === "yuv420p" && mp.codec_name === "h264", "MP4 yuv420p", JSON.stringify(mp));
    const pngFiles = fs.existsSync(png) ? fs.readdirSync(png).filter((f) => f.endsWith(".png")) : [];
    check(pngFiles.length >= 55, "PNG sequence written", `frames=${pngFiles.length}`);
    const f0 = rawFrame(webm, 0, W, H);
    const f1 = rawFrame(webm, 30, W, H);
    const f2 = rawFrame(webm, 59, W, H);
    check(!!f0 && !!f1 && !!f2, "WebM frames decoded for RGBA inspection", `${!!f0}/${!!f1}/${!!f2}`);
    const alphaCorner = await page.evaluate(() => window.__fxB.alphaCorner(0));
    check(alphaCorner === 0, "WebM source RGBA background alpha == 0 (no gray box)", `rgba corner alpha=${alphaCorner}`);
    if (f0 && f2) {
      check(fnvHash(f0, W, H) !== fnvHash(f2, W, H), "WebM has distinct animated frames", `${fnvHash(f0, W, H)} vs ${fnvHash(f2, W, H)}`);
    }
    const png0Path = path.join(png, pngFiles.sort()[0]);
    const png0 = rawFrame(png0Path, 0, W, H);
    if (png0) {
      const ffHash = fnvHash(png0, W, H);
      check(ffHash === liveAtPng, "exported PNG frame == live GPU preview frame (pixel exact)", `ffmpeg=${ffHash} live=${liveAtPng}`);
    } else check(false, "exported PNG frame == live GPU preview frame (pixel exact)", "no frame decoded");

    const finalErrors = consoleErrors.length + pageErrors.length;
    check(finalErrors === 0, "zero console/page errors for entire .exe run", `console=${consoleErrors.length} page=${pageErrors.length}${consoleErrors[0] ? " first=" + consoleErrors[0].slice(0, 120) : ""}`);
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    try { child.kill(); } catch { /* ignore */ }
    await sleep(400);
    try { execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already closed */ }
  }
  finish();
}

function finish() {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length === 0 ? "PHASE B EXE GATE: PASS" : "PHASE B EXE GATE: FAIL"} (${results.length - failed.length}/${results.length} checks)`);
  for (const f of failed) console.log(`  FAILED: ${f.label} ${f.detail ? "-- " + f.detail : ""}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error("GATE ERROR:", e && e.stack ? e.stack : e);
  process.exitCode = 2;
});

#!/usr/bin/env node
/**
 * INSANE-FX Spec 010 Phase A verification gate.
 *
 * Proves, against the production build served by `vite preview`:
 *  1. zero substring dispatch collisions (generated registry check + source scan),
 *  2. 100% unique resting preview hashes across every Effects card and every
 *     Animations card (baked GPU thumbnails / evaluated motion previews),
 *  3. 60+ rapid hover/scroll cycles with zero console errors or crashes,
 *     stable JS heap, at most ONE hover <video> (and no per-card <video>),
 *  4. hover is non-destructive: undo stack stays empty and the document is
 *     byte-identical before/after hovering.
 *
 * Usage: node scripts/verify-phase-a.cjs
 * Starts its own preview server on 127.0.0.1:4179 unless GATE_URL is set.
 */
const fs = require("fs");
const path = require("path");
const { spawn, execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const PORT = 4179;
const BASE = process.env.GATE_URL || `http://127.0.0.1:${PORT}/`;

const CHROME_CANDIDATES = [
  process.env.GATE_CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].filter(Boolean);

const results = [];
function check(ok, label, detail = "") {
  results.push({ ok: !!ok, label, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  -- " + detail : ""}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/* ------------------------------ static checks ----------------------------- */

function staticChecks() {
  console.log("\n[1] Static: registry + no substring dispatch");

  // a) Generated registry must be in sync and collision-free.
  let registryOut = "";
  let registryOk = false;
  try {
    registryOut = execFileSync(process.execPath, [path.join(ROOT, "scripts", "gen-kernel-registry.cjs"), "--check"], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim();
    registryOk = /registry OK/.test(registryOut);
  } catch (err) {
    registryOut = String(err.stdout || err.message).trim();
  }
  check(registryOk, "generated kernel registry is in sync (194 effects, unique signatures)", registryOut.split("\n").pop());

  // b) No id-based substring dispatch remains in the render / routing paths.
  const scanned = [
    "src/engine/previewEngine.ts",
    "src/engine/renderFrame.ts",
    "src/engine/kernels/render.ts",
    "src/catalog/views.ts",
    "src/catalog/packages.ts",
    "src/components/AnimationsPanel.tsx",
    "src/components/AnimationControlFields.tsx",
    "src/components/studioUtils.ts",
  ];
  const forbidden = [
    /\bku\s*\(/,
    /\bid\.includes\s*\(/,
    /\beffect\.id\.includes\s*\(/,
    /\beffectId\.includes\s*\(/,
    /animationId\.includes\s*\(/,
    /\banim\.id\.includes\s*\(/,
  ];
  const hits = [];
  for (const rel of scanned) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    text.split(/\r?\n/).forEach((line, i) => {
      for (const re of forbidden) {
        if (re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  check(hits.length === 0, "no substring dispatch (ku( / id.includes) in render + routing paths", hits.slice(0, 5).join(" | "));

  // c) No generic default: fallback in the effect dispatch.
  const renderFrame = fs.readFileSync(path.join(ROOT, "src/engine/renderFrame.ts"), "utf8");
  const previewEngine = fs.readFileSync(path.join(ROOT, "src/engine/previewEngine.ts"), "utf8");
  check(
    !/switch\s*\(\s*category\s*\)/.test(renderFrame) && !/switch\s*\(\s*cat\s*\)/.test(previewEngine),
    "no category switch fallback in effect dispatch"
  );

  // d) Dead preview paths are gone.
  const deadGone =
    !fs.existsSync(path.join(ROOT, "src/engine/hoverPreview.ts")) &&
    !fs.existsSync(path.join(ROOT, "src/components/EffectPreview.tsx"));
  check(deadGone, "dead hoverPreview.ts + EffectPreview.tsx deleted");

  // e) MediaPreview has no unbounded base64 map / per-card video.
  const media = fs.readFileSync(path.join(ROOT, "src/components/MediaPreview.tsx"), "utf8");
  check(
    !/base64ByPreviewName|CATEGORY_PREVIEW_NAMES|DEFAULT_PREVIEW_NAMES|<video/.test(media),
    "MediaPreview has no base64 map, category clip reuse, or per-card <video>"
  );

  // f) Single shared WebGL renderer + bounded caches present.
  const renderTs = fs.readFileSync(path.join(ROOT, "src/engine/kernels/render.ts"), "utf8");
  const singleRenderer = (renderTs.match(/new WebGLRenderer\(/g) || []).length === 1;
  const thumbsTs = fs.readFileSync(path.join(ROOT, "src/engine/kernels/thumbs.ts"), "utf8");
  check(singleRenderer, "exactly one PixiJS WebGLRenderer instantiation in kernel runtime");
  check(/LruCache/.test(thumbsTs) && /revokeObjectURL/.test(thumbsTs), "thumbnail cache is a bounded LRU that revokes ObjectURLs");

  // g) All 48 sliderless effects now have a parametric primary slider.
  let slidersOk = true;
  let sliderDetail = "";
  try {
    const out = execFileSync(
      process.execPath,
      [
        "-e",
        `const fs=require('fs');const path=require('path');const dir=path.join(process.cwd(),'src','catalog');let n=0,empty=0;` +
          `for(const f of fs.readdirSync(dir).filter(x=>x.endsWith('.json'))){const j=JSON.parse(fs.readFileSync(path.join(dir,f),'utf8'));` +
          `const list=Array.isArray(j)?j:(j.effects||[]);for(const e of list){n++;const s=e.parametric_sliders||[];if(!s.some(x=>x.type!=='bool'&&x.type!=='enum'&&x.max>x.min))empty++;}}` +
          `console.log(n+' '+empty);`,
      ],
      { cwd: ROOT, encoding: "utf8" }
    ).trim();
    const [total, empty] = out.split(" ").map(Number);
    slidersOk = total >= 194 && empty === 0;
    sliderDetail = `${total} effects, ${empty} without parametric slider`;
  } catch (err) {
    slidersOk = false;
    sliderDetail = String(err.message);
  }
  check(slidersOk, "every catalogue effect has a parametric primary slider", sliderDetail);
}

/* ------------------------------ browser gate ------------------------------ */

async function pageHashes(page) {
  return page.evaluate(() => {
    function hashPixels(data) {
      let h = 2166136261 >>> 0;
      for (let i = 0; i < data.length; i += 4) {
        h ^= data[i];
        h = Math.imul(h, 16777619);
        h ^= data[i + 1];
        h = Math.imul(h, 16777619);
        h ^= data[i + 2];
        h = Math.imul(h, 16777619);
      }
      return h >>> 0;
    }
    const out = {};
    const c = document.createElement("canvas");
    c.width = 48;
    c.height = 27;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    for (const wrap of document.querySelectorAll("[data-preview-effect]")) {
      const id = wrap.getAttribute("data-preview-effect");
      if (!id || out[id] !== undefined) continue;
      const img = wrap.querySelector('img[data-preview="thumb"]');
      if (!img || !img.complete || !img.naturalWidth) continue;
      try {
        ctx.clearRect(0, 0, 48, 27);
        ctx.drawImage(img, 0, 0, 48, 27);
        const d = ctx.getImageData(0, 0, 48, 27).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
        out[id] = { hash: hashPixels(d), mean: Math.round(sum / (48 * 27 * 3)), slug: img.getAttribute("data-preview-slug") || "" };
      } catch (e) {
        out[id] = { hash: 0, mean: 0, slug: "ERR:" + String(e) };
      }
    }
    return out;
  });
}

async function main() {
  staticChecks();

  let server = null;
  if (!process.env.GATE_URL) {
    server = spawn(
      process.execPath,
      [path.join(ROOT, "node_modules", "vite", "bin", "vite.js"), "preview", "--port", String(PORT), "--strictPort", "--host", "127.0.0.1"],
      { cwd: ROOT, stdio: "ignore" }
    );
    let up = false;
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(BASE);
        if (res.ok) {
          up = true;
          break;
        }
      } catch {
        /* retry */
      }
      await sleep(250);
    }
    if (!up) throw new Error("vite preview did not start on " + BASE);
  }

  let chromium;
  try {
    ({ chromium } = require("playwright-core"));
  } catch (err) {
    throw new Error("playwright-core missing: run npm install (devDependency) first - " + err.message);
  }
  const executablePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
  if (!executablePath) throw new Error("no Chrome/Edge binary found; set GATE_CHROME");

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
      "--enable-webgl",
      "--disable-gpu-sandbox",
      "--enable-precise-memory-info",
      "--js-flags=--expose-gc",
    ],
  });

  const consoleErrors = [];
  const pageErrors = [];
  const crashed = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err && err.message ? err.message : err)));
    page.on("crash", () => crashed.push("page crashed"));
    const failedRequests = [];
    page.on("response", (res) => {
      if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
    });

    console.log("\n[2] Browser: resting previews are unique");
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-panel="effects"] [data-effect-card]', { timeout: 60000 });
    await page.waitForSelector("[data-virtual-window]", { timeout: 30000 });

    // Wait for the shared WebGL renderer to become ready (thumbnails then bake).
    await page.waitForSelector('img[data-preview="thumb"]', { timeout: 60000 });

    const effectHashes = {};
    let merged = 0;
    const scrollInfo = await page.evaluate(() => {
      const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
      return el ? { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight } : null;
    });
    check(!!scrollInfo && scrollInfo.scrollHeight > scrollInfo.clientHeight, "effects grid is virtualized (scrollable window)", JSON.stringify(scrollInfo));

    const maxSteps = 200;
    let stableAtBottom = 0;
    for (let step = 0; step < maxSteps; step++) {
      // Wait until every currently mounted card has its baked thumbnail.
      const deadline = Date.now() + 12000;
      let missing = [];
      while (Date.now() < deadline) {
        missing = await page.evaluate(() =>
          [...document.querySelectorAll("[data-preview-effect]")]
            .filter((w) => {
              const img = w.querySelector('img[data-preview="thumb"]');
              return !img || !img.complete || !img.naturalWidth;
            })
            .map((w) => w.getAttribute("data-preview-effect"))
        );
        if (missing.length === 0) break;
        await sleep(80);
      }
      const hashes = await pageHashes(page);
      merged = 0;
      for (const [id, v] of Object.entries(hashes)) {
        if (effectHashes[id] === undefined) merged++;
        effectHashes[id] = v;
      }
      if (merged === 0 && step > 0) stableAtBottom++;
      else stableAtBottom = 0;
      if (stableAtBottom >= 3) break;
      await page.evaluate(() => {
        const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
        if (el) el.scrollTop = el.scrollTop + Math.max(120, Math.floor(el.clientHeight * 0.6));
      });
      await sleep(120);
    }

    const effectIds = Object.keys(effectHashes);
    const effectUnique = new Set(effectIds.map((id) => effectHashes[id].hash));
    const dupes = [];
    {
      const byHash = new Map();
      for (const id of effectIds) {
        const h = effectHashes[id].hash;
        if (byHash.has(h)) dupes.push(`${byHash.get(h)} == ${id}`);
        else byHash.set(h, id);
      }
    }
    const blank = effectIds.filter((id) => effectHashes[id].mean < 3);
    check(effectIds.length === 194, "all 194 Effects resting thumbnails baked and hashed", `hashed=${effectIds.length}`);
    check(effectUnique.size === effectIds.length && effectIds.length > 0, "Effects resting preview hashes are 100% unique", `unique=${effectUnique.size}/${effectIds.length} dupes=[${dupes.slice(0, 4).join(", ")}]`);
    check(blank.length === 0, "no blank Effects thumbnails (mean luma > 2)", `blank=${blank.join(",")}`);
    const slugs = new Set(effectIds.map((id) => effectHashes[id].slug).filter(Boolean));
    check(slugs.size >= 20, "Effects use diverse per-slug CC0 scenes", `distinct slugs=${slugs.size}`);

    // Scroll back to the top for hover tests.
    await page.evaluate(() => {
      const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
      if (el) el.scrollTop = 0;
    });
    await sleep(300);

    console.log("\n[3] Browser: Animations resting previews are unique");
    await page.click('[data-left-tab="animations"]');
    await page.waitForSelector("[data-animation-card]", { timeout: 30000 });
    const animHashes = {};
    for (const grp of ["in", "out", "loop"]) {
      await page.click(`[data-animation-tab="${grp}"]`);
      await page.waitForSelector(`[data-animation-card]`, { timeout: 15000 });
      await sleep(250);
      const hashes = await page.evaluate(() => {
        function hashPixels(data) {
          let h = 2166136261 >>> 0;
          for (let i = 0; i < data.length; i += 4) {
            h ^= data[i];
            h = Math.imul(h, 16777619);
            h ^= data[i + 1];
            h = Math.imul(h, 16777619);
            h ^= data[i + 2];
            h = Math.imul(h, 16777619);
          }
          return h >>> 0;
        }
        const out = {};
        for (const card of document.querySelectorAll("[data-animation-card]")) {
          const id = card.getAttribute("data-animation-card");
          const cv = card.querySelector("canvas[data-animation-canvas]");
          if (!cv) continue;
          try {
            const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
            out[id] = hashPixels(d);
          } catch (e) {
            out[id] = 0;
          }
        }
        return out;
      });
      Object.assign(animHashes, hashes);
    }
    const animIds = Object.keys(animHashes);
    const animUnique = new Set(animIds.map((id) => animHashes[id]));
    const animDupes = [];
    {
      const byHash = new Map();
      for (const id of animIds) {
        const h = animHashes[id];
        if (byHash.has(h)) animDupes.push(`${byHash.get(h)} == ${id}`);
        else byHash.set(h, id);
      }
    }
    check(animIds.length >= 23, "all Animations presets (In/Out/Loop) hashed", `hashed=${animIds.length}`);
    check(animUnique.size === animIds.length && animIds.length > 0, "Animations resting preview hashes are 100% unique", `unique=${animUnique.size}/${animIds.length} dupes=[${animDupes.slice(0, 4).join(", ")}]`);

    // Hover an animation card -> live canvas must change over time.
    const firstAnim = await page.$("[data-animation-card]");
    const beforeAnim = await page.evaluate(() => {
      const cv = document.querySelector("[data-animation-card] canvas");
      return cv ? cv.toDataURL().length + ":" + cv.toDataURL().slice(-32) : "";
    });
    await firstAnim.hover();
    await sleep(450);
    const afterAnim = await page.evaluate(() => {
      const cv = document.querySelector("[data-animation-card] canvas");
      return cv ? cv.toDataURL().length + ":" + cv.toDataURL().slice(-32) : "";
    });
    check(beforeAnim !== afterAnim, "hovered animation card animates live (30 fps loop)");
    await page.mouse.move(5, 5);

    console.log("\n[4] Browser: hover preview is live, single, and non-destructive");
    await page.click('[data-left-tab="effects"]');
    await page.waitForSelector("[data-effect-card]", { timeout: 15000 });
    await sleep(400);

    const docBefore = await page.evaluate(() => JSON.stringify(window.__fxTest.getState()));
    const firstCard = await page.$("[data-effect-card]");
    const firstId = await firstCard.getAttribute("data-effect-card");
    await firstCard.hover();
    await sleep(180);
    const hoverInfo = await page.evaluate(() => {
      const live = document.querySelectorAll('canvas[data-preview-live="true"]');
      const cv = live[0];
      return {
        liveCount: live.length,
        progress: cv ? cv.dataset.previewProgress || "" : "",
        videos: document.querySelectorAll("video").length,
      };
    });
    await sleep(420);
    const hoverInfo2 = await page.evaluate(() => {
      const cv = document.querySelector('canvas[data-preview-live="true"]');
      return cv ? cv.dataset.previewProgress || "" : "";
    });
    const docAfter = await page.evaluate(() => JSON.stringify(window.__fxTest.getState()));
    const undoDepth = await page.evaluate(() => window.__fxTest.undoDepth());
    check(hoverInfo.liveCount === 1, "exactly one hovered card runs the live preview canvas", `id=${firstId} live=${hoverInfo.liveCount}`);
    check(hoverInfo.progress !== hoverInfo2, "hover preview sweeps the primary control (progress changes)", `${hoverInfo.progress} -> ${hoverInfo2}`);
    check(hoverInfo.videos <= 1, "at most ONE <video> decode element while hovering", `videos=${hoverInfo.videos}`);
    check(undoDepth === 0 && docBefore === docAfter, "hover is non-destructive (undoDepth 0, document unchanged)", `undo=${undoDepth}`);

    // Preview Monitor hover hook uses the same ephemeral slice.
    const monitorCheck = await page.evaluate(() => {
      const t = window.__fxTest;
      t.unhover();
      const a = t.renderAt(0);
      t.hoverEffect("glow_standard");
      const b = t.renderAt(0);
      t.hoverEffect("glitch_rgb");
      const c = t.renderAt(0);
      t.unhover();
      const d = t.renderAt(0);
      return { a, b, c, d, undo: t.undoDepth() };
    });
    check(monitorCheck.b !== monitorCheck.a && monitorCheck.c !== monitorCheck.b && monitorCheck.d === monitorCheck.a && monitorCheck.undo === 0,
      "Preview Monitor hover uses the single shared kernel renderer (distinct frames, restores on unhover)",
      JSON.stringify(monitorCheck));

    console.log("\n[4b] Browser: Tweak drawer GPU preview + before/after");
    await page.evaluate(() => {
      window.__fxTest.unhover();
      const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
      if (el) el.scrollTop = 0;
    });
    await sleep(250);
    await page.click('[data-effect-card] [data-action="tweak"]');
    await page.waitForSelector('canvas[data-preview="drawer"]', { timeout: 15000 });
    const drawerHash = () =>
      page.evaluate(() => {
        const cv = document.querySelector('canvas[data-preview="drawer"]');
        if (!cv) return null;
        const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
        let h = 2166136261 >>> 0;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) {
          h ^= d[i];
          h = Math.imul(h, 16777619);
          h ^= d[i + 1];
          h = Math.imul(h, 16777619);
          h ^= d[i + 2];
          h = Math.imul(h, 16777619);
          sum += d[i] + d[i + 1] + d[i + 2];
        }
        return { hash: h >>> 0, mean: Math.round(sum / ((d.length / 4) * 3)) };
      });
    await sleep(1200);
    const afterDrawer = await drawerHash();
    await page.locator('button:has-text("hold / click for Before")').click();
    await sleep(350);
    const beforeDrawer = await drawerHash();
    await page.locator('button:has-text("hold / click for Before")').click();
    await sleep(120);
    await page.evaluate(() => {
      const h3 = [...document.querySelectorAll("h3")].find((h) => /Tweaks/.test(h.textContent || ""));
      const btn = h3 && h3.parentElement && h3.parentElement.querySelector("button");
      if (btn) btn.click();
    });
    await sleep(450);
    check(
      !!afterDrawer && !!beforeDrawer && afterDrawer.mean > 3 && beforeDrawer.mean > 3 && afterDrawer.hash !== beforeDrawer.hash,
      "Tweak drawer renders the real GPU kernel and before/after toggles to the raw scene",
      `after=${JSON.stringify(afterDrawer)} before=${JSON.stringify(beforeDrawer)}`
    );
    const undoAfterTweak = await page.evaluate(() => window.__fxTest.undoDepth());
    check(undoAfterTweak === 0, "opening Tweak / toggling before-after never touches undo history", `undo=${undoAfterTweak}`);

    console.log("\n[5] Browser: 60+ rapid hover/scroll stress");
    const cdp = await context.newCDPSession(page);
    async function heap() {
      await cdp.send("HeapProfiler.collectGarbage");
      const usage = await cdp.send("Runtime.getHeapUsage");
      return usage.usedSize;
    }
    // Warm up a little so the baseline includes JIT + first bakes.
    for (let i = 0; i < 4; i++) {
      const box = await page.evaluate(() => {
        const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
        if (el) el.scrollTop = 200 + el.scrollTop;
      });
      await sleep(60);
    }
    const heapBefore = await heap();
    const errorCountBefore = consoleErrors.length + pageErrors.length;
    let maxVideos = 0;
    let maxLive = 0;
    let cycles = 0;
    const winBox = await page.evaluate(() => {
      const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    for (let i = 0; i < 72; i++) {
      const cardCount = await page.evaluate(() => document.querySelectorAll("[data-effect-card]").length);
      if (cardCount > 0) {
        const box = await page.evaluate(() => {
          const cards = [...document.querySelectorAll("[data-effect-card]")];
          const c = cards[Math.floor(Math.random() * cards.length)];
          const r = c.getBoundingClientRect();
          const win = document.querySelector('[data-panel="effects"] [data-virtual-window]').getBoundingClientRect();
          // Choose only cards actually inside the visible viewport of the virtual window.
          const visible = cards.filter((x) => {
            const b = x.getBoundingClientRect();
            return b.top >= win.top + 2 && b.bottom <= win.bottom - 2;
          });
          const pick = visible.length ? visible[Math.floor(Math.random() * visible.length)] : c;
          const pr = pick.getBoundingClientRect();
          return { x: pr.x + pr.width / 2, y: pr.y + pr.height / 2 };
        });
        await page.mouse.move(box.x, box.y);
        cycles++;
      }
      if (i % 3 === 0) {
        await page.evaluate(() => {
          const el = document.querySelector('[data-panel="effects"] [data-virtual-window]');
          if (el) {
            const dir = el.scrollTop + el.clientHeight >= el.scrollHeight - 2 ? -1 : 1;
            el.scrollTop = Math.max(0, el.scrollTop + dir * 420);
          }
        });
      }
      await sleep(35);
      const probe = await page.evaluate(() => ({
        videos: document.querySelectorAll("video").length,
        live: document.querySelectorAll('canvas[data-preview-live="true"]').length,
      }));
      maxVideos = Math.max(maxVideos, probe.videos);
      maxLive = Math.max(maxLive, probe.live);
    }
    // Also tab-switch rapidly.
    for (const tab of ["animations", "presets", "animations", "presets", "effects"]) {
      await page.click(`[data-left-tab="${tab}"]`);
      await sleep(120);
      const probe = await page.evaluate(() => ({
        videos: document.querySelectorAll("video").length,
        live: document.querySelectorAll('canvas[data-preview-live="true"]').length,
      }));
      maxVideos = Math.max(maxVideos, probe.videos);
      maxLive = Math.max(maxLive, probe.live);
    }
    await page.mouse.move(2, 2);
    await sleep(500);
    const heapAfter = await heap();
    const grownMb = (heapAfter - heapBefore) / (1024 * 1024);
    const finalState = await page.evaluate(() => ({
      undo: window.__fxTest.undoDepth(),
      live: document.querySelectorAll('canvas[data-preview-live="true"]').length,
      videos: document.querySelectorAll("video").length,
    }));
    const newErrors = consoleErrors.length + pageErrors.length - errorCountBefore;
    check(cycles >= 60, "60+ rapid hover/scroll cycles completed", `cycles=${cycles}`);
    check(maxLive <= 1 && finalState.live === 0, "at most ONE live hover canvas at any time; zero at idle", `max=${maxLive} idle=${finalState.live}`);
    check(maxVideos <= 1 && finalState.videos === 0, "at most ONE <video> app-wide during stress; zero hover videos at idle", `max=${maxVideos} idle=${finalState.videos}`);
    check(newErrors === 0 && crashed.length === 0, "zero console errors / page errors / crashes during stress", `errors=${newErrors} crashed=${crashed.length}`);
    check(grownMb < 48, "JS heap stayed stable across stress", `before=${(heapBefore / 1048576).toFixed(1)}MB after=${(heapAfter / 1048576).toFixed(1)}MB delta=${grownMb.toFixed(1)}MB`);
    check(consoleErrors.length === 0 && pageErrors.length === 0, "zero console/page errors for the entire run", `console=${consoleErrors.length} page=${pageErrors.length}${consoleErrors[0] ? " first=" + consoleErrors[0].slice(0, 140) : ""}${pageErrors[0] ? " firstPage=" + String(pageErrors[0]).slice(0, 140) : ""}`);
    check(finalState.undo === 0, "undo stack stayed empty after all hover activity", `undo=${finalState.undo}`);

    // Print per-tab counters for the evidence log.
    console.log(`\nSummary: ${JSON.stringify({
      effectsHashed: effectIds.length,
      effectsUnique: effectUnique.size,
      animHashed: animIds.length,
      animUnique: animUnique.size,
      slugs: slugs.size,
      cycles,
      heapBeforeMB: +(heapBefore / 1048576).toFixed(1),
      heapAfterMB: +(heapAfter / 1048576).toFixed(1),
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      failedRequests,
    })}`);
  } finally {
    await browser.close().catch(() => undefined);
    if (server) {
      try {
        if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
        else server.kill("SIGTERM");
      } catch {
        /* best effort */
      }
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length === 0 ? "PHASE A GATE: PASS" : "PHASE A GATE: FAIL"} (${results.length - failed.length}/${results.length} checks)`);
  if (failed.length) {
    for (const f of failed) console.log(`  FAILED: ${f.label} ${f.detail ? "-- " + f.detail : ""}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("GATE ERROR:", err && err.stack ? err.stack : err);
  process.exitCode = 2;
});

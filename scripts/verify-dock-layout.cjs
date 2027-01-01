#!/usr/bin/env node
/**
 * Real rendered DOM, scroll, and interaction verification for INSANE-EFFECTS
 * using headless Chromium (Edge/Chrome via playwright-core) against `vite preview`:
 *  - 340x720 Compact Dock: zero horizontal overflow, real vertical scroll, zero WebGL/PreviewMonitor,
 *    working category tabs, search filter, clickable status diagnostic, and non-clipped Quick-Tweak sliders.
 *  - 210x44 Mini Pill Mode: unmounts card grid, single bar fits 210x44 with zero overflow, Expand restores Dock.
 *  - 1180x760 Studio Mode: lazy-loads StudioView cleanly and returns to Dock cleanly.
 */
const { chromium } = require("playwright-core");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PORT = 4179;
const URL = `http://127.0.0.1:${PORT}/`;

function findBrowser() {
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ];
  return candidates.find((p) => fs.existsSync(p));
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`vite preview did not respond at ${url} within ${timeoutMs}ms`);
}

let failures = 0;
function assert(name, ok, detail = "") {
  if (ok) {
    console.log(`  PASS  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failures++;
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

(async () => {
  const browserPath = findBrowser();
  if (!browserPath) {
    console.error("No Edge/Chrome executable found for playwright-core verification.");
    process.exit(1);
  }

  const server = spawn(
    process.platform === "win32" ? "cmd.exe" : "npx",
    process.platform === "win32"
      ? ["/c", "npx", "vite", "preview", "--port", String(PORT), "--strictPort", "--host", "127.0.0.1"]
      : ["vite", "preview", "--port", String(PORT), "--strictPort", "--host", "127.0.0.1"],
    { cwd: ROOT, stdio: "ignore", windowsHide: true }
  );

  let browser;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    await waitForServer(URL);
    browser = await chromium.launch({
      executablePath: browserPath,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu-sandbox"],
    });
    const context = await browser.newContext({ viewport: { width: 340, height: 720 } });
    const page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(URL, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="dock-root"]', { timeout: 10000 });

    // 1. 340x720 Compact Dock assertions
    const layout340 = await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="dock-scroll-container"]');
      const cards = document.querySelectorAll('[data-testid="effect-card"]');
      const canvases = document.querySelectorAll('canvas, [data-testid="preview-canvas"], [data-preview="card-canvas"]');
      const strip = document.querySelector('[data-testid="dock-category-strip"]');
      const activeTab = document.querySelector('[data-testid="dock-category-strip"] [data-active="true"]');
      return {
        docScrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        scrollerScrollH: scroller ? scroller.scrollHeight : 0,
        scrollerClientH: scroller ? scroller.clientHeight : 0,
        cardCount: cards.length,
        canvasCount: canvases.length,
        stripH: strip ? strip.getBoundingClientRect().height : 0,
        activeTabId: activeTab ? activeTab.getAttribute("data-view-tab") : null,
      };
    });

    assert("340x720 zero horizontal overflow", layout340.docScrollW <= layout340.innerW, `${layout340.docScrollW} <= ${layout340.innerW}`);
    assert("340x720 default tab is Viral", layout340.activeTabId === "viral", String(layout340.activeTabId));
    assert("340x720 renders focused Viral cards cleanly", layout340.cardCount >= 10 && layout340.cardCount < 100, `${layout340.cardCount} cards`);
    assert("Dock Mode mounts ZERO WebGL/PreviewMonitor canvases", layout340.canvasCount === 0, `${layout340.canvasCount} canvases`);
    assert("340x720 category strip is single-line", layout340.stripH > 0 && layout340.stripH <= 32, `${layout340.stripH}px`);
    assert("340x720 card container is vertically scrollable", layout340.scrollerScrollH > layout340.scrollerClientH, `scrollHeight=${layout340.scrollerScrollH} > clientHeight=${layout340.scrollerClientH}`);

    // Actually scroll the container and confirm scrollTop updates
    const scrolledTop = await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="dock-scroll-container"]');
      scroller.scrollTop = 300;
      return scroller.scrollTop;
    });
    assert("340x720 scrollTop actually moves on scroll", scrolledTop >= 200, `scrollTop=${scrolledTop}`);

    // 2. Diagnostic popover opens cleanly inside 340px
    await page.click('[data-testid="status-diagnostic-btn"]');
    const diagRect = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="status-diagnostic-popover"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width };
    });
    assert("Diagnostic popover fits inside 340px width", Boolean(diagRect && diagRect.left >= 0 && diagRect.right <= 340), JSON.stringify(diagRect));
    await page.click('[data-testid="status-diagnostic-btn"]');

    // 3. Click Gear on card -> Quick Tweak popover fits inside 340x720 & slider updates state
    const firstCard = page.locator('[data-testid="effect-card"]').first();
    await firstCard.hover();
    await firstCard.locator('[data-action="tune-effect"]').click();
    await page.waitForSelector('[data-testid="quick-tweak-popover"]');
    const tweakBox = await page.evaluate(() => {
      const r = document.querySelector('[data-testid="quick-tweak-popover"]').getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    assert("Quick-Tweak popover fits cleanly inside 340x720", tweakBox.left >= 0 && tweakBox.right <= 340 && tweakBox.bottom <= 720, JSON.stringify(tweakBox));

    await page.locator('[data-testid="tweak-intensity-slider"]').fill("1.25");
    const updatedPct = await page.locator('[data-testid="tweak-intensity-val"]').textContent();
    assert("Quick-Tweak slider updates displayed state", updatedPct === "125%", String(updatedPct));
    await page.click('[data-action="close-tweak"]');

    // 4. Category tab switching + search filter
    for (const tab of ["transitions", "overlays", "tools", "viral"]) {
      await page.click(`[data-view-tab="${tab}"]`);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      assert(`Tab '${tab}' fits 340px with zero horizontal overflow`, ov);
    }
    await page.fill('[data-testid="effects-search"]', "whip");
    const searchCount = await page.locator('[data-testid="effect-card"]').count();
    assert('Search "whip" filters cards cleanly', searchCount >= 5 && searchCount <= 25, `${searchCount} hits`);
    await page.fill('[data-testid="effects-search"]', "");

    // 5. 210x44 Mini Pill Mode
    await page.click('[data-action="collapse-pill"]');
    await page.setViewportSize({ width: 210, height: 44 });
    await page.waitForSelector('[data-testid="dock-pill-view"]');
    const pillCheck = await page.evaluate(() => ({
      cards: document.querySelectorAll('[data-testid="effect-card"]').length,
      wOk: document.documentElement.scrollWidth <= 210,
      hOk: document.documentElement.scrollHeight <= 44,
    }));
    assert("210x44 Mini Pill unmounts grid and fits 210x44", pillCheck.cards === 0 && pillCheck.wOk && pillCheck.hOk, JSON.stringify(pillCheck));

    await page.click('[data-action="expand-dock"]');
    await page.setViewportSize({ width: 340, height: 720 });
    await page.waitForSelector('[data-testid="dock-card-grid"]');
    assert("Expand restores Dock card grid", (await page.locator('[data-testid="effect-card"]').count()) > 0);

    // 6. 1180x760 Studio Mode lazy-load check
    await page.setViewportSize({ width: 1180, height: 760 });
    await page.click('[data-action="enter-studio"]');
    await page.waitForSelector('[data-testid="studio-topbar"]', { timeout: 10000 });
    const studioOk = await page.evaluate(() => ({
      wOk: document.documentElement.scrollWidth <= 1180,
      hasReturnDock: Boolean(document.querySelector('[data-action="return-dock"]')),
    }));
    assert("1180x760 Studio Mode renders cleanly", studioOk.wOk && studioOk.hasReturnDock, JSON.stringify(studioOk));

    assert("Zero runtime console errors", consoleErrors.length === 0, consoleErrors.join(" | "));
    assert("Zero uncaught page errors", pageErrors.length === 0, pageErrors.join(" | "));
  } finally {
    if (browser) await browser.close();
    try {
      if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      } else {
        server.kill();
      }
    } catch {
      /* ignore */
    }
  }

  console.log(failures === 0 ? "\nDOCK LAYOUT & INTERACTION AUDIT PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})();

// check-curves: verifies the FX curve models, catalog, and adaptive baker.
// Pure Node (no tsx dependency): compiles the TS modules via a tiny runtime
// loader using Node's built-in TypeScript stripping when available.
const path = require("path");
const fs = require("fs");
const os = require("os");
const { createRequire } = require("module");

function loadTsModule(root, file) {
  const req = createRequire(path.join(root, "package.json"));
  let esbuild;
  try {
    esbuild = req("esbuild");
  } catch {
    throw new Error("esbuild not found in node_modules; run npm install in INSANE-FX");
  }
  const out = esbuild.buildSync({
    entryPoints: [path.join(root, "src", "engine", file)],
    bundle: true,
    format: "cjs",
    platform: "node",
    write: false,
    logLevel: "silent",
  });
  const tmp = path.join(os.tmpdir(), `insane-fx-check-${file.replace(/[^a-z0-9]/gi, "_")}-${process.pid}.cjs`);
  fs.writeFileSync(tmp, out.outputFiles[0].text);
  try {
    return req(tmp);
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* temp cleanup best effort */
    }
  }
}

function fail(msg) {
  console.error("[FAIL] " + msg);
  process.exitCode = 1;
}

function assert(cond, msg) {
  if (!cond) fail(msg);
}

function near(a, b, eps, msg) {
  assert(Math.abs(a - b) <= eps, `${msg}: expected ${b}, got ${a}`);
}

(async () => {
  const root = path.resolve(__dirname, "..");
  const models = loadTsModule(root, "curveModels.ts");
  const catalog = loadTsModule(root, "curveCatalog.ts");
  const baker = loadTsModule(root, "keyframeBaker.ts");

  // 1. Catalog size and family split.
  const curves = catalog.INSANE_CURVES;
  const classic = catalog.curvesByFamily("classic");
  const dynamic = catalog.curvesByFamily("dynamic");
  assert(curves.length === 44, `catalog must contain 44 curves, got ${curves.length}`);
  assert(classic.length === 23, `23 classic curves, got ${classic.length}`);
  assert(dynamic.length === 21, `21 dynamic curves, got ${dynamic.length}`);
  const ids = new Set(curves.map((c) => c.id));
  assert(ids.size === curves.length, "curve ids must be unique");

  let bad = 0;
  for (const c of curves) {
    const f0 = models.sampleCurve(c, 0);
    const f1 = models.sampleCurve(c, 1);
    if (Math.abs(f0) > 1e-6) {
      fail(`${c.id}: f(0) must be ~0, got ${f0}`);
      bad++;
    }
    if (Math.abs(f1 - 1) > 1e-6) {
      fail(`${c.id}: f(1) must be ~1, got ${f1}`);
      bad++;
    }
    for (let i = 0; i <= 20; i++) {
      const v = models.sampleCurve(c, i / 20);
      if (!Number.isFinite(v)) {
        fail(`${c.id}: non-finite sample at ${i / 20}`);
        bad++;
        break;
      }
    }
  }
  assert(bad === 0, `${bad} curve endpoint/sample violations`);

  // 2. Bezier default is monotonic and anchored.
  let prev = -Infinity;
  for (let i = 0; i <= 100; i++) {
    const v = models.sampleCurve("bezier", i / 100);
    assert(v + 1e-6 >= prev, `default bezier must be monotonic at ${i}`);
    prev = v;
  }
  near(models.sampleCurve("bezier", 0.5), 0.5, 1e-3, "symmetric default bezier midpoint");

  // 3. Steps model: final step equals 1; hold semantics.
  near(models.sampleCurve({ model: "steps", params: { steps: 4 }, tags: [] }, 0.24), 0, 1e-9, "steps 4 at 0.24");
  near(models.sampleCurve({ model: "steps", params: { steps: 4 }, tags: [] }, 0.26), 0.25, 1e-9, "steps 4 at 0.26");
  near(models.sampleCurve({ model: "steps", params: { steps: 4 }, tags: [] }, 1), 1, 1e-9, "steps 4 at 1");

  // 4. Elastic/wave overshoot and end at exactly 1; bounce stays <= 1 and settles.
  for (const id of ["insane-spring-wild", "insane-wave-ripple"]) {
    const c = catalog.CURVE_BY_ID[id];
    assert(!!c, `missing curve ${id}`);
    near(models.sampleCurve(c, 1), 1, 1e-9, `${id} end`);
    let max = 0;
    for (let i = 0; i <= 400; i++) max = Math.max(max, models.sampleCurve(c, i / 400));
    assert(max > 1.0, `${id} should overshoot (max=${max})`);
  }
  {
    const c = catalog.CURVE_BY_ID["insane-bounce-drop"];
    assert(!!c, "missing curve insane-bounce-drop");
    near(models.sampleCurve(c, 0), 0, 1e-9, "bounce start");
    near(models.sampleCurve(c, 1), 1, 1e-9, "bounce end");
    let max = 0;
    let minAfterPeak = Infinity;
    let seenOne = false;
    for (let i = 0; i <= 400; i++) {
      const v = models.sampleCurve(c, i / 400);
      max = Math.max(max, v);
      if (v > 0.999) seenOne = true;
      else if (seenOne) minAfterPeak = Math.min(minAfterPeak, v);
    }
    assert(max <= 1 + 1e-9, `bounce must not overshoot 1 (max=${max})`);
    assert(minAfterPeak < 0.999, `bounce must rebound after first landing (min=${minAfterPeak})`);
  }

  // 5. Adaptive bake: standard ease yields ~<=15 keys @60f; elastic/bounce more.
  const ease = catalog.CURVE_BY_ID["classic-ease-in-out"];
  const rEase = baker.bakeCurve(ease, undefined, { instanceId: "i1", property: "opacity", durationFrames: 60, fps: 30 }, false);
  assert(rEase.keys.length >= 3 && rEase.keys.length <= 15, `ease keys=${rEase.keys.length} expected <=15`);
  assert(rEase.keys.length <= 61, "key cap 61");
  assert(rEase.keys[0].frame === 0 && rEase.keys[rEase.keys.length - 1].frame === 60, "endpoints present");
  assert(rEase.tag === "insane.curve:i1:opacity", `tag=${rEase.tag}`);
  assert(rEase.keys.every((k) => k.interp === "linear"), "baked keys linear");
  assert(rEase.keys.every((k) => k.tag === rEase.tag), "baked keys tagged");

  const wild = catalog.CURVE_BY_ID["insane-spring-wild"];
  const rElastic = baker.bakeCurve(wild, undefined, { instanceId: "i1", property: "scale", durationFrames: 60, fps: 30 }, false);
  assert(rElastic.keys.length > rEase.keys.length, `elastic keys=${rElastic.keys.length} should exceed ease`);
  assert(rElastic.keys.length <= 61, "elastic key cap 61");

  // 6. Anti-overshoot clamp for position/anchor even when guard requested false.
  const rPos = baker.bakeCurve(wild, undefined, { instanceId: "i1", property: "position", durationFrames: 60, fps: 30 }, false);
  assert(rPos.overshootClamped === true, "position bake must report overshootClamped");
  for (const k of rPos.keys) {
    if (k.value < -1e-9 || k.value > 1 + 1e-9) fail(`position key out of [0,1]: ${k.value}`);
  }
  const rOpacity = baker.bakeCurve(wild, undefined, { instanceId: "i1", property: "opacity", durationFrames: 60, fps: 30 }, false);
  assert(rOpacity.overshootClamped === false, "opacity bake keeps overshoot");
  assert(rOpacity.keys.some((k) => k.value > 1.0001 || k.value < -0.0001), "opacity keys should overshoot");

  // 7. Tag replace is idempotent and preserves hand keys.
  const existing = [
    { id: "hand", frame: 10, value: 50, interp: "linear" },
    { id: "old1", frame: 5, value: 0.2, interp: "linear", tag: rEase.tag },
    { id: "old2", frame: 40, value: 0.8, interp: "linear", tag: rEase.tag },
  ];
  let keySeq = 0;
  const makeKey = (k) => ({ id: `b${keySeq++}`, frame: k.frame, value: k.value, interp: k.interp, tag: k.tag });
  const once = baker.replaceTaggedKeys(existing, rEase, makeKey);
  assert(once.some((k) => k.id === "hand"), "hand key preserved");
  assert(!once.some((k) => k.id === "old1" || k.id === "old2"), "old tagged keys replaced");
  assert(once.filter((k) => k.tag === rEase.tag).length === rEase.keys.length, "new keys inserted");
  const twice = baker.replaceTaggedKeys(once, rEase, makeKey);
  assert(twice.length === once.length, `replace idempotent: ${twice.length} vs ${once.length}`);
  assert(twice.filter((k) => k.tag === rEase.tag).length === rEase.keys.length, "replace idempotent count");

  // 8. Closest native ease is labelled "(closest)" and never claims exactness.
  const match = baker.closestNativeEase(ease);
  assert(match.label.endsWith("(closest)"), `label=${match.label}`);
  assert(match.rmse >= 0 && Number.isFinite(match.rmse), "rmse finite");
  assert(models.nativeBezierFor(ease) !== null, "bezier curve has native handles");
  assert(models.nativeBezierFor(wild) === null, "elastic has no exact native bezier");

  // 9. Speed samples normalized to peak 1.
  const speeds = models.curveSpeedSamples(ease, 16);
  const peak = Math.max(...speeds.map((v) => Math.abs(v)));
  near(peak, 1, 1e-6, "speed peak normalised");

  if (process.exitCode) {
    console.error("check-curves FAILED");
  } else {
    console.log(`check-curves: OK (${curves.length} curves, ease keys=${rEase.keys.length}, elastic keys=${rElastic.keys.length})`);
  }
})().catch((err) => {
  console.error("[FAIL] unexpected error:", err);
  process.exit(1);
});

// The learned databox: src/databox_model.mjs, databox_fit.mjs, the study's Learned lane and the
// Tradovate databox's Learned row.   node test/databox_learned.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { features, fitLabels, learnedCodes, setDataboxModel, MODEL_WARMUP, D } from "../src/databox_model.mjs";
import { runFit, exportToIndicator, indicatorBlock } from "../databox_fit.mjs";
import { validLabels } from "../src/databox_routes.mjs";
import { STUDIES, computeStudy, resolveStudy } from "../src/studies.mjs";
import { sliceBars } from "../src/resample.mjs";
import { verify } from "../research/verify_learned_row.mjs";
import { readIndicator, indicatorFile } from "../tradovate/mock/library.mjs";

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; failures.push(`${name}: ${e.message}`); console.log(`  FAIL ${name}\n         ${e.message}`); }
}
const ok = (c, m) => { if (!c) throw new Error(m); };

// a seeded walk of 1-minute bars over whole sessions, with trends that come and go, as typed arrays
function market(days = 12, seed = 7) {
  const per = 1380, n = days * per, r = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const b = { ts: new Float64Array(n), open: new Float32Array(n), high: new Float32Array(n), low: new Float32Array(n), close: new Float32Array(n), volume: new Float32Array(n), tday: new Int32Array(n), ctMin: new Int16Array(n), count: n };
  let price = 20000, drift = 0; const t0 = Date.UTC(2026, 0, 4, 23);   // 17:00 CT
  for (let i = 0; i < n; i++) {
    if (i % 90 === 0) drift = (r() - 0.5) * 3;
    const o = price, c = Math.round((o + drift + (r() - 0.5) * 10) * 4) / 4, h = Math.max(o, c) + Math.round(r() * 8) / 4, l = Math.min(o, c) - Math.round(r() * 8) / 4;
    const d = Math.floor(i / per);
    b.ts[i] = t0 + d * 86400000 + (i % per) * 60000; b.open[i] = o; b.high[i] = h; b.low[i] = l; b.close[i] = c; b.volume[i] = 50 + Math.floor(r() * 500);
    b.tday[i] = 20457 + d; b.ctMin[i] = (17 * 60 + (i % per)) % 1440; price = c;
  }
  return b;
}
const B = market();

t("features are causal: a bar's features never change when later bars arrive", () => {
  const F = features(B);
  for (const cut of [2000, 5000, 9000]) {
    const G = features(sliceBars(B, 0, cut));
    for (let i = 0; i < cut; i++) for (let j = 0; j < D; j++) if (G[i * D + j] !== F[i * D + j]) throw new Error(`bar ${i} feature ${j} changed after the cut at ${cut}`);
  }
});

// labels that follow a rule the features can see: the last 15 minutes' move, up = Long, down = Short
function ruleLabels(bars, every = 120, len = 20) {
  const L = [];
  for (let i = MODEL_WARMUP + 40; i + len < bars.count; i += every) {
    const mv = bars.close[i] - bars.close[i - 15];
    if (Math.abs(mv) < 6) continue;
    L.push({ from: bars.ts[i], to: bars.ts[i], code: mv > 0 ? 1 : 3 });
  }
  return L;
}
t("a rule the features can see is learned, and holds on labels it was not shown", () => {
  const m = runFit({ labels: ruleLabels(B, 37), bars: B });
  ok(m.report.inSample > 0.9, `in-sample ${m.report.inSample}`);
  ok(m.report.heldOut > 0.85, `held out ${m.report.heldOut}`);
});
t("random labels are not: held out sits near chance, well under in-sample", () => {
  let s = 99; const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const L = ruleLabels(B, 37).map((l) => ({ ...l, code: r() < 0.5 ? 1 : 3 }));
  const m = runFit({ labels: L, bars: B });
  ok(m.report.heldOut < 0.65, `held out ${m.report.heldOut}`);
  ok(m.report.inSample > m.report.heldOut, "in-sample should beat held out on noise");
});
t("one reading only is refused with a clear message", () => {
  let msg = ""; try { runFit({ labels: [{ from: B.ts[MODEL_WARMUP + 10], to: B.ts[MODEL_WARMUP + 50], code: 1 }], bars: B }); } catch (e) { msg = e.message; }
  ok(/two different readings/.test(msg), msg || "accepted");
});
t("labels are checked before they are saved", () => {
  for (const bad of [null, [{ from: 2, to: 1, code: 1 }], [{ from: 1, to: 2, code: 7 }], [{ from: "x", to: 2, code: 1 }]]) {
    let threw = false; try { validLabels(bad); } catch { threw = true; }
    ok(threw, `accepted ${JSON.stringify(bad)}`);
  }
  ok(validLabels([{ from: 1, to: 2, code: "3" }])[0].code === 3, "a code as text should read");
});
t("the databox study draws a Learned lane only with a model, and only on 1-minute bars", () => {
  const D0 = STUDIES.databox, p = Object.fromEntries(D0.params.map((q) => [q.key, q.default]));
  setDataboxModel(null);
  ok(D0.compute(B, p).lanes.length === 2, "no model: two lanes");
  const m = runFit({ labels: ruleLabels(B, 37), bars: B });
  setDataboxModel(m);
  const lanes = D0.compute(B, p).lanes;
  ok(lanes.length === 3 && lanes[2].name === "Learned", "with a model: a third lane, Learned");
  ok(lanes[2].states[lanes[2].codes[B.count - 1]], "its last reading names a state");
  ok(D0.compute(B, { ...p, learned: "off" }).lanes.length === 2, "off: two lanes");
  ok(D0.compute({ ...B, tfMin: 5 }, p).lanes.length === 2, "5-minute bars: no Learned lane");
  setDataboxModel(null);
});
t("a new model is drawn at once: cached study results made with the old one are not reused", () => {
  const st = resolveStudy({ type: "databox", tf: 1 }), lanes = () => computeStudy(B, st, 1, B).out.lanes;
  setDataboxModel(null);
  ok(lanes().length === 2, "no model yet: two lanes");
  const m1 = runFit({ labels: ruleLabels(B, 37), bars: B });
  setDataboxModel(m1);
  ok(lanes().length === 3, "after the first fit: the Learned lane");
  const flip = { ...m1, W: m1.W.slice().reverse() };   // Long and Short swapped
  setDataboxModel(flip);
  const c1 = learnedCodes(B, m1), c2 = lanes()[2].codes;
  let same = 0; for (let i = MODEL_WARMUP; i < B.count; i++) if (c1[i] === c2[i]) same++;
  ok(same < (B.count - MODEL_WARMUP) * 0.2, "the lane still shows the old model");
  setDataboxModel(null);
  ok(lanes().length === 2, "model removed: two lanes again");
});
t("the Tradovate databox's Learned row reads every bar as the lab does", () => {
  const m = runFit({ labels: ruleLabels(B, 37), bars: B }), r = verify(B, m);
  ok(r.bars > 5000 && r.same === r.bars, `${r.same} of ${r.bars} the same; first ${JSON.stringify(r.diff[0])}`);
});
t("a random five-reading model too (every reading exercised)", () => {
  let s = 5; const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 - 0.5; };
  const m = { classes: [1, 2, 3, 4, 5], smooth: 5, mean: Array(D).fill(0), sd: Array(D).fill(1), W: Array.from({ length: 5 }, () => Array.from({ length: D + 1 }, () => 2 * r())) };
  const v = verify(B, m);
  ok(v.same === v.bars, `${v.same} of ${v.bars}; first ${JSON.stringify(v.diff[0])}`);
  ok(Object.keys(v.readings).length >= 4, `readings ${JSON.stringify(v.readings)}`);
});
t("the fit writes its model into the indicator's block, and nothing else changes", () => {
  const src = readIndicator("emaMacdDatabox").source, tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dbx-")), "emaMacdDatabox.js");
  fs.writeFileSync(tmp, src);
  const m = runFit({ labels: ruleLabels(B, 37), bars: B });
  ok(exportToIndicator(m, tmp), "no block found");
  const out = fs.readFileSync(tmp, "utf8"), re = /\/\/ <learned-model>[^\n]*\n[\s\S]*?\/\/ <\/learned-model>/;
  ok(out.includes(indicatorBlock(m)), "the block is the model");
  ok(out.replace(re, "") === src.replace(re, ""), "something outside the block changed");
  ok(exportToIndicator(m, tmp) && fs.readFileSync(tmp, "utf8") === out, "writing twice should give the same file");
});
t("the indicator as kept in the repo carries no model or a valid one", () => {
  const src = readIndicator("emaMacdDatabox").source, m = /const LEARNED = (.*);/.exec(src);
  ok(m, "no LEARNED line");
  const v = JSON.parse(m[1]);
  ok(v === null || (Array.isArray(v.W) && v.W.length === v.classes.length && v.W.every((w) => w.length === D + 1)), "malformed model");
  ok(fs.existsSync(indicatorFile("emaMacdDatabox")), "file");
});

console.log(`\n${"=".repeat(64)}\n  ${pass} passed, ${fail} failed`);
if (fail) { console.log("\nFailures:"); for (const f of failures) console.log("  - " + f); }
console.log("=".repeat(64));
process.exit(fail ? 1 : 0);

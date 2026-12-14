// The Tradovate databox's Learned row against the lab's learned databox, bar by bar.
//
//   node --max-old-space-size=8192 research/verify_learned_row.mjs [--from 2026-01-01] [--to 2026-11-01] [--model data/databox_model.json]
//
// The indicator file (TradingCustomIndicators/tradovate/emaMacdDatabox.js) is run through the lab's mock of
// Tradovate's runtime with a model put in its LEARNED block, and each bar's Learned reading is set beside the
// lab's (src/databox_model.mjs learnedCodes) on the same 1-minute bars. With no --model, a random model with
// all five readings, so every reading is exercised. Bars inside the features' warm-up are skipped.

import fs from "node:fs";
import { loadBars } from "../src/data.mjs";
import { sliceBars, indexAtOrAfter } from "../src/resample.mjs";
import { learnedCodes, MODEL_WARMUP, D } from "../src/databox_model.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import { loadIndicator, Run } from "../tradovate/mock/runtime.mjs";
import { loadTools, readIndicator } from "../tradovate/mock/library.mjs";
import { indicatorBlock } from "../databox_fit.mjs";

const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const FROM = Date.parse(arg("--from", "2026-01-01")), TO = Date.parse(arg("--to", "2026-11-01"));
let model;
if (arg("--model", "")) model = JSON.parse(fs.readFileSync(arg("--model"), "utf8"));
else {
  const r = mulberry32(20261214), g = () => (r() - 0.5) * 2;
  model = { classes: [1, 2, 3, 4, 5], smooth: 3, mean: Array.from({ length: D }, () => 0), sd: Array.from({ length: D }, () => 1 + r()), W: Array.from({ length: 5 }, () => Array.from({ length: D + 1 }, g)) };
}

export function verify(bars, m) {
  const src = readIndicator("emaMacdDatabox").source, re = /(\/\/ <learned-model>[^\n]*\n)[\s\S]*?(\/\/ <\/learned-model>)/;
  if (!re.test(src)) throw new Error("the indicator has no <learned-model> block");
  const BOX = loadIndicator(src.replace(re, (_, a, z) => a + indicatorBlock({ ...m, report: {} }) + "\n" + z), loadTools());
  const run = new Run(BOX, { minutes: 1, check: false }), map = run.calc.map.bind(run.calc), n = bars.close.length, tv = new Int8Array(n);
  run.calc.map = (d, i) => { const out = map(d, i), S = run.calc.st[i]; tv[i] = S && S.lr ? S.lr.code : -1; return out; };
  run.compute(Array.from({ length: n }, (_, i) => ({ ts: bars.ts[i], o: bars.open[i], h: bars.high[i], l: bars.low[i], c: bars.close[i], v: bars.volume[i], td: bars.tday[i], ct: bars.ctMin[i] })));
  const lab = learnedCodes(bars, m);
  let same = 0, n2 = 0; const diff = [], seen = new Map();
  for (let i = MODEL_WARMUP; i < n; i++) { n2++; if (tv[i] === lab[i]) same++; else if (diff.length < 10) diff.push({ i, ts: new Date(bars.ts[i]).toISOString(), tv: tv[i], lab: lab[i] }); seen.set(lab[i], (seen.get(lab[i]) || 0) + 1); }
  return { bars: n2, same, diff, readings: Object.fromEntries(seen) };
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}` || process.argv[1].endsWith("verify_learned_row.mjs")) {
  const { bars } = loadBars("data/mnq_1m_beta.bin");
  const a = Math.max(0, indexAtOrAfter(bars.ts, FROM) - MODEL_WARMUP), z = indexAtOrAfter(bars.ts, TO);
  const r = verify(sliceBars(bars, a, z), model);
  console.log(`Learned row, indicator vs lab: ${r.same.toLocaleString()} of ${r.bars.toLocaleString()} bars the same (${((100 * r.same) / r.bars).toFixed(4)}%); readings seen ${JSON.stringify(r.readings)}`);
  if (r.diff.length) { console.log("first differences:", r.diff); process.exitCode = 1; }
}

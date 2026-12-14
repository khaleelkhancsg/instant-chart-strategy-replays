// Recalculate the learned databox from the labels made on the chart.
//
//   npm run databox:fit            (or: node databox_fit.mjs [--labels data/databox_labels.json] [--out data/databox_model.json])
//
// Reads every label (data/databox_labels.json: [{from, to, code}], bar times in ms, codes 1 Long,
// 2 Potentially short, 3 Short, 4 Potentially long, 5 Neutral), builds the model's features on the
// 1-minute bars around each one (data/mnq_1m_beta.bin, with the warm-up the features need), fits
// src/databox_model.mjs's model to all of them, and writes data/databox_model.json, which the chart
// and the server read. Prints how well it matches: on the labels it was fitted to, on labels held
// out of the fit, and what the box's own 1m rows read on the same bars.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBars } from "./src/data.mjs";
import { sliceBars, indexAtOrAfter } from "./src/resample.mjs";
import { ema, macd } from "./src/indicators.mjs";
import { databoxRow } from "./src/studies.mjs";
import { features, fitLabels, MODEL_WARMUP, CODE_NAMES } from "./src/databox_model.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const LABELS = path.resolve(HERE, arg("--labels", "data/databox_labels.json")), OUT = path.resolve(HERE, arg("--out", "data/databox_model.json"));
const FILE = path.resolve(HERE, arg("--file", "data/mnq_1m_beta.bin")), JSON_OUT = args.includes("--json");
// the Tradovate databox, whose Learned row reads the model from a block in its own source
const INDICATOR = path.resolve(HERE, arg("--indicator", "../TradingCustomIndicators/tradovate/emaMacdDatabox.js"));

// The model as the indicator's LEARNED block (full precision, so the two read every bar alike).
export function indicatorBlock(m) {
  const keep = { classes: m.classes, smooth: m.smooth, mean: m.mean, sd: m.sd, W: m.W, fitted: m.report && m.report.fitted, labels: m.report && m.report.labels };
  return `const LEARNED = ${JSON.stringify(keep)};`;
}
// Writes the model into the indicator's source, between its <learned-model> markers. Returns false if
// the file has no such block (an older copy).
export function exportToIndicator(m, file) {
  if (!fs.existsSync(file)) return false;
  const src = fs.readFileSync(file, "utf8"), nl = src.includes("\r\n") ? "\r\n" : "\n";
  const re = /(\/\/ <learned-model>[^\n]*\n)[\s\S]*?(\/\/ <\/learned-model>)/;
  if (!re.test(src)) return false;
  fs.writeFileSync(file, src.replace(re, (_, a, z) => a + indicatorBlock(m) + nl + z));
  return true;
}

export function runFit({ labels, bars }) {
  const L = labels.filter((l) => Number.isFinite(l.from) && Number.isFinite(l.to) && CODE_NAMES[l.code] && l.to >= l.from).map((l, k) => ({ ...l, k }));
  if (!L.length) throw new Error("no labels yet: pick the label tool on the chart and drag across a stretch of the databox");
  // stretches of bars: each label with its warm-up, merged where they meet
  const spans = L.map((l) => ({ a: Math.max(0, indexAtOrAfter(bars.ts, l.from) - MODEL_WARMUP), z: Math.min(bars.count, indexAtOrAfter(bars.ts, l.to + 1)), labels: [l] }))
    .filter((s) => s.z > s.a).sort((p, q) => p.a - q.a);
  const merged = [];
  for (const s of spans) { const last = merged[merged.length - 1]; if (last && s.a <= last.z) { last.z = Math.max(last.z, s.z); last.labels.push(...s.labels); } else merged.push({ ...s }); }
  const slices = [], base = { n: 0, ema: 0, macd: 0, side: 0 };
  for (const s of merged) {
    const b = sliceBars(bars, s.a, s.z), n = s.z - s.a, F = features(b), code = new Int8Array(n), from = new Int32Array(n).fill(-1);
    // later labels win where labels overlap
    for (const l of s.labels.sort((p, q) => p.k - q.k)) for (let i = 0; i < n; i++) if (b.ts[i] >= l.from && b.ts[i] <= l.to) { code[i] = l.code; from[i] = l.k; }
    const rows = []; for (let i = MODEL_WARMUP; i < n; i++) if (code[i]) rows.push({ i, code: code[i], label: from[i] });
    // the box's own 1m rows at their defaults, for comparison
    const e12 = ema(b.close, 12), e26 = ema(b.close, 26), gap = new Float64Array(n); for (let i = 0; i < n; i++) gap[i] = e12[i] - e26[i];
    const er = databoxRow(gap, "speed"), mr = databoxRow(macd(b.close, 12, 26, 9).hist, "shrink"), side = (c) => (c === 1 || c === 2 ? 1 : c === 3 || c === 4 ? -1 : 0);
    for (const r of rows) { base.n++; if (er[r.i] === r.code) base.ema++; if (mr[r.i] === r.code) base.macd++; const want = side(r.code); if (want && side(er[r.i]) === want && side(mr[r.i]) === want) base.side++; }
    if (rows.length) slices.push({ F, rows });
  }
  if (!slices.length) throw new Error("the labels fall outside the bars held (data/mnq_1m_beta.bin)");
  const model = fitLabels(slices, L);
  model.report.box = { bars: base.n, emaRowExact: base.ema / base.n, macdRowExact: base.macd / base.n, bothRowsSide: base.side / Math.max(1, slices.flatMap((s) => s.rows).filter((r) => r.code !== 5).length) };
  return model;
}

export function reportText(m) {
  const r = m.report, pc = (x) => (Number.isFinite(x) ? (100 * x).toFixed(1) + "%" : "—");
  const lines = [
    `Learned databox: ${r.labels} labels, ${r.bars} labelled bars, readings ${r.classes.join(" / ")}; penalty ${m.lambda}, smoothed over ${m.smooth} bar${m.smooth > 1 ? "s" : ""}`,
    `  matches your labels on ${pc(r.inSample)} of the bars it was fitted to (each reading counted equally: ${pc(r.inSampleBalanced)})`,
    `  on labels held out of the fit (${r.heldOutGroups} groups, each fitted without it): ${r.heldOut == null ? "— (label at least two stretches with each reading to check this)" : `${pc(r.heldOut)} (each reading counted equally: ${pc(r.heldOutBalanced)})`}`,
    `  the box's own 1m rows on the same bars: EMA row exact ${pc(r.box.emaRowExact)}, MACD row exact ${pc(r.box.macdRowExact)}, both rows on the labelled side ${pc(r.box.bothRowsSide)}`,
    `  by reading: ${Object.entries(r.byClass).map(([k, v]) => `${k} ${pc(v.acc)} of ${v.n}`).join(", ")}`,
  ];
  if (r.heldOut != null && r.inSample - r.heldOut > 0.15) lines.push(`  ! it matches the labels it saw far better than ones it did not: it is memorising them; more labels, on other days, will tell`);
  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const labels = fs.existsSync(LABELS) ? JSON.parse(fs.readFileSync(LABELS, "utf8")) : [];
  const { bars } = loadBars(FILE);
  try {
    const model = runFit({ labels, bars });
    fs.writeFileSync(OUT + ".tmp", JSON.stringify(model));
    fs.renameSync(OUT + ".tmp", OUT);
    const exported = exportToIndicator(model, INDICATOR);
    const note = exported ? `\n  the Tradovate databox (${path.relative(HERE, INDICATOR)}) carries it now: re-import that file into Tradovate to see the Learned row there` : "";
    if (JSON_OUT) console.log(JSON.stringify({ ok: true, text: reportText(model) + note, report: model.report }));
    else console.log(reportText(model) + `\n  written to ${path.relative(HERE, OUT)}` + note);
  } catch (e) {
    if (JSON_OUT) console.log(JSON.stringify({ ok: false, error: e.message }));
    else { console.error(e.message); process.exitCode = 1; }
  }
}

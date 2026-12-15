// EMA support (and the VWAP-distance lean) on the shipped Donchians, judged on 2025 and 2026 only.
//
//   node --max-old-space-size=12288 research/donchian_ema_support.mjs            (per-trade table)
//   node --max-old-space-size=12288 research/donchian_ema_support.mjs --pass     (pass rates for the rules that hold)
//
// The person (2026-12-15): "2025-2026 matters more than previous years anyway, so where can it help within those 2 years?
// does EMA support also help with donchian, test that".
//
// Written before any run. Trades: the three shipped set-ups as shipped (25K donchian_1250, 25K donchian_shipped, 50K
// donchian_shipped), 1 tick a side + $0.75 a side, data/mnq_1m_beta.bin, entries in RTH. Outcome: net $ a trade per
// contract. Readings from the last CLOSED 1-minute bar before the entry (the 5-minute ones from the last closed 5-minute
// bar), for EMA 9, 21, 50, 100, 200 on 1m and on 5m:
//   side   price on the trade's side of the EMA (a long above it): the EMA under price as support
//   dist   (price - EMA) / 1m ATR 14, signed to the trade
//   held   in the last 30 minutes price touched the EMA (a long's low reached it) and every close stayed on the trade's
//          side: support tested and held
// (Readings are taken at the signal bar's close, where a gate decides; a stop entry may fill later.)
// Each rule skips the group (side / held: yes or no; dist: a third, cut on the learning year) that did worst in the
// learning year. It HOLDS only if (1) learned on 2025, skipping in 2026 gains at permutation p <= 0.05, and (2) the same
// group is the one to skip when learned on 2026, gaining in 2025. 30 readings x 3 set-ups = 90 rules: luck gives about
// 4.5 at step (1). The VWAP-distance lean from donchian_context.mjs is carried along as a 91st (reference) row per book.
// --pass: every rule that holds, and the VWAP-distance skip, run through the engine as a gate (sizeMult 0 at the signal,
// so the signal still flips as a gate's would), pass rates on the 90-day clock in 2025 and in 2026 against as shipped.

// RESULT (2026-12-15; research/donchian_ema_support*.txt, research/donchian_vwapdist_control.txt):
// - EMA support: 0 of 90 rules pass step (1) (luck gives 4.5). Price's side of EMA 9-200 on 1m or 5m, its distance, and a
//   tested-and-held touch in the last 30 minutes say nothing about which Donchian trade does better, in either year.
// - The VWAP-distance skip (readings at the signal bar; group and cut from 2025), through the engine, 90-day pass %:
//   25K donchian_1250 2025 45.5 -> 67.9 (cut fitted here), 2026 57.9 -> 66.7, held back 43.6 -> 71.8; random skips of
//   the same 31% of signals: 37.0 / 48.7 / 49.3 (0, 0 and 2 of 40 as high). 25K donchian_shipped 43.6 -> 24.4 /
//   34.1 -> 45.8 / 43.6 -> 55.1; 50K donchian_shipped (2025 picks the low third) 44.9 -> 41.1 / 37.4 -> 13.6 / 56.4 -> 21.8.
//   It helps donchian_1250 only; vwapDist was picked after seeing 2026 (donchian_context.mjs), and the NQ 2010-2018
//   check of the same rule failed. A lead for a forward test, not a result.

import fs from "node:fs";
import { loadBars } from "../src/data.mjs";
import { rangeRun, gridStarts } from "../src/grid.mjs";
import { replayWindow, OUTCOME } from "../src/challenge.mjs";
import { indexAtOrAfter, resample } from "../src/resample.mjs";
import { atr, ema } from "../src/indicators.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import * as L from "../mcp/lab.mjs";

const args = process.argv.slice(2), PASS = args.includes("--pass");
const { bars } = loadBars("data/mnq_1m_beta.bin");
const DAY = 86400000, D = (s) => Date.parse(s + "T00:00:00Z"), LASTMS = bars.ts[bars.count - 1];
const BOOKS = [["25K donchian_1250", "donchian_1250", "1250"], ["25K donchian_shipped", "donchian_shipped", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]];
const Y = { 2025: [D("2025-01-01"), D("2026-01-01")], 2026: [D("2026-01-01"), D("2026-10-31")] };
const LENS = [9, 21, 50, 100, 200];

// ── per-minute readings ──
const n = bars.count, H = bars.high, Lo = bars.low, C = bars.close, CT = bars.ctMin, TD = bars.tday, V = bars.volume;
const A = atr(H, Lo, C, 14);
const E1 = Object.fromEntries(LENS.map((l) => [l, ema(C, l)]));
const b5 = resample(bars, 5), E5raw = Object.fromEntries(LENS.map((l) => [l, ema(b5.close, l)]));
// the last 5-minute bar closed by the end of 1-minute bar i (5m bar k spans [ts, ts+5min))
const map5 = new Int32Array(n).fill(-1);
for (let i = 0, k = -1; i < n; i++) { const end = bars.ts[i] + 60000; while (k + 1 < b5.close.length && b5.ts[k + 1] + 300000 <= end) k++; map5[i] = k; }
const vw = new Float64Array(n).fill(NaN);
{ let td = -1, sv = 0, spv = 0; for (let i = 0; i < n; i++) { if (TD[i] !== td) { td = TD[i]; sv = 0; spv = 0; } if (CT[i] < 510 || CT[i] >= 900) continue; const p = (H[i] + Lo[i] + C[i]) / 3, v = V[i] || 0; sv += v; spv += p * v; vw[i] = sv > 0 ? spv / sv : p; } }
const FEATS = [];
for (const tf of [1, 5]) for (const l of LENS) for (const kind of ["side", "dist", "held"]) FEATS.push(`${kind} EMA ${l} ${tf}m`);
FEATS.push("vwapDist (reference)");
function readings(i, d) {
  if (i < 40 || !(A[i] > 0) || CT[i] < 510 || CT[i] >= 900 || !Number.isFinite(vw[i])) return null;
  const r = {};
  for (const tf of [1, 5]) for (const l of LENS) {
    let e, held;
    if (tf === 1) {
      e = E1[l][i]; let touch = false, ok = true;
      for (let q = i - 29; q <= i; q++) { const eq = E1[l][q]; if (d > 0 ? Lo[q] <= eq : H[q] >= eq) touch = true; if (d > 0 ? C[q] < eq : C[q] > eq) ok = false; }
      held = touch && ok ? 1 : 0;
    } else {
      const k = map5[i]; if (k < 6) return null; e = E5raw[l][k]; let touch = false, ok = true;
      for (let q = k - 5; q <= k; q++) { const eq = E5raw[l][q]; if (d > 0 ? b5.low[q] <= eq : b5.high[q] >= eq) touch = true; if (d > 0 ? b5.close[q] < eq : b5.close[q] > eq) ok = false; }
      held = touch && ok ? 1 : 0;
    }
    r[`side EMA ${l} ${tf}m`] = d * (C[i] - e) > 0 ? 1 : 0;
    r[`dist EMA ${l} ${tf}m`] = (d * (C[i] - e)) / A[i];
    r[`held EMA ${l} ${tf}m`] = held;
  }
  r["vwapDist (reference)"] = (d * (C[i] - vw[i])) / A[i];
  return r;
}
// the trade's SIGNAL bar (not its fill: a stop entry can fill bars later), as the last closed 1-minute bar at its close
let BSTRAT = null;
const capture = (cfg) => { const s0 = cfg.s; return { ...cfg, s: { ...s0, compute(b, p) { BSTRAT = b; return s0.compute(b, p); } } }; };
const TFMS = 120000;
const sigIdx1m = (t) => indexAtOrAfter(bars.ts, BSTRAT.ts[t.sigIdx] + TFMS) - 1;

// ── tests ──
const mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN);
const f2 = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "-");
function permP(y, skip, draws = 5000, seed = 7) {
  const k = skip.filter(Boolean).length, all = mean(y), gain = mean(y.filter((_, j) => !skip[j])) - all;
  if (!k || k === y.length) return { gain: NaN, p: NaN, k };
  const r = mulberry32(seed), idx = y.map((_, j) => j); let ge = 0;
  for (let q = 0; q < draws; q++) { for (let j = idx.length - 1; j > 0; j--) { const z = Math.floor(r() * (j + 1)); [idx[j], idx[z]] = [idx[z], idx[j]]; } let s = 0; for (let j = k; j < idx.length; j++) s += y[idx[j]]; if (s / (idx.length - k) - all >= gain - 1e-9) ge++; }
  return { gain, p: ge / draws, k };
}
const isBin = (f) => !f.startsWith("dist") && !f.startsWith("vwapDist");
function groupsOf(f, learn) {
  if (isBin(f)) return { g: (x) => x, G: 2 };
  const s = learn.map((r) => r.c[f]).sort((a, b) => a - b), c = [s[Math.floor(s.length / 3)], s[Math.floor((2 * s.length) / 3)]];
  return { g: (x) => (x < c[0] ? 0 : x < c[1] ? 1 : 2), G: 3, cuts: c };
}
function learnApply(f, learn, test) {
  const { g, G, cuts } = groupsOf(f, learn), m = [...Array(G)].map((_, b) => mean(learn.filter((r) => g(r.c[f]) === b).map((r) => r.y)));
  const okm = m.map((v, b) => (learn.filter((r) => g(r.c[f]) === b).length >= 15 ? v : Infinity)), worst = okm.indexOf(Math.min(...okm));
  const tm = [...Array(G)].map((_, b) => mean(test.filter((r) => g(r.c[f]) === b).map((r) => r.y)));
  return { worst, cuts, learnMeans: m, testMeans: tm, ...permP(test.map((r) => r.y), test.map((r) => g(r.c[f]) === worst)) };
}

const table = {};
const cfgOf = async (s, ev) => L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday", windowDays: 90 } });
for (const [tag, s, ev] of BOOKS) {
  const cfg = await cfgOf(s, ev); if ((cfg.params.timeframeMin ?? cfg.s.timeframeMin) !== 2) throw new Error("expected a 2-minute book");
  const tr = rangeRun(bars, capture(cfg), Y[2025][0], LASTMS).filter((t) => t.entryTime < Y[2026][1]);
  const rows = []; for (const t of tr) { const c = readings(sigIdx1m(t), t.dir); if (c) rows.push({ c, y: t.pnl / t.contracts, yr: t.entryTime < Y[2025][1] ? 2025 : 2026 }); }
  const R5 = rows.filter((r) => r.yr === 2025), R6 = rows.filter((r) => r.yr === 2026);
  table[tag] = FEATS.map((f) => { const fw = learnApply(f, R5, R6), bw = learnApply(f, R6, R5); return { f, fw, bw, holds: fw.p <= 0.05 && fw.gain > 0 && bw.worst === fw.worst && bw.gain > 0 }; });
  if (!PASS) {
    console.log(`${tag}: RTH trades 2025 ${R5.length} ($${mean(R5.map((r) => r.y)).toFixed(2)} a contract), 2026 ${R6.length} ($${mean(R6.map((r) => r.y)).toFixed(2)})`);
    const lab = (f, w) => (isBin(f) ? (w ? "yes" : "no") : ["low", "mid", "high"][w]);
    for (const r of table[tag]) if (r.fw.p <= 0.10 || r.holds || r.f.startsWith("vwapDist"))
      console.log(`  ${r.f.padEnd(20)} skip ${lab(r.f, r.fw.worst).padEnd(4)} 2025 groups ${r.fw.learnMeans.map(f2).join(" / ")} -> 2026 ${r.fw.testMeans.map(f2).join(" / ")}  gain ${f2(r.fw.gain)} p ${r.fw.p.toFixed(3)} | learned on 2026: skip ${lab(r.f, r.bw.worst)}, 2025 gain ${f2(r.bw.gain)} p ${r.bw.p.toFixed(3)}${r.holds ? "  <-- HOLDS both ways" : ""}`);
    const s1 = table[tag].filter((r) => !r.f.startsWith("vwapDist") && r.fw.p <= 0.05 && r.fw.gain > 0).length, hb = table[tag].filter((r) => !r.f.startsWith("vwapDist") && r.holds).length;
    console.log(`  EMA rules: step (1) ${s1} of 30, hold both ways ${hb}\n`);
  }
}
if (!PASS) {
  const all = Object.values(table).flat().filter((r) => !r.f.startsWith("vwapDist"));
  console.log(`all set-ups: step (1) ${all.filter((r) => r.fw.p <= 0.05 && r.fw.gain > 0).length} of ${all.length} (luck about ${(0.05 * all.length).toFixed(1)}); hold both ways ${all.filter((r) => r.holds).length}`);
  fs.writeFileSync("research/donchian_ema_support.json", JSON.stringify({ run: new Date().toISOString(), table }, null, 1));
  process.exit(0);
}

// ── --pass: the rules that hold, and the VWAP-distance skip, as gates, through the engine ──
function calendar(trades, R, a, z) {
  let p = 0, nn = 0;
  for (const s of gridStarts(bars, 1, a, z)) { if (s + DAY > LASTMS) continue; const days = Math.min(90, Math.floor((LASTMS - s) / DAY)), r = replayWindow(trades, s, { ...R, windowDays: days }); if (r.outcome === OUTCOME.PASS) { p++; nn++; } else if (r.outcome === OUTCOME.FAIL || days >= 90) nn++; }
  return nn ? (100 * p) / nn : NaN;
}
function gated(cfg, f, worst, g) {
  const s0 = cfg.s;
  return { ...cfg, s: { ...s0, compute(b, p) {
    const o = s0.compute(b, p), N = b.close.length, sm = Float64Array.from(o.sizeMult || new Float64Array(N).fill(1));
    for (let k = 0; k < N; k++) {
      if (!o.sig[k]) continue;
      const i = indexAtOrAfter(bars.ts, b.ts[k] + TFMS) - 1;   // last closed 1m bar at the signal bar's close
      const c = readings(i, o.sig[k]); if (c && g(c[f]) === worst) sm[k] = 0;
    }
    return { ...o, sizeMult: sm };
  } } };
}
const PER = [["2025", Y[2025][0], D("2026-01-01")], ["2026", Y[2026][0], D("2026-10-01")], ["2026 to Jul 14", Y[2026][0], D("2026-07-15")], ["held back", D("2026-07-15"), D("2026-10-01")]];
console.log("Pass % on the 90-day clock: as shipped, and with each rule as a gate (cut and group learned on 2025)\n");
for (const [tag, s, ev] of BOOKS) {
  const cfg = await cfgOf(s, ev), base = rangeRun(bars, capture(cfg), Y[2025][0], LASTMS), B0 = BSTRAT;
  const show = (name, tr) => console.log(`  ${name.padEnd(34)} ${PER.map(([p, a, z]) => `${p} ${calendar(tr, cfg.rules, a, z).toFixed(1)}`).join(" | ")}  (${tr.filter((t) => t.entryTime >= Y[2025][0] && t.entryTime < Y[2026][1]).length} trades)`);
  console.log(tag); show("as shipped", base);
  const rules = table[tag].filter((r) => r.holds || r.f.startsWith("vwapDist"));
  for (const r of rules) {
    const cfg5 = await cfgOf(s, ev), rows5 = [];   // the groups as learned on 2025
    BSTRAT = B0; for (const t of base.filter((t) => t.entryTime < Y[2025][1])) { const c = readings(sigIdx1m(t), t.dir); if (c) rows5.push({ c, y: t.pnl / t.contracts }); }
    const { g } = groupsOf(r.f, rows5);
    show(`skip ${r.f} group ${r.fw.worst}`, rangeRun(bars, gated(cfg5, r.f, r.fw.worst, g), Y[2025][0], LASTMS));
  }
  console.log("");
}

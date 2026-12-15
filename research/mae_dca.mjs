// How far trades go against you before the target, and whether adding at that drawdown can be kept to the trades that
// recover.
//
//   node --max-old-space-size=12288 research/mae_dca.mjs
//
// The person (2026-12-15): "what is the average amount the trade goes into losses before hitting the profit target? is this
// different for those that hit stop loss? is there any differentiation factor, which would theoretically allow you to
// dollar cost average according to average losses before hitting TP, whilst preventing that same entry for those that have
// a higher % chance of completely hitting SL".
// - Book: the 60% loop's best 25K setting (research/pass60_best_90dv2.json, 1250|donchian_eff_rth: 1.25 ATR target, 5 ATR
//   stop, week-levels gate, stop after 2 losers), fixed lots, 1 tick, 2025-01-01 to 2026-10-30. Distances in the trade's
//   own ATR (the 2-minute ATR its bracket was set from).
// - 1. Each trade's worst point (MAE, engine's own, to the exit) by how it ended.
// - 2. For an add point d ATR against the entry: the trades that reached it, how they ended, and what one lot added there
//   (a limit at entry - d ATR, out with the trade, 1.25 points of costs) made.
// - 3. At the first 1-minute bar that reached d: what was visible (minutes since entry, speed, the bar's range and close,
//   relative volume, the RTH VWAP side, the learned databox's 20 readings, all signed to the trade's way), decided at that
//   bar's CLOSE and added at the next bar's OPEN (a limit at d decided on the same bar's close would know its bounce). A logistic model
//   fitted on 2025's trades only, judged on 2026 + the held-back months: AUC for "ends at the target", against the AUC
//   of 200 shuffles of the test labels, and the added lot's P&L when the model says add (its top half) against always.

import fs from "node:fs";
import { loadBars } from "../src/data.mjs";
import { rangeRun } from "../src/grid.mjs";
import { indexAtOrAfter } from "../src/resample.mjs";
import { features, D as BD } from "../src/databox_model.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import * as L from "../mcp/lab.mjs";

const { bars } = loadBars("data/mnq_1m_beta.bin"), LAST = bars.ts[bars.count - 1], D = (s) => Date.parse(s + "T00:00:00Z");
const b = JSON.parse(fs.readFileSync("research/pass60_best_90dv2.json", "utf8"))["1250|donchian_eff_rth"];
const c = await L.resolveConfig({ strategy: "donchian_eff_rth", eval: "1250", params: b.params, exec: { ...b.exec, slippageTicks: 1 }, filter: b.filter, rules: { evaluateOn: "intraday", ...(b.rules || {}) }, studies: b.studies });
if (b.risk && b.risk.maxLosses) c.exec.dayMaxLosses = b.risk.maxLosses;
const trades = rangeRun(bars, c, D("2025-01-01"), LAST);
const PV = 2, COST = 1.25;
const kind = (t) => (t.reason === "TP" ? "target" : t.reason === "SL" ? "stop" : "other");
const pts = (t) => t.dir * (t.exitPrice - t.entryPrice);
const maeAtr = (t) => -t.mae / t.contracts / PV / t.atr;

// ── 1 ──
console.log(`Book: 25K ${b.from.replace(/^\S+ \S+ /, "")}\n${trades.length} trades, 2025-01-01 to 2026-10-30; target ${c.exec.tpAtrMult} ATR, stop ${c.exec.slAtrMult} ATR\n`);
const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
console.log("1. How far against before the exit (ATR; $ per contract at the median ATR)");
const medAtr = pct(trades.map((t) => t.atr), 0.5);
for (const k of ["target", "stop", "other"]) {
  const m = trades.filter((t) => kind(t) === k).map(maeAtr);
  if (!m.length) continue;
  const mean = m.reduce((a, x) => a + x, 0) / m.length;
  console.log(`  ended at ${k.padEnd(7)} ${String(m.length).padStart(4)} trades  mean ${mean.toFixed(2)} ATR ($${(mean * medAtr * PV).toFixed(0)})  median ${pct(m, 0.5).toFixed(2)}  75th ${pct(m, 0.75).toFixed(2)}  90th ${pct(m, 0.9).toFixed(2)}  never more than 0.5: ${((100 * m.filter((x) => x < 0.5).length) / m.length).toFixed(0)}%`);
}

// ── 2 and 3: walk each trade's 1-minute bars ──
const F = features(bars);
const vw = new Float64Array(bars.count).fill(NaN);
{ let td = -1, pv = 0, vv = 0, on = false; for (let i = 0; i < bars.count; i++) { const ct = bars.ctMin[i]; if (ct < 510 || ct >= 900) { on = false; continue; } if (bars.tday[i] !== td || !on) { td = bars.tday[i]; pv = 0; vv = 0; } on = true; const v = bars.volume[i] > 0 ? bars.volume[i] : 0, tp = (bars.high[i] + bars.low[i] + bars.close[i]) / 3; pv += tp * v; vv += v; vw[i] = vv > 0 ? pv / vv : tp; } }
const DS = [0.5, 1, 1.5, 2, 2.5, 3, 4];
const reach = DS.map(() => []);
for (const t of trades) {
  const i0 = indexAtOrAfter(bars.ts, t.entryTime), i1 = Math.min(bars.count - 1, indexAtOrAfter(bars.ts, t.exitTime));
  let worst = 0;
  for (let i = i0; i <= i1; i++) {
    const adv = (t.dir === 1 ? t.entryPrice - bars.low[i] : bars.high[i] - t.entryPrice) / t.atr;
    if (i === i1) break;   // the exit bar: what happened inside it is the engine's call
    for (let k = 0; k < DS.length; k++) if (adv >= DS[k] && worst < DS[k]) {
      let v = 0; for (let j = Math.max(0, i - 19); j <= i; j++) v += bars.volume[j];
      const x = [];
      for (let j = 0; j < BD; j++) x.push(j < BD - 1 ? t.dir * F[i * BD + j] : F[i * BD + j]);
      const mins = (bars.ts[i] - t.entryTime) / 60000 + 1, rg = bars.high[i] - bars.low[i];
      x.push(Math.log(mins), DS[k] / mins, rg / t.atr, rg > 0 ? (t.dir * (2 * bars.close[i] - bars.high[i] - bars.low[i])) / rg : 0, bars.volume[i] / (v / 20 || 1),
        Number.isFinite(vw[i]) ? Math.max(-6, Math.min(6, (t.dir * (bars.close[i] - vw[i])) / t.atr)) : 0, (bars.ctMin[i] - 510) / 390);
      const addFill = t.entryPrice - t.dir * DS[k] * t.atr, addPts = t.dir * (t.exitPrice - addFill) - COST;
      // the decided add (section 3): read at this bar's close, filled at the next bar's open, if the trade is still on
      const nextPts = i + 1 <= i1 ? t.dir * (t.exitPrice - bars.open[i + 1]) - COST : null;
      reach[k].push({ t, x, y: kind(t) === "target" ? 1 : 0, addPts, nextPts, test: t.entryTime >= D("2026-01-01") });
    }
    worst = Math.max(worst, adv);
  }
}
console.log(`\n2. Adding a lot at d ATR against (a limit there; out with the trade). Per added lot, after costs:`);
console.log(`     d   reached   then target / stop / other    added lot: mean pts   (2025 | 2026 + held back)`);
for (let k = 0; k < DS.length; k++) {
  const r = reach[k]; if (!r.length) continue;
  const share = (q) => ((100 * r.filter((z) => kind(z.t) === q).length) / r.length).toFixed(0).padStart(3) + "%";
  const m = (rs) => (rs.length ? (rs.reduce((a, z) => a + z.addPts, 0) / rs.length).toFixed(2) : "—");
  console.log(`  ${DS[k].toFixed(1).padStart(4)}   ${String(r.length).padStart(5)}    ${share("target")} / ${share("stop")} / ${share("other")}          ${m(r).padStart(7)}             (${m(r.filter((z) => !z.test))} | ${m(r.filter((z) => z.test))})`);
}

// ── 3: can anything visible at the add point tell them apart? ──
function fit(X, y, lambda = 0.05, iters = 400) {
  const d = X[0].length, m = X.length, mu = new Float64Array(d), sd = new Float64Array(d);
  for (const r of X) for (let j = 0; j < d; j++) mu[j] += r[j] / m;
  for (const r of X) for (let j = 0; j < d; j++) sd[j] += (r[j] - mu[j]) ** 2 / m;
  for (let j = 0; j < d; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const Z = X.map((r) => r.map((v, j) => (v - mu[j]) / sd[j])), w = new Float64Array(d + 1), m1 = new Float64Array(d + 1), m2 = new Float64Array(d + 1), g = new Float64Array(d + 1);
  for (let it = 1; it <= iters; it++) { g.fill(0); for (let i = 0; i < m; i++) { let z = w[d]; for (let j = 0; j < d; j++) z += w[j] * Z[i][j]; const e = 1 / (1 + Math.exp(-z)) - y[i]; for (let j = 0; j < d; j++) g[j] += (e * Z[i][j]) / m; g[d] += e / m; }
    for (let j = 0; j < d; j++) g[j] += lambda * w[j];
    for (let j = 0; j <= d; j++) { m1[j] = 0.9 * m1[j] + 0.1 * g[j]; m2[j] = 0.999 * m2[j] + 0.001 * g[j] * g[j]; w[j] -= (0.05 * (m1[j] / (1 - 0.9 ** it))) / (Math.sqrt(m2[j] / (1 - 0.999 ** it)) + 1e-8); } }
  return (x) => { let z = w[d]; for (let j = 0; j < d; j++) z += (w[j] * (x[j] - mu[j])) / sd[j]; return 1 / (1 + Math.exp(-z)); };
}
const auc = (p, y) => { const pos = [], neg = []; p.forEach((v, i) => (y[i] ? pos : neg).push(v)); if (!pos.length || !neg.length) return NaN; let s = 0; for (const a of pos) for (const z of neg) s += a > z ? 1 : a === z ? 0.5 : 0; return s / (pos.length * neg.length); };
console.log(`\n3. Deciding at the close of the 1-minute bar that first reached d (adding at the next bar's open): can a model fitted on 2025\n   tell the trades that end at the target from the rest, on 2026 + held back?`);
console.log(`     d   train / test   AUC test   (shuffled labels: 95th pct)   added lot, mean pts on test: always | model's top half | its bottom half`);
for (let k = 0; k < DS.length; k++) {
  const tr = reach[k].filter((z) => !z.test && z.nextPts !== null), te = reach[k].filter((z) => z.test && z.nextPts !== null);
  if (tr.length < 60 || te.length < 30 || new Set(tr.map((z) => z.y)).size < 2) { console.log(`  ${DS[k].toFixed(1).padStart(4)}   ${tr.length} / ${te.length}: too few`); continue; }
  const p = fit(tr.map((z) => z.x), tr.map((z) => z.y)), pt = te.map((z) => p(z.x)), yt = te.map((z) => z.y), a = auc(pt, yt);
  const r = mulberry32(1214 + k), sh = []; for (let s = 0; s < 200; s++) { const yy = [...yt]; for (let i = yy.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [yy[i], yy[j]] = [yy[j], yy[i]]; } sh.push(auc(pt, yy)); }
  sh.sort((x, y) => x - y);
  const med = pct(pt, 0.5), mean = (rs) => (rs.length ? (rs.reduce((q, z) => q + z.nextPts, 0) / rs.length).toFixed(2) : "—");
  console.log(`  ${DS[k].toFixed(1).padStart(4)}   ${String(tr.length).padStart(4)} / ${String(te.length).padEnd(4)}   ${a.toFixed(3)}      (${sh[Math.floor(0.95 * sh.length)].toFixed(3)})                      ${mean(te).padStart(6)} | ${mean(te.filter((z, i) => pt[i] >= med)).padStart(6)} | ${mean(te.filter((z, i) => pt[i] < med)).padStart(6)}`);
}

// ── 4: which single readings tell them apart at the shallow add points (AUC of the reading alone, 2025 and 2026 + held back) ──
import { FEATURES } from "../src/databox_model.mjs";
const NAMES = [...FEATURES.map((f) => f + (f.includes("efficiency") ? "" : " (with the trade)")), "log minutes since entry", "speed (ATR a minute)", "the bar's range (ATR)", "the bar's close (with the trade)", "relative volume", "price vs RTH VWAP (with the trade)", "time of day"];
console.log(`\n4. Single readings at the add point: AUC for "ends at the target" (0.5 = no information; under 0.5 = the reading points the other way)`);
for (const k of [0, 1]) {
  const tr = reach[k].filter((z) => !z.test && z.nextPts !== null), te = reach[k].filter((z) => z.test && z.nextPts !== null), rows = [];
  for (let j = 0; j < NAMES.length; j++) rows.push([NAMES[j], auc(tr.map((z) => z.x[j]), tr.map((z) => z.y)), auc(te.map((z) => z.x[j]), te.map((z) => z.y))]);
  rows.sort((a, c) => Math.abs(c[1] - 0.5) + Math.abs(c[2] - 0.5) - Math.abs(a[1] - 0.5) - Math.abs(a[2] - 0.5));
  console.log(`  add at ${DS[k]} ATR against (2025 n ${tr.length}, 2026 + held back n ${te.length}); the 8 strongest, both periods:`);
  for (const [nm, a1, a2] of rows.slice(0, 8)) console.log(`    ${nm.padEnd(40)} ${a1.toFixed(3)}  ${a2.toFixed(3)}${(a1 - 0.5) * (a2 - 0.5) > 0 ? "" : "   (flips)"}`);
}

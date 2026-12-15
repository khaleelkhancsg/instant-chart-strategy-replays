// Can the context at a Donchian signal tell a better trade from a worse one? A per-trade table, learned on 2025, read on 2026.
//
//   node --max-old-space-size=12288 research/donchian_context.mjs
//
// The person (2026-12-15): "instead of beating the shipped bots, could these aid in determining entries or exits" -- then
// "do as needed".
//
// Written before any run.
// - Trades: the three shipped set-ups (25K donchian_1250, 25K donchian_shipped, 50K donchian_shipped), as shipped, 1 tick a
//   side + $0.75 a side, data/mnq_1m_beta.bin. Outcome: each trade's net $ per contract.
// - Context, from the last CLOSED 1-minute bar before the entry (nothing the trade could not have seen), signed so that +
//   favours the trade's direction:
//     vwapDist   (price - RTH VWAP) / 1m ATR 14, signed: how far on the trade's side of VWAP
//     vwapSlope  RTH VWAP's 15-minute change / ATR, signed
//     rangeUsed  the RTH range so far / E (E: the VXN close before the session / 100 x real price / sqrt(252))
//     fromOpen   (price - the RTH open) / E, signed: how far the day has already gone the trade's way
//     ema313     the 1m EMA 3/13 gap's change over the last bar / ATR, signed (mae_dca.mjs's differentiator)
//     yesterday  +1 when the trade goes against yesterday's RTH direction (regime_bias.mjs's lead), -1 with it
//     time       minutes since 8:30 CT
//   Trades entered outside RTH have no RTH context and are left out of the table (counted).
// - The rule, one feature at a time: tercile cut points from 2025's trades; the 2025 tercile with the worst net per
//   contract is the one to skip. Read on 2026 (Jan 1 - Oct 30) unchanged: the net per contract of the trades kept, minus
//   all trades'. Judged by a permutation test: the same number of 2026 trades skipped at random, 10,000 times; p = the
//   share of random skips doing at least as well. 7 features x 3 set-ups = 21 rules; luck gives about 1 at p 0.05.
// - All seven together: a ridge regression of net per contract on the standardised features, fitted on 2025, scoring
//   2026's trades; skip the third it rates worst; same permutation test.
// - The reverse (pick on 2026, read 2025) is printed as a second look, not a verdict.

// RESULT (2026-12-15; research/donchian_context*.txt / .json):
// - 2025 -> 2026: 3 of 24 rules hold at p 0.05 (luck gives 1.2; about 1 in 8 chance of 3 or more). Best: skip trades
//   entered far past RTH VWAP on their own side (vwapDist upper third) on the 50K, +$15.30 a contract, p 0.005; that third
//   was the worst of the three on all three set-ups in 2026. The 25K donchian_shipped's middle EMA 3/13 third and its
//   seven-feature ridge also held (p 0.029, 0.035), not monotone and not on the other books.
// - Frozen (research/donchian_context_frozen.txt) and run on NQ 2010-2018: the VWAP-distance rule gains -$0.08 / +$0.20
//   / +$0.23 a contract (p 0.60 / 0.27 / 0.24), sign flipping year to year. Not confirmed. A 2026 lean.
// Trials: 24 + 3.

import fs from "node:fs";
import { loadBars } from "../src/data.mjs";
import { rangeRun } from "../src/grid.mjs";
import { indexAtOrAfter } from "../src/resample.mjs";
import { rawOffsets } from "../src/levels.mjs";
import { atr, ema } from "../src/indicators.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import * as L from "../mcp/lab.mjs";

const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const CONFIRM = args.includes("--confirm"), FILE = CONFIRM ? arg("--file", "data/nq_1m.bin") : "data/mnq_1m_beta.bin";
const { bars } = loadBars(FILE);
const DAY = 86400000, D = (s) => Date.parse(s + "T00:00:00Z");
const BOOKS = [["25K donchian_1250", "donchian_1250", "1250"], ["25K donchian_shipped", "donchian_shipped", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]];
const FEATS = ["vwapDist", "vwapSlope", "rangeUsed", "fromOpen", "ema313", "yesterday", "time"];
const Y1 = [D("2025-01-01"), D("2026-01-01")], Y2 = [D("2026-01-01"), D("2026-10-31")];
// --confirm: the frozen rule (research/donchian_context_frozen.txt) on unseen bars, default NQ 2010-2018
const CUTS = { "25K donchian_1250": 7.987, "25K donchian_shipped": 6.379, "50K donchian_shipped": 6.643 };
const CF = [D(arg("--from", "2010-01-01")), D(arg("--to", "2019-01-01"))];

// ── per-minute context ──
const n = bars.count, O = bars.open, H = bars.high, Lo = bars.low, C = bars.close, V = bars.volume, CT = bars.ctMin, TD = bars.tday, off = rawOffsets(bars);
const A = atr(H, Lo, C, 14), e3 = ema(C, 3), e13 = ema(C, 13);
const vw = new Float64Array(n).fill(NaN), rOpen = new Float64Array(n).fill(NaN), rHi = new Float64Array(n).fill(NaN), rLo = new Float64Array(n).fill(NaN), E = new Float64Array(n).fill(NaN), yDir = new Int8Array(n);
const vx = fs.readFileSync("data/raw/fred/VXNCLS.csv", "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(",")).filter(([, v]) => v && v !== ".").map(([d, v]) => [Date.parse(d + "T00:00:00Z"), +v]);
const vxnBefore = (ms) => { let lo = 0, hi = vx.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vx[m][0] < ms) lo = m + 1; else hi = m; } return lo > 0 ? vx[lo - 1][1] : NaN; };
{
  let td = -1, sv = 0, spv = 0, op = NaN, hi = -Infinity, lo = Infinity, e = NaN, lastO = NaN, lastC = NaN, prevDir = 0;
  for (let i = 0; i < n; i++) {
    if (TD[i] !== td) { if (Number.isFinite(lastO)) prevDir = Math.sign(lastC - lastO); td = TD[i]; sv = 0; spv = 0; op = NaN; hi = -Infinity; lo = Infinity; e = NaN; lastO = NaN; lastC = NaN; }
    if (CT[i] < 510 || CT[i] >= 900) continue;
    if (!Number.isFinite(op)) { op = O[i]; lastO = O[i]; e = (vxnBefore(td * DAY) / 100) * (O[i] - off[i]) / Math.sqrt(252); }
    const p = (H[i] + Lo[i] + C[i]) / 3, v = V[i] || 0; sv += v; spv += p * v; hi = Math.max(hi, H[i]); lo = Math.min(lo, Lo[i]); lastC = C[i];
    vw[i] = sv > 0 ? spv / sv : p; rOpen[i] = op; rHi[i] = hi; rLo[i] = lo; E[i] = e; yDir[i] = prevDir;
  }
}
function context(t) {
  const i = indexAtOrAfter(bars.ts, t.entryTime) - 1, d = t.dir;
  if (i < 15 || !Number.isFinite(vw[i]) || !(A[i] > 0) || !(E[i] > 0) || !Number.isFinite(vw[i - 15]) || TD[i - 15] !== TD[i]) return null;
  return { vwapDist: (d * (C[i] - vw[i])) / A[i], vwapSlope: (d * (vw[i] - vw[i - 15])) / A[i], rangeUsed: (rHi[i] - rLo[i]) / E[i], fromOpen: (d * (C[i] - rOpen[i])) / E[i],
    ema313: (d * ((e3[i] - e13[i]) - (e3[i - 1] - e13[i - 1]))) / A[i], yesterday: yDir[i] === 0 ? 0 : -d * yDir[i], time: CT[i] - 510 };
}

// ── the tests ──
const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
const f2 = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "-");
function permP(y, skipMask, draws = 10000, seed = 7) {
  const k = skipMask.reduce((s, x) => s + (x ? 1 : 0), 0), all = mean(y), kept = y.filter((_, j) => !skipMask[j]), gain = mean(kept) - all;
  if (!k || k === y.length) return { gain: NaN, p: NaN, k };
  const r = mulberry32(seed), idx = y.map((_, j) => j); let ge = 0;
  for (let q = 0; q < draws; q++) {
    for (let j = idx.length - 1; j > 0; j--) { const z = Math.floor(r() * (j + 1)); [idx[j], idx[z]] = [idx[z], idx[j]]; }
    let s = 0; for (let j = k; j < idx.length; j++) s += y[idx[j]];
    if (s / (idx.length - k) - all >= gain - 1e-9) ge++;
  }
  return { gain, p: ge / draws, k };
}
const terc = (v) => { const s = [...v].sort((a, b) => a - b); return [s[Math.floor(s.length / 3)], s[Math.floor((2 * s.length) / 3)]]; };
const bin = (x, c) => (x < c[0] ? 0 : x < c[1] ? 1 : 2);
function ridge(X, y, lam = 5) {
  const p = X[0].length, XtX = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => X.reduce((s, r) => s + r[a] * r[b], 0) + (a === b ? lam : 0))), Xty = Array.from({ length: p }, (_, a) => X.reduce((s, r, j) => s + r[a] * y[j], 0));
  const M = XtX.map((r, a) => [...r, Xty[a]]);
  for (let c = 0; c < p; c++) { let pv = c; for (let r = c + 1; r < p; r++) if (Math.abs(M[r][c]) > Math.abs(M[pv][c])) pv = r; [M[c], M[pv]] = [M[pv], M[c]]; for (let r = 0; r < p; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let q = c; q <= p; q++) M[r][q] -= f * M[c][q]; } }
  return M.map((r, a) => r[p] / r[a]);
}

const out = { run: new Date().toISOString(), books: {} };
if (CONFIRM) {
  console.log(`FROZEN RULE on ${FILE} ${arg("--from", "2010-01-01")} to ${arg("--to", "2019-01-01")}: skip trades at vwapDist >= 2025's upper cut\n`);
  const res = {};
  for (const [tag, s, ev] of BOOKS) {
    const cfg = await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday" } });
    const tr = rangeRun(bars, cfg, CF[0], CF[1]).filter((t) => t.entryTime >= CF[0] && t.entryTime < CF[1]);
    const rows = tr.map((t) => ({ c: context(t), y: t.pnl / t.contracts, yr: new Date(t.entryTime).getUTCFullYear() })).filter((r) => r.c);
    const y = rows.map((r) => r.y), skip = rows.map((r) => r.c.vwapDist >= CUTS[tag]), r = permP(y, skip);
    const byYear = [...new Set(rows.map((q) => q.yr))].sort().map((yr) => { const q = rows.filter((x) => x.yr === yr), k = q.filter((x) => x.c.vwapDist >= CUTS[tag]), kept = q.filter((x) => x.c.vwapDist < CUTS[tag]); return `${yr} ${f2(mean(kept.map((x) => x.y)) - mean(q.map((x) => x.y)))}`; });
    res[tag] = { n: rows.length, all: mean(y), skipped: r.k, skippedMean: mean(rows.filter((_, j) => skip[j]).map((q) => q.y)), gain: r.gain, p: r.p };
    console.log(`${tag}: ${rows.length} RTH trades, ${mean(y).toFixed(2)} a contract; skipped ${r.k} at ${res[tag].skippedMean.toFixed(2)}; gain ${f2(r.gain)}, p ${r.p.toFixed(3)}\n   gain by year: ${byYear.join(", ")}`);
  }
  fs.writeFileSync("research/donchian_context_confirm.json", JSON.stringify({ run: new Date().toISOString(), file: FILE, from: CF[0], to: CF[1], res }, null, 1));
  process.exit(0);
}
console.log("Donchian trades by their context at entry: rule learned on one year, read on the other unchanged.");
console.log("gain = $ a trade per contract of the trades kept minus all trades; p = random skips of as many trades doing as well\n");
let hits = 0, tried = 0;
for (const [tag, s, ev] of BOOKS) {
  const cfg = await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday" } });
  const tr = rangeRun(bars, cfg, Y1[0], bars.ts[n - 1]).filter((t) => t.entryTime >= Y1[0] && t.entryTime < Y2[1]);
  const rows = [], noCtx = { a: 0, b: 0 };
  for (const t of tr) { const c = context(t), y = t.pnl / t.contracts, yr = t.entryTime < Y1[1] ? 0 : 1; if (!c) { yr ? noCtx.b++ : noCtx.a++; continue; } rows.push({ c, y, yr }); }
  const R1 = rows.filter((r) => r.yr === 0), R2 = rows.filter((r) => r.yr === 1);
  console.log(`${tag}: 2025 ${R1.length} trades ($${mean(R1.map((r) => r.y)).toFixed(2)} a contract), 2026 ${R2.length} ($${mean(R2.map((r) => r.y)).toFixed(2)}); outside RTH, left out: ${noCtx.a} / ${noCtx.b}`);
  const bk = { n: [R1.length, R2.length], rules: [] };
  for (const f of FEATS) {
    const read = (learn, test) => {
      const cuts = f === "yesterday" ? [-0.5, 0.5] : terc(learn.map((r) => r.c[f])), m = [0, 1, 2].map((b) => { const v = learn.filter((r) => bin(r.c[f], cuts) === b).map((r) => r.y); return v.length ? mean(v) : Infinity; });
      const worst = m.indexOf(Math.min(...m)), res = permP(test.map((r) => r.y), test.map((r) => bin(r.c[f], cuts) === worst));
      const tm = [0, 1, 2].map((b) => { const v = test.filter((r) => bin(r.c[f], cuts) === b).map((r) => r.y); return v.length ? mean(v) : NaN; });
      return { cuts, learnMeans: m, worst, testMeans: tm, ...res };
    };
    const fw = read(R1, R2), bw = read(R2, R1); tried++; if (fw.p <= 0.05 && fw.gain > 0) hits++;
    bk.rules.push({ f, fw, bw });
    console.log(`  ${f.padEnd(10)} skip 2025's worst third (${["low", "mid", "high"][fw.worst]}; 2025 thirds ${fw.learnMeans.map(f2).join(" / ")}): 2026 thirds ${fw.testMeans.map(f2).join(" / ")}, gain ${f2(fw.gain)} (skips ${fw.k}), p ${fw.p.toFixed(3)}${fw.p <= 0.05 && fw.gain > 0 ? "  <-- holds" : ""}   | reverse: gain ${f2(bw.gain)}, p ${bw.p.toFixed(3)}`);
  }
  // all seven together
  const mu = FEATS.map((f) => mean(R1.map((r) => r.c[f]))), sd = FEATS.map((f, k) => Math.sqrt(mean(R1.map((r) => (r.c[f] - mu[k]) ** 2))) || 1);
  const Z = (r) => [1, ...FEATS.map((f, k) => (r.c[f] - mu[k]) / sd[k])], w = ridge(R1.map(Z), R1.map((r) => r.y)), sc = R2.map((r) => Z(r).reduce((s, x, k) => s + x * w[k], 0));
  const cut = [...sc].sort((a, b) => a - b)[Math.floor(sc.length / 3)], all7 = permP(R2.map((r) => r.y), sc.map((x) => x < cut)); tried++; if (all7.p <= 0.05 && all7.gain > 0) hits++;
  bk.all7 = { weights: Object.fromEntries(FEATS.map((f, k) => [f, +w[k + 1].toFixed(3)])), ...all7 };
  console.log(`  all seven (ridge on 2025, skip 2026's worst-rated third): gain ${f2(all7.gain)}, p ${all7.p.toFixed(3)}${all7.p <= 0.05 && all7.gain > 0 ? "  <-- holds" : ""}; weights ${FEATS.map((f, k) => `${f} ${f2(w[k + 1])}`).join(", ")}\n`);
  out.books[tag] = bk;
}
console.log(`rules holding at p 0.05 on 2026: ${hits} of ${tried} (luck gives about ${(0.05 * tried).toFixed(1)})`);
out.hits = hits; out.tried = tried;
fs.writeFileSync("research/donchian_context.json", JSON.stringify(out, null, 1));

// Absorption, consolidation and volume profiles read AT the Donchian breakout: do they tell a better trade from a worse one?
//
//   node --max-old-space-size=16384 research/donchian_absorption.mjs
//
// The person (2026-12-15): "cant absorption be determined through wicks, candle formation, high and low volume nodes, areas
// of consolodation and reversal etc? also what have you found regarding developing profiles, weekly profiles, monthly
// profiles etc". Absorption, wicks, dojis and every profile level were tested at level TOUCHES before (pct_absorb,
// pct_footprint, turn_context, the 215-level study): nothing held. This reads them at the bots' own breakouts.
//
// Written before any run. Trades: the three shipped set-ups as shipped (25K donchian_1250, 25K donchian_shipped, 50K
// donchian_shipped), 1 tick a side + $0.75 a side, data/mnq_1m_beta.bin, 2025 and 2026 (to Oct 30). Outcome: net $ a trade
// per contract. Readings at the signal (the 2-minute signal bar and what came before it; nothing after):
//   wick against     the signal bar's wick on the breakout side over its range (a long's upper wick): selling into the
//                    breakout, i.e. absorption
//   effort/result    the signal bar's volume over its 20-bar average, divided by its range over the ATR: much traded,
//                    little progress = absorption
//   breakout volume  the signal bar's volume over its 20-bar average: a breakout on volume
//   consolidation    the 30-bar channel's width over the ATR: a break out of a tight range
//   edge tests       bars of the last 30 whose high (long) came within 0.25 ATR of the channel edge: a level tested and
//                    absorbed before it gave way
//   thin ahead (5d / week / month)  volume per point between the entry and the 1.75-ATR target, over the profile's average
//                    per point, for the last 5 sessions, this week so far, this month so far (each bar's volume spread
//                    evenly over its range): low-volume nodes ahead = thin air, high-volume = a wall
//   vs value (day / week / month)   the signal against that developing profile's value area (lab vprofile, 70%):
//                    outside it the breakout's way (initiative), inside it, or outside the other way (moving back to value)
// Continuous readings are cut in thirds on the learning year. Each reading's worst group, learned on one year, is skipped in
// the other. HOLDS: learned on 2025, skipping in 2026 gains at permutation p <= 0.05, AND learned on 2026 the same group is
// the one to skip and it gains in 2025. 11 readings x 3 set-ups = 33 rules; luck gives about 1.7 at the first step.

// RESULT (2026-12-15; research/donchian_absorption.txt / .json): 0 of 33 rules pass even the first step (luck 1.7). Wicks
// into the breakout, effort against result, breakout volume, the tightness of the range broken, how often its edge was
// tested, low- or high-volume nodes ahead (5-day, week, month profiles): none sorts the trades in a way that repeats.
// The steadiest lean, not significant: a breakout from INSIDE the day's developing value area did worse than one already
// outside it the breakout's way, in all six book-years (e.g. 50K 2025 -2.21 vs +15.39, 2026 -2.99 vs +9.71 $ a contract;
// p 0.20-0.38), and the 2026-learned rule picked the same group on every book. Market-profile's "initiative outside
// value", as a lean.

import fs from "node:fs";
import * as Lab from "./lib_levels.mjs";
import { loadBars } from "../src/data.mjs";
import { rangeRun } from "../src/grid.mjs";
import { indexAtOrAfter } from "../src/resample.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import * as L from "../mcp/lab.mjs";

const DAY = 86400000, D = (s) => Date.parse(s + "T00:00:00Z"), FROM = D("2025-01-01"), TO = D("2026-10-31"), Y2 = D("2026-01-01");
const FILE = "data/mnq_1m_beta.bin", { bars: ALL } = loadBars(FILE);
const sample = Lab.loadSample({ file: FILE, from: FROM, to: TO, warmDays: 45 }), b = sample.b, n = b.close.length;
const H = b.high, Lo = b.low, V = b.volume, TD = b.tday;
const VA = { day: Lab.studyLines(sample, "vprofile", 1, { anchor: "rth", mode: "developing" }), week: Lab.studyLines(sample, "vprofile", 1, { anchor: "week", mode: "developing" }), month: Lab.studyLines(sample, "vprofile", 1, { anchor: "month", mode: "developing" }) };
// session starts (first bar of each tday), for the 5-session profile; week and month starts by session day
const sesStart = []; for (let i = 0; i < n; i++) if (!i || TD[i] !== TD[i - 1]) sesStart.push(i);
const wk = (td) => Math.floor((td + 3) / 7), mo = (td) => { const d = new Date(td * DAY); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
function profileDensity(i0, i1, lo, hi) {   // bars i0..i1: volume per point in [lo, hi] over the profile's average per point
  let pmin = Infinity, pmax = -Infinity; for (let i = i0; i <= i1; i++) { if (Lo[i] < pmin) pmin = Lo[i]; if (H[i] > pmax) pmax = H[i]; }
  const span = pmax - pmin; if (!(span > 0)) return NaN;
  let tot = 0, inside = 0;
  for (let i = i0; i <= i1; i++) { const v = V[i] || 0, r = H[i] - Lo[i]; tot += v; if (r <= 0) { if (Lo[i] >= lo && Lo[i] <= hi) inside += v; continue; } const ov = Math.min(H[i], hi) - Math.max(Lo[i], lo); if (ov > 0) inside += (v * ov) / r; }
  const width = hi - lo; return tot > 0 && width > 0 ? inside / width / (tot / span) : NaN;
}
const FEATS = ["wick against", "effort/result", "breakout volume", "consolidation", "edge tests", "thin ahead 5d", "thin ahead week", "thin ahead month", "vs value day", "vs value week", "vs value month"];
const CAT = (f) => f.startsWith("vs value") || f === "edge tests";

const mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN), f2 = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "-");
function permP(y, skip, draws = 5000, seed = 19) {
  const k = skip.filter(Boolean).length, all = mean(y), gain = mean(y.filter((_, j) => !skip[j])) - all;
  if (!k || k === y.length) return { gain: NaN, p: NaN, k };
  const r = mulberry32(seed), idx = y.map((_, j) => j); let ge = 0;
  for (let q = 0; q < draws; q++) { for (let j = idx.length - 1; j > 0; j--) { const z = Math.floor(r() * (j + 1)); [idx[j], idx[z]] = [idx[z], idx[j]]; } let s = 0; for (let j = k; j < idx.length; j++) s += y[idx[j]]; if (s / (idx.length - k) - all >= gain - 1e-9) ge++; }
  return { gain, p: ge / draws, k };
}
function grouper(f, learn) {
  if (f === "edge tests") return (x) => (!Number.isFinite(x) ? -1 : x <= 1 ? 0 : x <= 3 ? 1 : 2);
  if (CAT(f)) return (x) => (Number.isFinite(x) ? x : -1);
  const v = learn.map((r) => r.c[f]).filter(Number.isFinite).sort((p, q) => p - q), c = [v[Math.floor(v.length / 3)], v[Math.floor((2 * v.length) / 3)]];
  return (x) => (!Number.isFinite(x) ? -1 : x < c[0] ? 0 : x < c[1] ? 1 : 2);
}
function learnApply(f, learn, test) {
  const g = grouper(f, learn), m = [0, 1, 2].map((k) => { const v = learn.filter((r) => g(r.c[f]) === k); return v.length >= 15 ? mean(v.map((r) => r.y)) : Infinity; });
  const w = m.indexOf(Math.min(...m)), tm = [0, 1, 2].map((k) => mean(test.filter((r) => g(r.c[f]) === k).map((r) => r.y)));
  return { w, m, tm, ...permP(test.map((r) => r.y), test.map((r) => g(r.c[f]) === w)) };
}
const NAMES = (f) => (f.startsWith("vs value") ? ["outside, its way", "inside", "outside, against"] : f === "edge tests" ? ["0-1", "2-3", "4+"] : ["low", "mid", "high"]);

const BOOKS = [["25K donchian_1250", "donchian_1250", "1250"], ["25K donchian_shipped", "donchian_shipped", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]];
const out = { run: new Date().toISOString(), books: {} };
let step1 = 0, holds = 0, tried = 0;
console.log("Absorption, consolidation and profiles at the Donchian breakout. Groups learned on one year, the worst skipped in the other.\n$ a trade per contract; p from 5,000 random skips of as many trades.\n");
for (const [tag, s, ev] of BOOKS) {
  const cfg = await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday" } });
  let BS = null; const s0 = cfg.s, cap = { ...cfg, s: { ...s0, compute(bb, p) { BS = bb; return s0.compute(bb, p); } } };
  const tr = rangeRun(ALL, cap, FROM, ALL.ts[ALL.count - 1]).filter((t) => t.entryTime >= FROM && t.entryTime < TO);
  const rows = [];
  for (const t of tr) {
    const k = t.sigIdx, d = t.dir, a = t.atr, i = indexAtOrAfter(b.ts, BS.ts[k] + 120000) - 1;
    if (k < 31 || i < 0 || !(a > 0)) continue;
    const h = BS.high[k], l = BS.low[k], c = BS.close[k], rg = h - l;
    let vs = 0; for (let q = k - 20; q < k; q++) vs += BS.volume[q]; const vavg = vs / 20, vrel = vavg > 0 ? BS.volume[k] / vavg : NaN;
    let ch = -Infinity, cl = Infinity; for (let q = k - 30; q < k; q++) { ch = Math.max(ch, BS.high[q]); cl = Math.min(cl, BS.low[q]); }
    const edge = d > 0 ? ch : cl; let tests = 0; for (let q = k - 30; q < k; q++) if (d > 0 ? BS.high[q] >= edge - 0.25 * a : BS.low[q] <= edge + 0.25 * a) tests++;
    const ep = c, lo = d > 0 ? ep : ep - 1.75 * a, hi = d > 0 ? ep + 1.75 * a : ep;
    const td = TD[i]; let s5 = 0; for (let q = sesStart.length - 1; q >= 0; q--) if (sesStart[q] <= i) { s5 = sesStart[Math.max(0, q - 4)]; break; }
    let sw = i; while (sw > 0 && wk(TD[sw - 1]) === wk(td)) sw--; let sm = i; while (sm > 0 && mo(TD[sm - 1]) === mo(td)) sm--;
    const vsv = (S) => { const vah = S.VAH[i], val = S.VAL[i]; if (!(vah > val)) return NaN; const above = c > vah ? 1 : c < val ? -1 : 0; return above === 0 ? 1 : above === d ? 0 : 2; };
    rows.push({ y: t.pnl / t.contracts, yr: t.entryTime < Y2 ? 2025 : 2026, c: {
      "wick against": rg > 0 ? (d > 0 ? h - c : c - l) / rg : NaN, "effort/result": Number.isFinite(vrel) && rg > 0 ? vrel / (rg / a) : NaN, "breakout volume": vrel,
      "consolidation": (ch - cl) / a, "edge tests": tests, "thin ahead 5d": profileDensity(s5, i, lo, hi), "thin ahead week": profileDensity(sw, i, lo, hi), "thin ahead month": profileDensity(sm, i, lo, hi),
      "vs value day": vsv(VA.day), "vs value week": vsv(VA.week), "vs value month": vsv(VA.month) } });
  }
  const R5 = rows.filter((r) => r.yr === 2025), R6 = rows.filter((r) => r.yr === 2026);
  console.log(`${tag}: 2025 ${R5.length} trades ($${mean(R5.map((r) => r.y)).toFixed(2)} a contract), 2026 ${R6.length} ($${mean(R6.map((r) => r.y)).toFixed(2)})`);
  const res = [];
  for (const f of FEATS) {
    const fw = learnApply(f, R5, R6), bw = learnApply(f, R6, R5), ok = fw.p <= 0.05 && fw.gain > 0, both = ok && bw.w === fw.w && bw.gain > 0;
    tried++; if (ok) step1++; if (both) holds++;
    res.push({ f, fw, bw, holds: both });
    const nm = NAMES(f);
    console.log(`  ${f.padEnd(17)} 2025 ${nm.map((x, g) => `${x} ${f2(fw.m[g])}`).join(" / ")} -> 2026 ${fw.tm.map(f2).join(" / ")}; skip ${nm[fw.w]}: gain ${f2(fw.gain)} p ${fw.p.toFixed(3)} | 2026-learned skip ${nm[bw.w]}, 2025 gain ${f2(bw.gain)}${both ? "  <-- HOLDS" : ok ? "  (step 1 only)" : ""}`);
  }
  out.books[tag] = { n: [R5.length, R6.length], res };
  console.log("");
}
console.log(`rules: ${tried}; step (1) ${step1} (luck about ${(0.05 * tried).toFixed(1)}); hold both ways ${holds}`);
out.step1 = step1; out.holds = holds; out.tried = tried;
fs.writeFileSync("research/donchian_absorption.json", JSON.stringify(out, null, 1));

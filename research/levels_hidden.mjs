// Levels used in less obvious ways on the Donchian trades: the DAY they set up, where to TAKE PROFIT, where to put the STOP.
//
//   node --max-old-space-size=16384 research/levels_hidden.mjs
//
// The person (2026-12-15), after donchian_levels.mjs found levels as entry filters at luck's rate: "do additional research
// into the points i mentioned, they should be able to help in SOME way, perhaps the way they aid isnt immediately overt".
//
// Written before any run. Trades: the three shipped set-ups as shipped (25K donchian_1250, 25K donchian_shipped, 50K
// donchian_shipped), 1 tick a side + $0.75 a side, data/mnq_1m_beta.bin, 2025-01-01 to 2026-10-30. The verdict is 2025
// and 2026 (the person's weighting). 15 rules in all.
//
// A. THE DAY TYPE (market-profile reading: an open outside yesterday's value tends to trend, one inside it to rotate).
//    For each trade's session, at the RTH open: where the open sits against yesterday's RTH value area (prior volume
//    profile VAH / VAL) and range (PDH / PDL): inside value / outside value but inside the range / outside the range.
//    And the 60-minute initial balance's width over the 10-session ADR, in thirds (trades after 09:30 only). Groups
//    learned on one year, the worst skipped in the other: HOLDS if 2025 -> 2026 gains at permutation p <= 0.05 and the
//    2026-learned group is the same and gains in 2025. 2 readings x 3 set-ups = 6 rules. Beside it, as context only:
//    how often each open type makes a trend day (range >= its ADR, close in the outer fifth) in 2019-24, 2025, 2026.
// B. TAKE PROFIT AT THE NEXT LEVEL. The nearest level ahead of the entry, from 15 families (as donchian_levels.mjs: prior
//    day & overnight, pivots, week, month, prior RTH profile, composite + nodes, naked POCs, swings, opening range, IB,
//    developing HOD/LOD, ADR projections, RTH open, London range, round 100s), if it lies 0.5-3 ATR ahead:
//      B1 target just short of it (0.1 ATR before);  B2 target through it (0.25 ATR past).
//    Otherwise the book's own target. 2 rules x 3 set-ups = 6.
// C. STOP BEHIND THE LEVEL JUST CLEARED. The nearest level behind the entry, 0.5-5 ATR back: stop 0.25 ATR past it when that
//    is tighter than the book's stop. 1 rule x 3 set-ups = 3.
// B and C re-run each trade on the 1-minute bars from its fill with the new target or stop (same entry, the book's other
// exits: its stop or target, the 40-minute exit where it has one, flat at its flat time; a bar reaching both is a loss;
// opposite signals and day rules left out, for both). Compared paired with the same re-run at the book's own exits.
// CONTROL: the same distances (in ATR) dealt to the qualifying trades at random, 500 times: is it the LEVEL that helps,
// or only the distance? HOLDS if the gain is above 0 in 2025 and in 2026 and beats the shuffles (p <= 0.10) in each.

// RESULT (2026-12-15; research/levels_hidden.txt / .json): 0 of 15 hold.
// - A: where the RTH open sits against yesterday's value and range does not change how often a day trends (2025: 25 /
//   23 / 21% inside value / outside value / outside range; 2026: 23 / 13 / 20%). For the Donchians an open outside
//   yesterday's range was the worst group for donchian_1250 and the 50K in both years, but weakly (p 0.22, 0.40). IB
//   width: nothing.
// - B / C: a target at (or through) the next level, or a stop behind the level just cleared, does worse than the books'
//   fixed ATR brackets in 2026 by $11-17 a trade per contract, and no better than the same distances dealt at random.
// - Why levels cannot sort trades: with 15 families and round 100s, 95-100% of entries have a level 0.5-3 ATR ahead and
//   one 0.5-5 ATR behind. "Near a level" is true almost everywhere, so it carries no information.

import fs from "node:fs";
import * as Lab from "./lib_levels.mjs";
import { loadBars } from "../src/data.mjs";
import { rangeRun } from "../src/grid.mjs";
import { indexAtOrAfter } from "../src/resample.mjs";
import { rawOffsets } from "../src/levels.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import * as L from "../mcp/lab.mjs";

const D = (s) => Date.parse(s + "T00:00:00Z"), FROM = D("2025-01-01"), TO = D("2026-10-31"), Y2 = D("2026-01-01");
const FILE = "data/mnq_1m_beta.bin", { bars: ALL } = loadBars(FILE);
const sample = Lab.loadSample({ file: FILE, from: FROM, to: TO, warmDays: 70 }), b = sample.b, n = b.close.length, off = rawOffsets(b);
const O = b.open, H = b.high, Lo = b.low, C = b.close, CT = b.ctMin, TD = b.tday;
const FAM = [["daylevels", {}], ["pivots", { style: "floor", period: "day" }], ["periodlevels", { period: "week" }], ["periodlevels", { period: "month" }],
  ["vprofile", { anchor: "rth", mode: "prior" }], ["vcomposite", {}], ["nakedpoc", {}], ["swings", { left: 5, right: 5 }], ["openrange", { minutes: 15 }],
  ["initialbalance", { minutes: 60 }], ["rangelevels", { period: "day" }], ["adrproj", {}], ["opens", { line: "rth" }], ["clockrange", { span: "london" }]];
const LINES = FAM.flatMap(([t, p]) => Object.values(Lab.studyLines(sample, t, 1, p)));
const VP = Lab.studyLines(sample, "vprofile", 1, { anchor: "rth", mode: "prior" }), DL = Lab.studyLines(sample, "daylevels", 1, {}), IB = Lab.studyLines(sample, "initialbalance", 1, { minutes: 60 });
function levelsAt(i) { const v = []; for (const ln of LINES) if (Number.isFinite(ln[i])) v.push(ln[i]); const real = C[i] - off[i], lo = Math.floor(real / 100) * 100; for (const q of [lo - 200, lo - 100, lo, lo + 100, lo + 200, lo + 300]) v.push(q + off[i]); return v; }

// day context per session td: open type and IB width
const dayCtx = new Map();
for (const d of sample.days) {
  const a = d.a, o = O[a], vah = VP.VAH[a], val = VP.VAL[a], pdh = DL.PDH[a], pdl = DL.PDL[a];
  const openT = !(vah > val) || !(pdh > pdl) ? -1 : o >= val && o <= vah ? 0 : o >= pdl && o <= pdh ? 1 : 2;
  let ibEnd = -1; for (let i = a; i <= d.z; i++) if (CT[i] >= 570) { ibEnd = i; break; }
  const ibW = ibEnd > 0 && d.U > 0 ? (IB["IB high"][ibEnd] - IB["IB low"][ibEnd]) / d.U : NaN;
  dayCtx.set(d.td, { openT, ibW, ibEnd });
}

const mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN), f2 = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "-");
function permP(y, skip, draws = 5000, seed = 13) {
  const k = skip.filter(Boolean).length, all = mean(y), gain = mean(y.filter((_, j) => !skip[j])) - all;
  if (!k || k === y.length) return { gain: NaN, p: NaN, k };
  const r = mulberry32(seed), idx = y.map((_, j) => j); let ge = 0;
  for (let q = 0; q < draws; q++) { for (let j = idx.length - 1; j > 0; j--) { const z = Math.floor(r() * (j + 1)); [idx[j], idx[z]] = [idx[z], idx[j]]; } let s = 0; for (let j = k; j < idx.length; j++) s += y[idx[j]]; if (s / (idx.length - k) - all >= gain - 1e-9) ge++; }
  return { gain, p: ge / draws, k };
}
// one trade re-run on the 1-minute bars: $ per contract, costs in (1 tick a side + $0.75 a side = $2.50)
function rerun(t, j0, stop, target, X) {
  const d = t.dir, ep = t.entryPrice, staleMs = X.staleBars > 0 ? X.staleBars * 120000 : Infinity;
  let mx = ep, mn = ep;
  for (let j = j0; j < n; j++) {
    if (TD[j] !== TD[j0] || CT[j] >= X.flattenCt) return d * (O[j] - ep) * 2 - 2.5;
    if (j > j0 && b.ts[j] - t.entryTime >= staleMs && (d > 0 ? mx - ep : ep - mn) < X.staleMfeAtr * t.atr) return d * (O[j] - ep) * 2 - 2.5;
    if (d > 0 ? Lo[j] <= stop : H[j] >= stop) return d * ((d > 0 ? Math.min(O[j], stop) : Math.max(O[j], stop)) - ep) * 2 - 2.5;
    if (j > j0 && (d > 0 ? H[j] >= target : Lo[j] <= target)) return d * ((d > 0 ? Math.max(O[j], target) : Math.min(O[j], target)) - ep) * 2 - 2.5;
    mx = Math.max(mx, H[j]); mn = Math.min(mn, Lo[j]);
  }
  return NaN;
}

const BOOKS = [["25K donchian_1250", "donchian_1250", "1250"], ["25K donchian_shipped", "donchian_shipped", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]];
const out = { run: new Date().toISOString(), books: {} };
console.log("Levels used less directly on the Donchian trades. $ a trade per contract; 2025 | 2026.\n");
// context: open type -> trend days, the market alone
{
  const trend = new Map();
  for (const d of sample.days) { const s = sample.sessions[d.k]; const rng = s.hi - s.lo, cl = s.close; const td = rng >= d.U && (cl - s.lo >= 0.8 * rng || cl - s.lo <= 0.2 * rng); trend.set(d.td, td); }
  const yrs = [["2025", FROM, Y2], ["2026", Y2, TO]];
  console.log("A context: share of trend days (range >= ADR, close in the outer fifth) by where the RTH open sat");
  for (const [y, a, z] of yrs) { const row = [0, 1, 2].map((g) => { const ds = sample.days.filter((d) => d.ms >= a && d.ms < z && dayCtx.get(d.td).openT === g); return `${["inside value", "outside value", "outside range"][g]} ${(100 * mean(ds.map((d) => (trend.get(d.td) ? 1 : 0)))).toFixed(0)}% of ${ds.length}`; }); console.log(`  ${y}: ${row.join(" | ")}`); }
  console.log("");
}
for (const [tag, s, ev] of BOOKS) {
  const cfg = await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday" } }), X = cfg.exec;
  let BS = null; const s0 = cfg.s, cap = { ...cfg, s: { ...s0, compute(bb, p) { BS = bb; return s0.compute(bb, p); } } };
  const tr = rangeRun(ALL, cap, FROM, ALL.ts[ALL.count - 1]).filter((t) => t.entryTime >= FROM && t.entryTime < TO);
  const rows = [];
  for (const t of tr) {
    const iS = indexAtOrAfter(b.ts, BS.ts[t.sigIdx] + 120000) - 1, iE = indexAtOrAfter(b.ts, t.entryTime);
    if (iS < 0 || iE < 0 || iE >= n || !(t.atr > 0)) continue;
    let j0 = iE; for (let j = iE; j < Math.min(n, iE + 2); j++) if (Lo[j] <= t.entryPrice && H[j] >= t.entryPrice) { j0 = j; break; }
    const lv = levelsAt(iS), d = t.dir, ep = t.entryPrice, a = t.atr;
    const ahead = lv.map((v) => d * (v - ep)).filter((x) => x >= 0.5 * a && x <= 3 * a), behind = lv.map((v) => d * (ep - v)).filter((x) => x >= 0.5 * a && x <= 5 * a);
    const xA = ahead.length ? Math.min(...ahead) / a : NaN, yB = behind.length ? Math.min(...behind) / a : NaN;
    const ctx = dayCtx.get(TD[iS]) || { openT: -1, ibW: NaN, ibEnd: -1 };
    rows.push({ t, j0, xA, yB, yr: t.entryTime < Y2 ? 2025 : 2026, y: t.pnl / t.contracts, openT: ctx.openT, ibW: iS >= ctx.ibEnd && ctx.ibEnd > 0 ? ctx.ibW : NaN, base: rerun(t, j0, t.stop, t.target, X) });
  }
  const R = { 2025: rows.filter((r) => r.yr === 2025), 2026: rows.filter((r) => r.yr === 2026) };
  console.log(`${tag}: ${R[2025].length} | ${R[2026].length} trades; booked $${mean(R[2025].map((r) => r.y)).toFixed(2)} | $${mean(R[2026].map((r) => r.y)).toFixed(2)}, re-run $${mean(R[2025].map((r) => r.base)).toFixed(2)} | $${mean(R[2026].map((r) => r.base)).toFixed(2)}`);
  const res = {};
  // A
  for (const [fname, grp] of [["open vs yesterday's value/range", (r) => r.openT], ["IB width / ADR (thirds)", null]]) {
    const build = (learn) => { if (grp) return grp; const v = learn.map((r) => r.ibW).filter(Number.isFinite).sort((p, q) => p - q), c = [v[Math.floor(v.length / 3)], v[Math.floor((2 * v.length) / 3)]]; return (r) => (!Number.isFinite(r.ibW) ? -1 : r.ibW < c[0] ? 0 : r.ibW < c[1] ? 1 : 2); };
    const la = (learn, test) => { const g = build(learn), m = [0, 1, 2].map((k) => { const v = learn.filter((r) => g(r) === k); return v.length >= 15 ? mean(v.map((r) => r.y)) : Infinity; }), w = m.indexOf(Math.min(...m)), tm = [0, 1, 2].map((k) => mean(test.filter((r) => g(r) === k).map((r) => r.y)));
      return { w, m, tm, ...permP(test.map((r) => r.y), test.map((r) => g(r) === w)) }; };
    const fw = la(R[2025], R[2026]), bw = la(R[2026], R[2025]), holds = fw.p <= 0.05 && fw.gain > 0 && bw.w === fw.w && bw.gain > 0;
    res[fname] = { fw, bw, holds };
    const names = grp ? ["inside value", "outside value", "outside range"] : ["narrow", "mid", "wide"];
    console.log(`  A ${fname.padEnd(34)} 2025 ${fw.m.map(f2).join(" / ")} -> 2026 ${fw.tm.map(f2).join(" / ")}; skip ${names[fw.w]}: gain ${f2(fw.gain)} p ${fw.p.toFixed(3)} | 2026-learned skip ${names[bw.w]}, 2025 gain ${f2(bw.gain)}${holds ? "  <-- HOLDS" : ""}`);
  }
  // B and C, with the shuffled-distance control
  const variants = [
    ["B1 target just short of the next level", (r) => r.xA, (r, x) => rerun(r.t, r.j0, r.t.stop, r.t.entryPrice + r.t.dir * (x - 0.1) * r.t.atr, X)],
    ["B2 target through the next level", (r) => r.xA, (r, x) => rerun(r.t, r.j0, r.t.stop, r.t.entryPrice + r.t.dir * (x + 0.25) * r.t.atr, X)],
    ["C stop behind the level just cleared", (r) => r.yB, (r, y) => { const st = r.t.entryPrice - r.t.dir * (y + 0.25) * r.t.atr; return rerun(r.t, r.j0, r.t.dir > 0 ? Math.max(st, r.t.stop) : Math.min(st, r.t.stop), r.t.target, X); }],
  ];
  for (const [vname, dist, alt] of variants) {
    const per = {};
    for (const yr of [2025, 2026]) {
      const q = R[yr].filter((r) => Number.isFinite(dist(r)) && Number.isFinite(r.base)), xs = q.map(dist), gains = q.map((r, j) => alt(r, xs[j]) - r.base);
      const real = mean(gains), rnd = mulberry32(17 + yr); let ge = 0;
      const all = R[yr].length, kept = q.length;
      for (let s2 = 0; s2 < 500; s2++) { const sh = xs.slice(); for (let j = sh.length - 1; j > 0; j--) { const z = Math.floor(rnd() * (j + 1)); [sh[j], sh[z]] = [sh[z], sh[j]]; } const g = mean(q.map((r, j) => alt(r, sh[j]) - r.base)); if (g >= real - 1e-9) ge++; }
      per[yr] = { gain: real, p: ge / 500, used: kept, of: all, perAll: (real * kept) / all };
    }
    const holds = per[2025].gain > 0 && per[2026].gain > 0 && per[2025].p <= 0.10 && per[2026].p <= 0.10;
    res[vname] = { per, holds };
    console.log(`  ${vname.padEnd(38)} ${[2025, 2026].map((y) => `${y}: ${f2(per[y].gain)} on ${per[y].used} of ${per[y].of} trades (shuffled distances as good: p ${per[y].p.toFixed(2)})`).join(" | ")}${holds ? "  <-- HOLDS" : ""}`);
  }
  out.books[tag] = res;
  console.log("");
}
const all = Object.values(out.books).flatMap((r) => Object.values(r));
console.log(`rules: ${all.length}; holding: ${all.filter((r) => r.holds).length}`);
fs.writeFileSync("research/levels_hidden.json", JSON.stringify(out, null, 1));

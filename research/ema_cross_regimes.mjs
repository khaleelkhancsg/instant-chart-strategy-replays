// Every 1-minute EMA crossover in 2025 and 2026: win rates by regime (choppy / trending, calm / volatile) and by
// exit (reward:risk, ATR-sized or fixed points), each against entries at every minute with the same exits.
//
//   node --max-old-space-size=8192 research/ema_cross_regimes.mjs
//
// The person (2026-12-04): "check every 1 minute EMA crossover in 2025 and 2026 ... choppy and volatile regimes ...
// 1:1 risk, ATR adjusted tp and sl ... play around with the RR and whether it should be ATR adjusted or not to find the
// highest WRs".
// - Data: data/mnq_1m_beta.bin, RTH (signal bars closing 08:30-14:55 CT), 2025-01-01 to 2026-10-30.
// - Crosses: EMA 12/26 (the box's row) and EMA 9/21, the indicator's arithmetic (SMA seed, then EMA), a cross when the
//   gap changes sign at a bar's close. Long on a cross up, short on a cross down.
// - Entry at the next bar's open. Target and stop from the entry: ATR-sized (multiples of the 1-minute ATR 14 at the
//   signal) or fixed points. Walk forward bar by bar: the first bar reaching either decides; a bar reaching both is a
//   loss; anything still open at 15:05 CT closes there (a win only if it is ahead). Costs for the net figures: 1 tick
//   of slippage a side and $0.75 a side, 1.25 points a round trip on MNQ ($2 a point).
// - Regimes at the signal, causal: chop = Kaufman's efficiency ratio over the last 30 bars (net move over path);
//   volatility = the 1-minute ATR over its average across the previous 20 sessions' RTH minutes. Each split in thirds
//   at cut-points taken from 2019-2024's RTH minutes, so 2025-2026 is labelled without hindsight.
// - Baseline: every RTH minute entered both ways with the same exits, in the same period and regime. A crossover's edge
//   is its win rate less the baseline's. A high win rate with no edge is the exit's geometry, not the crossover.
//
// RESULT (run 2026-12-04; 6,602 EMA 12/26 and 8,346 EMA 9/21 crossovers):
// - 1:1, 1 ATR: EMA 12/26 wins 49.5% against every minute's 49.8% (edge -0.2, z -0.4), net -1.45 points a trade; by half
//   +1.5 / -1.1 / +0.3 / -2.0. EMA 9/21 49.4% (edge -0.4). No edge in 2025 or 2026.
// - Regimes: choppy 49.1%, middling 50.1%, trending 56.8% (+7.0, z 1.7, but only 148 crossovers: 2% of them, since a
//   cross comes after a move has stalled, so the efficiency ratio is usually low at one); calm 49.3%, normal 50.9%,
//   volatile 48.7%. Choppy vs volatile makes almost no difference.
// - Exits (48 tried): the win rate is set by the ratio, not the crossover. 1:0.33 with a 3-ATR stop wins 75.1% (every
//   minute 75.4%); 1:0.5 about 66%; 1:1 about 49%; 1:2 about 33%; 1:3 about 25%. Every exit's edge is -2.5 to +0.0 and
//   every exit loses after costs (-0.9 to -3.5 points a trade). ATR-sized and fixed-point exits do the same at the same
//   size; small fixed stops (5-10 points) do worst, as costs are a bigger share.
// - The one lead (picked from 48 exits x 5 regimes, after looking): EMA 12/26 crossovers in the trending third with a
//   wide stop and small target, e.g. stop 3 ATR / target 1.5 ATR wins 78.4% against 66.5% (+11.9; 2025 +14.1, 2026 +9.5;
//   net +6.13 points), on about 148 trades in two years. EMA 9/21 shows a third of it (+3.2).

import { loadBars } from "../src/data.mjs";
import { atr } from "../src/indicators.mjs";
import { rawOffsets } from "../src/levels.mjs";

const D = (s) => Date.parse(s + "T00:00:00Z");
const { bars: b } = loadBars("data/mnq_1m_beta.bin");
const N = b.close.length, TS = b.ts, O = b.open, H = b.high, L = b.low, C = b.close, TD = b.tday, CT = b.ctMin;
const FIRST = 510, LAST = 895, FLAT = 905, COST = 1.25;
const a1 = atr(H, L, C, 14);

function emaSeries(x, n) { const v = new Float64Array(x.length); let c = 0, t = 0, p = NaN; for (let i = 0; i < x.length; i++) { if (c < n) { c++; t += x[i]; p = t / c; } else { c++; p = p + (2 / (n + 1)) * (x[i] - p); } v[i] = p; } return v; }
const close64 = Float64Array.from(C);
function crosses(f, s) { const a = emaSeries(close64, f), z = emaSeries(close64, s), out = new Int8Array(N); for (let i = s + 1; i < N; i++) { const d = a[i] - z[i], p = a[i - 1] - z[i - 1]; if (d > 0 && p <= 0) out[i] = 1; else if (d < 0 && p >= 0) out[i] = -1; } return out; }

// regimes: efficiency ratio over 30 bars; ATR against the previous 20 sessions' RTH average
const er = new Float64Array(N).fill(NaN), vr = new Float64Array(N).fill(NaN);
for (let i = 30; i < N; i++) { let p = 0; for (let k = i - 29; k <= i; k++) p += Math.abs(C[k] - C[k - 1]); er[i] = p > 0 ? Math.abs(C[i] - C[i - 30]) / p : 0; }
{ let td = -1, sum = 0, n = 0; const days = []; for (let i = 0; i < N; i++) { if (TD[i] !== td) { if (n) { days.push(sum / n); if (days.length > 20) days.shift(); } td = TD[i]; sum = 0; n = 0; } const ct = CT[i]; if (ct >= FIRST && ct < 900 && a1[i] > 0) { sum += a1[i]; n++; } if (days.length === 20) vr[i] = a1[i] / (days.reduce((x, y) => x + y, 0) / 20); } }
const rth = (i) => { const c = (CT[i] + 1) % 1440; return c >= FIRST && c <= LAST && TD[i + 1] === TD[i]; };
const terc = (arr, lo, hi) => { const v = []; for (let i = 0; i < N; i++) if (TS[i] >= lo && TS[i] < hi && rth(i) && Number.isFinite(arr[i])) v.push(arr[i]); v.sort((x, y) => x - y); return [v[Math.floor(v.length / 3)], v[Math.floor((2 * v.length) / 3)]]; };
const ERC = terc(er, D("2019-01-01"), D("2025-01-01")), VRC = terc(vr, D("2019-01-01"), D("2025-01-01"));
const third = (v, c) => (!Number.isFinite(v) ? -1 : v < c[0] ? 0 : v < c[1] ? 1 : 2);
const CHOP = ["choppy", "middling", "trending"], VOL = ["calm", "normal", "volatile"];

// exits: [label, kind, sl, tp]
const EXITS = [];
for (const sl of [0.5, 1, 2, 3]) for (const rr of [0.33, 0.5, 1, 1.5, 2, 3]) EXITS.push([`ATR: stop ${sl} ATR, target ${+(sl * rr).toFixed(2)} ATR (1:${rr})`, "atr", sl, sl * rr, rr]);
for (const sl of [5, 10, 20, 40]) for (const rr of [0.33, 0.5, 1, 1.5, 2, 3]) EXITS.push([`points: stop ${sl}, target ${+(sl * rr).toFixed(1)} (1:${rr})`, "pts", sl, sl * rr, rr]);
const E1 = EXITS.findIndex((e) => e[1] === "atr" && e[2] === 1 && e[4] === 1);   // the person's 1:1 ATR

// one entry: result in points (gross) and win flag
function race(i, dir, e) {
  const j0 = i + 1; if (TD[j0] !== TD[i]) return null;
  const P = O[j0], A = a1[i]; if (!(A > 0)) return null;
  const sl = e[1] === "atr" ? e[2] * A : e[2], tp = e[1] === "atr" ? e[3] * A : e[3];
  for (let j = j0; j < N && TD[j] === TD[i]; j++) {
    if (CT[j] >= FLAT) { const r = dir * (O[j] - P); return { win: r > 0, pts: r }; }
    const up = dir === 1 ? H[j] - P >= tp : P - L[j] >= tp, dn = dir === 1 ? P - L[j] >= sl : H[j] - P >= sl;
    if (dn) return { win: false, pts: -sl };
    if (up) return { win: true, pts: tp };
  }
  const j = Math.min(N - 1, j0); return { win: false, pts: 0 };
}

const PERIODS = [["2025 Jan-Jun", "2025-01-01", "2025-07-01"], ["2025 Jul-Dec", "2025-07-01", "2026-01-01"], ["2026 Jan-Jun", "2026-01-01", "2026-07-01"], ["2026 Jul-Oct", "2026-07-01", "2026-11-01"]].map(([l, a, z]) => ({ l, a: D(a), z: D(z) }));
const ALLP = { l: "2025-2026", a: D("2025-01-01"), z: D("2026-11-01") };
const perOf = (i) => PERIODS.findIndex((p) => TS[i] >= p.a && TS[i] < p.z);

// tallies: [exit][period][chop][vol] -> n, wins, pts ; for crossovers (per pair) and the every-minute baseline (both ways)
const NE = EXITS.length, NP = PERIODS.length, cell = (e, p, c, v) => ((e * NP + p) * 3 + c) * 3 + v;
const mk = () => ({ n: new Float64Array(NE * NP * 9), w: new Float64Array(NE * NP * 9), pts: new Float64Array(NE * NP * 9) });
const base = mk(), PAIRS = [[12, 26], [9, 21]], X = PAIRS.map(() => mk());
const add = (T, e, p, c, v, r) => { const k = cell(e, p, c, v); T.n[k]++; if (r.win) T.w[k]++; T.pts[k] += r.pts; };
const XS = PAIRS.map(([f, s]) => crosses(f, s));
for (let i = 1; i + 1 < N; i++) {
  if (TS[i] < ALLP.a || TS[i] >= ALLP.z || !rth(i)) continue;
  const p = perOf(i), c = third(er[i], ERC), v = third(vr[i], VRC); if (p < 0 || c < 0 || v < 0) continue;
  for (let e = 0; e < NE; e++) {
    for (const dir of [1, -1]) { const r = race(i, dir, EXITS[e]); if (r) add(base, e, p, c, v, r); }
    XS.forEach((xs, q) => { if (xs[i]) { const r = race(i, xs[i], EXITS[e]); if (r) add(X[q], e, p, c, v, r); } });
  }
}

// sums over chosen periods / regimes
const sum = (T, e, ps, cs, vs) => { let n = 0, w = 0, pts = 0; for (const p of ps) for (const c of cs) for (const v of vs) { const k = cell(e, p, c, v); n += T.n[k]; w += T.w[k]; pts += T.pts[k]; } return { n, wr: n ? w / n : NaN, pts: n ? pts / n : NaN }; };
const ALLPS = [0, 1, 2, 3], ALL3 = [0, 1, 2];
const pc = (x) => (Number.isFinite(x) ? (100 * x).toFixed(1) + "%" : "—"), sg = (x) => (Number.isFinite(x) ? (x >= 0 ? "+" : "") + (100 * x).toFixed(1) : "—"), pt = (x) => (Number.isFinite(x) ? (x >= 0 ? "+" : "") + x.toFixed(2) : "—");
const zOf = (k, n, p0) => (n ? (k - n * p0) / Math.sqrt(n * p0 * (1 - p0)) : NaN);

console.log(`1-minute EMA crossovers, MNQ RTH, 2025-01-01 to 2026-10-30. Regime cut-points from 2019-2024: efficiency ratio ${ERC.map((x) => x.toFixed(3)).join(" / ")}, ATR vs its 20-session average ${VRC.map((x) => x.toFixed(2)).join(" / ")}`);
console.log(`edge = the crossover's win rate less every minute's (both ways) with the same exit, period and regime; z from the binomial; net = points a trade after 1.25 points of costs\n`);
PAIRS.forEach(([f, s], q) => {
  console.log(`== EMA ${f}/${s}: 1:1, stop and target 1 ATR (the 1-minute ATR 14 at the signal) ==`);
  console.log(`${"".padEnd(26)}${"trades".padStart(8)}${"win".padStart(8)}${"every min".padStart(11)}${"edge".padStart(7)}${"z".padStart(6)}${"net pts".padStart(9)}`);
  const line = (label, ps, cs, vs) => { const a = sum(X[q], E1, ps, cs, vs), bb = sum(base, E1, ps, cs, vs), z = zOf(a.wr * a.n, a.n, bb.wr); console.log(`${label.padEnd(26)}${String(a.n).padStart(8)}${pc(a.wr).padStart(8)}${pc(bb.wr).padStart(11)}${sg(a.wr - bb.wr).padStart(7)}${(Number.isFinite(z) ? z.toFixed(1) : "—").padStart(6)}${pt(a.pts - COST).padStart(9)}`); };
  line("all, 2025-2026", ALLPS, ALL3, ALL3);
  PERIODS.forEach((p, k) => line(`  ${p.l}`, [k], ALL3, ALL3));
  CHOP.forEach((c, k) => line(`${c}`, ALLPS, [k], ALL3));
  VOL.forEach((v, k) => line(`${v}`, ALLPS, ALL3, [k]));
  console.log("  choppy / trending x calm / volatile:");
  for (const [ci, vi] of [[0, 0], [0, 2], [2, 0], [2, 2]]) { line(`  ${CHOP[ci]} + ${VOL[vi]}`, ALLPS, [ci], [vi]); for (const yr of [[0, 1], [2, 3]]) line(`    ${yr[0] === 0 ? "2025" : "2026"}`, yr, [ci], [vi]); }
  console.log("");
});
for (const [label, cs, vs] of [["all regimes", ALL3, ALL3], ["choppy", [0], ALL3], ["trending", [2], ALL3], ["volatile", ALL3, [2]], ["calm", ALL3, [0]]]) {
  console.log(`== Every exit, ${label}, 2025-2026, ranked by the EMA 12/26 crossover's win rate (EMA 9/21 beside it) ==`);
  console.log(`${"exit".padEnd(46)}${"12/26 win".padStart(10)}${"every min".padStart(11)}${"edge".padStart(7)}${"net pts".padStart(9)}${"| 9/21 win".padStart(11)}${"edge".padStart(7)}${"net pts".padStart(9)}${"  25/26 edge 12/26".padStart(20)}`);
  const rows = EXITS.map((e, k) => { const a = sum(X[0], k, ALLPS, cs, vs), bb = sum(base, k, ALLPS, cs, vs), c9 = sum(X[1], k, ALLPS, cs, vs), y25 = sum(X[0], k, [0, 1], cs, vs), b25 = sum(base, k, [0, 1], cs, vs), y26 = sum(X[0], k, [2, 3], cs, vs), b26 = sum(base, k, [2, 3], cs, vs); return { e, a, bb, c9, d25: y25.wr - b25.wr, d26: y26.wr - b26.wr }; }).sort((x, y) => y.a.wr - x.a.wr);
  for (const r of rows.slice(0, label === "all regimes" ? 48 : 8)) console.log(`${r.e[0].padEnd(46)}${pc(r.a.wr).padStart(10)}${pc(r.bb.wr).padStart(11)}${sg(r.a.wr - r.bb.wr).padStart(7)}${pt(r.a.pts - COST).padStart(9)}${pc(r.c9.wr).padStart(11)}${sg(r.c9.wr - r.bb.wr).padStart(7)}${pt(r.c9.pts - COST).padStart(9)}${`${sg(r.d25)} / ${sg(r.d26)}`.padStart(20)}`);
  console.log("");
}

// ── the full table, every pair x regime (each third of chop and volatility, and "any") x exit x year, for the page ──
{
  const fs = await import("node:fs");
  const R = [["any", ALL3], ...CHOP.map((c, k) => [c, [k]])], V = [["any", ALL3], ...VOL.map((v, k) => [v, [k]])];
  const rows = [], csv = ["pair,chop,volatility,exit_kind,stop,target,rr,years,trades,win_rate,every_minute_win_rate,edge,net_points_per_trade"];
  PAIRS.forEach(([f, s], q) => R.forEach(([cl, cs]) => V.forEach(([vl, vs]) => EXITS.forEach((e, k) => {
    for (const [yl, ps] of [["2025-2026", ALLPS], ["2025", [0, 1]], ["2026", [2, 3]]]) {
      const a = sum(X[q], k, ps, cs, vs), bb = sum(base, k, ps, cs, vs);
      const r = { pair: `${f}/${s}`, chop: cl, vol: vl, kind: e[1], stop: e[2], target: +e[3].toFixed(2), rr: e[4], years: yl, n: a.n, wr: a.wr, base: bb.wr, edge: a.wr - bb.wr, net: a.pts - COST };
      rows.push(r);
      csv.push([r.pair, cl, vl, e[1], e[2], r.target, `1:${e[4]}`, yl, a.n, a.wr, bb.wr, r.edge, r.net].map((x) => (typeof x === "number" ? (Number.isFinite(x) ? +x.toFixed(4) : "") : x)).join(","));
    }
  }))));
  fs.writeFileSync("research/ema_cross_regimes_table.csv", csv.join("\n") + "\n");
  fs.writeFileSync("research/ema_cross_regimes_table.json", JSON.stringify(rows));
  console.log(`wrote research/ema_cross_regimes_table.csv and .json (${rows.length} rows)`);
}

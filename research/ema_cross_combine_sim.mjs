// The 1:0.33 ATR exit (stop 3 ATR, target 1 ATR, ~75% win rate) on 1-minute EMA crossovers, run through the $1,250
// eval: how often does it reach +$1,250 before the $1,000 end-of-day trailing drawdown?
//
//   node --max-old-space-size=8192 research/ema_cross_combine_sim.mjs [--pair 12/26] [--sims 1000]
//
// The person (2026-12-04): "for the ATR 3 stop, target 1, 75% win rate, how often from 1000 simulations do you hit
// 1250 profit target before a 1000 max loss limit (EOD trailing)".
// - Trades: every EMA cross (12/26 by default) in RTH, 2025-01-01 to 2026-10-30, as ema_cross_regimes.mjs races them
//   (entry at the next open, stop 3 x the 1-minute ATR 14 at the signal, target 1 ATR, a bar reaching both is a loss,
//   flat at 15:05), but one position at a time: a cross while a trade is open is skipped.
// - Money: MNQ $2 a point a lot; costs 1.25 points a lot a round trip (1 tick slippage a side + $0.75 a side).
// - Account: target +$1,250 on closed P&L. Max loss: the floor sits $1,000 under the highest END-OF-DAY balance and
//   locks at the start balance once that peak reaches +$1,000 (the lab's rule). The floor is checked on live equity:
//   a trade's worst point (its adverse excursion, costs included) touching it fails the account.
// - 1,000 simulations: each draws whole trading days at random (with replacement) from 2025-2026, keeping each day's
//   trades in order, and runs until it passes or fails (no time limit). Also by year, and against the same trades with
//   the win/loss shuffled to a fair coin at the same 75% (no-edge control: what the exit's geometry alone gives).
// - "Full rules" adds the $600 daily loss limit (no more trades that day once the day is at -$600) and the 50%
//   consistency rule (best day at most half the total when the target is reached), as src/challenge.mjs.
//
// RESULT (run 2026-12-04; EMA 12/26: 4,289 trades, 75.1% won, stop about 51 points = $103 a lot, -0.86 points a trade net):
// - Pass rate of 1,000 simulations, 2025-26 days: 1 lot 16.9%, 2 lots 25.0%, 3 lots 28.3%, 4 lots 31.2%, 6 lots 32.2%,
//   8 lots 32.6%. 2026 alone 18-41%, 2025 alone 20-32%. Median 1-17 days to pass or fail.
// - A fair coin at 75% with the same exits: 13-32%, within a few points of the real trades (1,000 sims: about +-3).
// - No costs: 37-41%, still under the 44% a fair game gives a $1,250 target against $1,000 of room, because the
//   floor trails and a 3-ATR stop can be reached on live equity.
// - With the $600 daily limit and the 50% consistency rule: 12-21% (best 3 lots).
// - EMA 9/21: 12-22% at 1-3 lots (net -1.83 points a trade).

import { loadBars } from "../src/data.mjs";
import { atr } from "../src/indicators.mjs";
import { mulberry32 } from "../src/dayeval.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const [F, S] = arg("--pair", "12/26").split("/").map(Number), SIMS = +arg("--sims", 1000);
const D = (s) => Date.parse(s + "T00:00:00Z");
const { bars: b } = loadBars("data/mnq_1m_beta.bin");
const N = b.close.length, TS = b.ts, O = b.open, H = b.high, L = b.low, C = b.close, TD = b.tday, CT = b.ctMin;
const FIRST = 510, LAST = 895, FLAT = 905, COST = 1.25, SL = 3, TP = 1;
const a1 = atr(H, L, C, 14);
function emaSeries(x, n) { const v = new Float64Array(x.length); let c = 0, t = 0, p = NaN; for (let i = 0; i < x.length; i++) { if (c < n) { c++; t += x[i]; p = t / c; } else { c++; p = p + (2 / (n + 1)) * (x[i] - p); } v[i] = p; } return v; }
const c64 = Float64Array.from(C), ef = emaSeries(c64, F), es = emaSeries(c64, S);
const rth = (i) => { const c = (CT[i] + 1) % 1440; return c >= FIRST && c <= LAST && TD[i + 1] === TD[i]; };

// one trade: gross points, worst adverse points, exit bar
function race(i, dir) {
  const j0 = i + 1, P = O[j0], A = a1[i]; if (TD[j0] !== TD[i] || !(A > 0)) return null;
  const sl = SL * A, tp = TP * A; let mae = 0;
  for (let j = j0; j < N && TD[j] === TD[i]; j++) {
    if (CT[j] >= FLAT) { const r = dir * (O[j] - P); return { pts: r, mae: Math.max(mae, -r), j, atr: A }; }
    const adv = dir === 1 ? P - L[j] : H[j] - P, up = dir === 1 ? H[j] - P >= tp : P - L[j] >= tp;
    if (adv >= sl) return { pts: -sl, mae: sl, j, atr: A };
    mae = Math.max(mae, adv);
    if (up) return { pts: tp, mae, j, atr: A };
  }
  return null;
}

// the trades, one at a time, grouped by trading day
const days = new Map(); let busyTo = -1, nT = 0, nW = 0, sumAtr = 0;
for (let i = S + 1; i + 1 < N; i++) {
  if (TS[i] < D("2025-01-01") || TS[i] >= D("2026-11-01") || !rth(i) || i < busyTo) continue;
  const d = ef[i] - es[i], p = ef[i - 1] - es[i - 1], dir = d > 0 && p <= 0 ? 1 : d < 0 && p >= 0 ? -1 : 0;
  if (!dir) continue;
  const r = race(i, dir); if (!r) continue;
  busyTo = r.j; nT++; if (r.pts > 0) nW++; sumAtr += r.atr;
  const a = days.get(TD[i]) || []; a.push(r); days.set(TD[i], a);
}
// every RTH day in the period, with or without trades
for (let i = 0; i < N; i++) if (TS[i] >= D("2025-01-01") && TS[i] < D("2026-11-01") && rth(i) && !days.has(TD[i])) days.set(TD[i], []);
const WIN_MAE = [...days.values()].flat().filter((t) => t.pts > 0).map((t) => t.mae / t.atr);
const yearOf = (td) => new Date(td * 86400000).getUTCFullYear();
const ALL = [...days.keys()].sort((x, y) => x - y);

// one account from a stream of days; returns { pass, days, trades }
function account(nextDay, lots, { dll = 0, consistency = 0, costs = true } = {}) {
  let bal = 0, eodPeak = 0, locked = false, best = -Infinity, nd = 0, nt = 0;
  for (let guard = 0; guard < 5000; guard++) {
    const day = nextDay(); nd++;
    const floor = locked ? 0 : eodPeak - 1000; let dayPnl = 0;
    for (const t of day) {
      if (dll && dayPnl <= -dll) break;
      const cst = costs ? COST : 0, pnl = 2 * lots * (t.pts - cst), worst = bal - 2 * lots * (t.mae + cst);
      nt++;
      if (worst <= floor) return { pass: false, days: nd, trades: nt };
      bal += pnl; dayPnl += pnl;
      if (bal >= 1250) { const bd = Math.max(best, dayPnl); if (!consistency || bd <= consistency * bal) return { pass: true, days: nd, trades: nt }; }
    }
    best = Math.max(best, dayPnl);
    if (bal > eodPeak) eodPeak = bal;
    if (!locked && eodPeak >= 1000) locked = true;
  }
  return { pass: false, days: nd, trades: nt, unresolved: true };
}

function sims(pool, lots, opts = {}, seed = 20261204) {
  const r = mulberry32(seed); let pass = 0; const dd = [];
  let draw = () => days.get(pool[Math.floor(r() * pool.length)]);
  // fair coin: each trade a win with p 0.75 at its own ATR; a win's adverse excursion drawn from the real wins' (in ATRs)
  if (opts.coin) { const inner = draw; draw = () => inner().map((t) => (r() < 0.75 ? { ...t, pts: TP * t.atr, mae: WIN_MAE[Math.floor(r() * WIN_MAE.length)] * t.atr } : { ...t, pts: -SL * t.atr, mae: SL * t.atr })); }
  for (let s = 0; s < SIMS; s++) { const a = account(draw, lots, opts); if (a.pass) pass++; dd.push(a.days); }
  dd.sort((x, y) => x - y);
  return { pct: (100 * pass) / SIMS, medDays: dd[Math.floor(dd.length / 2)] };
}

const tot = [...days.values()].flat();
const netPts = tot.reduce((a, t) => a + t.pts - COST, 0) / tot.length;
console.log(`EMA ${F}/${S} crosses, one at a time, stop ${SL} ATR / target ${TP} ATR, 2025-01-01 to 2026-10-30`);
console.log(`${nT} trades on ${ALL.length} days, won ${((100 * nW) / nT).toFixed(1)}%, average ATR ${(sumAtr / nT).toFixed(1)} pts (stop ~${((SL * sumAtr) / nT).toFixed(0)} pts = $${((2 * SL * sumAtr) / nT).toFixed(0)} a lot), net ${netPts.toFixed(2)} pts a trade after costs\n`);
const POOLS = [["2025-2026", ALL], ["2025", ALL.filter((d) => yearOf(d) === 2025)], ["2026", ALL.filter((d) => yearOf(d) === 2026)]];
for (const lots of [1, 2, 3, 4, 6, 8]) {
  const line = [`${String(lots).padStart(2)} lots`];
  for (const [, pool] of POOLS) { const x = sims(pool, lots); line.push(`${x.pct.toFixed(1).padStart(5)}% (${String(x.medDays).padStart(3)}d)`); }
  const nc = sims(ALL, lots, { costs: false }), coin = sims(ALL, lots, { coin: true }), full = sims(ALL, lots, { dll: 600, consistency: 0.5 });
  line.push(`no costs ${nc.pct.toFixed(1)}%`, `fair coin ${coin.pct.toFixed(1)}%`, `full rules ${full.pct.toFixed(1)}%`);
  console.log(line.join("   "));
}
console.log(`\ncolumns: pass % of ${SIMS} simulations (median days to pass or fail) on 2025-26 / 2025 / 2026 days; then 2025-26 with no costs, with outcomes redrawn at a fair 75%, and with the $600 daily limit + 50% consistency`);

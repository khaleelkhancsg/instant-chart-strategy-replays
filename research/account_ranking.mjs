// Which strategy passes most on each account: the $1,250 eval (the person's 25K: $1,250 target, $1,000
// trailing, $600 daily) and the $3,000 eval (the 50K combine: $3,000, $2,000, $1,000).
//
//   node --max-old-space-size=8192 research/account_ranking.mjs
//
// The person (2026-12-15): "what is the most successful strategy for the 25k and 50k account sizes".
// - Bars: data/mnq_1m_beta.bin (to 2026-10-30). Each strategy at its own defaults for that eval
//   (src/evals.mjs evalBase, through mcp/lab.mjs resolveConfig), 1 tick of slippage a side, the drawdown
//   judged on live equity (evaluateOn 'intraday', as the firm does).
// - Calendar pass rate (the chart's sweep): a combine started on every day of a period, each replayed
//   over its next 30 calendar days. Periods by start date, 2025 and 2026 first (the person's weighting):
//   2025 Jan-Jun, 2025 Jul-Dec, 2026 Jan 1 - Jul 14 (where most of these books were tuned: in-sample),
//   and forward, Jul 15 - Sep 30 (nothing was chosen on these bars; windows run to Oct 30).
// - Beside each, its coin-flip twin (lib_eval1250 nullCfg: the same signal times, sizes and exits,
//   directions by coin), the mean of 5 seeds: what the book's timing and geometry give with no edge.
//
// RESULT (run 2026-12-15; research/account_ranking.txt). Pass % 2025 H1 / 2025 H2 / 2026 to Jul 14 / forward [twin]:
// - 50K ($3,000): donchian_shipped 42.5 / 46.2 / 29.7 / 55.8 (twins 27 / 19 / 19 / 26): the steadiest and the best
//   outside 2026, mean of 2025 + forward 48.2% against its twins' 23.9%. donchian_1250 (7 lots here) 36.5 / 25.5 / 59.5 /
//   44.2: best only in 2026, where it was tuned. donchian_eff_rth 49.7 / 35.3 / 21.0 / 36.4.
// - 25K ($1,250): donchian_1250 50.8 / 37.5 / 63.1 / 44.2 (twins 33 / 19 / 28 / 49): best in 2026 (tuned there) but no
//   better than its twin forward. donchian_shipped 46.4 / 40.8 / 30.3 / 44.2 (twins 29 / 23 / 28 / 24): level with it
//   outside 2026 (43.8% against 44.2%) and well clear of its twins forward. macd_momentum 43.1 / 21.7 / 47.2 / 49.4.
// - Everything else is under 30% outside 2026 on both accounts; the MACD fade, ORB and pullback books lose to their
//   twins on the 50K. The forward period is about 2.5 independent 30-day samples, so each rate is +-20 points or so.

import { loadBars } from "../src/data.mjs";
import { replayWindow, OUTCOME } from "../src/challenge.mjs";
import { rangeRun, gridStarts } from "../src/grid.mjs";
import * as L from "../mcp/lab.mjs";
import { nullCfg } from "./lib_eval1250.mjs";

const { bars } = loadBars("data/mnq_1m_beta.bin");
const D = (s) => Date.parse(s + "T00:00:00Z");
const PERIODS = [["2025 H1", "2025-01-01", "2025-07-01"], ["2025 H2", "2025-07-01", "2026-01-01"], ["2026 to Jul 14", "2026-01-01", "2026-07-15"], ["fwd Jul15-Sep30", "2026-07-15", "2026-10-01"]];
const IDS = ["donchian_1250", "donchian_shipped", "donchian_eff_rth", "trend_pullback", "orb_trend", "macd_fade_1250", "macd_momentum", "macd_cross", "trend_neutev", "tpl_channel", "momentum_roc", "macd_5m_quiet_anticipate", "noise_area"];
const SEEDS = 5;

function rates(trades, R) {
  return PERIODS.map(([, a, z]) => { const st = gridStarts(bars, R.windowDays, D(a), D(z)); let p = 0; for (const s of st) if (replayWindow(trades, s, R).outcome === OUTCOME.PASS) p++; return st.length ? (100 * p) / st.length : NaN; });
}
const run = (cfg) => rangeRun(bars, cfg, D("2025-01-01"), bars.ts[bars.count - 1]);
const f = (x) => (Number.isFinite(x) ? x.toFixed(1).padStart(5) : "    —");

for (const ev of ["1250", "3000"]) {
  console.log(`\n== ${ev === "1250" ? "$1,250 eval (25K)" : "$3,000 eval (50K)"}: calendar pass %, live equity, 1 tick slippage; [coin-flip twin]`);
  console.log(`${"".padEnd(26)}${PERIODS.map(([l]) => l.padStart(17)).join("")}   2025-26 trades  net/trade`);
  const rows = [];
  for (const id of IDS) {
    let cfg;
    try { cfg = await L.resolveConfig({ strategy: id, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday" } }); } catch (e) { console.log(`${id}: ${e.message}`); continue; }
    const tr = run(cfg), r = rates(tr, cfg.rules);
    const tw = Array.from({ length: SEEDS }, (_, k) => rates(run(nullCfg(cfg, k + 1)), cfg.rules));
    const twm = PERIODS.map((_, j) => tw.reduce((a, x) => a + x[j], 0) / SEEDS);
    const net = tr.reduce((a, t) => a + t.pnl, 0);
    rows.push({ id, r, twm, n: tr.length, per: tr.length ? net / tr.length : NaN });
    console.log(`${id.padEnd(26)}${r.map((x, j) => `${f(x)} [${f(twm[j])}]`.padStart(17)).join("")}   ${String(tr.length).padStart(6)}  ${(net / Math.max(1, tr.length)).toFixed(0).padStart(8)}`);
  }
  // the average over the two 2025 halves and the forward: the periods nothing (or almost nothing) was tuned on
  const oos = (x) => (x.r[0] + x.r[1] + x.r[3]) / 3, oosT = (x) => (x.twm[0] + x.twm[1] + x.twm[3]) / 3;
  console.log(`\n  ranked by the mean of 2025 H1, 2025 H2 and forward (out of sample for the 2026-tuned books):`);
  for (const x of rows.sort((a, b) => oos(b) - oos(a))) console.log(`  ${x.id.padEnd(26)} ${f(oos(x))}%  twin ${f(oosT(x))}%  edge over twin ${(oos(x) - oosT(x) >= 0 ? "+" : "") + (oos(x) - oosT(x)).toFixed(1)}`);
}

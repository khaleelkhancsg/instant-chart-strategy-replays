// donchian_1250 (the $1,250 bot, shipped settings) in 1,000 simulated $1,250 evals: how often does it reach +$1,250
// before the $1,000 end-of-day trailing drawdown? The same simulation as ema_cross_combine_sim.mjs.
//
//   node --max-old-space-size=8192 research/donchian_combine_sim.mjs [--sims 1000]
//
// The person (2026-12-04), after the EMA-cross run: "what about the donchian?"
// - Trades: runStrategy on data/mnq_1m_beta.bin (to 2026-10-30), the book's $1,250 config (its own sizing, 40-minute
//   exit, day stops), costs included as the engine books them.
// - Account: target +$1,250 on closed P&L; floor $1,000 under the highest end-of-day balance, locked at the start
//   balance once that peak reaches +$1,000; checked on live equity (each trade's worst point, its mae).
// - Each simulation draws whole trading days at random (with replacement) from a period, the day's trades in order,
//   until it passes or fails (no time limit). "Full rules" adds the $600 daily limit (no more trades once the day is at
//   -$600) and the 50% consistency rule.
// - Control: the book's coin-flip twins (lib_eval1250 nullCfg: the same signals' times, directions by coin), 20 seeds,
//   pooled, through the same simulation.
//
// RESULT (run 2026-12-04; 1,000 sims a cell, about +-3 points):
// - 2025 + 2026: 46.1% pass (median 7 days to pass or fail); twins 29.2%. 2025 46.2% (twins 28.0%); 2026 Jan-Jun 53.3%
//   (31.9%); 2026 Jul-Oct 41.1% (34.5%); forward Jul 15 - Oct 30 40.6% (35.5%); 2019-2024 36.6% (24.6%).
// - The $600 daily limit and the consistency rule change almost nothing (the book's own day stops already sit inside
//   them): 46.1% on 2025 + 2026.
// - Against the EMA 12/26 crossover with a 3-ATR stop / 1-ATR target (ema_cross_combine_sim.mjs): 17-33%, its fair coin
//   13-32%. The Donchian beats its twins by 17 points on 2025 + 2026, but only by about 5 since Jul 15.

import { loadBars } from "../src/data.mjs";
import { runStrategy } from "../src/run.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import { configOf, nullCfg } from "./lib_eval1250.mjs";

const SIMS = +(process.argv[process.argv.indexOf("--sims") + 1] || 1000) || 1000;
const D = (s) => Date.parse(s + "T00:00:00Z") / 86400000;
const { bars } = loadBars("data/mnq_1m_beta.bin");
const cfg = await configOf("donchian_1250", {}, "1250");
const run = (c) => runStrategy(bars, c.s, c.params, c.exec, { filter: c.filter, studies: c.studies }).trades;

// every RTH trading day, and each day's trades in order
const allDays = new Set();
for (let i = 0; i < bars.count; i++) { const ct = bars.ctMin[i]; if (ct >= 510 && ct < 900) allDays.add(bars.tday[i]); }
const byDay = (trades) => { const m = new Map(); for (const t of trades) { const a = m.get(t.tday) || []; a.push({ pnl: t.pnl, mae: Math.min(t.mae, t.pnl) }); m.set(t.tday, a); } return m; };
const real = byDay(run(cfg));
const twins = []; for (let k = 1; k <= 20; k++) twins.push(byDay(run(nullCfg(cfg, k))));

function account(nextDay, { dll = 0, consistency = 0 } = {}) {
  let bal = 0, eodPeak = 0, locked = false, best = -Infinity, nd = 0;
  for (let guard = 0; guard < 5000; guard++) {
    const day = nextDay(); nd++;
    const floor = locked ? 0 : eodPeak - 1000; let dayPnl = 0;
    for (const t of day) {
      if (dll && dayPnl <= -dll) break;
      if (bal + t.mae <= floor) return { pass: false, days: nd };
      bal += t.pnl; dayPnl += t.pnl;
      if (bal <= floor) return { pass: false, days: nd };
      if (bal >= 1250 && (!consistency || Math.max(best, dayPnl) <= consistency * bal)) return { pass: true, days: nd };
    }
    best = Math.max(best, dayPnl);
    if (bal > eodPeak) eodPeak = bal;
    if (!locked && eodPeak >= 1000) locked = true;
  }
  return { pass: false, days: nd };
}
function sims(maps, pool, opts = {}, seed = 20261204) {
  const r = mulberry32(seed); let pass = 0; const dd = [];
  const draw = () => { const m = maps[Math.floor(r() * maps.length)]; return m.get(pool[Math.floor(r() * pool.length)]) || []; };
  for (let s = 0; s < SIMS; s++) { const a = account(draw, opts); if (a.pass) pass++; dd.push(a.days); }
  dd.sort((x, y) => x - y);
  return { pct: (100 * pass) / SIMS, med: dd[Math.floor(dd.length / 2)] };
}

const days = [...allDays].sort((a, b) => a - b);
const POOLS = [
  ["2025 + 2026 (to Oct 30)", days.filter((d) => d >= D("2025-01-01"))],
  ["2025", days.filter((d) => d >= D("2025-01-01") && d < D("2026-01-01"))],
  ["2026 Jan-Jun", days.filter((d) => d >= D("2026-01-01") && d < D("2026-07-01"))],
  ["2026 Jul-Oct", days.filter((d) => d >= D("2026-07-01"))],
  ["forward Jul 15 - Oct 30", days.filter((d) => d >= D("2026-07-15"))],
  ["2019-2024 (check)", days.filter((d) => d < D("2025-01-01"))],
];
const stat = (m, pool) => { let n = 0, w = 0, net = 0; for (const d of pool) for (const t of m.get(d) || []) { n++; net += t.pnl; if (t.pnl > 0) w++; } return `${n} trades, ${n ? ((100 * w) / n).toFixed(1) : 0}% won, ${net >= 0 ? "+" : "-"}$${Math.abs(Math.round(net)).toLocaleString()}`; };
console.log(`donchian_1250 (shipped, $1,250 config), ${SIMS} simulated evals per cell: % reaching +$1,250 before the $1,000 EOD trailing floor (median days)\n`);
for (const [label, pool] of POOLS) {
  const a = sims([real], pool), f = sims([real], pool, { dll: 600, consistency: 0.5 }), t = sims(twins, pool), tf = sims(twins, pool, { dll: 600, consistency: 0.5 });
  console.log(`${label.padEnd(26)} ${a.pct.toFixed(1).padStart(5)}% (${a.med}d)   full rules ${f.pct.toFixed(1).padStart(5)}%   coin-flip twins ${t.pct.toFixed(1).padStart(5)}% / full ${tf.pct.toFixed(1).padStart(5)}%   [${stat(real, pool)}]`);
}

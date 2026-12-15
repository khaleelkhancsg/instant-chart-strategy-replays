// VWAP as an EXIT on the three shipped Donchian set-ups, against random-walk charts.
//
//   node --max-old-space-size=12288 research/vwap_exit.mjs [--charts 200]
//
// The person (2026-12-15), after hodlod_vwap.mjs: "instead of through VWAP, what about exiting at VWAP? considering price
// moves through it often, it would make sense to be an exit".
//
// Written before any run. RTH VWAP (8:30 CT anchor) built on the book's own 2-minute bars, as of each closed bar; no VWAP
// outside RTH, so nothing changes there. Four exits, each added to the book as shipped (bracket, 40-minute exit, day
// caps unchanged):
//   stop       a trade on VWAP's good side (a long closed above it) gets a stop AT VWAP, moved each bar, tighten-only: a
//              trade that comes back to VWAP leaves there, before going through it.
//   stop-.25   the same, 0.25 ATR beyond VWAP (room for the touch).
//   close      leave at the next open once a bar CLOSES through VWAP against a trade that was filled on its good side.
//   target     a trade on VWAP's far side (a long filled below it) leaves at the next open once a bar reaches VWAP.
// Scored as stochastic_pass.mjs: 90-day clock, live equity, 1 tick a side + $0.75 a side, the books' own day caps.
// It COUNTS only if the change in pass rate (exit minus as-shipped) beats 90% of the same change on random-walk charts
// (lib_levels placeboBars), in 2025 AND in 2026 (starts Jan 1 - Sep 30), the same way, and the per-trade net improves in
// both. Nothing here was tuned: 4 exits x 3 set-ups = 12 trials.

// RESULT (2026-12-15, 200 charts; research/vwap_exit.txt / .json): none counts. Every VWAP exit lowers 2026's pass rate on
// all three set-ups (by 1.5-14.7 points), and the cut is worse than on 188-200 of 200 random charts in most cells: on real
// markets, Donchian trades that come back to VWAP recover more often than geometry gives. The stop at VWAP costs the 50K
// 17.5 points in 2025 and 13.9 in 2026. The one gain, the 25K donchian_1250 leaving on a close through VWAP, +10.4 in 2025
// (9 of 200 charts as high), is -11.0 in 2026 (195). 12 trials.

import fs from "node:fs";
import { loadBars } from "../src/data.mjs";
import { replayWindow, OUTCOME } from "../src/challenge.mjs";
import { rangeRun, gridStarts } from "../src/grid.mjs";
import { placeboBars } from "./lib_levels.mjs";
import * as L from "../mcp/lab.mjs";

const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const NCH = Number(arg("--charts", 200));
const { bars } = loadBars("data/mnq_1m_beta.bin");
const DAY = 86400000, D = (s) => Date.parse(s + "T00:00:00Z"), LAST = bars.ts[bars.count - 1], CLOCK = 90;
const BOOKS = [["25K donchian_1250", "donchian_1250", "1250"], ["25K donchian_shipped", "donchian_shipped", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]];
const EXITS = ["base", "stop", "stop-.25", "close", "target"];
const PERIODS = [["2025", "2025-01-01", "2026-01-01"], ["2026", "2026-01-01", "2026-10-01"], ["2026 to Jul 14", "2026-01-01", "2026-07-15"], ["held back", "2026-07-15", "2026-10-01"]];

function rthVwap(b) {
  const n = b.close.length, out = new Float64Array(n).fill(NaN);
  let td = -1, sv = 0, spv = 0;
  for (let i = 0; i < n; i++) {
    const ct = b.ctMin[i];
    if (b.tday[i] !== td) { td = b.tday[i]; sv = 0; spv = 0; }
    if (ct < 510 || ct >= 900) continue;
    const p = (b.high[i] + b.low[i] + b.close[i]) / 3, v = b.volume[i] || 0; sv += v; spv += p * v;
    out[i] = sv > 0 ? spv / sv : p;
  }
  return out;
}
function withExit(cfg, kind) {
  if (kind === "base") return cfg;
  if (cfg.exec.stopFn || cfg.exec.exitFn) throw new Error("the book already has a stopFn / exitFn");
  let VW = null, B = null;
  const s0 = cfg.s, s = { ...s0, compute(b, p) { const o = s0.compute(b, p); VW = rthVwap(b); B = b; return o; } };
  const exec = { ...cfg.exec };
  if (kind === "stop" || kind === "stop-.25") {
    const off = kind === "stop" ? 0 : 0.25;
    exec.stopFn = (k, st) => { const w = VW[k]; if (!(w > 0)) return null; return st.dir === 1 ? (B.close[k] > w ? w - off * st.atr : null) : (B.close[k] < w ? w + off * st.atr : null); };
  } else if (kind === "close") {
    exec.exitFn = (k, dir, st) => { const w = VW[k]; if (!(w > 0)) return false; return dir === 1 ? st.fill > w && B.close[k] < w : st.fill < w && B.close[k] > w; };
  } else if (kind === "target") {
    exec.exitFn = (k, dir, st) => { const w = VW[k]; if (!(w > 0)) return false; return dir === 1 ? st.fill < w && B.high[k] >= w : st.fill > w && B.low[k] <= w; };
  }
  return { ...cfg, s, exec };
}
function calendar(trades, R, a, z) {
  let p = 0, n = 0;
  for (const s of gridStarts(bars, 1, D(a), D(z))) {
    if (s + DAY > LAST) continue;
    const days = Math.min(CLOCK, Math.floor((LAST - s) / DAY)), r = replayWindow(trades, s, { ...R, windowDays: days });
    if (r.outcome === OUTCOME.PASS) { p++; n++; } else if (r.outcome === OUTCOME.FAIL || days >= CLOCK) n++;
  }
  return n ? (100 * p) / n : NaN;
}
const perLot = (tr, a, z) => { const x = tr.filter((t) => t.entryTime >= D(a) && t.entryTime < D(z)); return { n: x.length, win: x.length ? (100 * x.filter((t) => t.pnl > 0).length) / x.length : NaN, net: x.length ? x.reduce((s, t) => s + t.pnl / t.contracts, 0) / x.length : NaN }; };

const cfgs = [];
for (const [tag, s, ev] of BOOKS) { const c = await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday", windowDays: CLOCK } }); cfgs.push({ tag, c }); }
const score = (b) => cfgs.map(({ c }) => EXITS.map((e) => { const cf = withExit(c, e), tr = rangeRun(b, cf, D("2025-01-01"), LAST); return { rates: PERIODS.map(([, a, z]) => calendar(tr, c.rules, a, z)), trades: PERIODS.map(([, a, z]) => perLot(tr, a, z)) }; }));

const t0 = Date.now(), real = score(bars), charts = [];
process.stderr.write(`  real: ${Math.round((Date.now() - t0) / 1000)}s\n`);
for (let k = 1; k <= NCH; k++) {
  charts.push(score(placeboBars(bars, 950000 + k)).map((bk) => bk.map((x) => ({ rates: x.rates, net: x.trades.map((t) => t.net) }))));
  if (k % 20 === 0) process.stderr.write(`  ${k}/${NCH} charts, ${Math.round((Date.now() - t0) / 1000)}s\n`);
}
fs.writeFileSync("research/vwap_exit.json", JSON.stringify({ run: new Date().toISOString(), charts: NCH, books: BOOKS.map((b) => b[0]), exits: EXITS, periods: PERIODS.map((p) => p[0]), real, chartDeltas: charts }, null, 0));

const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : "-"), sg = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(1) : "-");
console.log(`VWAP exits on the shipped Donchians: pass % (90-day clock) and $ a trade per lot; change from as shipped, and how many of ${NCH} random-walk charts gave at least that change\n`);
cfgs.forEach(({ tag }, b) => {
  console.log(tag);
  EXITS.forEach((e, x) => {
    const parts = PERIODS.map(([p], i) => {
      const r = real[b][x].rates[i], d = r - real[b][0].rates[i], tr = real[b][x].trades[i], dn = tr.net - real[b][0].trades[i].net;
      if (x === 0) return `${p} ${f1(r)}% (${tr.n} tr, ${f1(tr.win)}% won, $${f1(tr.net)})`;
      const cd = charts.map((c) => c[b][x].rates[i] - c[b][0].rates[i]).filter(Number.isFinite), ge = cd.filter((v) => v >= d).length;
      const cn = charts.map((c) => c[b][x].net[i] - c[b][0].net[i]).filter(Number.isFinite), gn = cn.filter((v) => v >= dn).length;
      return `${p} ${f1(r)}% (${sg(d)}, charts >= ${ge}) $${f1(tr.net)} (${sg(dn)}, ${gn})`;
    });
    console.log(`  ${e.padEnd(9)} ${parts.join(" | ")}`);
  });
  console.log("");
});

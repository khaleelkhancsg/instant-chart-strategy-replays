// The 60% loop's three 25K candidates: their trades in the selection months against the held-back months.
//   node --max-old-space-size=8192 research/pass60_trade_stats.mjs
// The person (2026-12-15): "for the held back data where you saw a large reduction in pass rate, were the win rates
// of trades affected?" Trades at one lot's worth (P&L per contract), so the pressing rule's sizes do not colour them.
import fs from "node:fs";
import { loadBars } from "../src/data.mjs";
import { rangeRun } from "../src/grid.mjs";
import * as L from "../mcp/lab.mjs";

const { bars } = loadBars("data/mnq_1m_beta.bin"), D = (s) => Date.parse(s + "T00:00:00Z"), LAST = bars.ts[bars.count - 1];
const rows = fs.readFileSync("research/pass60_trials_90dv2.jsonl", "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
const cands = rows.filter((r) => r.worst >= 60);
const base = { name: "25K donchian_eff_rth (as shipped in the lab)", base: "donchian_eff_rth", ev: "1250" };
const PER = [["2025 H1", "2025-01-01", "2025-07-01"], ["2025 H2", "2025-07-01", "2026-01-01"], ["2026 Q1", "2026-01-01", "2026-04-01"], ["2026 Apr-Jul14", "2026-04-01", "2026-07-15"], ["selection all", "2025-01-01", "2026-07-15"], ["HELD BACK Jul15-Oct30", "2026-07-15", "2026-11-01"]];
const st = (ts) => { const pl = ts.map((t) => t.pnl / t.contracts), w = pl.filter((x) => x > 0), l = pl.filter((x) => x <= 0); const gw = w.reduce((a, x) => a + x, 0), gl = -l.reduce((a, x) => a + x, 0);
  return { n: ts.length, win: ts.length ? (100 * w.length) / ts.length : NaN, avgW: w.length ? gw / w.length : NaN, avgL: l.length ? gl / l.length : NaN, pf: gl > 0 ? gw / gl : NaN, per: ts.length ? (gw - gl) / ts.length : NaN }; };
for (const t of [base, ...cands]) {
  const c = await L.resolveConfig({ strategy: t.base, eval: t.ev, params: t.params, exec: { slippageTicks: 1, ...(t.exec || {}) }, filter: t.filter, rules: { evaluateOn: "intraday", ...(t.rules || {}) }, studies: t.studies });
  if (t.risk && t.risk.maxLosses) c.exec.dayMaxLosses = t.risk.maxLosses;
  const tr = rangeRun(bars, c, D("2025-01-01"), LAST);
  console.log(`\n${t.name}`);
  for (const [lab, a, z] of PER) { const s = st(tr.filter((x) => x.entryTime >= D(a) && x.entryTime < D(z)));
    console.log(`  ${lab.padEnd(22)} ${String(s.n).padStart(4)} trades  won ${s.win.toFixed(1).padStart(5)}%  avg win $${s.avgW.toFixed(1).padStart(5)}  avg loss $${s.avgL.toFixed(1).padStart(5)}  PF ${s.pf.toFixed(2)}  $${s.per.toFixed(2).padStart(6)} a trade per lot`); }
}

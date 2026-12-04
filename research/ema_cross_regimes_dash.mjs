// Builds the dashboard's data file from research/ema_cross_regimes_table.json (written by ema_cross_regimes.mjs):
// every pair x regime x exit x years row, rounded as the page shows it, with the generating code beside the rows.
//
//   node research/ema_cross_regimes_dash.mjs <out.json>

import fs from "node:fs";

const R = JSON.parse(fs.readFileSync("research/ema_cross_regimes_table.json", "utf8"));
const r1 = (x, d) => (Number.isFinite(x) ? +x.toFixed(d) : null);
const exitLabel = (z) => (z.kind === "atr" ? `ATR: stop ${z.stop} ATR, target ${z.target} ATR (1:${z.rr})` : `Points: stop ${z.stop}, target ${z.target} (1:${z.rr})`);
const rows = R.map((z) => {
  const wr = r1(100 * z.wr, 1), base = r1(100 * z.base, 1);
  return {
    row_id: [z.pair, z.chop, z.vol, z.kind, z.stop, z.rr, z.years].join("|"),
    pair: z.pair, chop: z.chop, volatility: z.vol, exit: exitLabel(z), exit_kind: z.kind === "atr" ? "ATR-sized" : "Fixed points",
    stop: z.stop, target: z.target, rr: "1:" + z.rr, years: z.years, trades: z.n,
    win_rate: wr, every_minute_win_rate: base, edge: wr != null && base != null ? +(wr - base).toFixed(1) : null, net_points_per_trade: r1(z.net, 2),
  };
});
const meta = [
  { label: "ema_cross_regimes.mjs", value: fs.readFileSync("research/ema_cross_regimes.mjs", "utf8"), type: "code", lang: "javascript" },
  { label: "ema_cross_regimes_dash.mjs", value: fs.readFileSync("research/ema_cross_regimes_dash.mjs", "utf8"), type: "code", lang: "javascript" },
  { label: "Input", value: "data/mnq_1m_beta.bin: MNQ 1-minute bars, 2019-05 to 2026-10-30 (Databento to Sep 11 2026, TopstepX after)" },
  { label: "Rounding", value: "Win rates are percentages to 0.1. Edge is the crossover's rounded win rate less every minute's rounded win rate. Net points to 0.01, after 1.25 points of costs a round trip." },
];
fs.writeFileSync(process.argv[2], JSON.stringify({ rows, meta }));
console.log(`${rows.length} rows, ${(fs.statSync(process.argv[2]).size / 1024).toFixed(0)} KB`);

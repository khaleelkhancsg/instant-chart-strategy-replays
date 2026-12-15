// The round-100 thread from donchian_levels.mjs, read on 2019-2024 MNQ (a check: 2025-26 is the verdict, per the
// person). AHEAD = a round 100 (real price) between entry and target (1.75 ATR); BROKE = one within 0.5 ATR behind.
//   node --max-old-space-size=12288 research/donchian_round100_check.mjs
import { loadBars } from "../src/data.mjs";
import { rangeRun } from "../src/grid.mjs";
import { indexAtOrAfter } from "../src/resample.mjs";
import { rawOffsets } from "../src/levels.mjs";
import * as L from "../mcp/lab.mjs";
const { bars } = loadBars("data/mnq_1m_beta.bin"), off = rawOffsets(bars), C = bars.close;
const mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN), f2 = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "-");
const PER = [["2019-2024", "2019-06-01", "2025-01-01"], ["2025", "2025-01-01", "2026-01-01"], ["2026", "2026-01-01", "2026-10-31"]];
for (const [tag, s, ev] of [["25K donchian_1250", "donchian_1250", "1250"], ["25K donchian_shipped", "donchian_shipped", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]]) {
  const cfg = await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 } });
  let BS = null; const s0 = cfg.s, cap = { ...cfg, s: { ...s0, compute(bb, p) { BS = bb; return s0.compute(bb, p); } } };
  const tr = rangeRun(bars, cap, Date.parse("2019-06-01"), bars.ts[bars.count - 1]);
  console.log(tag);
  for (const [p, a, z] of PER) {
    const rows = tr.filter((t) => t.entryTime >= Date.parse(a) && t.entryTime < Date.parse(z)).map((t) => {
      const i = indexAtOrAfter(bars.ts, BS.ts[t.sigIdx] + 120000) - 1, c = C[i], d = t.dir, at = t.atr, real = c - off[i], lo = Math.floor(real / 100) * 100; let ah = 0, br = 0;
      for (const q of [lo - 100, lo, lo + 100, lo + 200]) { const x = d * (q + off[i] - c); if (x > 0 && x <= 1.75 * at) ah = 1; if (x < 0 && -x <= 0.5 * at) br = 1; }
      return { ah, br, y: t.pnl / t.contracts };
    });
    const g = (k, v) => rows.filter((r) => r[k] === v).map((r) => r.y);
    console.log(`  ${p.padEnd(10)} ${rows.length} trades  AHEAD round 100: no ${f2(mean(g("ah", 0)))} / yes ${f2(mean(g("ah", 1)))} (${(100 * g("ah", 1).length / rows.length).toFixed(0)}% yes)   BROKE round 100: no ${f2(mean(g("br", 0)))} / yes ${f2(mean(g("br", 1)))} (${(100 * g("br", 1).length / rows.length).toFixed(0)}% yes)`);
  }
}

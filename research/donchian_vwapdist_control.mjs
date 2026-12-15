// Control for the VWAP-distance skip (donchian_ema_support.mjs --pass): skip the same share of signals AT RANDOM, 40 seeds.
// If skipping the stretched third does no better than skipping a random third, the gain is fewer trades, not better ones.
//   node --max-old-space-size=12288 research/donchian_vwapdist_control.mjs
import { loadBars } from "../src/data.mjs";
import { rangeRun, gridStarts } from "../src/grid.mjs";
import { replayWindow, OUTCOME } from "../src/challenge.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import * as L from "../mcp/lab.mjs";
const { bars } = loadBars("data/mnq_1m_beta.bin");
const DAY = 86400000, D = (s) => Date.parse(s + "T00:00:00Z"), LASTMS = bars.ts[bars.count - 1];
const PER = [["2025", D("2025-01-01"), D("2026-01-01")], ["2026", D("2026-01-01"), D("2026-10-01")], ["held back", D("2026-07-15"), D("2026-10-01")]];
const REAL = { "25K donchian_1250": [67.9, 66.7, 71.8], "25K donchian_shipped": [24.4, 45.8, 55.1], "50K donchian_shipped": [41.1, 13.6, 21.8] };
const BOOKS = [["25K donchian_1250", "donchian_1250", "1250"], ["25K donchian_shipped", "donchian_shipped", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]];
function calendar(trades, R, a, z) { let p = 0, nn = 0; for (const s of gridStarts(bars, 1, a, z)) { if (s + DAY > LASTMS) continue; const days = Math.min(90, Math.floor((LASTMS - s) / DAY)), r = replayWindow(trades, s, { ...R, windowDays: days }); if (r.outcome === OUTCOME.PASS) { p++; nn++; } else if (r.outcome === OUTCOME.FAIL || days >= 90) nn++; } return nn ? (100 * p) / nn : NaN; }
const SHARE = { "25K donchian_1250": 1 - 325 / 474, "25K donchian_shipped": 1 - 359 / 482, "50K donchian_shipped": 1 - 490 / 564 };
for (const [tag, s, ev] of BOOKS) {
  const cfg = await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday", windowDays: 90 } }), rows = [];
  for (let seed = 1; seed <= 40; seed++) {
    const s0 = cfg.s, c2 = { ...cfg, s: { ...s0, compute(b, p) { const o = s0.compute(b, p), N = b.close.length, sm = Float64Array.from(o.sizeMult || new Float64Array(N).fill(1));
      for (let k = 0; k < N; k++) if (o.sig[k]) { const r = mulberry32((Math.floor(b.ts[k] / 60000) ^ (seed * 2654435761)) >>> 0)(); if (r < SHARE[tag]) sm[k] = 0; }
      return { ...o, sizeMult: sm }; } } };
    const tr = rangeRun(bars, c2, D("2025-01-01"), LASTMS); rows.push(PER.map(([, a, z]) => calendar(tr, cfg.rules, a, z)));
  }
  console.log(`${tag} (random skip of ${(100 * SHARE[tag]).toFixed(0)}% of signals, 40 seeds):`);
  PER.forEach(([p], i) => { const v = rows.map((r) => r[i]).sort((a, b) => a - b), m = v.reduce((a, x) => a + x, 0) / v.length; console.log(`  ${p.padEnd(10)} random skips: mean ${m.toFixed(1)}, range ${v[0].toFixed(1)}-${v[v.length - 1].toFixed(1)}; the VWAP-distance skip ${REAL[tag][i]} (${v.filter((x) => x >= REAL[tag][i]).length} of 40 random skips as high)`); });
}

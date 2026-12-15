// Do price levels around a Donchian signal tell a better trade from a worse one? For the indicator, used by a person.
//
//   node --max-old-space-size=16384 research/donchian_levels.mjs
//
// The person (2026-12-15): "do more research on support resistance, pivot levels, HOD LOD, volume profile etc to help
// with figuring general levels. Is there any possible way these could help the indicator on a discretionary level?"
//
// The discretionary reading of levels is: don't buy a breakout straight into resistance (a level between the entry and
// the target), and a breakout that has just cleared a level has it behind as support. Both are testable on the bots'
// own trades. Written before any run.
// - Trades: the three shipped set-ups (25K donchian_1250, 25K donchian_shipped, 50K donchian_shipped) as shipped, 1 tick
//   a side + $0.75 a side, data/mnq_1m_beta.bin, 2025-01-01 to 2026-10-30. Outcome: net $ a trade per contract.
// - At the signal (the last closed 1-minute bar at the signal bar's close; every level as of that bar, from the lab's
//   studies, src/studies.mjs, the chart's own), price c, direction d, the trade's ATR a, target distance 1.75 a:
//     AHEAD   a level of the family lies between c and the target (0 < d (L - c) <= 1.75 a): into resistance
//     BROKE   a level of the family lies just behind (0 < d (c - L) <= 0.5 a): just cleared, now support
// - 15 families: prior day & overnight (daylevels), floor pivots (day), week levels, month levels, the prior RTH volume
//   profile (POC / VAH / VAL), the 5-session composite profile and its nodes, naked POCs, swing highs/lows 5/5, the
//   15-minute opening range, the 60-minute initial balance and extensions, today's developing high/low (HOD / LOD), ADR
//   projections from the open, the RTH open, the London session range, and round 100s (on the real price). Plus ANY
//   (a level of any family ahead / behind) and COUNT AHEAD (how many families have one ahead: 0, 1-2, 3+).
// - Each reading's groups (yes/no; the count's three) are learned on one year and the worst skipped in the other.
//   HOLDS: learned on 2025, skipping in 2026 gains at permutation p <= 0.05, AND learned on 2026 the same group is the
//   one to skip and gains in 2025. 33 readings x 3 set-ups = 99 rules: luck gives about 5 at the first step.
// - A level that helps in both years goes to the indicator as a marked reading next to the signal, never silently.

// RESULT (2026-12-15; research/donchian_levels.txt, research/donchian_round100_check.txt):
// - 99 rules, 5 pass step (1): exactly luck's 5. Prior day / overnight, pivots, week and month levels, volume profiles,
//   naked POCs, swings, opening range, initial balance, today's HOD/LOD, ADR projections, the RTH open and London's range
//   tell nothing reliable about which breakout does better.
// - The one thread across set-ups and years is ROUND 100s (real price). Just CLEARED one (within 0.5 ATR behind; 7-17%
//   of trades) did better in 2019-2024, 2025 and 2026 for donchian_1250 (+14.77 vs +2.22, +9.71 vs +6.44, +47.04 vs
//   +10.05 $ a contract) and the 25K donchian_shipped; the 50K's 2026 is the exception. One AHEAD before the target did
//   worse in 2025 and 2026 on all three, but not in 2019-2024 (there slightly better). Echoes the Donchian loop's L3
//   ("through a round 100", research/donchian_ledger.md), frozen for the forward test. A lead; no rule ships.

import fs from "node:fs";
import * as Lab from "./lib_levels.mjs";
import { loadBars } from "../src/data.mjs";
import { rangeRun } from "../src/grid.mjs";
import { indexAtOrAfter } from "../src/resample.mjs";
import { rawOffsets } from "../src/levels.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import * as L from "../mcp/lab.mjs";

const DAY = 86400000, D = (s) => Date.parse(s + "T00:00:00Z"), FROM = D("2025-01-01"), TO = D("2026-10-31"), Y2 = D("2026-01-01");
const FILE = "data/mnq_1m_beta.bin", { bars: ALL } = loadBars(FILE);
const sample = Lab.loadSample({ file: FILE, from: FROM, to: TO, warmDays: 70 }), b = sample.b, n = b.close.length, off = rawOffsets(b);
const t0 = Date.now(), secs = () => ((Date.now() - t0) / 1000).toFixed(0);

const FAM = [
  ["prior day & overnight", "daylevels", {}], ["floor pivots", "pivots", { style: "floor", period: "day" }],
  ["week levels", "periodlevels", { period: "week" }], ["month levels", "periodlevels", { period: "month" }],
  ["prior RTH profile", "vprofile", { anchor: "rth", mode: "prior" }], ["5-session composite + nodes", "vcomposite", {}],
  ["naked POCs", "nakedpoc", {}], ["swings 5/5", "swings", { left: 5, right: 5 }], ["opening range 15m", "openrange", { minutes: 15 }],
  ["initial balance 60m", "initialbalance", { minutes: 60 }], ["HOD / LOD (developing)", "rangelevels", { period: "day" }],
  ["ADR projections", "adrproj", {}], ["RTH open", "opens", { line: "rth" }], ["London range", "clockrange", { span: "london" }],
];
const LINES = FAM.map(([name, type, params]) => { const r = Lab.studyLines(sample, type, 1, params); return { name, lines: Object.values(r) }; });
process.stderr.write(`  levels built, ${secs()}s\n`);
// round 100s on the real price: the nearest 100s each side, back on the chart's (back-adjusted) scale
LINES.push({ name: "round 100s", round: true });

function readings(i, d, a) {
  const c = b.close[i], tp = 1.75 * a, r = {};
  let anyA = 0, anyB = 0, cnt = 0;
  for (const F of LINES) {
    let ah = 0, br = 0;
    const test = (Lv) => { if (!Number.isFinite(Lv)) return; const x = d * (Lv - c); if (x > 0 && x <= tp) ah = 1; if (x < 0 && -x <= 0.5 * a) br = 1; };
    if (F.round) { const real = c - off[i], lo = Math.floor(real / 100) * 100; for (const q of [lo - 100, lo, lo + 100, lo + 200]) test(q + off[i]); }
    else for (const ln of F.lines) test(ln[i]);
    r[`AHEAD ${F.name}`] = ah; r[`BROKE ${F.name}`] = br; anyA |= ah; anyB |= br; cnt += ah;
  }
  r["AHEAD any family"] = anyA; r["BROKE any family"] = anyB; r["COUNT AHEAD (0 / 1-2 / 3+)"] = cnt === 0 ? 0 : cnt <= 2 ? 1 : 2;
  return r;
}
const FEATS = [...LINES.flatMap((F) => [`AHEAD ${F.name}`, `BROKE ${F.name}`]), "AHEAD any family", "BROKE any family", "COUNT AHEAD (0 / 1-2 / 3+)"];
const G = (f) => (f.startsWith("COUNT") ? 3 : 2);

const mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN);
const f2 = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "-");
function permP(y, skip, draws = 5000, seed = 11) {
  const k = skip.filter(Boolean).length, all = mean(y), gain = mean(y.filter((_, j) => !skip[j])) - all;
  if (!k || k === y.length) return { gain: NaN, p: NaN, k };
  const r = mulberry32(seed), idx = y.map((_, j) => j); let ge = 0;
  for (let q = 0; q < draws; q++) { for (let j = idx.length - 1; j > 0; j--) { const z = Math.floor(r() * (j + 1)); [idx[j], idx[z]] = [idx[z], idx[j]]; } let s = 0; for (let j = k; j < idx.length; j++) s += y[idx[j]]; if (s / (idx.length - k) - all >= gain - 1e-9) ge++; }
  return { gain, p: ge / draws, k };
}
function learnApply(f, learn, test) {
  const m = [...Array(G(f))].map((_, g) => { const v = learn.filter((r) => r.c[f] === g); return v.length >= 15 ? mean(v.map((r) => r.y)) : Infinity; });
  const worst = m.indexOf(Math.min(...m)), tm = [...Array(G(f))].map((_, g) => mean(test.filter((r) => r.c[f] === g).map((r) => r.y)));
  const share = [...Array(G(f))].map((_, g) => test.filter((r) => r.c[f] === g).length / test.length);
  return { worst, learnMeans: m, testMeans: tm, share, ...permP(test.map((r) => r.y), test.map((r) => r.c[f] === worst)) };
}

const BOOKS = [["25K donchian_1250", "donchian_1250", "1250"], ["25K donchian_shipped", "donchian_shipped", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]];
const out = { run: new Date().toISOString(), books: {} };
let step1 = 0, holds = 0, tried = 0;
console.log("Levels around a Donchian signal: AHEAD = one between entry and target (into resistance); BROKE = one just behind (cleared).");
console.log("Groups learned on one year, the worst skipped in the other; $ a trade per contract; p from 5,000 random skips of as many trades.\n");
for (const [tag, s, ev] of BOOKS) {
  const cfg = await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday" } });
  let BS = null; const s0 = cfg.s, cap = { ...cfg, s: { ...s0, compute(bb, p) { BS = bb; return s0.compute(bb, p); } } };
  const tr = rangeRun(ALL, cap, FROM, ALL.ts[ALL.count - 1]).filter((t) => t.entryTime >= FROM && t.entryTime < TO);
  const rows = [];
  for (const t of tr) { const i = indexAtOrAfter(b.ts, BS.ts[t.sigIdx] + 120000) - 1; if (i < 0 || !(t.atr > 0)) continue; rows.push({ c: readings(i, t.dir, t.atr), y: t.pnl / t.contracts, yr: t.entryTime < Y2 ? 2025 : 2026 }); }
  const R5 = rows.filter((r) => r.yr === 2025), R6 = rows.filter((r) => r.yr === 2026);
  console.log(`${tag}: 2025 ${R5.length} trades ($${mean(R5.map((r) => r.y)).toFixed(2)} a contract), 2026 ${R6.length} ($${mean(R6.map((r) => r.y)).toFixed(2)})`);
  const res = [];
  for (const f of FEATS) {
    const fw = learnApply(f, R5, R6), bw = learnApply(f, R6, R5), ok = fw.p <= 0.05 && fw.gain > 0, both = ok && bw.worst === fw.worst && bw.gain > 0;
    tried++; if (ok) step1++; if (both) holds++;
    res.push({ f, fw, bw, holds: both });
    const lab = (g) => (G(f) === 3 ? ["0", "1-2", "3+"][g] : g ? "yes" : "no");
    if (ok || both || fw.p <= 0.10 || f.includes("any") || f.startsWith("COUNT"))
      console.log(`  ${f.padEnd(40)} skip ${lab(fw.worst).padEnd(3)} 2025 ${fw.learnMeans.map(f2).join(" / ")} -> 2026 ${fw.testMeans.map(f2).join(" / ")} (share ${fw.share.map((x) => (100 * x).toFixed(0) + "%").join(" / ")})  gain ${f2(fw.gain)} p ${fw.p.toFixed(3)} | 2026-learned: skip ${lab(bw.worst)}, 2025 gain ${f2(bw.gain)}${both ? "  <-- HOLDS both ways" : ""}`);
  }
  out.books[tag] = { n: [R5.length, R6.length], res };
  console.log("");
}
console.log(`rules: ${tried}; step (1) ${step1} (luck about ${(0.05 * tried).toFixed(1)}); hold both ways ${holds}. ${secs()}s`);
out.step1 = step1; out.holds = holds; out.tried = tried;
fs.writeFileSync("research/donchian_levels.json", JSON.stringify(out, null, 1));

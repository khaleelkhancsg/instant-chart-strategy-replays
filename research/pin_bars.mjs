// Candles whose wick is bigger than the body, on one side (pin bars, hammers, shooting stars): a signal on their own, and
// context before a Donchian breakout.
//
//   node --max-old-space-size=16384 research/pin_bars.mjs --year 2026 --tag screen26          (the screen)
//   node --max-old-space-size=16384 research/pin_bars.mjs --year 2025 --only "a|b" --tag conf25  (confirm, frozen)
//   node --max-old-space-size=16384 research/pin_bars.mjs --donchian                          (Part 2)
//
// The person (2026-12-15): "what about candles that had a larger wick than the actual body, in one direction".
// Before: a "long rejection wick" (wick > 60% of the range) failed the idea loop's screen (idea_lab.mjs batch 1); "no
// rejection wick" on the Donchian breakout bar did nothing (donchian_ledger.md batch 9); the breakout bar's wick against it
// sorted nothing (donchian_absorption.mjs). This tests the person's definition.
//
// Written before any run.
// A pin bar: one wick at least k x the body (k = 1, 2, 3; a body of 0 counts as a tick), the other wick at most half the
// long one. An upper-wick pin (price pushed up and refused) calls DOWN; a lower-wick pin calls UP.
// PART 1, ON ITS OWN (72 strategies): bars of 1, 2 or 5 minutes, signal at the bar's close 08:45-14:30 CT, entered at the
// next 1-minute open the way the pin calls. Variants: k 1 / 2 / 3; any size, or the bar's range at least its ATR 14; anywhere,
// or the pin made the session's high (upper wick) / low (lower wick) so far; target and stop both 0.5 or both 1.0 of that
// ATR (a minute reaching both is a loss; flat by 15:05). Net points a trade after 1.25 of costs, against 100 placebo markets
// (every minute's direction flipped: a pin's shape survives, its memory does not). SCREEN (2026): both halves beat 90 of 100
// the same way (a pin that calls the wrong way counts too: then it is a continuation signal), 100+ trades a half; an edge
// needs net > 0 both halves. Passes are set beside what each placebo market gets against the other 99. CONFIRM (2025, rules
// frozen in research/pin_bars_frozen.txt): the same way, 95 of 100, net > 0.
// PART 2, BEFORE A DONCHIAN BREAKOUT (12 rules): in the 5 two-minute bars before the signal bar, a pin (k 1 or 2) against
// the breakout (an upper-wick pin before a long: sellers refused price there) or with it (a lower-wick pin before a long).
// The three shipped set-ups; yes / no group learned on one year and skipped in the other; HOLDS as donchian_absorption.mjs.

// RESULT (2026-12-15; research/pin_bars_*.txt / .json):
// - Part 1, on their own: 2026 screen 1 of 72 pass (placebo median 1), at a net loss (-0.39 a trade). 1-minute pins
//   that made the day's high or low called the turn 3-5 points of win rate better than placebo in 2026 (51.5-52.9% against
//   47.5-49.9%); on 2025, frozen, the pass nets -2.30 (16 of 100) and that whole family sits at or below placebo. Ordinary
//   pins (k 1-3, 1 / 2 / 5 minutes) win what a random bar of the same shape wins, or less. Not confirmed.
// - Part 2, before a Donchian breakout: 1 of 12 holds (luck 0.6): on the 50K book a pin AGAINST the breakout in the five
//   bars before it (wick >= body) marked the better trades (2026 +20.77 vs -6.91, 2025 +12.63 vs +11.17 $ a contract); the
//   25K shipped book leans the same way both years (+17.18 vs +2.06, +9.73 vs +1.36), donchian_1250 is flat, and at
//   wick >= 2x body it does not hold. Read as: a level that was refused, then broken, carries on. A lead.
// Trials: 72 + 5 + 12.

import fs from "node:fs";
import * as Lab from "./lib_levels.mjs";
import { loadBars } from "../src/data.mjs";
import { resample, indexAtOrAfter } from "../src/resample.mjs";
import { atr } from "../src/indicators.mjs";
import { rangeRun } from "../src/grid.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import * as L from "../mcp/lab.mjs";

const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PLACEBOS = Number(arg("--placebos", 100)), YEAR = Number(arg("--year", 2026)), FILE = arg("--file", "data/mnq_1m_beta.bin"), TAG = arg("--tag", "");
const FROM = Date.UTC(YEAR, 0, 1), TO = YEAR === 2026 ? Date.UTC(2026, 9, 31) : Date.UTC(YEAR + 1, 0, 1), H2 = Date.UTC(YEAR, 6, 1);
const ONLY = arg("--only", "") ? arg("--only").split("|").map((s) => s.trim()) : null;
const COST = 1.25, t0 = Date.now(), secs = () => ((Date.now() - t0) / 1000).toFixed(0);
const pinOf = (o, h, l, c, k) => { const body = Math.max(Math.abs(c - o), 0.25), up = h - Math.max(o, c), dn = Math.min(o, c) - l; if (up >= k * body && dn <= 0.5 * up) return -1; if (dn >= k * body && up <= 0.5 * dn) return 1; return 0; };

if (!args.includes("--donchian")) {
  const STRATS = [];
  for (const tf of [1, 2, 5]) for (const k of [1, 2, 3]) for (const big of [0, 1]) for (const ext of [0, 1]) for (const r of [0.5, 1.0])
    STRATS.push({ tf, k, big, ext, r, name: `pin ${tf}m, wick >= ${k}x body${big ? ", range >= ATR" : ""}${ext ? ", at the day's high/low" : ""}, bracket ${r} ATR` });
  const WANT = ONLY ? STRATS.filter((s) => ONLY.includes(s.name)) : STRATS;
  if (!WANT.length) throw new Error("no strategies match --only");
  function measure(sample) {
    const b = sample.b, O = b.open, H = b.high, Lo = b.low, C = b.close, CT = b.ctMin, TD = b.tday, n = C.length;
    const acc = WANT.map(() => new Float64Array(6));
    for (const tf of [1, 2, 5]) {
      const want = WANT.map((s, j) => [s, j]).filter(([s]) => s.tf === tf); if (!want.length) continue;
      const B = tf === 1 ? b : resample(b, tf), A = atr(B.high, B.low, B.close, 14), m = B.close.length;
      let td = -1, hi = -Infinity, lo = Infinity;
      for (let q = 1; q < m; q++) {
        const end = indexAtOrAfter(b.ts, B.ts[q] + tf * 60000) - 1; if (end < 0 || end + 1 >= n) continue;
        if (TD[end] !== td) { td = TD[end]; hi = -Infinity; lo = Infinity; }
        const ct0 = CT[indexAtOrAfter(b.ts, B.ts[q])];
        if (ct0 >= 510 && ct0 < 900) { const newHi = B.high[q] >= hi, newLo = B.low[q] <= lo; hi = Math.max(hi, B.high[q]); lo = Math.min(lo, B.low[q]); B._nh = newHi; B._nl = newLo; } else continue;
        const ctc = CT[end]; if (ctc < 525 || ctc > 870 || b.ts[end] < FROM || b.ts[end] >= TO) continue;
        const a = A[q - 1]; if (!(a > 0)) continue;
        const h = b.ts[end] >= H2 ? 1 : 0, rg = B.high[q] - B.low[q];
        for (const [s, j] of want) {
          const dir = pinOf(B.open[q], B.high[q], B.low[q], B.close[q], s.k); if (!dir) continue;
          if (s.big && rg < a) continue;
          if (s.ext && !(dir < 0 ? B._nh : B._nl)) continue;
          const e = O[end + 1], R = s.r * a, tp = e + dir * R, sl = e - dir * R; let pts = NaN;
          for (let z = end + 1; z < n; z++) {
            if (TD[z] !== TD[end] || CT[z] >= 905) { pts = dir * (O[z] - e); break; }
            const hitS = dir > 0 ? Lo[z] <= sl : H[z] >= sl, hitT = dir > 0 ? H[z] >= tp : Lo[z] <= tp;
            if (hitS) { pts = -R; break; } if (hitT) { pts = R; break; }
          }
          if (!Number.isFinite(pts)) continue;
          const A6 = acc[j], o = h * 3; A6[o]++; A6[o + 1] += pts - COST; if (pts > 0) A6[o + 2]++;
        }
      }
    }
    return acc.map((a) => ({ nh: [a[0], a[3]], n: a[0] + a[3], h1: a[0] ? a[1] / a[0] : NaN, h2: a[3] ? a[4] / a[3] : NaN, edge: a[0] + a[3] ? (a[1] + a[4]) / (a[0] + a[3]) : NaN, win: a[0] + a[3] ? (a[2] + a[5]) / (a[0] + a[3]) : NaN }));
  }
  const real = Lab.loadSample({ file: FILE, from: FROM, to: TO, warmDays: 10 }), R = measure(real);
  process.stderr.write(`  real: ${secs()}s\n`);
  const pl = []; for (let p = 0; p < PLACEBOS; p++) { pl.push(measure({ ...real, b: Lab.placeboBars(real.b, 99000 + p) })); if ((p + 1) % 10 === 0) process.stderr.write(`  ${p + 1}/${PLACEBOS} placebo markets, ${secs()}s\n`); }
  const below = (k, key, v) => pl.filter((o) => Number.isFinite(o[k][key]) && o[k][key] < v).length, above = (k, key, v) => pl.filter((o) => Number.isFinite(o[k][key]) && o[k][key] > v).length;
  const pt = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "-"), MINH = 100, CONF = ONLY ? 95 : 90;
  const rows = R.map((o, k) => {
    const up = [below(k, "edge", o.edge), below(k, "h1", o.h1), below(k, "h2", o.h2)], dn = [above(k, "edge", o.edge), above(k, "h1", o.h1), above(k, "h2", o.h2)];
    const enough = o.nh[0] >= MINH && o.nh[1] >= MINH, pm = pl.map((p) => p[k].edge).filter(Number.isFinite).sort((a, b2) => a - b2), pw = pl.map((p) => p[k].win).filter(Number.isFinite).sort((a, b2) => a - b2);
    const screen = enough && up[1] >= 90 && up[2] >= 90 ? "better" : enough && dn[1] >= 90 && dn[2] >= 90 ? "worse" : "";
    return { name: WANT[k].name, ...o, placeboMedian: pm[pm.length >> 1], placeboWin: pw[pw.length >> 1], beatsUp: up, beatsDn: dn, screen, edgeOk: screen === "better" && o.h1 > 0 && o.h2 > 0, overall: o.n >= 2 * MINH && up[0] >= CONF ? "better" : o.n >= 2 * MINH && dn[0] >= CONF ? "worse" : "" };
  });
  console.log(`Pin bars on their own, ${YEAR}, ${PLACEBOS} placebo markets, ${WANT.length} strategies; ${secs()}s. Net points a trade after 1.25 of costs; [overall / H1 / H2] placebo markets beaten\n`);
  const show = (r) => console.log(`  ${r.name.padEnd(68)} n ${String(r.n).padStart(6)}  net ${pt(r.edge).padStart(6)} (placebo ${pt(r.placeboMedian)})  won ${(100 * r.win).toFixed(1)}% (placebo ${(100 * r.placeboWin).toFixed(1)}%)  halves ${pt(r.h1)} / ${pt(r.h2)}  up [${r.beatsUp.join("/")}] down [${r.beatsDn.join("/")}]${r.screen ? "  SCREEN: " + r.screen + (r.edgeOk ? " (net > 0 both halves)" : "") : ""}${r.overall ? `  overall (${CONF}): ` + r.overall : ""}`);
  if (ONLY) rows.forEach(show);
  else {
    const pass = rows.filter((r) => r.screen); console.log(`screen passes: ${pass.length} of ${rows.length} (${pass.filter((r) => r.edgeOk).length} with net > 0 both halves)`); pass.forEach(show);
    console.log("\nevery strategy, by timeframe:"); rows.forEach(show);
    const chance = pl.map((_, p) => R.filter((o, k) => { const q = pl[p][k]; if (!(q.nh[0] >= MINH && q.nh[1] >= MINH)) return false; const ot = pl.filter((_, z) => z !== p);
      const b1 = ot.filter((z) => z[k].h1 < q.h1).length, b2 = ot.filter((z) => z[k].h2 < q.h2).length, c1 = ot.filter((z) => z[k].h1 > q.h1).length, c2 = ot.filter((z) => z[k].h2 > q.h2).length; return (b1 >= 89 && b2 >= 89) || (c1 >= 89 && c2 >= 89); }).length).sort((a, b2) => a - b2);
    console.log(`\nscreen passes on each placebo market (against the other 99): median ${chance[chance.length >> 1]}, 90th pct ${chance[Math.floor(0.9 * chance.length)]}; the real market: ${pass.length}`);
  }
  if (TAG) fs.writeFileSync(`research/pin_bars_${TAG}.json`, JSON.stringify({ run: new Date().toISOString(), year: YEAR, placebos: PLACEBOS, rows }, null, 1));
} else {
  // PART 2
  const DAY = 86400000, F0 = Date.UTC(2025, 0, 1), F1 = Date.UTC(2026, 9, 31), Y2 = Date.UTC(2026, 0, 1), { bars: ALL } = loadBars(FILE);
  const mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN), f2 = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "-");
  function permP(y, skip, draws = 5000, seed = 23) { const k = skip.filter(Boolean).length, all = mean(y), gain = mean(y.filter((_, j) => !skip[j])) - all; if (!k || k === y.length) return { gain: NaN, p: NaN, k };
    const r = mulberry32(seed), idx = y.map((_, j) => j); let ge = 0; for (let q = 0; q < draws; q++) { for (let j = idx.length - 1; j > 0; j--) { const z = Math.floor(r() * (j + 1)); [idx[j], idx[z]] = [idx[z], idx[j]]; } let s = 0; for (let j = k; j < idx.length; j++) s += y[idx[j]]; if (s / (idx.length - k) - all >= gain - 1e-9) ge++; } return { gain, p: ge / draws, k }; }
  const FE = []; for (const k of [1, 2]) for (const side of ["against", "with"]) FE.push({ k, side, name: `pin (wick >= ${k}x body) ${side} the breakout in the 5 bars before` });
  let tried = 0, s1 = 0, hold = 0;
  console.log("Pin bars before a Donchian breakout: $ a trade per contract, groups no / yes; learned on one year, worse group skipped in the other\n");
  for (const [tag, s, ev] of [["25K donchian_1250", "donchian_1250", "1250"], ["25K donchian_shipped", "donchian_shipped", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]]) {
    const cfg = await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 } });
    let BS = null; const s0 = cfg.s, cap = { ...cfg, s: { ...s0, compute(bb, p) { BS = bb; return s0.compute(bb, p); } } };
    const tr = rangeRun(ALL, cap, F0, ALL.ts[ALL.count - 1]).filter((t) => t.entryTime >= F0 && t.entryTime < F1 && t.sigIdx >= 6);
    const rows = tr.map((t) => { const c = {}; for (const f of FE) { let yes = 0; for (let q = t.sigIdx - 5; q < t.sigIdx; q++) { const p = pinOf(BS.open[q], BS.high[q], BS.low[q], BS.close[q], f.k); if (p && (f.side === "against" ? p === -t.dir : p === t.dir)) yes = 1; } c[f.name] = yes; }
      return { c, y: t.pnl / t.contracts, yr: t.entryTime < Y2 ? 2025 : 2026 }; });
    const R5 = rows.filter((r) => r.yr === 2025), R6 = rows.filter((r) => r.yr === 2026);
    console.log(`${tag}: ${R5.length} | ${R6.length} trades`);
    for (const f of FE) {
      const la = (learn, test) => { const m = [0, 1].map((g) => { const v = learn.filter((r) => r.c[f.name] === g); return v.length >= 15 ? mean(v.map((r) => r.y)) : Infinity; }), w = m.indexOf(Math.min(...m)); return { w, m, tm: [0, 1].map((g) => mean(test.filter((r) => r.c[f.name] === g).map((r) => r.y))), share: test.filter((r) => r.c[f.name] === 1).length / test.length, ...permP(test.map((r) => r.y), test.map((r) => r.c[f.name] === w)) }; };
      const fw = la(R5, R6), bw = la(R6, R5), ok = fw.p <= 0.05 && fw.gain > 0, both = ok && bw.w === fw.w && bw.gain > 0; tried++; if (ok) s1++; if (both) hold++;
      console.log(`  ${f.name.padEnd(52)} 2025 ${fw.m.map(f2).join(" / ")} -> 2026 ${fw.tm.map(f2).join(" / ")} (yes ${(100 * fw.share).toFixed(0)}%); skip ${fw.w ? "yes" : "no"}: gain ${f2(fw.gain)} p ${fw.p.toFixed(3)} | 2026-learned skip ${bw.w ? "yes" : "no"}, 2025 gain ${f2(bw.gain)}${both ? "  <-- HOLDS" : ""}`);
    }
    console.log("");
  }
  console.log(`rules ${tried}; step (1) ${s1} (luck ${(0.05 * tried).toFixed(1)}); hold both ways ${hold}`);
}

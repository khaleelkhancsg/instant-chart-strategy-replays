// Fading the day's projected high or low, and trading through VWAP. Screened against placebo markets.
//
//   node --max-old-space-size=16384 research/hodlod_vwap.mjs --year 2026 --tag screen26             (the screen)
//   node --max-old-space-size=16384 research/hodlod_vwap.mjs --year 2025 --only "a|b" --tag conf25  (confirm, frozen)
//
// The person (2026-12-15): "what about using average range to determine highs and low of day, then alongside that
// utilising VWAP with these other strategies to effectively short the HOD or long the LOD?" and, on price going through
// RTH VWAP more often than chance (turn_context.mjs, both years): "cant that knowledge be utilised? rather than bounce
// calls, this could be used in some other way."
//
// Written before any run. Everything on 1-minute bars, RTH (8:30-15:00 CT), each trade flat by the session's last RTH
// bar. Costs 1.25 points a round trip (1 tick a side + $0.75 a side on MNQ). E = the day's expected move, known before
// the open: the VXN close dated before the session / 100 x the contract's real price at the RTH open / sqrt(252), in
// points (about 450 in 2026). The VXN called 20% of 2026's RTH range, against 10% for the 10-day average range.
//
// A. FADE THE PROJECTED EXTREME (192 strategies). Short at a new session high once the RTH range so far is at least m x E
//    (the day has used its expected range); long at a new low the same way. Signal at a bar's close, 8:45-14:30, the first
//    one a side a day; enter at the next open.
//    - m: 0.5, 0.75, 1.0, 1.25.
//    - VWAP stretch: off, or the close at least 1 or 2 RTH-VWAP standard deviations beyond VWAP (volume-weighted).
//    - Trend: off, or only against yesterday's RTH direction (short the high only after an up day): regime_bias.mjs's
//      one lead (daily trend, next NY session reverses, p 0.01, found after looking).
//    - Stop 0.15 or 0.3 E past the entry. Target: at VWAP (a limit at the last closed bar's VWAP, moved each bar),
//      THROUGH VWAP (0.15 E past it: price goes through VWAP more than chance), or a fixed 0.15 / 0.3 E. A target on the
//      wrong side of the entry skips the trade.
// B. TRADE THROUGH VWAP (72 strategies). When the last close was above RTH VWAP, a sell stop rests at that VWAP for the
//    next bar (below: a buy stop): price reaching VWAP is expected to carry on through it. Filled at the VWAP, or the open
//    when it gaps past. 8:45-14:30.
//    - Target and stop, each 0.05, 0.1 or 0.2 E from the fill.
//    - First touch a side a day, or every touch (one position a side at a time).
//    - Approach: off, or price was at least 0.1 E from VWAP on that side within the last 30 minutes (a real approach,
//      not chop around the line).
//    - Trend: off, or only against yesterday's direction.
// A bar reaching both stop and target is a loss (the entry bar too). Every strategy's net points a trade are judged
// against 100 placebo markets (lib_levels placeboBars: every minute's direction flipped; VWAP, ranges, E's real price all
// rebuilt). SCREEN (2026): both halves (Jan-Jun, Jul-Oct) beat 90 of 100 placebo markets the same way, 30+ trades a half;
// an edge also needs the net above 0 in both. The count of passes is set beside what each placebo market gets against the
// other 99. CONFIRM (2025, rules frozen in research/hodlod_vwap_frozen.txt before it runs): the same way, beating 95 of 100
// over the year, net above 0. Then NQ 2010-2018 for anything left.

// RESULT (2026-12-15; outputs research/hodlod_vwap_*.txt / .json, frozen rules in research/hodlod_vwap_frozen.txt):
// - 2026 screen: 1 of 264 passes (placebo markets: median 2, 90th pct 8). No fade of the projected extreme passes (0 of
//   192); as a family the fades do WORSE than placebo markets in both years (2026 -4.28 a trade against -0.97; 2025 -2.75
//   against -0.74): the days that use up their expected range tend to keep going. On NQ 2010-2018 the fades are random
//   (7 worse, 8 better of 192).
// - The one pass, through VWAP, first touch, approach, vs yesterday, 0.05 E target / 0.2 E stop: 2026 +4.27 a trade
//   (98 of 100). 2025 frozen: +0.02 (79 of 100). Not confirmed.
// - After looking at 2025 (a lead): the first-touch through-VWAP family beat 90 placebo markets 9 of 36 times in 2026 and
//   13 of 36 in 2025 (chance about 3.6), and "target 0.1 E, stop 0.2 E, first touch, vs yesterday" made +4.49 and +4.68 a
//   trade. Frozen and run on NQ 2010-2018: the lead nets -1.19 against placebo -1.21 (60 of 100); the family 5 of 36 (2
//   worse). Not confirmed. Price going through VWAP is real in 2025-2026 but too small and too recent to trade.
// Trials: 264 (2026) + 1 (2025) + 37 (NQ).

import fs from "node:fs";
import * as Lab from "./lib_levels.mjs";
import { rawOffsets } from "../src/levels.mjs";

const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PLACEBOS = Number(arg("--placebos", 100)), YEAR = Number(arg("--year", 2026)), FILE = arg("--file", "data/mnq_1m_beta.bin");
const FROM = arg("--from", "") ? Date.parse(arg("--from")) : Date.UTC(YEAR, 0, 1);
const TO = arg("--to", "") ? Date.parse(arg("--to")) : YEAR === 2026 ? Date.UTC(2026, 9, 31) : Date.UTC(YEAR + 1, 0, 1);
const H2 = arg("--h2", "") ? Date.parse(arg("--h2")) : arg("--from", "") ? (FROM + TO) / 2 : Date.UTC(YEAR, 6, 1), TAG = arg("--tag", "");
const ONLY = arg("--only", "") ? arg("--only").split("|").map((s) => s.trim()) : null;
const COST = 1.25, T0 = 525, T1 = 870, DAY = 86400000, t0 = Date.now(), secs = () => ((Date.now() - t0) / 1000).toFixed(0);

// the VXN close dated before each session
const vx = fs.readFileSync("data/raw/fred/VXNCLS.csv", "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(",")).filter(([, v]) => v && v !== ".").map(([d, v]) => [Date.parse(d + "T00:00:00Z"), +v]).sort((a, b) => a[0] - b[0]);
const vxnBefore = (ms) => { let lo = 0, hi = vx.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vx[m][0] < ms) lo = m + 1; else hi = m; } return lo > 0 ? vx[lo - 1][1] : NaN; };

const STRATS = [];
for (const m of [0.5, 0.75, 1.0, 1.25]) for (const z of [0, 1, 2]) for (const tr of [0, 1]) for (const s of [0.15, 0.3]) for (const tg of ["vwap", "thru", "f0.15", "f0.3"])
  STRATS.push({ kind: "A", m, z, tr, s, tg, name: `fade extreme: range ${m} E${z ? `, ${z} sd past VWAP` : ""}${tr ? ", vs yesterday" : ""}, stop ${s} E, target ${tg === "vwap" ? "VWAP" : tg === "thru" ? "through VWAP" : tg.slice(1) + " E"}` });
for (const t of [0.05, 0.1, 0.2]) for (const s of [0.05, 0.1, 0.2]) for (const first of [1, 0]) for (const ap of [0, 1]) for (const tr of [0, 1])
  STRATS.push({ kind: "B", t, s, first, ap, tr, name: `through VWAP: target ${t} E, stop ${s} E, ${first ? "first touch" : "every touch"}${ap ? ", approach" : ""}${tr ? ", vs yesterday" : ""}` });
const WANT = ONLY ? STRATS.filter((x) => ONLY.includes(x.name)) : STRATS;
if (!WANT.length) throw new Error("no strategies match --only");
const NA = 4 * 3 * 2; // fade signal families (m, z, trend)

function measure(sample) {
  const { b, sessions, days } = sample, O = b.open, H = b.high, L = b.low, C = b.close, V = b.volume, off = rawOffsets(b);
  const acc = WANT.map(() => new Float64Array(6)); // n1, sum1, win1, n2, sum2, win2
  const idx = new Map(WANT.map((x, k) => [x, k])), keyA = new Map(WANT.map((x, k) => [x, k]).filter(([x]) => x.kind === "A").map(([x, k]) => [`${x.m}|${x.z}|${x.tr}|${x.s}|${x.tg}`, k]));
  const add = (k, h, pts) => { if (k === undefined) return; const a = acc[k], q = h * 3; a[q]++; a[q + 1] += pts - COST; if (pts - COST > 0) a[q + 2]++; };
  const n = C.length, vw = new Float64Array(n), sd = new Float64Array(n), rhi = new Float64Array(n), rlo = new Float64Array(n), far = new Float64Array(n);
  for (const d of days) {
    const a = d.a, z = d.z, ses = sessions[d.k], prev = sessions[d.k - 1];
    if (!prev || prev.rthA < 0) continue;
    const E = (vxnBefore(d.ms) / 100) * (O[a] - off[a]) / Math.sqrt(252);
    if (!(E > 0)) continue;
    const yDir = Math.sign(C[prev.rthZ] - O[prev.rthA]), h = d.ms >= H2 ? 1 : 0;
    let sv = 0, spv = 0, sp2 = 0, hi = -Infinity, lo = Infinity;
    for (let i = a; i <= z; i++) {
      const p = (H[i] + L[i] + C[i]) / 3, v = V[i] || 0; sv += v; spv += p * v; sp2 += p * p * v;
      vw[i] = sv > 0 ? spv / sv : p; sd[i] = sv > 0 ? Math.sqrt(Math.max(0, sp2 / sv - vw[i] * vw[i])) : 0;
      hi = Math.max(hi, H[i]); lo = Math.min(lo, L[i]); rhi[i] = hi; rlo[i] = lo;
    }
    // A: one pass a side finds each family's first signal, then every exit runs from it
    for (const side of [-1, 1]) {
      const firstSig = new Int32Array(NA).fill(-1);
      for (let i = a + 1; i < z; i++) {
        const ct = b.ctMin[i]; if (ct < T0 || ct > T1) continue;
        const newX = side < 0 ? H[i] >= rhi[i - 1] : L[i] <= rlo[i - 1]; if (!newX) continue;
        const used = (rhi[i] - rlo[i]) / E, st = sd[i] > 0 ? (side < 0 ? (C[i] - vw[i]) / sd[i] : (vw[i] - C[i]) / sd[i]) : 0, vsY = side < 0 ? yDir > 0 : yDir < 0;
        let f = 0;
        for (const m of [0.5, 0.75, 1.0, 1.25]) for (const zz of [0, 1, 2]) for (const tr of [0, 1]) { if (firstSig[f] < 0 && used >= m && (zz === 0 || st >= zz) && (!tr || vsY)) firstSig[f] = i; f++; }
      }
      let f = 0;
      for (const m of [0.5, 0.75, 1.0, 1.25]) for (const zz of [0, 1, 2]) for (const tr of [0, 1]) {
        const i = firstSig[f++]; if (i < 0 || i + 1 > z) continue;
        const e = O[i + 1], dir = side; // short at a high (side -1), long at a low (+1)
        for (const s of [0.15, 0.3]) for (const tg of ["vwap", "thru", "f0.15", "f0.3"]) {
          const k = keyA.get(`${m}|${zz}|${tr}|${s}|${tg}`); if (k === undefined) continue;
          const stop = e - dir * s * E; let out = NaN;
          for (let j = i + 1; j <= z; j++) {
            const tpx = tg === "vwap" ? vw[j - 1] : tg === "thru" ? vw[j - 1] + dir * 0.15 * E : e + dir * Number(tg.slice(1)) * E;
            if (j === i + 1 && dir * (tpx - e) <= 0) { out = null; break; }          // target already on the wrong side: skip
            if (dir > 0 ? L[j] <= stop : H[j] >= stop) { out = dir * ((dir > 0 ? Math.min(O[j], stop) : Math.max(O[j], stop)) - e); break; }
            if (dir * (tpx - e) > 0 && (dir > 0 ? H[j] >= tpx : L[j] <= tpx)) { out = dir * ((dir > 0 ? Math.max(O[j], tpx) : Math.min(O[j], tpx)) - e); break; }
            if (j === z) out = dir * (C[z] - e);
          }
          if (out !== null && Number.isFinite(out)) add(k, h, out);
        }
      }
    }
    // B: through VWAP, a side at a time, each strategy with its own position
    for (const x of WANT) {
      if (x.kind !== "B") continue;
      const k = idx.get(x);
      for (const dir of [-1, 1]) {              // -1: price above VWAP, sell stop at it; +1: below, buy stop
        if (x.tr && !(dir < 0 ? yDir > 0 : yDir < 0)) continue;
        let busyTo = -1, done = false;
        for (let j = a + 2; j <= z && !done; j++) {
          const ct = b.ctMin[j]; if (ct < T0 || ct > T1 || j <= busyTo) continue;
          const lvl = vw[j - 1]; if (!(dir < 0 ? C[j - 1] > lvl : C[j - 1] < lvl)) continue;
          if (x.ap) { let ok = false; for (let q = Math.max(a, j - 30); q < j && !ok; q++) if ((dir < 0 ? C[q] - vw[q] : vw[q] - C[q]) >= 0.1 * E) ok = true; if (!ok) continue; }
          if (!(dir < 0 ? L[j] <= lvl : H[j] >= lvl)) continue;
          const e = dir < 0 ? Math.min(O[j], lvl) : Math.max(O[j], lvl), tp = e + dir * x.t * E, sp = e - dir * x.s * E;
          let out = NaN, q = j;
          for (; q <= z; q++) {
            const o = q === j ? e : O[q];
            if (dir > 0 ? L[q] <= sp : H[q] >= sp) { out = dir * ((dir > 0 ? Math.min(o, sp) : Math.max(o, sp)) - e); break; }
            if (dir > 0 ? H[q] >= tp : L[q] <= tp) { out = dir * ((dir > 0 ? Math.max(o, tp) : Math.min(o, tp)) - e); break; }
            if (q === z) { out = dir * (C[z] - e); break; }
          }
          add(k, h, out); busyTo = q; if (x.first) done = true;
        }
      }
    }
  }
  return acc.map((a) => ({ nh: [a[0], a[3]], n: a[0] + a[3], h1: a[0] ? a[1] / a[0] : NaN, h2: a[3] ? a[4] / a[3] : NaN, edge: a[0] + a[3] ? (a[1] + a[4]) / (a[0] + a[3]) : NaN, win: a[0] + a[3] ? (a[2] + a[5]) / (a[0] + a[3]) : NaN }));
}

const real = Lab.loadSample({ file: FILE, from: FROM, to: TO, warmDays: 10 });
const R = measure(real);
process.stderr.write(`  ${FILE} ${new Date(FROM).toISOString().slice(0, 10)} to ${new Date(TO).toISOString().slice(0, 10)}, ${WANT.length} strategies, real market: ${secs()}s\n`);
const pl = [];
for (let p = 0; p < PLACEBOS; p++) {
  pl.push(measure({ ...real, b: Lab.placeboBars(real.b, 97000 + p) }));
  if ((p + 1) % 10 === 0) process.stderr.write(`  ${p + 1}/${PLACEBOS} placebo markets, ${secs()}s\n`);
}
const below = (k, key, v) => pl.filter((o) => Number.isFinite(o[k][key]) && o[k][key] < v).length;
const above = (k, key, v) => pl.filter((o) => Number.isFinite(o[k][key]) && o[k][key] > v).length;
const pt = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "-");
const MINH = 30, CONF = ONLY ? 95 : 90;
const rows = R.map((o, k) => {
  const up = [below(k, "edge", o.edge), below(k, "h1", o.h1), below(k, "h2", o.h2)], dn = [above(k, "edge", o.edge), above(k, "h1", o.h1), above(k, "h2", o.h2)];
  const enough = o.nh[0] >= MINH && o.nh[1] >= MINH, pmed = pl.map((p) => p[k].edge).filter(Number.isFinite).sort((a, b) => a - b);
  const screen = enough && up[1] >= 90 && up[2] >= 90 ? "better" : enough && dn[1] >= 90 && dn[2] >= 90 ? "worse" : "";
  return { name: WANT[k].name, ...o, placeboMedian: pmed.length ? pmed[pmed.length >> 1] : NaN, beatsUp: up, beatsDn: dn, screen, edgeOk: screen === "better" && o.h1 > 0 && o.h2 > 0, overall: o.n >= 2 * MINH && up[0] >= CONF ? "better" : o.n >= 2 * MINH && dn[0] >= CONF ? "worse" : "" };
});
console.log(`HOD/LOD fade and through-VWAP, ${FILE} ${new Date(FROM).toISOString().slice(0, 10)} to ${new Date(TO).toISOString().slice(0, 10)}, ${PLACEBOS} placebo markets, ${WANT.length} strategies; ${secs()}s`);
console.log(`net points a trade after 1.25 points of costs (placebo median beside it); [x/y/z] = placebo markets beaten overall / H1 / H2\n`);
const show = (r) => console.log(`  ${r.name.padEnd(86)} n ${String(r.n).padStart(5)}  net ${pt(r.edge).padStart(7)} (placebo ${pt(r.placeboMedian)})  won ${(100 * r.win).toFixed(1)}%  halves ${pt(r.h1)} / ${pt(r.h2)}  up [${r.beatsUp.join("/")}] down [${r.beatsDn.join("/")}]${r.screen ? "  SCREEN: " + r.screen + (r.edgeOk ? " (net > 0 both halves)" : "") : ""}${r.overall ? `  overall (${CONF}): ` + r.overall : ""}`);
if (ONLY) rows.forEach(show);
else {
  for (const kind of ["A", "B"]) {
    const rk = rows.filter((_, k) => WANT[k].kind === kind), pass = rk.filter((r) => r.screen);
    console.log(`${kind === "A" ? "A. fade the projected extreme" : "B. through VWAP"}: screen passes ${pass.length} of ${rk.length} (${pass.filter((r) => r.screen === "better").length} better, ${pass.filter((r) => r.edgeOk).length} also net > 0 both halves)`);
    pass.forEach(show);
    console.log(`  best net (n ${2 * MINH}+):`); rk.filter((r) => r.n >= 2 * MINH).sort((a, b) => b.edge - a.edge).slice(0, 8).forEach(show);
    console.log("");
  }
  const chance = pl.map((_, p) => R.filter((o, k) => { const q = pl[p][k]; if (!(q.nh[0] >= MINH && q.nh[1] >= MINH)) return false; const ot = pl.filter((_, zz) => zz !== p);
    const b1 = ot.filter((zz) => zz[k].h1 < q.h1).length, b2 = ot.filter((zz) => zz[k].h2 < q.h2).length, c1 = ot.filter((zz) => zz[k].h1 > q.h1).length, c2 = ot.filter((zz) => zz[k].h2 > q.h2).length; return (b1 >= 89 && b2 >= 89) || (c1 >= 89 && c2 >= 89); }).length).sort((a, b) => a - b);
  console.log(`screen passes on each placebo market (against the other 99): median ${chance[chance.length >> 1]}, 90th pct ${chance[Math.floor(0.9 * chance.length)]}; the real market: ${rows.filter((r) => r.screen).length}`);
}
if (TAG) fs.writeFileSync(`research/hodlod_vwap_${TAG}.json`, JSON.stringify({ run: new Date().toISOString(), file: FILE, from: FROM, to: TO, placebos: PLACEBOS, rows }, null, 1));

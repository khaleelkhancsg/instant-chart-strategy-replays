// Breaks, fakeouts, retests and bounces off the EMA, VWAP and MACD lines on 1- and 5-minute bars: as entries of their
// own, and as filters on the databox's signals (does a line event make the box more accurate?).
//
//   node --max-old-space-size=16384 research/line_events.mjs [--year 2026] [--placebos 100] [--only "name|name"]
//        [--file data/nq_1m.bin --from 2010-06-07 --to 2019-01-01] [--entry-open] [--tag screen26]
//
// The person (2026-12-13): "test with just the 1 and 5 minute, run all the batch simulations in every possible
// combination. Also figure out if these methods can improve the accuracy of the databoxes" (after asking whether the
// batches had covered EMA / MACD / VWAP line breaks, retests off the lines, bounces and rejections).
//
// Lines, each on 1-minute and on 5-minute bars (5-minute events land on the 1-minute bar that closes the 5-minute bar):
//   price against EMA 3, EMA 13 (the box's fast row), EMA 12, EMA 26 (the box's EMA row), the RTH VWAP (from 08:30 CT,
//   typical price x volume); the MACD 12/26/9 line against zero, and against its signal line.
// Events, on bar closes (side = close above / below the line; for MACD, the line's sign against zero or the signal):
//   break    the close changes side                                        -> call the new side (continuation)
//   fakeout  a break undone within 3 bars (closes back on the old side)    -> call the old side (the failed break)
//   retest   within 10 bars of a break, the first bar that touches the line and closes on the broken side -> the break's way
//   bounce   the side has held 10+ bars; a bar touches the line and closes back on its side (a rejection) -> that side
//   "Touch" for price lines: the bar's low (above the line) or high (below) reaches it. For MACD (no bar range): the
//   gap was within 15% of its own 100-bar average size on the bar before and widens on this one, same side.
//   TF modes: 1m, 5m, and both (the same line and event the same way on 1m and 5m within 5 minutes).
//   That is 7 lines x 4 events x 3 modes = 84 event kinds.
// Uses (every combination):
//   signal   the event's call as an entry. Edge: its win rate less every minute's the same way, same half.
//   filter   on each of the box's signals: flip1 (both 1m rows turn), the Potentially warnings of the 1m EMA, 1m MACD,
//            5m EMA, 5m MACD rows and the 1m fast row (3/13 slowing). "agree": an event the same way as the signal in
//            the last 5 minutes; "against": the other way. Lift: the signal's win rate with the filter less without.
//   84 signals + 84 x 6 x 2 = 1,008 filters = 1,092 ideas.
// Outcome: the idea lab's race (idea_lab.mjs): from the minute's close, R the called way before R the other way, by
// 15:05, both in one bar counts against; R = 0.064% of the real price (18 points in 2026). --entry-open races from the
// next bar's open (the bid-ask bounce check). Counted minutes as idea_lab: RTH closes 08:30-14:55.
// Placebo markets: Lab.placeboBars (each minute's direction flipped at random), every line, event and box rebuilt.
// Verdict (CLAUDE.md): screen = beats 90 of 100 placebo markets in BOTH halves, same tail, 100+ events a half;
// confirm on 2025 unchanged (--year 2025 --only), the same tail beating 90 of 100 over the year (the person's 10% bar);
// then unseen NQ 2010-2018.
//
// RESULT (run 2026-12-13; 1,092 ideas; output in research/line_events_{screen26,confirm25,full25}.{txt,json}):
// - 2026 screen: 9 pass, where a placebo market judged against the other 99 gets a median of 12 (90th pct 18). No
//   standalone entry passes; all 9 are filters (5 help, 4 hurt).
// - Confirmed on 2025 (frozen, --only): none of the 9. The nearest, "1m EMA 26 fakeout: potM5 agree", hurt in 2026
//   (-7.7) and helped in 2025 (+5.3): reversed.
// - The full 2025 run, read the other way (a lead check, not a verdict): 14 pass against a placebo median of 14, and
//   none holds in 2026 (best "1m MACD signal retest: potE1 against", 2026 +2.8 but halves -1.7 / +8.4).
// - Across all 464 ideas with 300+ events in both years, the 2025 and 2026 edges have the same sign 231 times and
//   correlate -0.07: what a line event does to the box one year says nothing about the next.
// - Standalone entries: the 5m EMA 12 / 13 bounces lose 6-7 points of win rate in 2026 (beyond 99-100 placebo
//   markets), but only in H1; price keeps going through the line more than chance, like the VWAP touch in
//   turn_context.mjs. Breaks, retests and fakeouts as entries sit within 1-2 points of any minute.
// - --adaptive (2026-12-13, "figure out a way to make it an edge"): each idea taken, reversed or switched to its other
//   side by its last 60 sessions, as confirmed #4 did for VWAP's slope. 2025 + 2026 as the halves: 22 of 1,092 pass
//   (placebo median 19, 90th pct 28). Frozen (research/line_events_adapt_frozen.txt) and run on unseen NQ 2010-2018:
//   4 beat 90 the same way, 5 the other way (chance: about 2 each), all about 0.3 points of win rate. Those 4 on
//   unseen ES 2010-2018: none beats 90 (best 72). Nothing confirmed.

import fs from "node:fs";
import * as Lab from "./lib_levels.mjs";
import { resample } from "../src/resample.mjs";
import { atr } from "../src/indicators.mjs";
import { LINES, EVENTS, MODES, eventsOn } from "./lib_line_events.mjs";
import { rawOffsets } from "../src/levels.mjs";
import { loadIndicator, Run } from "../tradovate/mock/runtime.mjs";
import { loadTools, readIndicator } from "../tradovate/mock/library.mjs";

const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PLACEBOS = Number(arg("--placebos", 100)), YEAR = Number(arg("--year", 2026)), FILE = arg("--file", "data/mnq_1m_beta.bin");
const FROM = arg("--from", "") ? Date.parse(arg("--from")) : Date.UTC(YEAR, 0, 1);
const TO = arg("--to", "") ? Date.parse(arg("--to")) : YEAR === 2026 ? Date.UTC(2026, 9, 31) : Date.UTC(YEAR + 1, 0, 1);
const H2 = arg("--h2", "") ? Date.parse(arg("--h2")) : arg("--from", "") ? (FROM + TO) / 2 : Date.UTC(YEAR, 6, 1);
// --adaptive: each idea taken, reversed (signals) or switched to its other side (filters) by its record over the last
// TRAIL sessions; only sessions from --score-from are scored, the ones before feed the window
const ADAPT = args.includes("--adaptive"), TRAIL = Number(arg("--trail", 60)), SCORE_FROM = arg("--score-from", "") ? Date.parse(arg("--score-from")) : FROM;
const OPEN = args.includes("--entry-open"), TAG = arg("--tag", "");
const ONLY = arg("--only", "") ? arg("--only").split("|").map((s) => s.trim()) : null;
const MIN = 60000, FLAT = 15 * 60 + 5, FIRST = 8 * 60 + 30, LAST = 14 * 60 + 55, R18 = 0.00064, RECENT = 5;
const t0 = Date.now(), secs = () => ((Date.now() - t0) / 1000).toFixed(0);

// ── the box (as light_check.mjs), plus the fast row on 1-minute bars ──
const BOX = loadIndicator(readIndicator("emaMacdDatabox").source, loadTools());
const code = (r, ready) => (!ready || !r || r.side === 0 ? 0 : r.side === 1 ? (r.warn ? 2 : 1) : r.warn ? 4 : 3);
function boxStates(T, minutes) {
  const run = new Run(BOX, { minutes, check: false }), map = run.calc.map.bind(run.calc);
  const n = T.close.length, e = new Int8Array(n), m = new Int8Array(n), f = new Int8Array(n);
  run.calc.map = (d, i) => { const out = map(d, i), S = run.calc.st[i]; e[i] = code(S.ema, S.emaReady); m[i] = code(S.macd, S.macdReady); f[i] = code(S.fast, S.fastReady); return out; };
  run.compute(Array.from({ length: n }, (_, i) => ({ ts: T.ts[i], o: T.open[i], h: T.high[i], l: T.low[i], c: T.close[i], v: T.volume[i], td: T.tday[i], ct: T.ctMin[i] })));
  return { e, m, f };
}
const sideOf = (c) => (c === 1 || c === 2 ? 1 : c === 3 || c === 4 ? -1 : 0);
const pot = (a, z) => (z === 4 && a !== 4 ? 1 : z === 2 && a !== 2 ? -1 : 0);
const BASES = {
  flip1: (x, i) => { const both = (k, d) => sideOf(x.e1[k]) === d && sideOf(x.m1[k]) === d; return both(i, 1) && !both(i - 1, 1) ? 1 : both(i, -1) && !both(i - 1, -1) ? -1 : 0; },
  potE1: (x, i) => pot(x.e1[i - 1], x.e1[i]),
  potM1: (x, i) => pot(x.m1[i - 1], x.m1[i]),
  potE5: (x, i) => pot(x.e5[i - 1], x.e5[i]),
  potM5: (x, i) => pot(x.m5[i - 1], x.m5[i]),
  potF1: (x, i) => pot(x.f1[i - 1], x.f1[i]),
};

// ── the ideas ──
const KINDS = []; for (const ln of LINES) for (const ev of EVENTS) for (const md of MODES) KINDS.push({ ln, ev, md, name: `${md} ${ln} ${ev}` });
const IDEAS_ALL = [];
for (const k of KINDS) IDEAS_ALL.push({ kind: "signal", ev: k, name: `${k.name}: entry` });
for (const k of KINDS) for (const base of Object.keys(BASES)) for (const how of ["agree", "against"]) IDEAS_ALL.push({ kind: "filter", ev: k, base, how, name: `${k.name}: ${base} ${how}` });
const IDEAS = ONLY ? IDEAS_ALL.filter((d) => ONLY.includes(d.name)) : IDEAS_ALL;
if (!IDEAS.length) throw new Error("no ideas match --only");

function measure(sample) {
  const b = sample.b, N = b.close.length, TS = b.ts, H = b.high, L = b.low, C = b.close, TD = b.tday, CT = b.ctMin, off = rawOffsets(b);
  const s1 = boxStates(b, 1), bb = resample(b, 5), s5 = boxStates(bb, 5), a5 = atr(bb.high, bb.low, bb.close, 14), a1 = atr(H, L, C, 14);
  const e5 = new Int8Array(N), m5 = new Int8Array(N), A5 = new Float64Array(N), k5 = new Int32Array(N).fill(-1);
  for (let i = 0, k = -1; i < N; i++) { while (k + 1 < bb.ts.length && bb.ts[k + 1] + 5 * MIN <= TS[i] + MIN) k++; e5[i] = k >= 0 ? s5.e[k] : 0; m5[i] = k >= 0 ? s5.m[k] : 0; A5[i] = k >= 0 ? a5[k] : NaN; if (k >= 0 && bb.ts[k] + 5 * MIN === TS[i] + MIN) k5[i] = k; }
  const x = { e1: s1.e, m1: s1.m, f1: s1.f, e5, m5 };
  // events on each timeframe, as 1-minute arrays (5m at the minute its bar closes)
  const ev1 = eventsOn(b), ev5raw = eventsOn(bb), ev5 = {};
  for (const ln of LINES) { ev5[ln] = {}; for (const e of EVENTS) { const a = new Int8Array(N), r = ev5raw[ln][e]; for (let i = 0; i < N; i++) if (k5[i] >= 0) a[i] = r[k5[i]]; ev5[ln][e] = a; } }
  const recentOf = (a) => { const r = new Int8Array(N); let last = 0, at = -1e9; for (let i = 0; i < N; i++) { if (a[i]) { last = a[i]; at = i; } r[i] = i - at < RECENT ? last : 0; } return r; };
  const callOf = (k) => {
    if (k.md === "1m") return ev1[k.ln][k.ev];
    if (k.md === "5m") return ev5[k.ln][k.ev];
    const a = ev1[k.ln][k.ev], c = ev5[k.ln][k.ev], ra = recentOf(a), rc = recentOf(c), o = new Int8Array(N);
    for (let i = 0; i < N; i++) { if (a[i] && rc[i] === a[i]) o[i] = a[i]; else if (c[i] && ra[i] === c[i]) o[i] = c[i]; }
    return o;
  };
  // every counted minute's race, once
  const win = new Int8Array(N), counted = new Uint8Array(N), half = new Uint8Array(N);
  for (let i = 31; i + 1 < N; i++) {
    const ms = TS[i]; if (ms < FROM || ms >= TO) continue;
    const cc = (CT[i] + 1) % 1440; if (cc < FIRST || cc > LAST || TD[i + 1] !== TD[i] || !(A5[i] > 0) || !(a1[i - 1] > 0)) continue;
    counted[i] = 1; half[i] = ms < H2 ? 0 : 1;
    const P = OPEN ? b.open[i + 1] : C[i], R = R18 * (C[i] - off[i]);
    let up = 0, dn = 0;
    for (let j = i + 1; j < N && TD[j] === TD[i] && CT[j] < FLAT; j++) {
      const hu = H[j] - P >= R, hd = P - L[j] >= R;
      if (!up && (hu || hd)) up = hd ? -1 : 1;
      if (!dn && (hu || hd)) dn = hu ? -1 : 1;
      if (up && dn) break;
    }
    win[i] = (up === 1 ? 1 : 0) | (dn === 1 ? 2 : 0);
  }
  const won = (i, d) => (d === 1 ? win[i] & 1 : (win[i] >> 1) & 1);
  const bn = new Float64Array(4), bw = new Float64Array(4);
  for (let i = 0; i < N; i++) if (counted[i]) for (const [dir, d] of [[0, 1], [1, -1]]) { bn[half[i] * 2 + dir]++; bw[half[i] * 2 + dir] += won(i, d); }
  // the box's signals: [i, d] lists
  const baseList = {}; for (const [nm, f] of Object.entries(BASES)) { const l = []; for (let i = 31; i < N; i++) if (counted[i]) { const d = f(x, i); if (d) l.push(i, d); } baseList[nm] = l; }
  const cache = new Map();
  const res = (n0, n1, e0, e1, e) => ({ nh: [n0, n1], n: n0 + n1, h1: e0, h2: e1, edge: e });
  // --adaptive: sessions in order, and which are scored (from SCORE_FROM; the sessions before only feed the trailing window)
  const dIdx = new Int32Array(N).fill(-1), dHalf = [], dScored = []; { let td = -1, k = -1; for (let i = 0; i < N; i++) if (counted[i]) { if (TD[i] !== td) { td = TD[i]; k++; dHalf.push(half[i]); dScored.push(TS[i] >= SCORE_FROM ? 1 : 0); } dIdx[i] = k; } }
  const ND = dHalf.length;
  return IDEAS.map((idea) => {
    const key = idea.ev.name; let call = cache.get(key);
    if (!call) { const c = callOf(idea.ev); call = { c, r: recentOf(c) }; cache.set(key, call); if (cache.size > 8) cache.delete(cache.keys().next().value); }
    if (ADAPT && idea.kind === "signal") {
      // per session: n, wins and expected wins taking the call, and taking its reverse
      const F = new Float64Array(ND * 5);
      for (let i = 0; i < N; i++) { const d = call.c[i]; if (!d || !counted[i]) continue; const k = dIdx[i] * 5, h = half[i], dd = d === 1 ? 0 : 1; F[k]++; F[k + 1] += won(i, d); F[k + 2] += bw[h * 2 + dd] / bn[h * 2 + dd]; F[k + 3] += won(i, -d); F[k + 4] += bw[h * 2 + 1 - dd] / bn[h * 2 + 1 - dd]; }
      const t = new Float64Array(6); let sn = 0, se = 0;   // trailing sums of n and (wins - expected) for the call
      for (let k = 0; k < ND; k++) {
        if (k >= TRAIL) { sn -= F[(k - TRAIL) * 5]; se -= F[(k - TRAIL) * 5 + 1] - F[(k - TRAIL) * 5 + 2]; }
        const mode = k >= TRAIL && sn >= 30 ? Math.sign(se) : 0, o = k * 5;
        if (mode && dScored[k] && F[o]) { const h = dHalf[k] * 3; t[h] += F[o]; t[h + 1] += mode > 0 ? F[o + 1] : F[o + 3]; t[h + 2] += mode > 0 ? F[o + 2] : F[o + 4]; }
        sn += F[o]; se += F[o + 1] - F[o + 2];
      }
      const e = (n, w, z) => (n ? (w - z) / n : NaN);
      return res(t[0], t[3], e(t[0], t[1], t[2]), e(t[3], t[4], t[5]), e(t[0] + t[3], t[1] + t[4], t[2] + t[5]));
    }
    if (ADAPT) {
      // per session: the box signal's n and wins with the filter true, and false; keep the side that won the last TRAIL sessions
      const l = baseList[idea.base], want = idea.how === "agree" ? 1 : -1, F = new Float64Array(ND * 4);
      for (let q = 0; q < l.length; q += 2) { const i = l[q], d = l[q + 1], k = dIdx[i] * 4 + (call.r[i] === want * d ? 0 : 2); F[k]++; F[k + 1] += won(i, d); }
      const t = new Float64Array(8); let tn = 0, tw = 0, un = 0, uw = 0;   // per half: taken n, w, all n, w
      for (let k = 0; k < ND; k++) {
        if (k >= TRAIL) { const z = (k - TRAIL) * 4; tn -= F[z]; tw -= F[z + 1]; un -= F[z + 2]; uw -= F[z + 3]; }
        const mode = k >= TRAIL && tn >= 10 && un >= 10 ? Math.sign(tw / tn - uw / un) : 0, o = k * 4;
        if (mode && dScored[k]) { const h = dHalf[k] * 4, s = mode > 0 ? 0 : 2; t[h] += F[o + s]; t[h + 1] += F[o + s + 1]; t[h + 2] += F[o] + F[o + 2]; t[h + 3] += F[o + 1] + F[o + 3]; }
        tn += F[o]; tw += F[o + 1]; un += F[o + 2]; uw += F[o + 3];
      }
      const e = (a, b2, c, d2) => (a && c ? b2 / a - d2 / c : NaN);
      return res(t[0], t[4], e(t[0], t[1], t[2], t[3]), e(t[4], t[5], t[6], t[7]), e(t[0] + t[4], t[1] + t[5], t[2] + t[6], t[3] + t[7]));
    }
    if (idea.kind === "signal") {
      const t = new Float64Array(6);
      for (let i = 0; i < N; i++) { const d = call.c[i]; if (!d || !counted[i]) continue; const h = half[i], dd = d === 1 ? 0 : 1; t[h * 3]++; t[h * 3 + 1] += won(i, d); t[h * 3 + 2] += bw[h * 2 + dd] / bn[h * 2 + dd]; }
      const e = (n, w, z) => (n ? (w - z) / n : NaN);
      return res(t[0], t[3], e(t[0], t[1], t[2]), e(t[3], t[4], t[5]), e(t[0] + t[3], t[1] + t[4], t[2] + t[5]));
    }
    const l = baseList[idea.base], t = new Float64Array(4), u = new Float64Array(4), want = idea.how === "agree" ? 1 : -1;
    for (let q = 0; q < l.length; q += 2) { const i = l[q], d = l[q + 1], ok = call.r[i] === want * d, arr = ok ? t : u, h = half[i]; arr[h * 2]++; arr[h * 2 + 1] += won(i, d); }
    const e = (a, c) => (a[0] && c[0] ? a[1] / a[0] - c[1] / c[0] : NaN);
    return res(t[0], t[2], e([t[0], t[1]], [u[0], u[1]]), e([t[2], t[3]], [u[2], u[3]]), e([t[0] + t[2], t[1] + t[3]], [u[0] + u[2], u[1] + u[3]]));
  });
}

const real = Lab.loadSample({ file: FILE, from: FROM, to: TO });
const R = measure(real);
process.stderr.write(`  ${FILE} ${new Date(FROM).toISOString().slice(0, 10)} to ${new Date(TO).toISOString().slice(0, 10)}, ${IDEAS.length} ideas, real market: ${secs()}s\n`);
const pl = [];
for (let p = 0; p < PLACEBOS; p++) {
  pl.push(measure({ ...real, b: Lab.placeboBars(real.b, 91000 + p) }));
  if ((p + 1) % 10 === 0 || p + 1 === PLACEBOS) process.stderr.write(`  ${p + 1}/${PLACEBOS} placebo markets, ${secs()}s\n`);
}

// ── read: for each idea, placebo markets below (hi tail) / above (lo tail) it, overall and by half ──
const below = (k, key, v) => pl.filter((o) => Number.isFinite(o[k][key]) && o[k][key] < v).length;
const above = (k, key, v) => pl.filter((o) => Number.isFinite(o[k][key]) && o[k][key] > v).length;
const pt = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + (100 * v).toFixed(1) : "—");
const rows = R.map((o, k) => {
  const idea = IDEAS[k], up = [below(k, "edge", o.edge), below(k, "h1", o.h1), below(k, "h2", o.h2)], dn = [above(k, "edge", o.edge), above(k, "h1", o.h1), above(k, "h2", o.h2)];
  const enough = o.nh[0] >= 100 && o.nh[1] >= 100;
  const screen = enough && up[1] >= 90 && up[2] >= 90 ? "helps" : enough && dn[1] >= 90 && dn[2] >= 90 ? "hurts" : "";
  const conf = o.n >= 100 && up[0] >= 90 ? "helps" : o.n >= 100 && dn[0] >= 90 ? "hurts" : "";
  return { name: idea.name, kind: idea.kind, line: idea.ev.ln, event: idea.ev.ev, mode: idea.ev.md, base: idea.base || "", how: idea.how || "", ...o, beatsUp: up, beatsDn: dn, screen, overall: conf };
});
const span = `${new Date(FROM).toISOString().slice(0, 10)} to ${new Date(TO).toISOString().slice(0, 10)}`;
console.log(`line events, ${FILE} ${span}${OPEN ? ", races from the next open" : ""}, ${PLACEBOS} placebo markets, ${IDEAS.length} ideas; ${secs()}s`);
console.log(`edge in points of win rate (signals: over every minute the same way; filters: the box signal with the filter less without). [x/y/z] = placebo markets beaten overall / H1 / H2\n`);
const show = (r) => console.log(`  ${r.name.padEnd(46)} n ${String(r.n).padStart(6)} (${r.nh.join("/")})  edge ${pt(r.edge).padStart(5)}  halves ${pt(r.h1)} / ${pt(r.h2)}  up [${r.beatsUp.join("/")}] down [${r.beatsDn.join("/")}]${r.screen ? "  SCREEN: " + r.screen : ""}${r.overall ? "  overall: " + r.overall : ""}`);
if (ONLY) rows.forEach(show);
else {
  const pass = rows.filter((r) => r.screen);
  console.log(`screen passes (both halves beat 90 of 100, same tail, 100+ a half): ${pass.length} of ${rows.length}`); pass.forEach(show);
  for (const kind of ["signal", "filter"]) {
    const rr = rows.filter((r) => r.kind === kind && r.n >= 200).sort((a, b) => b.edge - a.edge);
    console.log(`\n${kind}s, largest edges (n 200+):`); rr.slice(0, 12).forEach(show);
    console.log(`${kind}s, most negative:`); rr.slice(-6).forEach(show);
  }
  // how many ideas pass on each placebo market judged against the other 99 (what chance alone gives)
  const chance = pl.map((_, p) => R.filter((o, k) => {
    const q = pl[p][k]; if (!(q.nh[0] >= 100 && q.nh[1] >= 100)) return false;
    const others = pl.filter((_, z) => z !== p), b1 = others.filter((z) => z[k].h1 < q.h1).length, b2 = others.filter((z) => z[k].h2 < q.h2).length, c1 = others.filter((z) => z[k].h1 > q.h1).length, c2 = others.filter((z) => z[k].h2 > q.h2).length;
    return (b1 >= 89 && b2 >= 89) || (c1 >= 89 && c2 >= 89);
  }).length).sort((a, b) => a - b);
  console.log(`\nscreen passes on each placebo market (judged against the other 99): median ${chance[50]}, 90th percentile ${chance[89]}, max ${chance[chance.length - 1]}; the real market: ${pass.length}`);
}
if (TAG) fs.writeFileSync(`research/line_events_${TAG}.json`, JSON.stringify({ run: new Date().toISOString(), file: FILE, from: FROM, to: TO, open: OPEN, placebos: PLACEBOS, rows }, null, 1));

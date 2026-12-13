// Line events traded with exits anchored on the line: a stop just past the line the event came off, a target at a
// multiple of that risk. Can the payoff's shape make an edge where the win rate (line_events.mjs) found none?
//
//   node --max-old-space-size=16384 research/line_exits.mjs [--year 2026] [--placebos 100] [--only "name|name"] [--tag x]
//
// The person (2026-12-13), after line_events.mjs found nothing: "figure out a way to make it an edge".
// Why it could work: a retest or a bounce says the line held. If it did, the stop can sit just past it, so the risk is
// small next to how far price can run; a break says the line gave way, so a stop back past it is the natural
// invalidation. If line events mean nothing, the same geometry on placebo markets does as well, and costs eat it.
// - Events: lib_line_events.mjs on the price lines only (EMA 3, 13, 12, 26, RTH VWAP; MACD has no price to put a stop
//   at), 1m, 5m and both (the 1m line's level when the 1m bar fired, else the 5m line's), as line_events.mjs.
// - Trade: enter at the next bar's open the event's way. Stop: the line at the event bar, less (longs) / plus (shorts)
//   a buffer of 0.25 or 0.5 x the 1-minute ATR 14. Risk = entry to stop; skipped when the open is already past the stop.
//   Target: 1, 2 or 3 x the risk. A bar reaching both is a loss; flat at the 15:05 open. Costs 1.25 points a round trip
//   (1 tick a side + $0.75 a side on MNQ). Every event is its own trade (overlaps allowed, as the race).
// - 5 lines x 4 events x 3 modes x 6 exits = 360 strategies. Judged on net points a trade against 100 placebo markets
//   (Lab.placeboBars); screen = both halves of 2026 beat 90 of 100 (either tail) with 100+ trades a half; an edge also
//   needs the net to be above 0. Confirm on 2025 unchanged (--year 2025 --only), the same tail beating 90 over the year.
//
// RESULT (run 2026-12-13; outputs research/line_exits_*.txt / .json):
// - 2026 screen: 22 of 360 pass (placebo markets: median 6, 90th pct 18). 21 pass the wrong way: buying EMA breaks
//   with a stop back past the line loses 2.5-3.7 points a trade more than on placebo markets.
// - Their mirrors (--fade: against the break, target at the break trade's stop, stop at its target), frozen in
//   research/line_exits_fade_frozen.txt: on 2026, where the idea was found, up to +2.81 points a trade net (fade a
//   1m+5m EMA 26 break, 0.5 ATR, 1:3; 76.8% won, beyond 100 of 100 placebo markets). On 2025, unchanged: none beats 90
//   placebo markets, 7 do worse than placebo (net -0.55 to -3.07 a trade). In 2025 breaks carried on. A 2026 regime.
// - --adaptive (each session the strategy or its mirror, whichever netted more over the last 60 sessions, if above 0),
//   2025 + 2026 as the halves: 1 of 360 passes (the wrong way), placebo median 3. Following the recent side does not help.
// Verdict: no line-anchored trade is an edge. Trials: 360 + 21 + 360.

import fs from "node:fs";
import * as Lab from "./lib_levels.mjs";
import { resample } from "../src/resample.mjs";
import { atr } from "../src/indicators.mjs";
import { EVENTS, MODES, eventsOn } from "./lib_line_events.mjs";

const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PLACEBOS = Number(arg("--placebos", 100)), YEAR = Number(arg("--year", 2026)), FILE = arg("--file", "data/mnq_1m_beta.bin");
const FROM = arg("--from", "") ? Date.parse(arg("--from")) : Date.UTC(YEAR, 0, 1);
const TO = arg("--to", "") ? Date.parse(arg("--to")) : YEAR === 2026 ? Date.UTC(2026, 9, 31) : Date.UTC(YEAR + 1, 0, 1);
const H2 = arg("--h2", "") ? Date.parse(arg("--h2")) : arg("--from", "") ? (FROM + TO) / 2 : Date.UTC(YEAR, 6, 1), TAG = arg("--tag", "");
// --adaptive: each session, trade the strategy or its mirror, whichever netted more over the last TRAIL sessions, and
// only if that was above 0; sessions before --score-from only feed the window
const ADAPT = args.includes("--adaptive"), TRAIL = Number(arg("--trail", 60)), SCORE_FROM = arg("--score-from", "") ? Date.parse(arg("--score-from")) : FROM;
// --fade: every strategy mirrored: trade against the event, the target where the event trade's stop was and the stop
// where its target was (a win is 1 x the risk, a loss k x). Added 2026-12-13 after the 2026 screen showed break trades
// doing worse than placebo markets: an idea found on 2026, so 2026 cannot judge it.
const FADE = args.includes("--fade");
const ONLY = arg("--only", "") ? arg("--only").split("|").map((s) => s.trim()) : null;
const MIN = 60000, FLAT = 15 * 60 + 5, FIRST = 8 * 60 + 30, LAST = 14 * 60 + 55, COST = 1.25;
const PLINES = ["EMA 3", "EMA 13", "EMA 12", "EMA 26", "VWAP"], BUFS = [0.25, 0.5], TGTS = [1, 2, 3];
const t0 = Date.now(), secs = () => ((Date.now() - t0) / 1000).toFixed(0);

const STRATS = [];
for (const ln of PLINES) for (const ev of EVENTS) for (const md of MODES) for (const buf of BUFS) for (const k of TGTS) STRATS.push({ ln, ev, md, buf, k, name: `${ADAPT ? "adaptive " : FADE ? "fade " : ""}${md} ${ln} ${ev}, stop ${buf} ATR past, 1:${k}` });
const WANT = ONLY ? STRATS.filter((s) => ONLY.includes(s.name)) : STRATS;
if (!WANT.length) throw new Error("no strategies match --only");

function measure(sample) {
  const b = sample.b, N = b.close.length, TS = b.ts, O = b.open, H = b.high, L = b.low, C = b.close, TD = b.tday, CT = b.ctMin;
  const bb = resample(b, 5), a1 = atr(H, L, C, 14);
  const k5 = new Int32Array(N).fill(-1);
  for (let i = 0, k = -1; i < N; i++) { while (k + 1 < bb.ts.length && bb.ts[k + 1] + 5 * MIN <= TS[i] + MIN) k++; if (k >= 0 && bb.ts[k] + 5 * MIN === TS[i] + MIN) k5[i] = k; }
  const E1 = eventsOn(b), E5 = eventsOn(bb);
  const ok = (i) => { if (TS[i] < FROM || TS[i] >= TO) return false; const cc = (CT[i] + 1) % 1440; return cc >= FIRST && cc <= LAST && TD[i + 1] === TD[i] && a1[i] > 0; };
  // the events of one kind: [minute, dir, line level]
  const kinds = new Map();
  const eventsOf = (ln, ev, md) => {
    const key = `${ln}|${ev}|${md}`; if (kinds.has(key)) return kinds.get(key);
    const out = [], e1 = E1[ln][ev], v1 = E1[ln].value, e5 = E5[ln][ev], v5 = E5[ln].value;
    const rec = (a, i) => { for (let z = i; z > i - 5 && z >= 0; z--) if (a(z)) return a(z); return 0; };
    for (let i = 31; i + 1 < N; i++) {
      if (!ok(i)) continue;
      const d1 = e1[i], d5 = k5[i] >= 0 ? e5[k5[i]] : 0;
      if (md === "1m" && d1) out.push(i, d1, v1[i]);
      else if (md === "5m" && d5) out.push(i, d5, v5[k5[i]]);
      else if (md === "both") {
        if (d1 && rec((z) => (k5[z] >= 0 ? e5[k5[z]] : 0), i) === d1) out.push(i, d1, v1[i]);
        else if (d5 && rec((z) => e1[z], i) === d5) out.push(i, d5, v5[k5[i]]);
      }
    }
    kinds.set(key, out); return out;
  };
  const SESS = new Map(); { let k = -1, td = -1; for (let i = 0; i < N; i++) if (TD[i] !== td) { td = TD[i]; SESS.set(td, ++k); } }
  return WANT.map((s) => {
    const ev = eventsOf(s.ln, s.ev, s.md), t = new Float64Array(6);   // per half: n, net points, wins
    // one trade's points, the event's way (fade false) or mirrored (fade true)
    const sim = (i, d, P, stop, risk, fade) => {
      const f = fade ? -d : d, sp = fade ? P + d * s.k * risk : stop, tp = fade ? stop : P + d * s.k * risk, lose = fade ? s.k * risk : risk, gain = fade ? risk : s.k * risk;
      for (let j = i + 1; j < N && TD[j] === TD[i]; j++) {
        if (CT[j] >= FLAT) return f * (O[j] - P);
        const hitS = f === 1 ? L[j] <= sp : H[j] >= sp, hitT = f === 1 ? H[j] >= tp : L[j] <= tp;
        if (hitS) return -lose;
        if (hitT) return gain;
      }
      return NaN;
    };
    const day = [];   // ADAPT: per session [td, scored, half, n, net as is, net mirrored, wins as is, wins mirrored]
    for (let q = 0; q < ev.length; q += 3) {
      const i = ev[q], d = ev[q + 1], lv = ev[q + 2], P = O[i + 1];
      if (!Number.isFinite(lv)) continue;
      const stop = lv - d * s.buf * a1[i], risk = d * (P - stop);
      if (!(risk > 0)) continue;
      const h = TS[i] < H2 ? 0 : 1;
      if (ADAPT) {
        const a = sim(i, d, P, stop, risk, false), z = sim(i, d, P, stop, risk, true); if (!Number.isFinite(a) || !Number.isFinite(z)) continue;
        let o = day[day.length - 1]; if (!o || o[0] !== TD[i]) { o = [TD[i], TS[i] >= SCORE_FROM ? 1 : 0, h, 0, 0, 0, 0, 0]; day.push(o); }
        o[3]++; o[4] += a - COST; o[5] += z - COST; if (a - COST > 0) o[6]++; if (z - COST > 0) o[7]++;
        continue;
      }
      const pts = sim(i, d, P, stop, risk, FADE);
      if (!Number.isFinite(pts)) continue;
      t[h * 3]++; t[h * 3 + 1] += pts - COST; if (pts - COST > 0) t[h * 3 + 2]++;
    }
    if (ADAPT) {
      // sessions with events only; the trailing window counts sessions of the whole market (SESS), not just these
      let sa = 0, sz = 0, w = 0; const win = [];
      for (const o of day) {
        while (win.length && SESS.get(o[0]) - SESS.get(win[0][0]) > TRAIL) { const x = win.shift(); sa -= x[4]; sz -= x[5]; }
        const full = SESS.get(o[0]) >= TRAIL, mode = !full ? 0 : sa >= sz ? (sa > 0 ? 1 : 0) : sz > 0 ? -1 : 0;
        if (mode && o[1]) { const hh = o[2] * 3; t[hh] += o[3]; t[hh + 1] += mode > 0 ? o[4] : o[5]; t[hh + 2] += mode > 0 ? o[6] : o[7]; }
        win.push(o); sa += o[4]; sz += o[5];
      }
    }
    const m = (n, x) => (n ? x / n : NaN);
    return { nh: [t[0], t[3]], n: t[0] + t[3], h1: m(t[0], t[1]), h2: m(t[3], t[4]), edge: m(t[0] + t[3], t[1] + t[4]), win: m(t[0] + t[3], t[2] + t[5]) };
  });
}

const real = Lab.loadSample({ file: FILE, from: FROM, to: TO });
const R = measure(real);
process.stderr.write(`  ${FILE} ${new Date(FROM).toISOString().slice(0, 10)} to ${new Date(TO).toISOString().slice(0, 10)}, ${WANT.length} strategies, real market: ${secs()}s\n`);
const pl = [];
for (let p = 0; p < PLACEBOS; p++) {
  pl.push(measure({ ...real, b: Lab.placeboBars(real.b, 93000 + p) }));
  if ((p + 1) % 10 === 0 || p + 1 === PLACEBOS) process.stderr.write(`  ${p + 1}/${PLACEBOS} placebo markets, ${secs()}s\n`);
}
const below = (k, key, v) => pl.filter((o) => Number.isFinite(o[k][key]) && o[k][key] < v).length;
const above = (k, key, v) => pl.filter((o) => Number.isFinite(o[k][key]) && o[k][key] > v).length;
const pt = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(2) : "—");
const rows = R.map((o, k) => {
  const s = WANT[k], up = [below(k, "edge", o.edge), below(k, "h1", o.h1), below(k, "h2", o.h2)], dn = [above(k, "edge", o.edge), above(k, "h1", o.h1), above(k, "h2", o.h2)];
  const enough = o.nh[0] >= 100 && o.nh[1] >= 100, pmed = pl.map((p) => p[k].edge).filter(Number.isFinite).sort((a, b) => a - b);
  const screen = enough && up[1] >= 90 && up[2] >= 90 ? "better" : enough && dn[1] >= 90 && dn[2] >= 90 ? "worse" : "";
  return { name: s.name, ...o, placeboMedian: pmed.length ? pmed[pmed.length >> 1] : NaN, beatsUp: up, beatsDn: dn, screen, overall: o.n >= 100 && up[0] >= 90 ? "better" : o.n >= 100 && dn[0] >= 90 ? "worse" : "" };
});
console.log(`line exits, ${FILE} ${new Date(FROM).toISOString().slice(0, 10)} to ${new Date(TO).toISOString().slice(0, 10)}, ${PLACEBOS} placebo markets, ${WANT.length} strategies; ${secs()}s`);
console.log(`net points a trade after 1.25 points of costs (placebo median beside it); [x/y/z] = placebo markets beaten overall / H1 / H2\n`);
const show = (r) => console.log(`  ${r.name.padEnd(48)} n ${String(r.n).padStart(6)}  net ${pt(r.edge).padStart(6)} (placebo ${pt(r.placeboMedian)})  won ${(100 * r.win).toFixed(1)}%  halves ${pt(r.h1)} / ${pt(r.h2)}  up [${r.beatsUp.join("/")}] down [${r.beatsDn.join("/")}]${r.screen ? "  SCREEN: " + r.screen : ""}${r.overall ? "  overall: " + r.overall : ""}`);
if (ONLY) rows.forEach(show);
else {
  const pass = rows.filter((r) => r.screen); console.log(`screen passes: ${pass.length} of ${rows.length}`); pass.forEach(show);
  console.log(`\nprofitable after costs in both halves: ${rows.filter((r) => r.h1 > 0 && r.h2 > 0 && r.nh[0] >= 100 && r.nh[1] >= 100).length}`);
  rows.filter((r) => r.h1 > 0 && r.h2 > 0 && r.nh[0] >= 100 && r.nh[1] >= 100).forEach(show);
  console.log(`\nbest net (n 200+):`); rows.filter((r) => r.n >= 200).sort((a, b) => b.edge - a.edge).slice(0, 12).forEach(show);
  const chance = pl.map((_, p) => R.filter((o, k) => { const q = pl[p][k]; if (!(q.nh[0] >= 100 && q.nh[1] >= 100)) return false; const ot = pl.filter((_, z) => z !== p);
    const b1 = ot.filter((z) => z[k].h1 < q.h1).length, b2 = ot.filter((z) => z[k].h2 < q.h2).length, c1 = ot.filter((z) => z[k].h1 > q.h1).length, c2 = ot.filter((z) => z[k].h2 > q.h2).length; return (b1 >= 89 && b2 >= 89) || (c1 >= 89 && c2 >= 89); }).length).sort((a, b) => a - b);
  console.log(`\nscreen passes on each placebo market (against the other 99): median ${chance[chance.length >> 1]}, 90th pct ${chance[Math.floor(0.9 * chance.length)]}; the real market: ${pass.length}`);
}
if (TAG) fs.writeFileSync(`research/line_exits_${TAG}.json`, JSON.stringify({ run: new Date().toISOString(), file: FILE, from: FROM, to: TO, placebos: PLACEBOS, rows }, null, 1));

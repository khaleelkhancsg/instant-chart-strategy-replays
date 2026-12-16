// Does mnqDonchian1m.js (TradingCustomIndicators/tradovate) trade what the lab's engine trades?
//
//   node --max-old-space-size=12288 tradovate/verify_1m.mjs
//
// The indicator is loaded as Tradovate would load it (CommonJS, new calculator(), props, init(), map(d, i) once a
// bar, in order) and run in its research convention (props.__research: orders from the next open, 1 tick of slippage
// a side) on data/mnq_1m_beta.bin from 2025-06-01, then checked against runStrategy on the same bars:
//   1. 50K shipped on 1-minute bars = donchian_shipped on the $3,000 eval, every trade from 2026-01-01
//   2. 25K best on 1-minute bars = the 60% loop's 25K setting (research/pass60_best_90dv2.json) at its fixed 2 lots,
//      with the $600 day limit enforced live, as the platform does (the engine's exact day cap)
//   3. both presets on 2-minute bars = the same trades as on 1-minute bars
//   4. a forming bar: map() re-called with half-built bars before each final call, "close" and "live" updates,
//      gives the same trades
//   5. the 25K pressing: 1 lot, 2 after a winning trade, on its own trades
//   6. the $1,250 bot preset with the VWAP skip off = donchian_1250 ($1,250 eval), every trade from 2026-01-01
//   7. the $1,250 bot preset with the VWAP skip on = donchian_1250 with a gate refusing signals whose last closed 1-minute
//      bar is 7.3+ 1-minute ATRs (lab atr 14) past the RTH VWAP on the signal's side, read from the 1-minute bars
//   8. the $1,250 bot (skip off) on 2-minute bars = on 1-minute bars; half-built bars with the skip on
//   9. the display tags on every 2026 signal = the lab's own readings: the side of the developing RTH value area
//      (src/levels.mjs developingProfile), a pin bar against the signal in the 5 two-minute bars before, the round 100s
//  12. a 30-second chart: each 1-minute bar split into two 30-second bars that keep its open, high, low, close and volume
//      gives the 1-minute chart's trades exactly (the 2-minute bars and the 1-minute bars the VWAP skip reads rebuild the
//      same), with half-built bars changing nothing
//  11. dayStops "show" (the indicator's default): each day's trades up to the bot's day stop are the bot's own, it goes on
//      trading after the bot's stops, and never opens a trade after the platform's daily loss limit that day
//  10. the HVN lines: each 2026 session's nodes = the lab's compositeLevels (5 sessions, 4 nodes) at its first bar
// Trades are matched by the 2-minute bar they entered and left on, side, size and dollars (to the cent).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBars } from "../src/data.mjs";
import { resample, sliceBars, indexAtOrAfter } from "../src/resample.mjs";
import { runStrategy } from "../src/run.mjs";
import { loadIndicator as loadWith } from "./mock/runtime.mjs";
import { loadTools } from "./mock/library.mjs";
import * as L from "../mcp/lab.mjs";
import { atr } from "../src/indicators.mjs";
import { developingProfile, compositeLevels } from "../src/levels.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, "..");
const SRC = path.join(ROOT, "..", "TradingCustomIndicators", "tradovate", "mnqDonchian1m.js");
const MOD = loadWith(fs.readFileSync(SRC, "utf8"), loadTools());
const D = (s) => Date.parse(s + "T00:00:00Z"), FROM = D("2026-01-01");
const { bars: ALL } = loadBars(path.join(ROOT, "data", "mnq_1m_beta.bin"));
const B1 = sliceBars(ALL, indexAtOrAfter(ALL.ts, D("2025-06-01")), ALL.count); B1.count = B1.close.length;
const B2 = resample(B1, 2); B2.count = B2.close.length;
const defaults = Object.fromEntries(Object.entries(MOD.params).map(([k, s]) => [k, s.def]));
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log((ok ? "  PASS  " : "  FAIL  ") + name + (detail ? "   " + detail : "")); };

const mkD = (T, i, last, partial) => {
  const o = T.open[i], c = partial ? (T.open[i] + T.close[i]) / 2 : T.close[i];
  const h = partial ? Math.max(o, c) : T.high[i], l = partial ? Math.min(o, c) : T.low[i];
  return { open: () => o, high: () => h, low: () => l, close: () => c, volume: () => T.volume[i], value: () => c,
           timestamp: () => new Date(T.ts[i]), index: () => i, isLast: () => last };
};
// the indicator's trades: each fill and exit at the 2-minute bar (bucket) it happened on
function runInd(T, props, { forming = false } = {}) {
  const calc = new MOD.calculator(); calc.props = { ...defaults, dayStops: "bot", ...props, __research: true }; calc.init();
  const trades = []; let open = null;
  // the bar's fills and exits, in the order the indicator recorded them
  const take = (out) => { for (const r of out._ev.closes) { const b = Math.floor(r.B.ms / 120000);
    for (const e of r.ev.seq) { if (e.t === "fill") open = { inB: b, dir: e.dir, lots: e.lots, sk: r.B.sk }; else { trades.push({ ...open, outB: e.atMs !== undefined ? Math.floor(e.atMs / 120000) : b, why: e.why, pnl: e.pnl }); open = null; } } } };
  for (let i = 0; i < T.count; i++) {
    if (forming) calc.map(mkD(T, i, true, true), i);           // a tick part-way through the bar: never booked
    take(calc.map(mkD(T, i, forming, false), i));
  }
  if (forming) take(calc.map(mkD(T, T.count - 1, false, false), T.count - 1));   // the last bar, finished
  return trades;
}
// the engine's trades, by 2-minute bar
function labTrades(cfg) {
  const tr = runStrategy(ALL, cfg.s, cfg.params, cfg.exec, { filter: cfg.filter, studies: cfg.studies }).trades;
  const tf = resample(ALL, cfg.params.timeframeMin || 2);
  return tr.map((t) => ({ inB: Math.floor(tf.ts[t.entryIdx] / 120000), outB: Math.floor(tf.ts[t.exitIdx] / 120000), dir: t.dir, lots: t.contracts, pnl: t.pnl, why: t.reason }));
}
function compare(label, mine, lab) {
  const a = mine.filter((t) => t.inB * 120000 >= FROM), b = lab.filter((t) => t.inB * 120000 >= FROM && t.inB * 120000 <= B1.ts[B1.count - 1] - 86400000 * 2);
  const key = (t) => t.inB + ":" + t.dir, byKey = new Map(a.map((t) => [key(t), t]));
  let same = 0, first = null;
  for (const t of b) { const u = byKey.get(key(t)); if (u && u.outB === t.outB && u.lots === t.lots && Math.abs(u.pnl - t.pnl) < 0.01) same++; else if (!first) first = { lab: t, indicator: u || null }; }
  const extra = a.filter((t) => t.inB * 120000 <= B1.ts[B1.count - 1] - 86400000 * 2).length - b.length;
  check(label, same === b.length && extra === 0, `${same} of ${b.length} identical${extra ? `, indicator has ${extra} more` : ""}; lab $${b.reduce((s, t) => s + t.pnl, 0).toFixed(0)}` + (first ? `; first difference ${JSON.stringify(first)}` : ""));
}
const sameTrades = (label, a, b) => { const s = (x) => JSON.stringify(x.map((t) => [t.inB, t.outB, t.dir, t.lots, Math.round(t.pnl * 100)])); check(label, s(a) === s(b), `${a.length} and ${b.length} trades`); };

// 1. 50K shipped
const c50 = await L.resolveConfig({ strategy: "donchian_shipped", eval: "3000" });
const ind50 = runInd(B1, { preset: "shipped50k" });
compare("50K shipped, 1-minute bars = donchian_shipped ($3,000 eval), every trade from 2026-01-01", ind50, labTrades(c50));
// 2. 25K best (fixed 2 lots, no $600 day limit: the engine run's terms)
const best = JSON.parse(fs.readFileSync(path.join(ROOT, "research", "pass60_best_90dv2.json"), "utf8"))["1250|donchian_eff_rth"];
const c25 = await L.resolveConfig({ strategy: "donchian_eff_rth", eval: "1250", params: best.params, exec: { ...best.exec, slippageTicks: 1 }, filter: best.filter, rules: { evaluateOn: "intraday", ...(best.rules || {}) }, studies: best.studies });
c25.exec.dayMaxLosses = best.risk.maxLosses;
// the $600 day limit as the platform enforces it (live): the engine's exact day cap, as the 50K book has at $1,000
c25.exec.dayLossStopUsd = 600; c25.exec.dayLossStopMode = "exact"; c25.exec.exactLossIncludesFees = true;
const p25 = { preset: "best25k", __noPress: true };
const ind25 = runInd(B1, p25);
compare("25K best, 1-minute bars = the loop's setting at 2 lots, every trade from 2026-01-01", ind25, labTrades(c25));
// 3. 2-minute bars
sameTrades("50K shipped: 2-minute bars give the 1-minute bars' trades", runInd(B2, { preset: "shipped50k" }), ind50);
sameTrades("25K best: 2-minute bars give the 1-minute bars' trades", runInd(B2, p25), ind25);
// 4. forming bars (a slice, for time)
const S1 = sliceBars(B1, indexAtOrAfter(B1.ts, D("2026-02-01")), indexAtOrAfter(B1.ts, D("2026-04-01"))); S1.count = S1.close.length;
for (const [lab, pr] of [["50K shipped", { preset: "shipped50k" }], ["25K best", p25]]) {
  const plain = runInd(S1, pr);
  sameTrades(`${lab}: half-built bars re-mapped before each final call, "close" updates`, runInd(S1, pr, { forming: true }), plain);
  sameTrades(`${lab}: the same, "live" updates`, runInd(S1, { ...pr, updates: "live" }, { forming: true }), plain);
}
// 5. pressing
const pr = runInd(B1, { preset: "best25k", __dayLossLimit: 0 });
let bad = 0, last = false;
for (const t of pr) { if (t.lots !== (last ? 2 : 1)) bad++; last = t.pnl > 0; }
check("25K best pressing: 1 lot, 2 after a winning trade", bad === 0 && pr.length > 100, `${bad} off of ${pr.length}; 2-lot trades ${pr.filter((t) => t.lots === 2).length}`);

// 6-8. the $1,250 bot preset
const c1250 = await L.resolveConfig({ strategy: "donchian_1250", eval: "1250" });
const ind1250off = runInd(B1, { preset: "bot1250", vwapSkip: "off" });
compare("$1,250 bot, VWAP skip off, 1-minute bars = donchian_1250 ($1,250 eval), every trade from 2026-01-01", ind1250off, labTrades(c1250));
{
  const H = ALL.high, Lo = ALL.low, C = ALL.close, CT = ALL.ctMin, TD = ALL.tday, V = ALL.volume, n = ALL.count;
  const A = atr(H, Lo, C, 14), vw = new Float64Array(n).fill(NaN);
  let td = -1, sv = 0, spv = 0;
  for (let i = 0; i < n; i++) { if (TD[i] !== td) { td = TD[i]; sv = 0; spv = 0; } if (CT[i] < 510 || CT[i] >= 900) continue; const p = (H[i] + Lo[i] + C[i]) / 3, v = V[i] || 0; sv += v; spv += p * v; vw[i] = sv > 0 ? spv / sv : p; }
  const s0 = c1250.s, gatedCfg = { ...c1250, s: { ...s0, compute(b, p) {
    const o = s0.compute(b, p), N = b.close.length, sm = Float64Array.from(o.sizeMult || new Float64Array(N).fill(1));
    for (let k = 0; k < N; k++) { if (!o.sig[k]) continue; const i = indexAtOrAfter(ALL.ts, b.ts[k] + 120000) - 1;
      if (i >= 0 && Number.isFinite(vw[i]) && A[i] > 0 && (o.sig[k] * (C[i] - vw[i])) / A[i] >= 7.3) sm[k] = 0; }
    return { ...o, sizeMult: sm }; } } };
  const ind1250 = runInd(B1, { preset: "bot1250" }), labG = labTrades(gatedCfg);
  compare("$1,250 bot, VWAP skip on, 1-minute bars = donchian_1250 with the VWAP gate, every trade from 2026-01-01", ind1250, labG);
  check("the VWAP skip changes the trades", JSON.stringify(ind1250.map((t) => t.inB)) !== JSON.stringify(ind1250off.map((t) => t.inB)), `${ind1250off.length} trades without it, ${ind1250.length} with it`);
  sameTrades("$1,250 bot (skip off): 2-minute bars give the 1-minute bars' trades", runInd(B2, { preset: "bot1250", vwapSkip: "off" }), ind1250off);
  const plain = runInd(S1, { preset: "bot1250" });
  sameTrades(`$1,250 bot (skip on): half-built bars re-mapped before each final call, "close" updates`, runInd(S1, { preset: "bot1250" }, { forming: true }), plain);
  sameTrades(`$1,250 bot (skip on): the same, "live" updates`, runInd(S1, { preset: "bot1250", updates: "live" }, { forming: true }), plain);
}

// 9. the tags
{
  const calc = new MOD.calculator(); calc.props = { ...defaults, preset: "bot1250", __research: true }; calc.init();
  const sigs = [];
  for (let i = 0; i < B1.count; i++) { const o = calc.map(mkD(B1, i, false, false), i); for (const r of o._ev.closes) if (r.B.sig !== 0 && r.B.ms >= FROM) sigs.push(r.B); }
  const vp = developingProfile(B1, { anchor: "rth" });
  const pin = (k) => { const o = B2.open[k], h = B2.high[k], l = B2.low[k], c = B2.close[k], body = Math.max(Math.abs(c - o), 0.25), up = h - Math.max(o, c), dn = Math.min(o, c) - l; return up >= body && dn <= 0.5 * up ? -1 : dn >= body && up <= 0.5 * dn ? 1 : 0; };
  let vOk = 0, vN = 0, pOk = 0, rOk = 0, first = null;
  for (const B of sigs) {
    const i = indexAtOrAfter(B1.ts, B.ms + 120000) - 1, k = indexAtOrAfter(B2.ts, B.ms), d = B.sig;
    if (Number.isFinite(vp.vah[i])) { vN++; const above = B.c > vp.vah[i], below = B.c < vp.val[i], side = !above && !below ? 1 : (d > 0 ? above : below) ? 0 : 2; if (side === B.valueSide) vOk++; else if (!first) first = { ms: B.ms, lab: side, indicator: B.valueSide, vah: vp.vah[i], val: vp.val[i], c: B.c }; }
    let ref = false; for (let j = k - 5; j < k; j++) if (j >= 0 && pin(j) === -d) ref = true; if (ref === B.refused) pOk++;
    const behind = d > 0 ? Math.floor(B.c / 100) * 100 : Math.ceil(B.c / 100) * 100, back = d * (B.c - behind), want = back > 0 && back <= 0.5 * B.atr;
    if (want === B.tags.some((t) => t.t.startsWith("cleared") && t.s === 1)) rOk++;
  }
  check("tags: inside / outside the developing RTH value area = the lab's developingProfile, every 2026 signal in RTH", vOk === vN && vN > 100, `${vOk} of ${vN}` + (first ? `; first difference ${JSON.stringify(first)}` : ""));
  check("tags: 'broke a refusal' = a pin bar against it in the 5 two-minute bars before", pOk === sigs.length, `${pOk} of ${sigs.length}; ${sigs.filter((B) => B.refused).length} tagged`);
  // 10. HVNs, session by session
  {
    const c2 = new MOD.calculator(); c2.props = { ...defaults, preset: "bot1250", __research: true }; c2.init();
    const lab = compositeLevels(B1, { sessions: 5, nodes: 4 });
    let same = 0, nS = 0, firstH = null, lastSk = null;
    for (let i = 0; i < B1.count; i++) {
      c2.map(mkD(B1, i, false, false), i);
      if (c2.cp.sk === lastSk) continue; lastSk = c2.cp.sk;
      if (B1.ts[i] < FROM) continue;
      const mine = c2.cp.hvn ? c2.cp.hvn.prices : [], theirs = lab.hvn.map((h) => h[i]).filter(Number.isFinite).sort((a, b) => a - b);
      nS++; if (JSON.stringify(mine.map((p) => p.toFixed(2))) === JSON.stringify(theirs.map((p) => p.toFixed(2)))) same++; else if (!firstH) firstH = { at: new Date(B1.ts[i]).toISOString(), mine, theirs };
    }
    check("HVN lines: every 2026 session's 4 nodes = the lab's compositeLevels (5 sessions)", same === nS && nS > 150, `${same} of ${nS} sessions` + (firstH ? `; first difference ${JSON.stringify(firstH)}` : ""));
  }
  check("tags: 'cleared' a round 100 within 0.5 ATR behind", rOk === sigs.length, `${rOk} of ${sigs.length}; ${sigs.filter((B) => B.tags.some((t) => t.t.startsWith("cleared") && t.s === 1)).length} tagged`);
}

// 11. dayStops "show"
{
  for (const [name, pr, lim] of [["$1,250 bot", { preset: "bot1250" }, 600], ["50K shipped", { preset: "shipped50k" }, 1000]]) {
    const bot = runInd(B1, { ...pr, dayStops: "bot" }), show = runInd(B1, { ...pr, dayStops: "show" });
    const byDay = (tr) => { const m = new Map(); for (const t of tr) { if (t.inB * 120000 < FROM) continue; const d = t.sk; if (!m.has(d)) m.set(d, []); m.get(d).push(t); } return m; };
    const bd = byDay(bot), sd = byDay(show); let prefixOk = 0, days = 0, more = 0, pastLimit = 0;
    const key = (t) => [t.inB, t.outB, t.dir, t.lots, Math.round(t.pnl * 100)].join(":");
    for (const [d, bt] of bd) { days++; const st = sd.get(d) || []; if (bt.every((t, j) => st[j] && key(st[j]) === key(t))) prefixOk++; if (st.length > bt.length) more++; }
    for (const [, st] of sd) { let day = 0; for (const t of st) { if (day <= -lim + 0.01) pastLimit++; day += t.pnl; } }
    check(`${name}, dayStops "show": each day's trades begin with the bot's, it trades on after the bot's stops, never past the daily loss limit`, prefixOk === days && more > 0 && pastLimit === 0,
      `${prefixOk} of ${days} days begin with the bot's trades; ${more} days trade on; ${show.length - bot.length} more trades; ${pastLimit} opened past the limit`);
  }
}

// 12. 30-second charts
{
  const split = (T) => {
    const n = T.count * 2, o = new Float64Array(n), hh = new Float64Array(n), ll = new Float64Array(n), cc = new Float64Array(n), vv = new Float64Array(n), ts = new Float64Array(n);
    for (let i = 0; i < T.count; i++) {
      const m = Math.round(((T.open[i] + T.close[i]) / 2) * 4) / 4, j = 2 * i, v1 = Math.floor(T.volume[i] / 2);
      ts[j] = T.ts[i]; o[j] = T.open[i]; cc[j] = m; hh[j] = T.high[i]; ll[j] = Math.min(T.open[i], m); vv[j] = v1;
      ts[j + 1] = T.ts[i] + 30000; o[j + 1] = m; cc[j + 1] = T.close[i]; hh[j + 1] = Math.max(m, T.close[i]); ll[j + 1] = T.low[i]; vv[j + 1] = T.volume[i] - v1;
    }
    return { ts, open: o, high: hh, low: ll, close: cc, volume: vv, count: n };
  };
  const S30 = split(B1);
  sameTrades("30-second chart: the $1,250 bot (VWAP skip on) trades as on the 1-minute chart", runInd(S30, { preset: "bot1250" }), runInd(B1, { preset: "bot1250" }));
  sameTrades("30-second chart: 50K shipped trades as on the 1-minute chart", runInd(S30, { preset: "shipped50k" }), ind50);
  const s30 = split(S1), p0 = runInd(s30, { preset: "bot1250" });
  sameTrades(`30-second chart: half-built bars re-mapped before each final call, "close" updates`, runInd(s30, { preset: "bot1250" }, { forming: true }), p0);
  sameTrades(`30-second chart: the same, "live" updates`, runInd(s30, { preset: "bot1250", updates: "live" }, { forming: true }), p0);
}

console.log(`\n${results.filter(Boolean).length} of ${results.length} checks pass`);
process.exit(results.every(Boolean) ? 0 : 1);

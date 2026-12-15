// The 60% loop: batches of settings for the Donchian books, looking for a pass rate of at least 60% on each account.
//
//   node --max-old-space-size=8192 research/pass60_lab.mjs --batch 1            (selection: 2025 + 2026 to Jul 14 only)
//   node --max-old-space-size=8192 research/pass60_lab.mjs --confirm "<name>"    (the sealed forward months, once)
//
// The person (2026-12-15): "run the batch strategies. trying to improve the pass rate to at least 60%. Continue until
// this is achieved". Written before any batch ran:
// - Accounts: the 50K combine ($3,000 target, $2,000 EOD trailing, $1,000 daily) and the person's 25K (the lab's
//   $1,250 eval: $1,250, $1,000, $600). The lab's rules otherwise: 30 calendar days, 50% consistency gating the pass.
// - Pass rate: calendar (a combine started on every day of the period, the chart's grid), live equity (evaluateOn
//   'intraday'), 1 tick of slippage a side, $0.75 a side. data/mnq_1m_beta.bin.
// - SELECTION, the only numbers a batch prints: start dates in 2025 H1, 2025 H2, 2026 Jan-Mar, 2026 Apr 1 - Jul 14.
//   A setting is a CANDIDATE when its WORST period is >= 60%.
// - CONFIRMATION, run once per frozen candidate (--confirm), never during the search: start dates Jul 15 - Sep 30
//   (the forward months; no setting here was chosen on them), >= 60%, and above its coin-flip twin (lib_eval1250
//   nullCfg, mean of 10 seeds). About 2.5 independent 30-day samples, so it can only catch a gross failure; that is
//   said beside any result.
// - Every trial is appended to research/pass60_trials.jsonl and counted. A setting found by looking is a lead until
//   confirmed. Ledger: research/pass60_ledger.md.

import fs from "node:fs";
import { loadBars } from "../src/data.mjs";
import { replayWindow, OUTCOME } from "../src/challenge.mjs";
import { rangeRun, gridStarts } from "../src/grid.mjs";
import { resample as resampleBars } from "../src/resample.mjs";
import * as L from "../mcp/lab.mjs";
import { nullCfg } from "./lib_eval1250.mjs";
import { STUDIES } from "../src/studies.mjs";
import { runStrategy } from "../src/run.mjs";
import { features as boxFeatures, D as BOXD } from "../src/databox_model.mjs";
import { pivotLevels, rawOffsets } from "../src/levels.mjs";
import { RED_FOLDER } from "../src/news_calendar.mjs";
import { atr } from "../src/indicators.mjs";

const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const { bars } = loadBars("data/mnq_1m_beta.bin");
const D = (s) => Date.parse(s + "T00:00:00Z");
const SEL = [["2025 H1", "2025-01-01", "2025-07-01"], ["2025 H2", "2025-07-01", "2026-01-01"], ["2026 Q1", "2026-01-01", "2026-04-01"], ["2026 Apr-Jul14", "2026-04-01", "2026-07-15"]];
const FWD = ["forward", "2026-07-15", "2026-10-01"];
// --clock none (the person, 2026-12-15: "the 30 day clock doesn't matter so much right now, just focus on pass rates"):
// each combine runs until it passes or fails, up to the end of the bars, and the pass rate is passes over combines that
// finished; the share still open at the end is reported beside it. Its own trials file and best settings.
// --clock 90 (2026-12-15, after "none" let a book that hardly trades pass "100%" in a median 280 days): each combine
// runs up to 90 days, fewer only where the bars end first; same measure otherwise, with the median days to pass shown.
const CLOCKARG = arg("--clock", "30"), NOCLOCK = CLOCKARG !== "30", CLOCKDAYS = CLOCKARG === "none" ? Infinity : Number(CLOCKARG);
// --dll (2026-12-15, "rerun the 60% loop with the live $600 limit"): every setting has the day limit enforced LIVE, as
// the platform does ($600 on the 25K, $1,000 on the 50K): each combine's trades go through resized(), a trade is closed
// the moment the day's live P&L touches the limit, and the day is over. The engine's own day cap is switched off so the
// limit acts once, at the size actually traded. Its own trials file.
const DLLALL = args.includes("--dll");
const SUFFIX = (!NOCLOCK ? "" : CLOCKARG === "none" ? "_noclock" : `_${CLOCKARG}dv2`) + (DLLALL ? "dll" : "");
const TRIALS = `research/pass60_trials${SUFFIX}.jsonl`, BESTFILE = `research/pass60_best${SUFFIX}.json`;
const LAST = bars.ts[bars.count - 1], DAYMS0 = 86400000;
// the window starts of a period, and the rules each start is replayed with (no clock: as many days as the bars hold)
const startsOf = (R, a, z) => (NOCLOCK ? gridStarts(bars, 1, D(a), D(z)).filter((s) => s + DAYMS0 <= LAST) : gridStarts(bars, R.windowDays, D(a), D(z)));
const rulesAt = (R, s) => (NOCLOCK ? { ...R, windowDays: Math.min(CLOCKDAYS, Math.floor((LAST - s) / DAYMS0)) } : R);
// A combine still open when its clock runs out has not passed. Only one cut short by the end of the bars (fewer days than
// the clock) is unknown, and left out. (Before 2026-12-15 evening, every open combine was left out, which let slow books
// that passed a few combines and left the rest open read 100%; research/pass60_ledger.md.)
const tally = (res) => { let p = 0, f = 0, o = 0, unk = 0; const dd = []; for (const r of res) { const x = r.outcome; if (x === OUTCOME.PASS) { p++; if (r.passMs) dd.push((r.passMs - r.s) / DAYMS0); } else if (x === OUTCOME.FAIL) f++; else { o++; if (r.cut) unk++; } } dd.sort((a, b) => a - b); const outs = res; const done = outs.length - unk; return { pass: done ? (100 * p) / done : NaN, fail: done ? (100 * f) / done : NaN, open: outs.length ? (100 * o) / outs.length : NaN, n: outs.length, days: dd.length ? dd[dd.length >> 1] : NaN }; };
const t0 = Date.now(), secs = () => ((Date.now() - t0) / 1000).toFixed(0);

async function cfgOf(t) {
  const c = await L.resolveConfig({ strategy: t.base, eval: t.ev, params: t.params, exec: { slippageTicks: 1, ...(t.exec || {}) }, filter: t.filter, rules: { evaluateOn: "intraday", ...(t.rules || {}) }, studies: t.studies });
  if (DLLALL) c.exec = { ...c.exec, dayLossStopUsd: 0 };
  // risk preservation (batch 7): stops that only tighten, from the trade's own best price since entry
  if (t.risk) {
    const r = t.risk;
    c.exec = { ...c.exec, stopFn: (k, st) => {
      const gain = st.dir === 1 ? st.mx - st.fill : st.fill - st.mn; let v = null;
      if (r.be && gain >= r.be * st.atr) v = st.fill + st.dir * (r.lock || 0) * st.atr;                        // breakeven (+ a little) after be ATRs
      if (r.trail && gain >= (r.trailFrom || 0) * st.atr) { const tv = st.dir === 1 ? st.mx - r.trail * st.atr : st.mn + r.trail * st.atr; v = v == null ? tv : st.dir === 1 ? Math.max(v, tv) : Math.min(v, tv); }
      return v;
    } };
    if (r.maxLosses) c.exec.dayMaxLosses = r.maxLosses;
  }
  // the volatility the bracket (and entry trigger) is measured in (batch 11): an ATR over n of the book's bars, or the
  // VXN's expected move for the day; each scaled to the book's own 14-bar ATR median over 2019-2024
  if (t.basis) {
    const base0 = c.s, bs = t.basis;
    c.s = { ...base0, compute(b, p) {
      const o = base0.compute(b, p), n = b.close.length, raw = new Float64Array(n);
      if (bs.kind === "atr") raw.set(atr(b.high, b.low, b.close, bs.n));
      else { const { ctx } = dayContext(); for (let i = 0; i < n; i++) { const d = ctx.get(b.tday[i]); raw[i] = d ? d.vxnMove : NaN; } }
      const ref = atr(b.high, b.low, b.close, 14), cut = D("2025-01-01"), A = [], R = [];
      for (let i = 0; i < n; i++) if (b.ts[i] < cut && Number.isFinite(raw[i]) && raw[i] > 0 && ref[i] > 0) { A.push(raw[i]); R.push(ref[i]); }
      const med = (v) => { const z = [...v].sort((x, y) => x - y); return z[z.length >> 1]; }, k = A.length ? med(R) / med(A) : 1;
      return { ...o, atr: Float64Array.from(raw, (v) => v * k) };
    } };
  }
  // level exits (batch 5): leave a long at the next open once a bar reaches one of the study's levels from below, a short from above
  if (t.levelExit) {
    const base = c.s, le = t.levelExit;
    c.s = { ...base, compute(b, p) {
      const o = base.compute(b, p), lines = STUDIES[le.type].compute(b, { ...Object.fromEntries(STUDIES[le.type].params.map((q) => [q.key, q.default])), ...(le.params || {}) }).lines.map((x) => x.data);
      const n = b.close.length, ex = new Uint8Array(n);
      for (let i = 1; i < n; i++) for (const Lv of lines) { const v = Lv[i]; if (!Number.isFinite(v)) continue; if (b.close[i - 1] < v && b.high[i] >= v) ex[i] |= 1; if (b.close[i - 1] > v && b.low[i] <= v) ex[i] |= 2; }
      if (o.exitSig) for (let i = 0; i < n; i++) ex[i] |= o.exitSig[i];
      return { ...o, exitSig: ex };
    } };
  }
  return c;
}
function rate(trades, R, [, a, z]) { return tally(startsOf(R, a, z).map((s) => { const Rs = rulesAt(R, s); return { ...replayWindow(trades, s, Rs), s, cut: Rs.windowDays < CLOCKDAYS }; })); }
// ── account-state sizing (batch 4 on): each combine resized trade by trade from its own state ──
// A trade's P&L, fees, worst and best points all scale with its contracts, so a trade taken at k contracts is the
// book's trade times k / its contracts (the book's late half size keeps its share). The state before each trade is the
// combine's closed balance, its floor (EOD trailing, locked at the start once the EOD peak reaches the drawdown, as the
// rules), what it still needs, and the calendar days left. The verdict is still replayWindow's, on the resized trades.
// What is approximate: the book's own day stops (breaker, profit block) acted on its base-size P&L.
const DAYMS = 86400000;
// ── each session's expected size, known before it opens (batch 10: "tailored lot sizing for every single day") ──
// vxnMove: the VXN close dated before the session x the contract's real price / sqrt(252), in points (the expected 1-sigma
// day); adr: the average RTH range of the 10 sessions before; news: a red-folder release that session. Each scale is set
// against its median over 2019-2024 sessions (never the selection years), so L0 lots is the size on an ordinary day.
let DAYCTX = null;
function dayContext() {
  if (DAYCTX) return DAYCTX;
  const vx = new Map(fs.readFileSync("data/raw/fred/VXNCLS.csv", "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(",")).filter(([, v]) => v && v !== ".").map(([d, v]) => [d, +v]));
  const vxDates = [...vx.keys()].sort(), before = (iso) => { let lo = 0, hi = vxDates.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vxDates[m] < iso) lo = m + 1; else hi = m; } return lo > 0 ? vx.get(vxDates[lo - 1]) : NaN; };
  const off = rawOffsets(bars), newsDays = new Set(RED_FOLDER.map(([ms]) => new Date(ms).toISOString().slice(0, 10)));
  const ctx = new Map(), ranges = []; let td = -1, hi = -Infinity, lo = Infinity, firstI = -1;
  const close = () => { if (td >= 0 && hi > lo) { ranges.push(hi - lo); if (ranges.length > 10) ranges.shift(); } };
  for (let i = 0; i < bars.count; i++) {
    if (bars.tday[i] !== td) { close(); td = bars.tday[i]; hi = -Infinity; lo = Infinity; const iso = new Date(td * DAYMS).toISOString().slice(0, 10), px = bars.close[i] - off[i];
      ctx.set(td, { vxnMove: (before(iso) / 100) * px / Math.sqrt(252), adr: ranges.length >= 5 ? ranges.reduce((a, v) => a + v, 0) / ranges.length : NaN, news: newsDays.has(iso) }); }
    const ct = bars.ctMin[i]; if (ct >= 510 && ct < 900) { hi = Math.max(hi, bars.high[i]); lo = Math.min(lo, bars.low[i]); }
  }
  const med = (k) => { const v = [...ctx].filter(([d, c]) => d * DAYMS < D("2025-01-01") && Number.isFinite(c[k])).map(([, c]) => c[k]).sort((a, b) => a - b); return v[v.length >> 1]; };
  DAYCTX = { ctx, medV: med("vxnMove"), medA: med("adr") };
  return DAYCTX;
}
// dll (2026-12-15): the platform's daily loss limit as Topstep enforces it: the moment the day's live P&L (closed
// trades + this trade's worst point) touches -dailyLossLimit, the trade is closed there and the day is over. Without
// it the rules replay only stops taking trades once the day's CLOSED P&L is past the limit.
let DLL = false;
function resized(trades, s, R, policy, c0) {
  const end = s + R.windowDays * DAYMS, out = [];
  let bal = 0, peak = 0, locked = false, day = -1, dayEnd = 0, streak = 0, lastPnl = 0, lastLots = c0, dayPnl = 0, dayOut = false;
  for (const t of trades) {
    if (t.entryTime < s) continue; if (t.entryTime >= end) break;
    if (t.tday !== day) { if (day >= 0) { peak = Math.max(peak, dayEnd); if (peak >= R.trailingDD) locked = true; } day = t.tday; dayPnl = 0; dayOut = false; }
    if (DLL && dayOut) continue;
    const floor = locked ? 0 : peak - R.trailingDD, st = { day: (DAYCTX || dayContext()).ctx.get(t.tday), bal, cushion: bal - floor, need: R.profitTarget - bal, daysLeft: (end - t.entryTime) / DAYMS, R, streak, lastPnl, lastLots, perLot: Math.abs(t.pnl / t.contracts) };
    const lots = Math.max(1, Math.min(20, Math.round(policy(st) * (t.contracts / c0)))), k = lots / t.contracts;
    let pnl = t.pnl * k, mae = t.mae * k;
    if (DLL && R.dailyLossLimit > 0 && dayPnl + Math.min(mae, pnl) <= -R.dailyLossLimit) { pnl = -R.dailyLossLimit - dayPnl; mae = pnl; dayOut = true; }   // closed at the limit: its worst point is the limit (fixed 2026-12-15: kept the deeper MAE)
    out.push({ ...t, contracts: lots, pnl, gross: t.gross * k, fees: t.fees * k, mae, mfe: Math.max(t.mfe * k, pnl) });
    bal += pnl; dayEnd = bal; dayPnl += pnl; lastPnl = pnl; lastLots = lots; streak = lastPnl > 0 ? streak + 1 : 0;
  }
  return out;
}
// the day's scale: the ordinary day's expected move over today's, held to [1/cap, cap], and `news` on red-folder days
function dayScale(st, p) {
  const { medV, medA } = dayContext(), c = st.day || {}, sv = medV / c.vxnMove, sa = medA / c.adr;
  let k = p.src === "vxn" ? sv : p.src === "adr" ? sa : Math.sqrt(sv * sa);
  if (!Number.isFinite(k)) k = 1;
  k = Math.max(1 / p.cap, Math.min(p.cap, k));
  return c.news ? k * (p.news ?? 1) : k;
}
const POLICIES = {
  fixed: (p) => (st) => p.L0,
  // batch 10: L0 lots on an ordinary day, scaled by the day's expected move; optionally on top of a state rule
  day: (p) => { const inner = p.inner ? POLICIES[p.inner.kind](p.inner) : null; return (st) => (inner ? inner(st) : p.L0) * dayScale(st, p); },
  // press after wins (the person, 2026-12-15): L0, plus `step` lots for each win in a row (up to `steps`), back to L0 after a loss
  press: (p) => (st) => p.L0 + p.step * Math.min(st.streak, p.steps),
  // house money: after a win, extra lots whose full loss (at H dollars a lot) costs about that win; L0 otherwise
  house: (p) => (st) => p.L0 + (st.lastPnl > 0 ? Math.floor(st.lastPnl / p.H) : 0),
  // both ways: press after wins and shrink near the floor
  both: (p) => (st) => (p.L0 + p.step * Math.min(st.streak, p.steps)) * Math.min(1, st.cushion / (p.f * st.R.trailingDD)),
  // lots in proportion to the room left above the floor: full size at the start, less as it nears the floor
  cushion: (p) => (st) => Math.min(p.max, p.L0 * st.cushion / st.R.trailingDD),
  // enough lots to finish in about G dollars a lot, but never more than the cushion allows at H dollars a lot
  need: (p) => (st) => Math.min(st.need / p.G, st.cushion / p.H),
  // the book's size, raised when the clock runs down while far from the target, cut near the floor
  clock: (p) => (st) => { const behind = st.need / st.R.profitTarget - st.daysLeft / st.R.windowDays; return Math.min(p.max, p.L0 * (1 + p.a * Math.max(0, behind)) * Math.min(1, st.cushion / (p.f * st.R.trailingDD))); },
};
function ratePolicy(trades, R, [, a, z], pol, c0) { return tally(startsOf(R, a, z).map((s) => { const Rs = rulesAt(R, s); return { ...replayWindow(resized(trades, s, Rs, pol, c0), s, Rs), s, cut: Rs.windowDays < CLOCKDAYS }; })); }
// ── batch 6: a walk-forward model checks each signal before it is taken ("AI analysis before every trade") ──
// Features at the signal's last 1-minute bar, from bars up to it: the learned databox's 20 (signed to the trade's way),
// the room to the nearest floor pivot ahead and behind (ATRs), time of day, the share of the usual day's range used, the
// base book's trades so far today and the last one's result, and the VXN close before the session. A logistic model is
// refitted at the start of every month on the base book's trades that had closed by then (from 2019-08), and the month's
// signals it rates in the bottom q of its training predictions are refused (sizeMult 0, so the signal still flips).
let FX = null;
function featureBank() {
  if (FX) return FX;
  const n = bars.count, F = boxFeatures(bars), a1 = atr(bars.high, bars.low, bars.close, 14), pv = pivotLevels(bars, { style: "floor", period: "day" }), lv = ["P", "R1", "R2", "R3", "S1", "S2", "S3"].map((k) => pv[k]);
  const used = new Float64Array(n).fill(NaN);
  { const ranges = []; let td = -1, hi = -Infinity, lo = Infinity, adr = NaN; for (let i = 0; i < n; i++) { if (bars.tday[i] !== td) { if (td >= 0 && hi > lo) { ranges.push(hi - lo); if (ranges.length > 10) ranges.shift(); } td = bars.tday[i]; hi = -Infinity; lo = Infinity; adr = ranges.length >= 5 ? ranges.reduce((p, q) => p + q, 0) / ranges.length : NaN; }
      const ct = bars.ctMin[i]; if (ct >= 510 && ct < 900) { hi = Math.max(hi, bars.high[i]); lo = Math.min(lo, bars.low[i]); used[i] = (hi - lo) / adr; } } }
  const vx = new Map(fs.readFileSync("data/raw/fred/VXNCLS.csv", "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(",")).filter(([, v]) => v && v !== ".").map(([d, v]) => [d, +v]));
  const vxDates = [...vx.keys()].sort(), vxCache = new Map();
  const vxnAt = (td) => { if (vxCache.has(td)) return vxCache.get(td); const iso = new Date(td * 86400000).toISOString().slice(0, 10); let lo = 0, hi = vxDates.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vxDates[m] < iso) lo = m + 1; else hi = m; } const v = lo > 0 ? vx.get(vxDates[lo - 1]) : NaN; vxCache.set(td, v); return v; };
  FX = { F, a1, lv, used, vxnAt };
  return FX;
}
const MLD = BOXD + 7;
// one signal's features: i = its last 1-minute bar, dir its way, day = the base book's trades already closed today
function featOf(i, dir, day) {
  const { F, a1, lv, used, vxnAt } = featureBank(), x = new Float64Array(MLD), c = bars.close[i], a = a1[i] > 0 ? a1[i] : NaN;
  for (let j = 0; j < BOXD; j++) x[j] = j < BOXD - 1 ? dir * F[i * BOXD + j] : F[i * BOXD + j];
  let ahead = 6, behind = 6; for (const L of lv) { const v = L[i]; if (!Number.isFinite(v) || !(a > 0)) continue; const d = (dir * (v - c)) / a; if (d > 0) ahead = Math.min(ahead, d); else behind = Math.min(behind, -d); }
  x[BOXD] = ahead; x[BOXD + 1] = behind; x[BOXD + 2] = (bars.ctMin[i] - 510) / 390; x[BOXD + 3] = Number.isFinite(used[i]) ? Math.min(3, used[i]) : 1;
  x[BOXD + 4] = Math.min(5, day.n); x[BOXD + 5] = day.last; x[BOXD + 6] = Number.isFinite(vxnAt(bars.tday[i])) ? vxnAt(bars.tday[i]) / 25 : 1;
  return x;
}
function fitLogit(X, y, lambda = 0.01, iters = 300) {
  const m = y.length, d = MLD, mean = new Float64Array(d), sd = new Float64Array(d);
  for (let i = 0; i < m; i++) for (let j = 0; j < d; j++) mean[j] += X[i][j] / m;
  for (let i = 0; i < m; i++) for (let j = 0; j < d; j++) sd[j] += (X[i][j] - mean[j]) ** 2 / m;
  for (let j = 0; j < d; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const Z = X.map((r) => Float64Array.from(r, (v, j) => (v - mean[j]) / sd[j])), w = new Float64Array(d + 1), g = new Float64Array(d + 1), m1 = new Float64Array(d + 1), m2 = new Float64Array(d + 1);
  for (let it = 1; it <= iters; it++) {
    g.fill(0);
    for (let i = 0; i < m; i++) { let z = w[d]; for (let j = 0; j < d; j++) z += w[j] * Z[i][j]; const e = 1 / (1 + Math.exp(-z)) - y[i]; for (let j = 0; j < d; j++) g[j] += (e * Z[i][j]) / m; g[d] += e / m; }
    for (let j = 0; j < d; j++) g[j] += lambda * w[j];
    for (let j = 0; j <= d; j++) { m1[j] = 0.9 * m1[j] + 0.1 * g[j]; m2[j] = 0.999 * m2[j] + 0.001 * g[j] * g[j]; w[j] -= (0.05 * (m1[j] / (1 - 0.9 ** it))) / (Math.sqrt(m2[j] / (1 - 0.999 ** it)) + 1e-8); }
  }
  return (x) => { let z = w[d]; for (let j = 0; j < d; j++) z += (w[j] * (x[j] - mean[j])) / sd[j]; return 1 / (1 + Math.exp(-z)); };
}
const ML_CACHE = new Map();
function mlTrades(cfg, t) {
  const key = JSON.stringify([t.base, t.ev, t.params, t.exec, t.filter, t.rules, t.studies, t.risk]);
  let base = ML_CACHE.get(key);
  if (!base) {
    const trades = runStrategy(bars, cfg.s, cfg.params, cfg.exec, { filter: cfg.filter, studies: cfg.studies }).trades.filter((x) => x.entryTime >= D("2019-08-01"));
    const b2 = { srcLast: null }; // the strategy's bars, to place each signal on its last 1-minute bar
    base = { trades, tf: null };
    ML_CACHE.set(key, base);
  }
  const ml = t.ml, monthOf = (ms) => { const d = new Date(ms); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
  // the base book's closed trades by day, for the "today" features
  const byDay = new Map(); for (const x of base.trades) { const a = byDay.get(x.tday) || []; a.push(x); byDay.set(x.tday, a); }
  const dayAt = (td, ms) => { const a = (byDay.get(td) || []).filter((x) => x.exitTime <= ms); return { n: a.length, last: a.length ? Math.sign(a[a.length - 1].pnl) : 0 }; };
  // training rows: each base trade's features at its signal's last 1-minute bar
  if (!base.rows) {
    const tfb = runStrategyBars(cfg);
    base.rows = base.trades.map((x) => { const i = tfb.srcLast[x.sigIdx]; return { i, ms: bars.ts[i], exit: x.exitTime, y: x.pnl > 0 ? 1 : 0, x: featOf(i, x.dir, dayAt(x.tday, bars.ts[i])) }; });
    base.tfb = tfb;
  }
  // one model a month, from trades closed before it; its threshold the q-quantile of its training predictions
  const models = new Map();
  const modelFor = (mo) => {
    if (models.has(mo)) return models.get(mo);
    const start = Date.UTC(Math.floor(mo / 12), mo % 12, 1), tr = base.rows.filter((r) => r.exit < start);
    let m = null;
    if (tr.length >= 300) { const p = fitLogit(tr.map((r) => r.x), tr.map((r) => r.y)), preds = tr.map((r) => p(r.x)).sort((a, b) => a - b); m = { p, thr: preds[Math.floor(ml.q * preds.length)] }; }
    models.set(mo, m); return m;
  };
  const wrapped = { ...cfg.s, compute(b, p) {
    const o = cfg.s.compute(b, p), n = b.close.length, sm = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      sm[k] = o.sizeMult ? o.sizeMult[k] : 1;
      const d = o.sig[k]; if (!d || (k > 0 && o.sig[k - 1] === d)) continue;
      const i = b.srcLast[k], mo = monthOf(bars.ts[i]), m = modelFor(mo);
      if (m && m.p(featOf(i, d, dayAt(bars.tday[i], bars.ts[i]))) < m.thr) sm[k] = 0;
    }
    return { ...o, sizeMult: sm };
  } };
  return runStrategy(bars, wrapped, cfg.params, cfg.exec, { filter: cfg.filter, studies: cfg.studies }).trades;
}
// the strategy's own bars, as runStrategy makes them (for srcLast)
function runStrategyBars(cfg) { const tfMin = cfg.params.timeframeMin ?? cfg.s.timeframeMin ?? 1; return resampleBars(bars, tfMin); }

// every setting through the live limit: no engine cap, a fixed-size rule where it has none
const withDll = (t, c0) => (DLLALL ? { ...t, dll: true, ...(t.policy ? {} : { policy: { kind: "fixed", L0: c0 } }) } : t);
async function select(t0) {
  let t = t0;
  if (DLLALL) { const c = await cfgOf(t0); t = withDll(t0, c.exec.contracts); }
  DLL = !!t.dll;
  const cfg = await cfgOf(t), tr = t.ml ? mlTrades(cfg, t) : rangeRun(bars, cfg, D("2025-01-01"), NOCLOCK ? LAST : D("2026-08-15")), R = cfg.rules;
  const pol = t.policy ? POLICIES[t.policy.kind](t.policy) : null, c0 = cfg.exec.contracts;
  const r = SEL.map((p) => (pol ? ratePolicy(tr, R, p, pol, c0) : rate(tr, R, p))), worst = Math.min(...r.map((x) => x.pass)), mean = r.reduce((a, x) => a + x.pass, 0) / r.length;
  const sel = tr.filter((x) => x.entryTime >= D("2025-01-01") && x.entryTime < D("2026-07-15")), net = sel.reduce((a, x) => a + x.pnl, 0);
  return { ...t, rates: r.map((x) => +x.pass.toFixed(1)), fails: r.map((x) => +x.fail.toFixed(1)), open: r.map((x) => +x.open.toFixed(1)), days: r.map((x) => Math.round(x.days)), worst: +worst.toFixed(1), mean: +mean.toFixed(1), trades: sel.length, net: Math.round(net) };
}

// ── the batches: each a list of trials {name, base, ev, params, exec, filter, rules} ──
const grid = (o) => Object.entries(o).reduce((acc, [k, vs]) => acc.flatMap((a) => vs.map((v) => ({ ...a, [k]: v }))), [{}]);
const ACC = { "3000": { tag: "50K", lots: [3, 4, 5, 6, 7, 8, 9, 10] }, "1250": { tag: "25K", lots: [2, 3, 4, 5, 6] } };
function named(base, ev, o) {
  const bits = []; for (const g of ["params", "exec", "filter", "rules"]) for (const [k, v] of Object.entries(o[g] || {})) bits.push(`${k}=${v}`);
  if (o.studies) bits.push("GATE " + o.studies.map((x) => `${x.type}${x.params ? ":" + Object.values(x.params).join("/") : ""}@${x.tf}m:${x.gate}`).join("+"));
  if (o.levelExit) bits.push(`EXIT-AT ${o.levelExit.type}${o.levelExit.params ? ":" + Object.values(o.levelExit.params).join("/") : ""}`);
  if (o.risk) bits.push("RISK " + Object.entries(o.risk).map(([k, v]) => `${k}=${v}`).join(","));
  if (o.basis) bits.push(`BASIS ${o.basis.kind}${o.basis.n ? o.basis.n : ""}`);
  if (o.ml) bits.push("AI " + Object.entries(o.ml).map(([k, v]) => `${k}=${v}`).join(","));
  if (o.dll) bits.push("DLL-LIVE");
  if (o.policy) bits.push("SIZE " + Object.entries(o.policy).map(([k, v]) => `${k}=${typeof v === "object" ? "(" + Object.entries(v).map(([a, z]) => a + ":" + z).join(",") + ")" : v}`).join(","));
  return { name: `${ACC[ev].tag} ${base}${bits.length ? " " + bits.join(" ") : ""}`, base, ev, ...o };
}
// the best settings found so far, per account and book (filled in from the ledger as batches finish)
const BEST = JSON.parse(fs.existsSync(BESTFILE) ? fs.readFileSync(BESTFILE, "utf8") : "{}");
const bestOf = (ev, base) => BEST[`${ev}|${base}`] || {};
const merge = (a, b) => ({ params: { ...(a.params || {}), ...(b.params || {}) }, exec: { ...(a.exec || {}), ...(b.exec || {}) }, filter: { ...(a.filter || {}), ...(b.filter || {}) }, rules: { ...(a.rules || {}), ...(b.rules || {}) } });
const BOOKS = ["donchian_shipped", "donchian_1250", "donchian_eff_rth"];
const BATCHES = {
  // 1: size and the day's stops (breaker = stop for the day after this loss; block = after this profit)
  1: () => ["3000", "1250"].flatMap((ev) => BOOKS.flatMap((base) => {
    const T = ev === "3000" ? { br: [0, 300, 500, 700], bl: [400, 750, 1000, 1500] } : { br: [0, 200, 300, 400], bl: [250, 400, 625] };
    return grid({ c: ACC[ev].lots, br: T.br, bl: T.bl }).map((g) => named(base, ev, { exec: { contracts: g.c, dayBreakerUsd: g.br, dayProfitBlockUsd: g.bl } }));
  })),
  // 2: target and stop distance, the stale-trade exit, on each book's best batch-1 setting
  2: () => ["3000", "1250"].flatMap((ev) => BOOKS.flatMap((base) => grid({ tp: [1, 1.25, 1.5, 1.75, 2.25, 3], sl: [2, 3, 4, 5, 7], st: [0, 20, 40] })
    .map((g) => named(base, ev, merge(bestOf(ev, base), { exec: { tpAtrMult: g.tp, slAtrMult: g.sl, staleBars: g.st } }))))),
  // 4: account-state sizing on each book's best fixed-size setting
  4: () => ["3000", "1250"].flatMap((ev) => BOOKS.flatMap((base) => {
    const b = bestOf(ev, base), big = ev === "3000";
    return [
      ...grid({ L0: big ? [6, 8, 10, 12, 14] : [3, 4, 5, 6, 8], m: [1, 1.5, 3] }).map((g) => named(base, ev, { ...b, policy: { kind: "cushion", L0: g.L0, max: Math.round(g.L0 * g.m) } })),
      ...grid({ G: [100, 150, 200, 300, 400], H: [100, 150, 250, 400] }).map((g) => named(base, ev, { ...b, policy: { kind: "need", G: g.G, H: g.H } })),
      ...grid({ L0: big ? [5, 7, 9] : [2, 3, 4], a: [0.5, 1, 2], f: [0.25, 0.5] }).map((g) => named(base, ev, { ...b, policy: { kind: "clock", L0: g.L0, a: g.a, f: g.f, max: 20 } })),
    ];
  })),
  // 5: levels. Entry gates from the chart's own level studies (with / against / no chase / fade / inside / outside),
  //    and exits at the next level instead of the ATR target alone. On each book's best fixed-size setting.
  5: () => ["3000", "1250"].flatMap((ev) => BOOKS.flatMap((base) => {
    const b = bestOf(ev, base), out = [];
    const LV = [["vwap", { anchor: "session" }, ["with", "against"]], ["vwap", { anchor: "rth" }, ["with", "against"]],
      ["pivots", { style: "floor", period: "day" }, ["nochase", "fade", "inside", "outside", "with"]], ["daylevels", null, ["nochase", "fade", "inside", "outside", "with"]],
      ["openrange", { minutes: 30 }, ["nochase", "inside", "outside", "with"]], ["initialbalance", { minutes: 60 }, ["nochase", "inside", "outside", "with"]],
      ["swings", { left: 5, right: 5 }, ["nochase", "fade", "inside", "outside", "with"]], ["vprofile", null, ["nochase", "inside", "outside", "with"]],
      ["periodlevels", { period: "week" }, ["nochase", "inside", "outside", "with"]]];
    for (const [type, params, gates] of LV) for (const gate of gates) out.push(named(base, ev, { ...b, studies: [{ type, tf: 1, ...(params ? { params } : {}), gate }] }));
    for (const [type, params] of [["pivots", { style: "floor", period: "day" }], ["pivots", { style: "camarilla", period: "day" }], ["daylevels", null], ["vwap", { anchor: "rth", bands: 1 }], ["vwap", { anchor: "rth", bands: 2 }], ["openrange", { minutes: 30 }], ["swings", { left: 5, right: 5 }], ["vprofile", null]])
      out.push(named(base, ev, { ...b, levelExit: { type, ...(params ? { params } : {}) } }));
    return out;
  })),
  // 6: the walk-forward model on each book's best setting, refusing the bottom 20 / 35 / 50% of signals by its score
  6: () => ["3000", "1250"].flatMap((ev) => BOOKS.flatMap((base) => [0.2, 0.35, 0.5].map((q) => named(base, ev, { ...bestOf(ev, base), ml: { q } })))),
  // 8: pressing after wins, on each book's best setting (its own lots as L0, and one lot either side)
  8: () => ["3000", "1250"].flatMap((ev) => BOOKS.flatMap((base) => {
    const b = bestOf(ev, base), L = (b.exec && b.exec.contracts) || (ev === "3000" ? 7 : 3), out = [];
    for (const L0 of [L - 1, L, L + 1].filter((x) => x >= 1)) {
      for (const step of [1, 2]) for (const steps of [1, 2, 3]) out.push(named(base, ev, { ...b, policy: { kind: "press", L0, step, steps } }));
      for (const H of [100, 200, 300, 500]) out.push(named(base, ev, { ...b, policy: { kind: "house", L0, H } }));
      for (const step of [1, 2]) for (const f of [0.25, 0.5]) out.push(named(base, ev, { ...b, policy: { kind: "both", L0, step, steps: 2, f } }));
    }
    return out;
  })),
  // 9: the levers stacked: each book's 5 best level gates (batch 5) x its 6 best sizing rules (batches 4 and 8) x a stop
  //    after 0, 1 or 2 losing trades in a day, on its best setting without those
  9: () => {
    const all = fs.readFileSync(TRIALS, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l)), out = [];
    for (const ev of ["3000", "1250"]) for (const base of BOOKS) {
      const mine = all.filter((r) => r.ev === ev && r.base === base), top = (b, k) => mine.filter((r) => b.includes(r.batch)).sort((a, c) => c.worst - a.worst || c.mean - a.mean);
      const uniq = (rs, key, n) => { const seen = new Set(), o = []; for (const r of rs) { const k = JSON.stringify(key(r)); if (!seen.has(k)) { seen.add(k); o.push(key(r)); } if (o.length >= n) break; } return o; };
      const gates = [undefined, ...uniq(top([5]), (r) => r.studies || null, 5)].filter((g, i, a) => i === 0 || g), pols = [undefined, ...uniq(top([4, 8]), (r) => r.policy, 6)];
      const b = bestOf(ev, base), core = { params: b.params, exec: b.exec, filter: b.filter, rules: b.rules };
      for (const g of gates) for (const p of pols) for (const ml of [0, 1, 2]) out.push(named(base, ev, { ...core, ...(g ? { studies: g } : {}), ...(p ? { policy: p } : {}), ...(ml ? { risk: { maxLosses: ml } } : {}) }));
    }
    return out;
  },
  // 10: day-tailored sizing on each book's best setting (its gate kept): the expected move from the VXN, the 10-day range
  //     or both, capped at 1.5x / 2x / 3x either way, red-folder days at full or half; alone, and on top of its best state rule
  10: () => ["3000", "1250"].flatMap((ev) => BOOKS.flatMap((base) => {
    const b = bestOf(ev, base), L = (b.exec && b.exec.contracts) || (ev === "3000" ? 7 : 3), out = [], core = { ...b }; delete core.policy;
    for (const src of ["vxn", "adr", "both"]) for (const cap of [1.5, 2, 3]) for (const news of [1, 0.5]) {
      for (const L0 of [L - 1, L, L + 1].filter((x) => x >= 1)) out.push(named(base, ev, { ...core, policy: { kind: "day", src, cap, news, L0 } }));
      if (b.policy) out.push(named(base, ev, { ...core, policy: { kind: "day", src, cap, news, inner: b.policy } }));
    }
    return out;
  })),
  // 11: stops and targets in different volatilities, with the book's own sizing or risk sizing (lots so that a full stop
  //     costs $R, R = the book's lots x the median stop $ a lot at that setting, x 0.75 / 1 / 1.25). On the 25K
  //     donchian_eff_rth and 50K donchian_shipped best settings.
  11: () => [["1250", "donchian_eff_rth"], ["3000", "donchian_shipped"]].flatMap(([ev, base]) => {
    const b = bestOf(ev, base), lots = (b.exec && b.exec.contracts) || 2, out = [], noPol = { ...b }; delete noPol.policy;
    // the median 14-bar ATR of the 2-minute bars in 2019-2024, points: about what one ATR is on an ordinary bar
    const b2 = resampleBars(bars, 2), a14 = atr(b2.high, b2.low, b2.close, 14), v = []; for (let i = 0; i < b2.ts.length; i++) if (b2.ts[i] < D("2025-01-01") && a14[i] > 0) v.push(a14[i]);
    v.sort((x, y) => x - y); const medAtr = v[v.length >> 1];
    for (const basis of [{ kind: "atr", n: 14 }, { kind: "atr", n: 60 }, { kind: "atr", n: 195 }, { kind: "atr", n: 600 }, { kind: "vxn" }])
      for (const tp of [0.75, 1, 1.25, 1.75, 2.5]) for (const sl of [1.5, 2.5, 4, 6]) {
        out.push(named(base, ev, merge(b, { exec: { tpAtrMult: tp, slAtrMult: sl } }) && { ...b, ...merge(b, { exec: { tpAtrMult: tp, slAtrMult: sl } }), basis }));
        for (const m of [0.75, 1, 1.25]) out.push(named(base, ev, { ...noPol, ...merge(noPol, { exec: { tpAtrMult: tp, slAtrMult: sl, sizingMode: "risk", riskDollars: Math.round(m * lots * sl * medAtr * 2), maxContracts: 20 } }), basis }));
      }
    return out;
  }),
  // 12: the books as shipped, for reference (no overrides)
  12: () => ["3000", "1250"].flatMap((ev) => BOOKS.map((base) => named(base, ev, {}))),
  // 13 (2026-12-15): the 25K settings again with the $600 daily limit enforced live (the platform liquidates at it):
  //     each book's best 25K setting, and the books as shipped
  13: () => {
    const out = [];
    for (const base of BOOKS) {
      const b = bestOf("1250", base); out.push(named(base, "1250", { ...b, dll: true, ...(b.policy ? {} : { policy: { kind: "fixed", L0: (b.exec && b.exec.contracts) || 3 } }) }));
      out.push(named(base, "1250", { dll: true, policy: { kind: "fixed", L0: base === "donchian_1250" || base === "donchian_shipped" ? 4 : 10 } }));
    }
    return out;
  },
  // 7: risk preservation: breakeven after a gain, trailing stops, stop for the day after a number of losers
  7: () => ["3000", "1250"].flatMap((ev) => BOOKS.flatMap((base) => {
    const b = bestOf(ev, base), out = [];
    for (const be of [0.5, 0.75, 1, 1.5]) for (const lock of [0, 0.1, 0.25]) out.push(named(base, ev, { ...b, risk: { be, lock } }));
    for (const trail of [1, 1.5, 2, 3]) for (const trailFrom of [0, 0.5, 1]) out.push(named(base, ev, { ...b, risk: { trail, trailFrom } }));
    for (const maxLosses of [1, 2, 3]) out.push(named(base, ev, { ...b, risk: { maxLosses } }));
    for (const maxLosses of [1, 2]) for (const be of [0.75, 1]) out.push(named(base, ev, { ...b, risk: { maxLosses, be, lock: 0.1 } }));
    return out;
  })),
  // 3: hours (signal filter start / end, CT minutes) and the signal's own lookback, ADX and efficiency floors
  3: () => ["3000", "1250"].flatMap((ev) => BOOKS.flatMap((base) => [
    ...grid({ s: [510, 525, 540, 570], e: [660, 720, 780, 840, 900] }).map((g) => named(base, ev, merge(bestOf(ev, base), { filter: { startCt: g.s, endCt: g.e } }))),
    ...grid({ per: [20, 30, 45, 60], adx: [20, 25, 30], eff: [0.4, 0.5, 0.6] }).map((g) => named(base, ev, merge(bestOf(ev, base), { params: { period: g.per, adxMin: g.adx, effMin: g.eff } }))),
  ])),
};

if (args.includes("--confirm")) {
  const name = arg("--confirm"), rows = fs.readFileSync(TRIALS, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l)), t = rows.reverse().find((r) => r.name === name);
  if (!t) throw new Error(`no trial named ${name}`);
  if (DLLALL) { const c0 = await cfgOf(t); Object.assign(t, withDll(t, c0.exec.contracts)); }
  DLL = !!t.dll;
  const cfg = await cfgOf(t), tr = t.ml ? mlTrades(cfg, t) : rangeRun(bars, cfg, D("2026-06-01"), bars.ts[bars.count - 1]), R = cfg.rules;
  const pol = t.policy ? POLICIES[t.policy.kind](t.policy) : null, c0 = cfg.exec.contracts, rt = (x) => (pol ? ratePolicy(x, R, FWD, pol, c0) : rate(x, R, FWD)), real = rt(tr);
  const tw = []; for (let k = 1; k <= 10; k++) tw.push(rt(rangeRun(bars, nullCfg(cfg, k), D("2026-06-01"), bars.ts[bars.count - 1])).pass);
  const twin = tw.reduce((a, x) => a + x, 0) / tw.length, ok = real.pass >= 60 && real.pass > twin;
  console.log(`CONFIRM ${name}${NOCLOCK ? " (" + (CLOCKDAYS === Infinity ? "no clock" : CLOCKDAYS + "-day clock") + ")" : ""}\n  selection: ${t.rates.join(" / ")} (worst ${t.worst})\n  forward Jul 15 - Sep 30: ${real.pass.toFixed(1)}% pass, ${real.fail.toFixed(1)}% fail${NOCLOCK ? `, ${real.open.toFixed(1)}% still open at Oct 30` : ""} (${real.n} starts, about 2.5 independent); twin ${twin.toFixed(1)}% (10 seeds, ${Math.min(...tw).toFixed(1)}-${Math.max(...tw).toFixed(1)})\n  ${ok ? "CONFIRMED" : "NOT CONFIRMED"}`);
  fs.appendFileSync(`research/pass60_confirms${SUFFIX}.jsonl`, JSON.stringify({ name, at: new Date().toISOString(), selection: t.rates, forward: +real.pass.toFixed(1), fail: +real.fail.toFixed(1), twin: +twin.toFixed(1), confirmed: ok }) + "\n");
  process.exit(0);
}

const B = Number(arg("--batch", 1)), list = BATCHES[B] ? BATCHES[B]() : null;
if (!list) throw new Error(`no batch ${B}`);
const done = new Set(fs.existsSync(TRIALS) ? fs.readFileSync(TRIALS, "utf8").trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l).name) : []);
const out = [];
for (const t of list) {
  if (done.has(t.name)) continue;
  let r; try { r = await select(t); } catch (e) { if (e && e.constructor && e.constructor.name === "UserError") { process.stderr.write(`  skipped (${e.message.slice(0, 80)}): ${t.name}\n`); continue; } throw e; }
  r.batch = B; out.push(r); fs.appendFileSync(TRIALS, JSON.stringify(r) + "\n");
  if (out.length % 25 === 0) process.stderr.write(`  ${out.length}/${list.length} trials, ${secs()}s\n`);
}
const all = fs.readFileSync(TRIALS, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
console.log(`batch ${B}: ${out.length} new trials (${all.length} in all), ${secs()}s. Selection pass %: 2025 H1 / 2025 H2 / 2026 Q1 / 2026 Apr-Jul14, worst; [fail %]`);
for (const ev of ["3000", "1250"]) for (const base of BOOKS) {
  const rs = all.filter((r) => r.ev === ev && r.base === base).sort((a, b) => b.worst - a.worst || b.mean - a.mean);
  if (!rs.length) continue;
  console.log(`\n${ACC[ev].tag} ${base}: ${rs.length} trials; best by the worst period:`);
  for (const r of rs.slice(0, 5)) console.log(`  ${r.rates.map((x) => x.toFixed(1).padStart(5)).join(" ")}  worst ${r.worst.toFixed(1).padStart(5)}  mean ${r.mean.toFixed(1)}  [${r.fails.join("/")}]${NOCLOCK ? ` open ${r.open.join("/")} days ${r.days.join("/")}` : ""}  ${r.trades} tr ${r.net >= 0 ? "+" : ""}$${r.net}  ${r.name}`);
}
const cands = all.filter((r) => r.worst >= 60);
console.log(`\nCANDIDATES (worst period >= 60%): ${cands.length}`); for (const r of cands) console.log(`  ${r.name}  ${r.rates.join(" / ")}`);

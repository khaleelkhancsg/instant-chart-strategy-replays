// Indicator studies. ISOMORPHIC.
//
// Indicators added beside the strategy's own, each on a timeframe of its choice,
// drawn on the price pane or in a pane of its own. Any of them can also GATE the
// strategy's entries, so a combination of indicators can be tested without
// writing a strategy:
//
//   { type: "ema", tf: 15, params: { length: 50 }, gate: "with" }
//
// means "only take longs while the close is above the 15-minute EMA 50, and
// shorts while it is below". A study that does not gate still reports how the
// strategy's trades did in each of its states (studyEdge), which is the cheap
// first look at whether a combination is worth gating on at all.
//
// Two rules make the gate trustworthy:
//   1. CAUSAL. A decision at the close of a signal bar sees the study as of the
//      last study bar that had CLOSED by then, never the bar still forming. A
//      15-minute EMA read at 10:04 is the 09:45 bar's. Clock-based, as a live bot
//      builds its bars: a study bar counts once its full span has passed.
//   2. ENTRIES ONLY. A gated signal opens nothing, but it still closes an
//      opposite position and still cancels a working order, so adding a gate never
//      changes how a trade exits. The $1,250 book's 10-minute EMA filter was
//      measured the same way (research/export_bot1250_fixture.mjs).
//
// What a gate compares depends on the study's kind:
//   price  a price level (EMA, SMA, VWAP): the signal bar's close against it.
//   trend  a direction (EMA cross, Supertrend): +1 / -1.
//   band   a channel (Bollinger, Keltner, Donchian, the prior day's range, the
//          opening range, a value area): where the signal bar's close sits in it,
//          0 at the lower edge, 1 at the upper, and 0.5 at its middle, which for a
//          volume profile is the POC, not the halfway point.
//   osc    an oscillator (RSI, stochastic, MACD, CCI, ...): its value against
//          its levels.
//   level  a magnitude with no direction (ADX, ATR, efficiency, choppiness,
//          relative volume): its value against its levels. ADX also carries the
//          direction of its +DI / -DI.

import { ema, sma, atr, adx, rsi, macd, stochastic, cci, roc, zscore, efficiencyRatio, choppiness, aroon,
         bollinger, keltner, donchian, supertrend, rthRangeUsed, rthAtrRatio, vwma, hma, kama, mfi, williamsR, cmf,
         obv, cvdEstimate, vortex, psar, ichimoku, linreg, chandelier, heikinAshi, squeeze, zigzagPivots } from "./indicators.mjs";
import { periodKey, developingProfile, priorProfile, compositeLevels, nakedPocs, periodLevels, pivotLevels, rangeLevels,
         firstRange, initialBalance, IB_EXTENSIONS, clockRange, clockOpens, CLOCK_SPANS, adrProjections, swingLevels,
         swingVwap, volumeShelf, PCT_ANCHORS, anchorOf, rawOffsets, percentLadder, adrLadder, reachLevels, conformalLevels,
         noiseArea, moveFan, weekOf } from "./levels.mjs";
import { resample, sliceBars } from "./resample.mjs";
import { databoxModel, databoxModelKey, learnedCodes, MODEL_WARMUP } from "./databox_model.mjs";

const RTH_OPEN = 510, RTH_CLOSE = 900;        // 08:30 and 15:00 CT
const SESSION_OPEN = 1020;                     // 17:00 CT
export const STUDY_TFS = [1, 2, 3, 5, 10, 15, 30, 60, 120, 240];
export const Y2026 = Date.UTC(2026, 0, 1);

// ── param descriptors, in the shape strategies declare them ──
const int = (key, label, def, min, max, hint) => ({ key, label, type: "int", default: def, min, max, step: 1, ...(hint ? { hint } : {}) });
const num = (key, label, def, min, max, step, hint) => ({ key, label, type: "float", default: def, min, max, step, ...(hint ? { hint } : {}) });
const SOURCE = { key: "source", label: "Source", type: "select", default: "close",
                 options: [["close", "Close"], ["open", "Open"], ["hl2", "HL2"], ["hlc3", "HLC3"], ["ohlc4", "OHLC4"]] };
const LO = (def, min, max, step) => num("lo", "Lower level", def, min, max, step);
const HI = (def, min, max, step) => num("hi", "Upper level", def, min, max, step);

function source(b, s) {
  if (!s || s === "close") return b.close;
  const n = b.close.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const o = b.open[i], h = b.high[i], l = b.low[i], c = b.close[i];
    out[i] = s === "open" ? o : s === "hl2" ? (h + l) / 2 : s === "hlc3" ? (h + l + c) / 3 : s === "hlc3x3" ? h + l + c : (o + h + l + c) / 4;
  }
  return out;
}
const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const nanArr = (n) => new Float64Array(n).fill(NaN);

// VWAP, reset at the 17:00 CT session open, at the start of the week or month, or,
// anchored to RTH, at 08:30 CT and blank outside 08:30-15:00. Bands are +-k standard
// deviations of the typical price about it, volume-weighted.
function vwapStudy(b, p) {
  const n = b.close.length, v = nanArr(n), up = nanArr(n), dn = nanArr(n);
  const rth = p.anchor === "rth", key = periodKey(b, rth ? "session" : p.anchor);
  let pv = 0, vv = 0, pv2 = 0, cur = null, on = false;
  for (let i = 0; i < n; i++) {
    const ct = b.ctMin ? b.ctMin[i] : 0;
    if (key[i] !== cur) { cur = key[i]; on = false; if (!rth) { pv = vv = pv2 = 0; on = true; } }
    if (rth) {
      if (!(ct >= RTH_OPEN && ct < RTH_CLOSE)) continue;
      if (!on) { pv = vv = pv2 = 0; on = true; }
    }
    const tp = (b.high[i] + b.low[i] + b.close[i]) / 3, vol = b.volume[i] > 0 ? b.volume[i] : 0;
    pv += tp * vol; vv += vol; pv2 += tp * tp * vol;
    const m = vv > 0 ? pv / vv : tp;
    v[i] = m;
    if (p.bands > 0) {
      const sd = vv > 0 ? Math.sqrt(Math.max(0, pv2 / vv - m * m)) : 0;
      up[i] = m + p.bands * sd; dn[i] = m - p.bands * sd;
    }
  }
  const lines = [{ name: "VWAP", data: v }];
  if (p.bands > 0) lines.push({ name: `+${p.bands}σ`, data: up, dash: [4, 3] }, { name: `−${p.bands}σ`, data: dn, dash: [4, 3] });
  return { line: v, lines };
}

// The prior RTH session's high, low and close, known once it has closed at 15:00
// CT, and the overnight high and low of the current trading day (17:00 to 08:30
// CT), running while the overnight is still trading.
function dayLevels(b) {
  const n = b.close.length;
  const pdh = nanArr(n), pdl = nanArr(n), pdc = nanArr(n), onh = nanArr(n), onl = nanArr(n);
  let day = null, inRth = false, rH = -Infinity, rL = Infinity, rC = NaN, ph = NaN, pl = NaN, pc = NaN, oh = -Infinity, ol = Infinity;
  for (let i = 0; i < n; i++) {
    const ct = b.ctMin ? b.ctMin[i] : 0;
    if (b.tday[i] !== day) {
      if (inRth) { ph = rH; pl = rL; pc = rC; inRth = false; }   // a session that closed early
      day = b.tday[i]; oh = -Infinity; ol = Infinity;
    }
    if (ct >= RTH_OPEN && ct < RTH_CLOSE) {
      if (!inRth) { inRth = true; rH = -Infinity; rL = Infinity; }
      if (b.high[i] > rH) rH = b.high[i];
      if (b.low[i] < rL) rL = b.low[i];
      rC = b.close[i];
    } else {
      if (inRth) { ph = rH; pl = rL; pc = rC; inRth = false; }
      if (ct >= SESSION_OPEN || ct < RTH_OPEN) {
        if (b.high[i] > oh) oh = b.high[i];
        if (b.low[i] < ol) ol = b.low[i];
      }
    }
    pdh[i] = ph; pdl[i] = pl; pdc[i] = pc;
    if (oh > -Infinity) { onh[i] = oh; onl[i] = ol; }
  }
  return {
    lo: pdl, hi: pdh,
    lines: [{ name: "PDH", data: pdh }, { name: "PDL", data: pdl }, { name: "PDC", data: pdc, dash: [2, 3] },
            { name: "ONH", data: onh, dash: [6, 3], alpha: 0.6 }, { name: "ONL", data: onl, dash: [6, 3], alpha: 0.6 }],
  };
}

// The high and low of the first `minutes` of RTH (bars whose start falls in
// 08:30 to 08:30 + minutes), known once that span is over, and held to 15:00 CT.
function openingRange(b, p) {
  const n = b.close.length, hi = nanArr(n), lo = nanArr(n), mid = nanArr(n);
  const end = RTH_OPEN + p.minutes;
  let day = null, h = -Infinity, l = Infinity;
  for (let i = 0; i < n; i++) {
    const ct = b.ctMin ? b.ctMin[i] : 0;
    if (b.tday[i] !== day) { day = b.tday[i]; h = -Infinity; l = Infinity; }
    if (ct >= RTH_OPEN && ct < end) {
      if (b.high[i] > h) h = b.high[i];
      if (b.low[i] < l) l = b.low[i];
    } else if (ct >= end && ct < RTH_CLOSE && h > -Infinity) {
      hi[i] = h; lo[i] = l; mid[i] = (h + l) / 2;
    }
  }
  return { lo, hi, lines: [{ name: "OR high", data: hi }, { name: "OR low", data: lo }, { name: "mid", data: mid, dash: [2, 3], alpha: 0.6 }] };
}

const valueOnly = (name, v, extra = {}) => ({ value: v, lines: [{ name, data: v }], ...extra });
const select = (key, label, def, options, hint) => ({ key, label, type: "select", default: def, options, ...(hint ? { hint } : {}) });

// Sessions a level anchored to a period needs before the window: enough to reach back
// past that period's start, and past the whole period before it for a prior reading.
const anchorSessions = (p) => ({ week: 8, month: 26 }[p.anchor] || 2) + (p.mode === "prior" ? { week: 6, month: 24 }[p.anchor] || 1 : 0);
const periodSessions = (p) => ({ week: 14, month: 50, quarter: 140 }[p.period] || 3);
const PERIODS = [["week", "Week"], ["month", "Month"]];

// ── state that would otherwise date from any earlier bar ──
// A window loads only the warm-up its studies declare (src/window.mjs), so a reading must
// not depend on anything before it. Two kinds of study would:
//
//   HELD     a value kept until an event renews it: a chandelier's side, a volume shelf, a
//            swing. Each is forgotten `hold` bars after its event, and the warm-up covers
//            that. Each hold is about twice the longest seen at sensible settings on 7
//            years of MNQ, and far more at the defaults: a chandelier side 542 bars (10 / 4;
//            85 at 22 / 3), a 4x volume shelf 1,352 one-minute bars, a swing 959 (60 / 60;
//            358 at 5 / 5).
//   BLOCKED  a recursion whose state never settles on its own: Supertrend's ratcheting
//            bands, the SAR. It runs afresh from the first bar of every block of whole
//            trading weeks, and each bar reads the run begun at the start of the block
//            before its own, so it depends on at most two blocks, bit for bit. A block
//            holds at least BLOCK_BARS of the study's bars: a fresh run read what the full
//            history does within 1,672 bars at the slowest Supertrend (200 / 10), 131 at
//            the default, and 633 for the slowest SAR.
//
// Fuzz-found (test.mjs section 14, seed 9001): a chandelier at length 6 and 6 ATRs kept a
// side for months, so a window that started after the close that set it read none.
const HOLD = { chandelier: 1000, volshelf: 3000, swings: 2000 };
const BLOCK_BARS = 1000, WEEK_MIN = 6000;     // a trading week, counted short for holidays
const blockWeeks = (bars, tf) => Math.max(1, Math.ceil((Math.max(BLOCK_BARS, bars) * tf) / WEEK_MIN));

// Each bar's reading from a fresh `run` over its own block and the one before it. A
// block is `weeks` trading weeks (levels.mjs weekOf), counted from a fixed week, so a
// slice of the bars that holds a bar's previous block whole reads it exactly as the full
// history does.
function blockRuns(b, weeks, run) {
  const n = b.close.length, td = b.tday || Float64Array.from(b.ts, (t) => Math.floor(t / 86400000));
  const blk = (i) => Math.floor(weekOf(td[i]) / weeks);
  if (!n) return run(b);
  const starts = [];
  for (let i = 0; i < n; i++) if (i === 0 || blk(i) !== blk(i - 1)) starts.push(i);
  const out = {};
  for (let m = 0; m < starts.length; m++) {
    const s = starts[m], e = m + 1 < starts.length ? starts[m + 1] : n;
    const from = m > 0 && blk(starts[m - 1]) === blk(s) - 1 ? starts[m - 1] : s;
    const r = run(sliceBars(b, from, e));
    for (const [k, a] of Object.entries(r)) {
      if (!out[k]) out[k] = new a.constructor(n);
      out[k].set(a.subarray(s - from, e - from), s);
    }
  }
  return out;
}
// Sessions to warm up for a blocked study: the two blocks a reading can reach back over.
const blockSessions = (bars, tf) => 10 * blockWeeks(bars, tf) + 2;

// The EMA + MACD databox (TradingCustomIndicators/tradovate/emaMacdDatabox.js): each row's
// state on each bar, as the box reads it at that bar's close. Codes 1 Long, 2 Potentially
// short, 3 Short, 4 Potentially long (0 warming up), drawn as a lane a row.
//   - A row's side is its histogram's sign: the fast EMA minus the slow one, or the MACD
//     line minus its signal. Exactly 0 keeps the side it had.
//   - The warning, rule "shrink" (the MACD row's): the bar is smaller than the one before,
//     nearer zero.
//   - Rule "speed" (the EMA row's): the gap closed by more on this bar than on the one
//     before. A gap still closing but more slowly, as when a bounce or a pullback fades
//     while the lagging EMAs drift together, is no warning. "shrink" on the EMA row was the
//     first version's, and warned there too.
//   - Rule "slowing" (the EMA row's third choice, 2026-11-23): the gap moved less its side's
//     way than on the bar before, widening more slowly or closing: momentum fading.
//   - Tradovate seeds an EMA on its first n values and this lab on the first value. The
//     declared warm-up leaves that gap under a billionth of a point
//     (test/mock.test.mjs holds the lanes to the indicator).
export const DATABOX_STATES = ["", "Long", "Potentially short", "Short", "Potentially long", "Neutral"];
export const DATABOX_COLORS = ["", "#26a65b", "#e0a341", "#d1566e", "#a8d36a", "#8a8f98"];
export function databoxRow(h, rule) {
  const n = h.length, code = new Int8Array(n);
  let side = 0;
  for (let i = 0; i < n; i++) {
    const x = h[i];
    if (!Number.isFinite(x)) { side = 0; continue; }
    side = x > 0 ? 1 : x < 0 ? -1 : side;
    if (!side) continue;
    const prev = i > 0 ? h[i - 1] : NaN, prev2 = i > 1 ? h[i - 2] : NaN;
    let warn = false;
    if (rule === "shrink") warn = Number.isFinite(prev) && (side === 1 ? x < prev : x > prev);
    else if (rule === "speed" && Number.isFinite(prev) && Number.isFinite(prev2)) {
      const move = x - prev, before = prev - prev2;
      warn = side === 1 ? move < 0 && move < before : move > 0 && move > before;
    } else if (rule === "slowing" && Number.isFinite(prev) && Number.isFinite(prev2)) {
      const move = x - prev, before = prev - prev2;
      warn = side === 1 ? move < before : move > before;
    }
    code[i] = side === 1 ? (warn ? 2 : 1) : warn ? 4 : 3;
  }
  return code;
}
const databoxSide = (c) => (c === 1 || c === 2 ? 1 : c === 3 || c === 4 ? -1 : 0);

// ── the catalog ──
// name, group (for the picker), pane, kind, params, label(p), warmup(p) in bars
// of the study's timeframe (and warmupSessions for session-anchored ones), the
// gates it offers, levels(p) for band/osc/level kinds, how its pane is scaled,
// and compute(bars, p).
const BAND_LEVELS = () => ({ lo: 0, hi: 1, mid: 0.5 });
const OSC_GATES = ["with", "against", "nochase", "fade", "above", "below", "inside", "outside"];
const PAST_GATES = ["beyond"];
const BAND_GATES = ["with", "against", "nochase", "fade", "inside", "outside"];
const LEVEL_GATES = ["above", "below", "inside", "outside"];

// The curve an EMA of `len` would draw if it could see ahead: the EMA run forward, then run
// backward over that (a zero-phase filter). No lag, because every point uses the bars after it.
function zeroLagLine(C, len) {
  const f = ema(C, len), n = C.length, out = nanArr(n), a = 2 / (len + 1);
  let prev = NaN;
  for (let i = n - 1; i >= 0; i--) {
    if (!Number.isFinite(f[i])) continue;
    prev = Number.isFinite(prev) ? prev + a * (f[i] - prev) : f[i];
    out[i] = prev;
  }
  return out;
}
// The swings as a line: zigzagPivots joined bar by bar, the last leg drawn to its running extreme.
function zigzagLine(b, pct) {
  const n = b.close.length, out = nanArr(n), z = zigzagPivots(b.high, b.low, b.close, pct / 100, rawOffsets(b));
  const I = [...z.I], P = [...z.P];
  if (z.last) { I.push(z.last.i); P.push(z.last.p); }
  for (let k = 0; k + 1 < I.length; k++) {
    const a = I[k], e = I[k + 1];
    for (let i = a; i <= e; i++) out[i] = e > a ? P[k] + ((P[k + 1] - P[k]) * (i - a)) / (e - a) : P[k];
  }
  return out;
}
export const STUDIES = {
  ema: {
    name: "EMA", group: "Price", pane: "price", kind: "price",
    params: [int("length", "Length", 50, 2, 2000), SOURCE],
    label: (p) => `EMA ${p.length}`, warmup: (p) => 10 * p.length, gates: ["with", "against"],
    compute: (b, p) => { const v = ema(source(b, p.source), p.length); return { line: v, lines: [{ name: `EMA ${p.length}`, data: v }] }; },
    forming: (b, p, out) => (p.source !== "close" ? null : (c, x) => [emaNext(out.lines[0].data[c], x, p.length)]),
  },
  sma: {
    name: "SMA", group: "Price", pane: "price", kind: "price",
    params: [int("length", "Length", 50, 2, 2000), SOURCE],
    label: (p) => `SMA ${p.length}`, warmup: (p) => p.length + 2, gates: ["with", "against"],
    compute: (b, p) => {
      // HLC3's thirds are not exact in binary, so a running sum of them would carry rounding
      // from every bar before: average H + L + C, which is, and take a third of that.
      const v = p.source === "hlc3" ? sma(source(b, "hlc3x3"), p.length).map((x) => x / 3) : sma(source(b, p.source), p.length);
      return { line: v, lines: [{ name: `SMA ${p.length}`, data: v }] };
    },
  },
  emacross: {
    name: "EMA cross (fast / slow)", group: "Price", pane: "price", kind: "trend",
    params: [int("fast", "Fast length", 9, 1, 1000), int("slow", "Slow length", 21, 2, 2000)],
    label: (p) => `EMA ${p.fast}/${p.slow}`, warmup: (p) => 10 * Math.max(p.fast, p.slow), gates: ["with", "against"],
    terms: { with: "Longs while fast > slow, shorts while fast < slow", against: "Longs while fast < slow, shorts while fast > slow" },
    compute: (b, p) => {
      const f = ema(b.close, p.fast), s = ema(b.close, p.slow), n = f.length, dir = new Int8Array(n), d = new Float64Array(n);
      for (let i = 0; i < n; i++) { d[i] = f[i] - s[i]; dir[i] = sign(d[i]); }
      return { dir, value: d, lines: [{ name: `EMA ${p.fast}`, data: f }, { name: `EMA ${p.slow}`, data: s, dash: [5, 3] }] };
    },
    forming: (b, p, out) => (c, x) => [emaNext(out.lines[0].data[c], x, p.fast), emaNext(out.lines[1].data[c], x, p.slow)],
  },
  vwap: {
    name: "VWAP", group: "Price", pane: "price", kind: "price",
    params: [{ key: "anchor", label: "Resets", type: "select", default: "session",
               options: [["session", "At the 17:00 CT session open"], ["rth", "At 08:30 CT (RTH only)"], ["week", "At the start of the week"], ["month", "At the start of the month"]] },
             num("bands", "Bands (± std devs, 0 = off)", 0, 0, 4, 0.5)],
    label: (p) => `VWAP${{ rth: " RTH", week: " week", month: " month" }[p.anchor] || ""}`, warmup: () => 0, warmupSessions: anchorSessions, gates: ["with", "against"],
    compute: vwapStudy,
  },
  bollinger: {
    name: "Bollinger Bands", group: "Bands & levels", pane: "price", kind: "band",
    params: [int("length", "Length", 20, 2, 500), num("mult", "Std devs", 2, 0.5, 5, 0.1)],
    label: (p) => `BB ${p.length}, ${p.mult}`, warmup: (p) => p.length + 2, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the middle", hi: "the upper band", lo: "the lower band" },
    compute: (b, p) => {
      const r = bollinger(b.close, p.length, p.mult);
      return { lo: r.lower, hi: r.upper, lines: [{ name: "mid", data: r.mid }, { name: "upper", data: r.upper, dash: [4, 3] }, { name: "lower", data: r.lower, dash: [4, 3] }] };
    },
  },
  keltner: {
    name: "Keltner Channel", group: "Bands & levels", pane: "price", kind: "band",
    params: [int("length", "EMA length", 20, 2, 500), num("mult", "ATR multiple", 2, 0.25, 6, 0.25), int("atrLength", "ATR length", 14, 2, 200)],
    label: (p) => `KC ${p.length}, ${p.mult}`, warmup: (p) => 10 * Math.max(p.length, p.atrLength), gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the middle", hi: "the upper band", lo: "the lower band" },
    compute: (b, p) => {
      const r = keltner(b.high, b.low, b.close, p.length, p.mult, p.atrLength);
      return { lo: r.lower, hi: r.upper, lines: [{ name: "mid", data: r.mid }, { name: "upper", data: r.upper, dash: [4, 3] }, { name: "lower", data: r.lower, dash: [4, 3] }] };
    },
  },
  donchian: {
    name: "Donchian Channel", group: "Bands & levels", pane: "price", kind: "band",
    params: [int("length", "Length", 20, 2, 1000)],
    label: (p) => `DC ${p.length}`, warmup: (p) => p.length + 2, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the channel's middle", hi: "the channel high", lo: "the channel low" },
    compute: (b, p) => {
      // the bars BEFORE each one, as the breakout books use it
      const { high, low } = donchian(b.high, b.low, p.length), n = high.length, mid = new Float64Array(n);
      for (let i = 0; i < n; i++) mid[i] = (high[i] + low[i]) / 2;
      return { lo: low, hi: high, lines: [{ name: "high", data: high }, { name: "low", data: low }, { name: "mid", data: mid, dash: [2, 3], alpha: 0.6 }] };
    },
  },
  supertrend: {
    name: "Supertrend", group: "Price", pane: "price", kind: "trend",
    params: [int("period", "ATR period", 10, 2, 200), num("mult", "ATR multiple", 3, 0.5, 10, 0.25)],
    label: (p) => `Supertrend ${p.period}, ${p.mult}`, warmup: () => 0, warmupSessions: (p, tf) => blockSessions(10 * p.period, tf), gates: ["with", "against"],
    terms: { with: "Longs in its uptrend, shorts in its downtrend", against: "Longs in its downtrend, shorts in its uptrend" },
    hint: "Its bands ratchet and only a close through one flips it, so it runs afresh every few weeks and each bar reads a run begun at least 1,000 bars earlier: what it shows never depends on all of history.",
    compute: (b, p) => {
      const run = (x) => { const s = supertrend(x.high, x.low, x.close, p.period, p.mult); return { trend: s.trend, upper: s.upper, lower: s.lower }; };
      const r = blockRuns(b, blockWeeks(10 * p.period, b.tfMin || 1), run), n = r.trend.length, up = nanArr(n), dn = nanArr(n);
      for (let i = 0; i < n; i++) { if (r.trend[i] === 1) up[i] = r.lower[i]; else dn[i] = r.upper[i]; }
      return { dir: r.trend, lines: [{ name: "up", data: up, color: "#26a69a" }, { name: "down", data: dn, color: "#ef5350" }] };
    },
  },
  daylevels: {
    name: "Prior day & overnight levels", group: "Bands & levels", pane: "price", kind: "band",
    params: [],
    label: () => "Day levels", warmup: () => 0, warmupSessions: () => 3, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the prior day's midpoint", hi: "the prior day's high", lo: "the prior day's low" },
    hint: "Prior RTH session (08:30-15:00 CT) high, low and close; overnight high and low (17:00-08:30 CT). Gates and edge read where the close sits in the prior day's range.",
    compute: dayLevels,
  },
  openrange: {
    name: "Opening range", group: "Bands & levels", pane: "price", kind: "band",
    params: [int("minutes", "Minutes from 08:30 CT", 15, 1, 240)],
    label: (p) => `OR ${p.minutes}m`, warmup: () => 0, warmupSessions: () => 2, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the range's middle", hi: "the opening-range high", lo: "the opening-range low" },
    hint: "Built from the study's bars that start in the opening span, so a span that is not a multiple of the timeframe takes the whole last bar.",
    compute: openingRange,
  },
  vprofile: {
    name: "Volume profile (POC, VAH, VAL)", group: "Levels", pane: "price", kind: "band",
    params: [select("anchor", "Built from", "session", [["session", "The session, from 17:00 CT"], ["rth", "RTH, from 08:30 CT"], ["week", "The week so far"], ["month", "The month so far"]]),
             select("mode", "Shows", "developing", [["developing", "It developing, bar by bar"], ["prior", "The last finished one, held"]]),
             num("valueArea", "Value area", 0.7, 0.5, 0.95, 0.05),
             num("bin", "Price step (points)", 1, 0.25, 10, 0.25),
             select("weight", "Weighted by", "volume", [["volume", "Volume"], ["time", "Time at price (TPO)"]])],
    label: (p) => `${p.weight === "time" ? "TPO" : "VP"} ${p.anchor}${p.mode === "prior" ? " prior" : ""}`, warmup: () => 0, warmupSessions: anchorSessions,
    gates: BAND_GATES, levels: BAND_LEVELS, terms: { mid: "the POC", hi: "the VAH", lo: "the VAL" },
    hint: "Each bar's volume is spread evenly over its high-low range, which is close to the real profile on 1-minute bars and coarser on longer ones. Time at price instead counts each bar as one.",
    compute: (b, p) => {
      const r = (p.mode === "prior" ? priorProfile : developingProfile)(b, p);
      return { lo: r.val, hi: r.vah, mid: r.poc, lines: [{ name: "POC", data: r.poc }, { name: "VAH", data: r.vah, dash: [4, 3] }, { name: "VAL", data: r.val, dash: [4, 3] }] };
    },
  },
  vcomposite: {
    name: "Composite profile and volume nodes", group: "Levels", pane: "price", kind: "band",
    params: [int("sessions", "Sessions", 5, 2, 60), num("valueArea", "Value area", 0.7, 0.5, 0.95, 0.05), num("bin", "Price step (points)", 1, 0.5, 10, 0.5), int("nodes", "High-volume nodes", 4, 0, 6)],
    label: (p) => `Composite ${p.sessions}`, warmup: () => 0, warmupSessions: (p) => p.sessions + 14, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the POC", hi: "the VAH", lo: "the VAL" },
    hint: "A profile of the sessions before this one, held all session, with its most prominent high-volume nodes.",
    compute: (b, p) => {
      const r = compositeLevels(b, p);
      return { lo: r.val, hi: r.vah, mid: r.poc, lines: [{ name: "POC", data: r.poc }, { name: "VAH", data: r.vah, dash: [4, 3] }, { name: "VAL", data: r.val, dash: [4, 3] },
                                                          ...r.hvn.map((d, k) => ({ name: `HVN${k + 1}`, data: d, dash: [2, 3], alpha: 0.7 }))] };
    },
  },
  nakedpoc: {
    name: "Naked POCs", group: "Levels", pane: "price", kind: "band",
    params: [int("maxAge", "Kept for (sessions)", 20, 2, 60)],
    label: (p) => `Naked POC ${p.maxAge}`, warmup: () => 0, warmupSessions: (p) => p.maxAge + 3, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the middle of the two", hi: "the next POC up", lo: "the next POC down" },
    hint: "The nearest RTH POCs above and below price that nothing has traded through since their session.",
    compute: (b, p) => { const r = nakedPocs(b, p); return { lo: r.below, hi: r.above, lines: [{ name: "above", data: r.above }, { name: "below", data: r.below }] }; },
  },
  pivots: {
    name: "Pivot points", group: "Levels", pane: "price", kind: "band",
    params: [select("style", "Style", "floor", [["floor", "Floor"], ["camarilla", "Camarilla"], ["fib", "Fibonacci"]]),
             select("period", "From the prior", "day", [["day", "Day (RTH)"], ...PERIODS])],
    label: (p) => `Pivots ${p.style} ${p.period}`, warmup: () => 0, warmupSessions: periodSessions, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the pivot", hi: "the first level up", lo: "the first level down" },
    compute: (b, p) => {
      const r = pivotLevels(b, p), cam = p.style === "camarilla";
      return { lo: cam ? r.L3 : r.S1, hi: cam ? r.H3 : r.R1, mid: cam ? r.C : r.P,
               lines: Object.entries(r).map(([name, data]) => ({ name, data, ...(name === "P" || name === "C" ? {} : { dash: [4, 3] }) })) };
    },
  },
  periodlevels: {
    name: "Week and month levels", group: "Levels", pane: "price", kind: "band",
    params: [select("period", "Period", "week", [...PERIODS, ["quarter", "Quarter"]])],
    label: (p) => `${p.period} levels`, warmup: () => 0, warmupSessions: periodSessions, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the prior period's middle", hi: "the prior period's high", lo: "the prior period's low" },
    hint: "The last whole period's high, low and close, and this one's open.",
    compute: (b, p) => {
      const r = periodLevels(b, p);
      return { lo: r.pLow, hi: r.pHigh, lines: [{ name: "prior high", data: r.pHigh }, { name: "prior low", data: r.pLow }, { name: "prior close", data: r.pClose, dash: [2, 3] }, { name: "open", data: r.open, dash: [6, 3] }] };
    },
  },
  rangelevels: {
    name: "Developing range", group: "Levels", pane: "price", kind: "band",
    params: [select("period", "Range of", "day", [["day", "RTH today"], ...PERIODS])],
    label: (p) => `Range ${p.period}`, warmup: () => 0, warmupSessions: (p) => ({ week: 8, month: 26 }[p.period] || 2), gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the range's middle", hi: "the high so far", lo: "the low so far" },
    hint: "The high and low so far, the midpoint and the 38.2% and 61.8% retracements, which move only when a new extreme prints.",
    compute: (b, p) => {
      const r = rangeLevels(b, p);
      return { lo: r.low, hi: r.high, lines: [{ name: "high", data: r.high }, { name: "low", data: r.low }, { name: "50%", data: r.mid, dash: [4, 3] }, { name: "38.2%", data: r.f38, dash: [2, 3], alpha: 0.7 }, { name: "61.8%", data: r.f62, dash: [2, 3], alpha: 0.7 }] };
    },
  },
  firstrange: {
    name: "First sessions' range", group: "Levels", pane: "price", kind: "band",
    params: [select("period", "Of the", "week", PERIODS), int("sessions", "First sessions", 1, 1, 5)],
    label: (p) => `First ${p.sessions} of ${p.period}`, warmup: () => 0, warmupSessions: (p) => (p.period === "month" ? 26 : 8), gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the range's middle", hi: "its high", lo: "its low" },
    hint: "Monday's high and low by default, held for the rest of the week.",
    compute: (b, p) => { const r = firstRange(b, p); return { lo: r.lo, hi: r.hi, lines: [{ name: "high", data: r.hi }, { name: "low", data: r.lo }] }; },
  },
  initialbalance: {
    name: "Initial balance and extensions", group: "Levels", pane: "price", kind: "band",
    params: [int("minutes", "Minutes from 08:30 CT", 60, 5, 180)],
    label: (p) => `IB ${p.minutes}m`, warmup: () => 0, warmupSessions: () => 2, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the balance's middle", hi: "the balance's high", lo: "the balance's low" },
    compute: (b, p) => {
      const r = initialBalance(b, p);
      return { lo: r.lo, hi: r.hi, lines: [{ name: "IB high", data: r.hi }, { name: "IB low", data: r.lo }, { name: "mid", data: r.mid, dash: [2, 3], alpha: 0.6 },
                                            ...IB_EXTENSIONS.flatMap((m, q) => [{ name: `+${m}`, data: r.up[q], dash: [4, 3], alpha: 0.7 }, { name: `−${m}`, data: r.dn[q], dash: [4, 3], alpha: 0.7 }])] };
    },
  },
  clockrange: {
    name: "Session range (Asia, London, ...)", group: "Levels", pane: "price", kind: "band",
    params: [select("span", "Span", "london", Object.entries(CLOCK_SPANS).map(([k, s]) => [k, s.label]))],
    label: (p) => `${p.span} range`, warmup: () => 0, warmupSessions: () => 2, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the range's middle", hi: "its high", lo: "its low" },
    hint: "Drawn from when the span ends to the end of the session.",
    compute: (b, p) => { const r = clockRange(b, p); return { lo: r.lo, hi: r.hi, lines: [{ name: "high", data: r.hi }, { name: "low", data: r.lo }] }; },
  },
  opens: {
    name: "Session, week and month opens", group: "Levels", pane: "price", kind: "price",
    params: [select("line", "Gate on", "rth", [["rth", "The RTH open"], ["session", "The 17:00 CT open"], ["midnight", "The New York midnight open"], ["week", "The week's open"], ["month", "The month's open"]])],
    label: (p) => `Opens · ${p.line}`, warmup: () => 0, warmupSessions: () => 26, gates: ["with", "against"],
    compute: (b, p) => {
      const r = clockOpens(b);
      return { line: r[p.line], lines: [{ name: "RTH", data: r.rth }, { name: "17:00", data: r.session, dash: [4, 3] }, { name: "midnight", data: r.midnight, dash: [2, 3] }, { name: "week", data: r.week, dash: [6, 3] }, { name: "month", data: r.month, dash: [6, 3], alpha: 0.7 }] };
    },
  },
  adrproj: {
    name: "ADR projections", group: "Levels", pane: "price", kind: "band",
    params: [int("days", "Average over (sessions)", 10, 5, 40), num("mult", "ADRs", 1, 0.25, 3, 0.25)],
    label: (p) => `ADR ${p.mult}×${p.days}`, warmup: () => 0, warmupSessions: (p) => p.days + 3, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the open", hi: "the open plus the ADR", lo: "the open minus the ADR" },
    hint: "From the RTH open, and from today's extremes: the low so far plus the ADR is where an average day would end up.",
    compute: (b, p) => {
      const r = adrProjections(b, p);
      return { lo: r.dn, hi: r.up, lines: [{ name: "+ADR", data: r.up }, { name: "+½", data: r.up2, dash: [2, 3] }, { name: "−½", data: r.dn2, dash: [2, 3] }, { name: "−ADR", data: r.dn }, { name: "low+ADR", data: r.lowUp, dash: [4, 3], alpha: 0.7 }, { name: "high−ADR", data: r.highDn, dash: [4, 3], alpha: 0.7 }] };
    },
  },
  pctladder: {
    name: "Percent ladder", group: "Percent levels", pane: "price", kind: "band",
    params: [select("anchor", "Measured from", "settle", Object.entries(PCT_ANCHORS)), select("unit", "Rungs in", "pct", [["pct", "Percent of price"], ["adr", "ADRs"]]),
             num("step", "Step", 0.5, 0.05, 5, 0.05), int("rungs", "Rungs each way", 4, 1, 12), int("days", "ADR over (sessions)", 10, 5, 40)],
    label: (p) => `${p.step}${p.unit === "adr" ? "× ADR" : "%"} ladder · ${p.anchor}`, warmup: () => 0,
    warmupSessions: (p) => Math.max(p.days + 3, { week: 8, pweek: 9, month: 26, pmonth: 27 }[p.anchor] || 3), gates: [...BAND_GATES, ...PAST_GATES], levels: BAND_LEVELS,
    terms: { mid: "the anchor", hi: "the first rung up", lo: "the first rung down" },
    hint: "Rungs either side of an anchor, on each contract's real price. In 2026 no rung behaved differently from a price picked at random (research/pct_study.mjs). A fixed percentage also goes stale: ADRs hold their aim about twice as well (research/pct_conformal.mjs).",
    compute: (b, p) => {
      const adr = p.unit === "adr", r = adr ? adrLadder(b, { anchor: p.anchor, days: p.days, mults: Array.from({ length: p.rungs }, (_, k) => p.step * (k + 1)) }) : percentLadder(b, p);
      const name = (k, s) => `${s}${+(p.step * (k + 1)).toFixed(2)}${adr ? "×" : "%"}`;
      return { lo: r.dn[0], hi: r.up[0], mid: r.anchor, lines: [{ name: "anchor", data: r.anchor }, ...r.up.map((d, k) => ({ name: name(k, "+"), data: d, dash: [4, 3], alpha: 0.8 })), ...r.dn.map((d, k) => ({ name: name(k, "−"), data: d, dash: [4, 3], alpha: 0.8 }))] };
    },
  },
  pctmove: {
    name: "Move from an anchor, %", group: "Percent levels", pane: "sub", kind: "osc",
    params: [select("anchor", "Measured from", "settle", Object.entries(PCT_ANCHORS)), LO(-1, -10, 10, 0.05), HI(1, -10, 10, 0.05)],
    label: (p) => `% from ${p.anchor}`, warmup: () => 0, warmupSessions: (p) => ({ week: 8, pweek: 9, month: 26, pmonth: 27 }[p.anchor] || 3), gates: [...OSC_GATES, ...PAST_GATES],
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 0 }), auto: "minmax",
    hint: "The day's percentage change, or the week's or month's, as the contract's real price sees it.",
    compute: (b, p) => {
      const A = anchorOf(b, p.anchor), off = rawOffsets(b), n = A.length, v = nanArr(n);
      for (let i = 0; i < n; i++) v[i] = (100 * (b.close[i] - A[i])) / (A[i] - off[i]);
      return valueOnly(`% from ${p.anchor}`, v);
    },
  },
  moverank: {
    name: "Rank of today's move at this minute", group: "Percent levels", pane: "sub", kind: "osc",
    params: [int("sessions", "Against (sessions)", 60, 20, 120), LO(10, 0, 100, 1), HI(90, 0, 100, 1)],
    label: (p) => `Move rank ${p.sessions}`, warmup: () => 0, warmupSessions: (p) => p.sessions + 3, gates: [...OSC_GATES, ...PAST_GATES],
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 50 }), range: [0, 100],
    hint: "Where the move from settlement ranks among recent days at the same minute of RTH: 95 means only 1 day in 20 had gone this far up by now. It knows the clock, as a fixed percentage does not. RTH only.",
    compute: (b, p) => valueOnly(`Move rank ${p.sessions}`, moveFan(b, p).rank),
  },
  movefan: {
    name: "Fan of the normal move", group: "Percent levels", pane: "price", kind: "band",
    params: [int("sessions", "Over (sessions)", 60, 20, 120), num("q", "Share of days inside", 0.9, 0.5, 0.99, 0.01)],
    label: (p) => `Fan ${Math.round(p.q * 100)}%`, warmup: () => 0, warmupSessions: (p) => p.sessions + 3, gates: [...BAND_GATES, ...PAST_GATES], levels: BAND_LEVELS,
    terms: { mid: "the middle of the fan", hi: "the top of the fan", lo: "the bottom of the fan" },
    hint: "How far from settlement recent days had got by this minute. It widens through the day, as a move has more time to build. RTH only.",
    compute: (b, p) => { const r = moveFan(b, p); return { lo: r.dn, hi: r.up, lines: [{ name: "top", data: r.up, dash: [4, 3] }, { name: "bottom", data: r.dn, dash: [4, 3] }] }; },
  },
  noisearea: {
    name: "Noise area", group: "Percent levels", pane: "price", kind: "band",
    params: [int("days", "Over (sessions)", 14, 5, 60), num("mult", "Multiple", 1, 0.25, 4, 0.25)],
    label: (p) => `Noise ${p.days}, ${p.mult}`, warmup: () => 0, warmupSessions: (p) => p.days + 3, gates: [...BAND_GATES, ...PAST_GATES], levels: BAND_LEVELS,
    terms: { mid: "the middle of the noise area", hi: "the top of the noise area", lo: "the bottom of the noise area" },
    hint: "Barbon, Aziz and Zarattini 2024: the open plus and minus the mean absolute move from the open by this minute over recent days, around the higher and lower of the open and the settlement. RTH only.",
    compute: (b, p) => { const r = noiseArea(b, p); return { lo: r.dn, hi: r.up, lines: [{ name: "top", data: r.up }, { name: "bottom", data: r.dn }] }; },
  },
  reachband: {
    name: "Recent reach from settlement", group: "Percent levels", pane: "price", kind: "band",
    params: [int("sessions", "Over (sessions)", 60, 20, 120), num("q", "Quantile", 0.75, 0.1, 0.99, 0.01)],
    label: (p) => `Reach ${Math.round(p.q * 100)}% of ${p.sessions}`, warmup: () => 0, warmupSessions: (p) => p.sessions + 5, gates: [...BAND_GATES, ...PAST_GATES], levels: BAND_LEVELS,
    terms: { mid: "the middle of the band", hi: "the reach up", lo: "the reach down" },
    hint: "How far recent days got above and below their settlement, as a percentage of today's.",
    compute: (b, p) => { const r = reachLevels(b, p); return { lo: r.dn, hi: r.up, lines: [{ name: "up", data: r.up, dash: [4, 3] }, { name: "down", data: r.dn, dash: [4, 3] }] }; },
  },
  conformal: {
    name: "Self-correcting band", group: "Percent levels", pane: "price", kind: "band",
    params: [num("miss", "Days to break it", 0.2, 0.02, 0.5, 0.01), num("gamma", "Correction", 0.1, 0.01, 0.5, 0.01), int("sessions", "Over (sessions)", 60, 30, 120), int("days", "ADR over (sessions)", 10, 5, 40)],
    label: (p) => `Self-correcting ${Math.round(p.miss * 100)}%`, warmup: () => 0, warmupSessions: (p) => p.sessions + p.days + 3, gates: [...BAND_GATES, ...PAST_GATES], levels: BAND_LEVELS,
    terms: { mid: "the middle of the band", hi: "the top of the band", lo: "the bottom of the band" },
    hint: "Multiples of the ADR either side of settlement that widen after a day breaks them and narrow after a day does not, so about the set share of days break each side (conformal quantile tracking).",
    compute: (b, p) => { const r = conformalLevels(b, p); return { lo: r.dn, hi: r.up, lines: [{ name: "top", data: r.up, dash: [4, 3] }, { name: "bottom", data: r.dn, dash: [4, 3] }] }; },
  },
  swings: {
    name: "Swing highs and lows", group: "Levels", pane: "price", kind: "band",
    params: [int("left", "Bars before", 5, 1, 60), int("right", "Bars after", 5, 1, 60)],
    label: (p) => `Swings ${p.left}/${p.right}`, warmup: (p) => HOLD.swings + p.left + p.right + 2, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the swings' middle", hi: "the last swing high", lo: "the last swing low" },
    hint: "A swing shows only once the bars after it have closed, so it is drawn late, as it would be live. One is kept until the next, or 2,000 bars at most.",
    compute: (b, p) => {
      const r = swingLevels(b, { ...p, hold: HOLD.swings });
      return { lo: r.low, hi: r.high, lines: [{ name: "swing high", data: r.high }, { name: "swing low", data: r.low }, { name: "prior high", data: r.high2, dash: [2, 3], alpha: 0.6 }, { name: "prior low", data: r.low2, dash: [2, 3], alpha: 0.6 }] };
    },
  },
  swingvwap: {
    name: "VWAP from the last swings", group: "Levels", pane: "price", kind: "band",
    params: [int("left", "Bars before", 10, 1, 60), int("right", "Bars after", 10, 1, 60)],
    label: (p) => `Swing VWAP ${p.left}/${p.right}`, warmup: (p) => HOLD.swings + p.left + p.right + 2, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the middle", hi: "the VWAP from the swing high", lo: "the VWAP from the swing low" },
    hint: "Anchored VWAPs from the latest swing high and swing low: what buyers and sellers since each extreme have paid. Each runs until the next swing, or 2,000 bars at most.",
    compute: (b, p) => { const r = swingVwap(b, { ...p, hold: HOLD.swings }); return { lo: r.dn, hi: r.up, lines: [{ name: "from high", data: r.up }, { name: "from low", data: r.dn }] }; },
  },
  volshelf: {
    name: "High-volume bar level", group: "Levels", pane: "price", kind: "price",
    params: [int("length", "Average over (bars)", 60, 5, 500), num("mult", "Times the average", 4, 1.5, 20, 0.5)],
    label: (p) => `Vol shelf ${p.mult}×`, warmup: (p) => HOLD.volshelf + p.length + 2, gates: ["with", "against"],
    hint: "The midpoint of the latest bar with outsized volume, held until the next one, or 3,000 bars at most.",
    compute: (b, p) => { const v = volumeShelf(b, { ...p, hold: HOLD.volshelf }); return { line: v, lines: [{ name: "shelf", data: v }] }; },
  },
  hma: {
    name: "Hull MA", group: "Price", pane: "price", kind: "price",
    params: [int("length", "Length", 20, 2, 500)],
    label: (p) => `HMA ${p.length}`, warmup: (p) => 2 * p.length + 4, gates: ["with", "against"],
    compute: (b, p) => { const v = hma(b.close, p.length); return { line: v, lines: [{ name: `HMA ${p.length}`, data: v }] }; },
  },
  kama: {
    name: "Kaufman adaptive MA", group: "Price", pane: "price", kind: "price",
    params: [int("length", "Efficiency length", 10, 2, 200), int("fast", "Fast", 2, 1, 20), int("slow", "Slow", 30, 5, 100)],
    // In flat chop it moves by (2 / (slow + 1))^2 of the gap a bar, so its seed is e^-20 of
    // what it was after 5 (slow + 1)^2 bars (fuzz-found: 20 x slow left slow 100 nine points out).
    label: (p) => `KAMA ${p.length}`, warmup: (p) => 5 * (Math.max(p.fast, p.slow) + 1) ** 2 + p.length + 2, gates: ["with", "against"],
    compute: (b, p) => { const v = kama(b.close, p.length, p.fast, p.slow); return { line: v, lines: [{ name: `KAMA ${p.length}`, data: v }] }; },
  },
  vwma: {
    name: "Volume-weighted MA", group: "Price", pane: "price", kind: "price",
    params: [int("length", "Length", 20, 2, 1000)],
    label: (p) => `VWMA ${p.length}`, warmup: (p) => p.length + 2, gates: ["with", "against"],
    compute: (b, p) => { const v = vwma(b.close, b.volume, p.length); return { line: v, lines: [{ name: `VWMA ${p.length}`, data: v }] }; },
  },
  ichimoku: {
    name: "Ichimoku cloud", group: "Price", pane: "price", kind: "trend",
    params: [int("conv", "Conversion", 9, 2, 100), int("base", "Base", 26, 2, 200), int("span", "Span B", 52, 2, 400)],
    // the cloud is drawn from values `base` bars old, each the middle of up to the longest line's bars
    label: (p) => `Ichimoku ${p.conv}/${p.base}/${p.span}`, warmup: (p) => p.base + Math.max(p.conv, p.base, p.span) + 2, gates: ["with", "against"],
    terms: { with: "Longs above the cloud, shorts below it", against: "Longs below the cloud, shorts above it" },
    compute: (b, p) => {
      const r = ichimoku(b.high, b.low, b.close, p.conv, p.base, p.span);
      return { dir: r.dir, lines: [{ name: "conversion", data: r.tenkan, alpha: 0.7 }, { name: "base", data: r.kijun, alpha: 0.7 }, { name: "span A", data: r.spanA, color: "#26a69a", dash: [4, 3] }, { name: "span B", data: r.spanB, color: "#ef5350", dash: [4, 3] }] };
    },
  },
  psar: {
    name: "Parabolic SAR", group: "Price", pane: "price", kind: "trend",
    params: [num("step", "Step", 0.02, 0.005, 0.1, 0.005), num("max", "Maximum", 0.2, 0.05, 0.5, 0.05)],
    label: (p) => `SAR ${p.step}, ${p.max}`, warmup: () => 0, warmupSessions: (p, tf) => blockSessions(BLOCK_BARS, tf), gates: ["with", "against"],
    terms: { with: "Longs while it trails below, shorts while above", against: "Longs while it is above, shorts while below" },
    hint: "Each flip restarts it from the last trend's extreme, so it runs afresh every few weeks and each bar reads a run begun at least 1,000 bars earlier.",
    compute: (b, p) => {
      const r = blockRuns(b, blockWeeks(BLOCK_BARS, b.tfMin || 1), (x) => psar(x.high, x.low, p.step, p.max));
      return { dir: r.dir, lines: [{ name: "SAR", data: r.sar, dash: [1, 3] }] };
    },
  },
  chandelier: {
    name: "Chandelier exit", group: "Price", pane: "price", kind: "trend",
    params: [int("length", "Length", 22, 2, 200), num("mult", "ATR multiple", 3, 0.5, 8, 0.25)],
    // the hold, then the ATR's 10 lengths and the channel before the oldest close it reads
    label: (p) => `Chandelier ${p.length}, ${p.mult}`, warmup: (p) => HOLD.chandelier + 11 * p.length + 10, gates: ["with", "against"],
    terms: { with: "Longs in its uptrend, shorts in its downtrend", against: "Longs in its downtrend, shorts in its uptrend" },
    hint: "A close beyond a stop sets its side, which lasts until a close beyond the other, or 1,000 bars with neither: then it has none, and a gate refuses both sides.",
    compute: (b, p) => { const r = chandelier(b.high, b.low, b.close, p.length, p.mult, HOLD.chandelier); return { dir: r.dir, lines: [{ name: "long stop", data: r.long, color: "#26a69a" }, { name: "short stop", data: r.short, color: "#ef5350" }] }; },
  },
  heikin: {
    name: "Heikin-Ashi trend", group: "Price", pane: "price", kind: "trend",
    params: [],
    label: () => "Heikin-Ashi", warmup: () => 60, gates: ["with", "against"],
    terms: { with: "Longs on rising candles, shorts on falling", against: "Longs on falling candles, shorts on rising" },
    compute: (b) => { const r = heikinAshi(b.open, b.high, b.low, b.close); return { dir: r.dir, lines: [{ name: "HA open", data: r.open, dash: [2, 3] }, { name: "HA close", data: r.close }] }; },
  },
  linreg: {
    name: "Linear regression channel", group: "Bands & levels", pane: "price", kind: "band",
    params: [int("length", "Length", 50, 5, 500), num("mult", "Standard errors", 2, 0.5, 5, 0.25)],
    label: (p) => `LinReg ${p.length}, ${p.mult}`, warmup: (p) => p.length + 2, gates: BAND_GATES, levels: BAND_LEVELS,
    terms: { mid: "the fitted line", hi: "the upper band", lo: "the lower band" },
    compute: (b, p) => {
      const r = linreg(b.close, p.length), n = r.mid.length, up = nanArr(n), dn = nanArr(n);
      for (let i = 0; i < n; i++) { up[i] = r.mid[i] + p.mult * r.err[i]; dn[i] = r.mid[i] - p.mult * r.err[i]; }
      return { lo: dn, hi: up, mid: r.mid, lines: [{ name: "fit", data: r.mid }, { name: "upper", data: up, dash: [4, 3] }, { name: "lower", data: dn, dash: [4, 3] }] };
    },
  },
  rsi: {
    name: "RSI", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("length", "Length", 14, 2, 200), LO(30, 0, 100, 1), HI(70, 0, 100, 1)],
    label: (p) => `RSI ${p.length}`, warmup: (p) => 20 * p.length, gates: OSC_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 50 }), range: [0, 100],
    compute: (b, p) => valueOnly(`RSI ${p.length}`, rsi(b.close, p.length)),
  },
  stoch: {
    name: "Stochastic", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("k", "%K length", 14, 2, 200), int("d", "%D smoothing", 3, 1, 50), LO(20, 0, 100, 1), HI(80, 0, 100, 1)],
    label: (p) => `Stoch ${p.k}, ${p.d}`, warmup: (p) => p.k + p.d + 2, gates: OSC_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 50 }), range: [0, 100],
    compute: (b, p) => { const r = stochastic(b.high, b.low, b.close, p.k, p.d); return { value: r.k, lines: [{ name: "%K", data: r.k }, { name: "%D", data: r.d, dash: [4, 3] }] }; },
  },
  macd: {
    name: "MACD", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("fast", "Fast", 12, 2, 500), int("slow", "Slow", 26, 3, 1000), int("signal", "Signal", 9, 2, 200)],
    label: (p) => `MACD ${p.fast}, ${p.slow}, ${p.signal}`, warmup: (p) => 10 * (Math.max(p.fast, p.slow) + p.signal), gates: ["with", "against"],
    levels: () => ({ lo: 0, hi: 0, mid: 0 }), auto: "sym",
    terms: { with: "Longs while the histogram is above 0, shorts while below", against: "Longs while the histogram is below 0, shorts while above" },
    compute: (b, p) => {
      const r = macd(b.close, p.fast, p.slow, p.signal);
      return { value: r.hist, lines: [{ name: "hist", data: r.hist, kind: "hist" }, { name: "MACD", data: r.line }, { name: "signal", data: r.signal, dash: [4, 3] }] };
    },
    forming: (b, p) => {
      const ef = ema(b.close, p.fast), es = ema(b.close, p.slow), sig = macd(b.close, p.fast, p.slow, p.signal).signal;
      return (c, x) => { const line = emaNext(ef[c], x, p.fast) - emaNext(es[c], x, p.slow), s = emaNext(sig[c], line, p.signal); return [line - s, line, s]; };
    },
  },
  databox: {
    name: "EMA + MACD databox", group: "Oscillators", pane: "sub", kind: "trend", cacheKey: () => databoxModelKey(),
    params: [int("emaFast", "EMA fast (1 = price)", 12, 1, 500), int("emaSlow", "EMA slow", 26, 2, 1000),
             int("fast", "MACD fast", 12, 2, 500), int("slow", "MACD slow", 26, 3, 1000), int("signal", "MACD signal", 9, 2, 200),
             { key: "warn", label: "Warnings", type: "select", default: "both",
               options: [["both", "Both rows"], ["ema", "EMA row only"], ["macd", "MACD row only"], ["off", "Off"]] },
             { key: "emaRule", label: "EMA row warns when the gap is", type: "select", default: "speed",
               options: [["speed", "Closing faster than the bar before"], ["closer", "Closing at all"], ["slowing", "Moving less than the bar before (momentum slowing)"]] },
             { key: "gateOn", label: "Gate and trade split read", type: "select", default: "both",
               options: [["both", "Both rows on one side"], ["strict", "Both rows Long / Short, no warning"], ["ema", "The EMA row's side"], ["macd", "The MACD row's side"]] },
             { key: "learned", label: "Learned row (fitted to your labels; 1-minute)", type: "select", default: "on",
               options: [["on", "Show it once a model is fitted"], ["off", "Off"]] }],
    label: (p) => `Databox EMA ${p.emaFast}/${p.emaSlow}${p.emaRule === "closer" ? " (warns on any closing gap)" : p.emaRule === "slowing" ? " (warns as momentum slows)" : ""}, MACD ${p.fast}/${p.slow}/${p.signal}`,
    warmup: (p) => Math.max(10 * (Math.max(p.emaFast, p.emaSlow, p.fast, p.slow) + p.signal), p.learned === "off" || !databoxModel() ? 0 : MODEL_WARMUP), gates: ["with", "against"],
    terms: { with: "Longs while the box reads long, shorts while it reads short", against: "Longs while the box reads short, shorts while it reads long" },
    hint: "Each row as the databox indicator reads it at bar close: green Long, amber Potentially short, red Short, yellow-green Potentially long. On the MACD row a Potentially is the histogram bar smaller than the one before; on the EMA row, the gap between the EMAs closing by more than it did the bar before. research/databox_predict.mjs found no predictive ability in 2026.",
    compute: (b, p) => {
      const n = b.close.length, ef = ema(b.close, p.emaFast), es = ema(b.close, p.emaSlow), m = macd(b.close, p.fast, p.slow, p.signal);
      const spread = new Float64Array(n);
      for (let i = 0; i < n; i++) spread[i] = ef[i] - es[i];
      const emaOn = p.warn === "both" || p.warn === "ema", macdOn = p.warn === "both" || p.warn === "macd";
      const e = databoxRow(spread, emaOn ? (p.emaRule === "closer" ? "shrink" : p.emaRule === "slowing" ? "slowing" : "speed") : "off"), mc = databoxRow(m.hist, macdOn ? "shrink" : "off");
      const dir = new Int8Array(n);
      for (let i = 0; i < n; i++) {
        const a = databoxSide(e[i]), z = databoxSide(mc[i]);
        dir[i] = p.gateOn === "ema" ? a : p.gateOn === "macd" ? z
          : p.gateOn === "strict" ? (e[i] === 1 && mc[i] === 1 ? 1 : e[i] === 3 && mc[i] === 3 ? -1 : 0)
          : a === z ? a : 0;
      }
      const lane = (name, codes) => ({ name, codes, states: DATABOX_STATES, colors: DATABOX_COLORS });
      const lanes = [lane(`EMA ${p.emaFast}/${p.emaSlow}`, e), lane(`MACD ${p.fast}/${p.slow}/${p.signal}`, mc)];
      // the learned row (src/databox_model.mjs): drawn only, it never gates; its features are 1-minute ones
      if (p.learned !== "off" && databoxModel() && !(b.tfMin > 1)) lanes.push(lane("Learned", learnedCodes(b)));
      return { dir, value: m.hist, lines: [], lanes };
    },
  },
  cci: {
    name: "CCI", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("length", "Length", 20, 2, 200), LO(-100, -500, 500, 5), HI(100, -500, 500, 5)],
    label: (p) => `CCI ${p.length}`, warmup: (p) => p.length + 2, gates: OSC_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 0 }), auto: "sym",
    compute: (b, p) => valueOnly(`CCI ${p.length}`, cci(b.high, b.low, b.close, p.length)),
  },
  roc: {
    name: "Rate of change (%)", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("length", "Length", 10, 1, 500), LO(-0.2, -10, 10, 0.05), HI(0.2, -10, 10, 0.05)],
    label: (p) => `ROC ${p.length}`, warmup: (p) => p.length + 2, gates: OSC_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 0 }), auto: "sym",
    compute: (b, p) => valueOnly(`ROC ${p.length}`, roc(b.close, p.length, rawOffsets(b))),
  },
  zscore: {
    name: "Z-score of close", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("length", "Length", 20, 2, 1000), LO(-2, -6, 6, 0.1), HI(2, -6, 6, 0.1)],
    label: (p) => `Z ${p.length}`, warmup: (p) => p.length + 2, gates: OSC_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 0 }), auto: "sym",
    compute: (b, p) => valueOnly(`Z ${p.length}`, zscore(b.close, p.length)),
  },
  mfi: {
    name: "Money flow index", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("length", "Length", 14, 2, 200), LO(20, 0, 100, 1), HI(80, 0, 100, 1)],
    label: (p) => `MFI ${p.length}`, warmup: (p) => p.length + 2, gates: OSC_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 50 }), range: [0, 100],
    compute: (b, p) => valueOnly(`MFI ${p.length}`, mfi(b.high, b.low, b.close, b.volume, p.length)),
  },
  willr: {
    name: "Williams %R", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("length", "Length", 14, 2, 200), LO(-80, -100, 0, 1), HI(-20, -100, 0, 1)],
    label: (p) => `%R ${p.length}`, warmup: (p) => p.length + 2, gates: OSC_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: -50 }), range: [-100, 0],
    compute: (b, p) => valueOnly(`%R ${p.length}`, williamsR(b.high, b.low, b.close, p.length)),
  },
  aroon: {
    name: "Aroon oscillator", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("length", "Length", 25, 2, 200), LO(-50, -100, 100, 5), HI(50, -100, 100, 5)],
    label: (p) => `Aroon ${p.length}`, warmup: (p) => p.length + 2, gates: OSC_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 0 }), range: [-100, 100],
    hint: "How recently the window's high was made against its low: the age of a trend.",
    compute: (b, p) => valueOnly(`Aroon ${p.length}`, aroon(b.high, b.low, p.length)),
  },
  cmf: {
    name: "Chaikin money flow", group: "Oscillators", pane: "sub", kind: "osc",
    params: [int("length", "Length", 20, 2, 500), LO(-0.1, -1, 1, 0.01), HI(0.1, -1, 1, 0.01)],
    label: (p) => `CMF ${p.length}`, warmup: (p) => p.length + 2, gates: OSC_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi, mid: 0 }), range: [-1, 1],
    compute: (b, p) => valueOnly(`CMF ${p.length}`, cmf(b.high, b.low, b.close, b.volume, p.length)),
  },
  obv: {
    name: "On-balance volume", group: "Oscillators", pane: "sub", kind: "trend",
    params: [int("length", "Signal EMA", 50, 2, 1000)],
    label: (p) => `OBV ${p.length}`, warmup: (p) => 10 * p.length, gates: ["with", "against"],
    terms: { with: "Longs with OBV over its average, shorts under it", against: "Longs with OBV under its average, shorts over it" },
    compute: (b, p) => {
      // over its own average: OBV's level depends on where the data starts, this does not
      const o = obv(b.close, b.volume), e = ema(o, p.length), n = o.length, v = nanArr(n), dir = new Int8Array(n);
      for (let i = 0; i < n; i++) { v[i] = o[i] - e[i]; dir[i] = sign(v[i]); }
      return { dir, value: v, lines: [{ name: "OBV − avg", data: v, kind: "hist" }] };
    },
    auto: "sym",
  },
  cvd: {
    name: "Volume delta, estimated", group: "Oscillators", pane: "sub", kind: "trend",
    params: [int("length", "Signal EMA", 30, 2, 500)],
    label: (p) => `CVD est ${p.length}`, warmup: (p) => 10 * p.length, warmupSessions: () => 2, gates: ["with", "against"],
    terms: { with: "Longs with delta rising, shorts with it falling", against: "Longs with delta falling, shorts with it rising" },
    hint: "Each bar's volume signed by where it closed in its range, summed through the session. An estimate: these bars carry no tape.",
    compute: (b, p) => {
      const c = cvdEstimate(b), e = ema(c, p.length), n = c.length, dir = new Int8Array(n);
      for (let i = 0; i < n; i++) dir[i] = sign(c[i] - e[i]);
      return { dir, value: c, lines: [{ name: "delta", data: c }, { name: "avg", data: e, dash: [4, 3] }] };
    },
    auto: "sym",
  },
  vortex: {
    name: "Vortex", group: "Regime & volatility", pane: "sub", kind: "level",
    params: [int("length", "Length", 14, 2, 200), LO(0.1, 0, 2, 0.05), HI(0.5, 0, 2, 0.05)],
    label: (p) => `Vortex ${p.length}`, warmup: (p) => p.length + 2, gates: [...LEVEL_GATES, "with", "against"],
    levels: (p) => ({ lo: p.lo, hi: p.hi }), auto: "minmax",
    terms: { with: "Longs while VI+ > VI−, shorts while VI− > VI+", against: "Longs while VI− > VI+, shorts while VI+ > VI−" },
    hint: "Its value is the gap between the two lines: how one-sided the travel has been.",
    compute: (b, p) => {
      const r = vortex(b.high, b.low, b.close, p.length), n = r.plus.length, v = nanArr(n), dir = new Int8Array(n);
      for (let i = 0; i < n; i++) { v[i] = Math.abs(r.plus[i] - r.minus[i]); dir[i] = Number.isFinite(v[i]) ? sign(r.plus[i] - r.minus[i]) : 0; }
      return { value: v, dir, lines: [{ name: "VI+", data: r.plus, color: "#26a69a" }, { name: "VI−", data: r.minus, color: "#ef5350" }] };
    },
  },
  squeeze: {
    name: "Squeeze (Bollinger inside Keltner)", group: "Regime & volatility", pane: "sub", kind: "level",
    params: [int("length", "Length", 20, 5, 200), num("bbMult", "Bollinger std devs", 2, 0.5, 4, 0.25), num("kcMult", "Keltner ATRs", 1.5, 0.5, 4, 0.25), LO(0.8, 0, 3, 0.05), HI(1, 0, 3, 0.05)],
    label: (p) => `Squeeze ${p.length}`, warmup: (p) => 10 * p.length, gates: [...LEVEL_GATES, "with", "against"],
    levels: (p) => ({ lo: p.lo, hi: p.hi }), auto: "minmax",
    terms: { with: "Longs with momentum up, shorts with it down", against: "Longs with momentum down, shorts with it up" },
    hint: "Bollinger width over Keltner width: under 1 the market is coiled. Its direction is momentum against the range's middle.",
    compute: (b, p) => {
      const r = squeeze(b.high, b.low, b.close, p.length, p.bbMult, p.kcMult), n = r.ratio.length, dir = new Int8Array(n);
      for (let i = 0; i < n; i++) dir[i] = Number.isFinite(r.mom[i]) ? sign(r.mom[i]) : 0;
      return { value: r.ratio, dir, lines: [{ name: "width ratio", data: r.ratio }] };
    },
  },
  adx: {
    name: "ADX / DMI", group: "Regime & volatility", pane: "sub", kind: "level",
    params: [int("period", "Period", 14, 2, 200), LO(25, 0, 100, 1), HI(50, 0, 100, 1)],
    label: (p) => `ADX ${p.period}`, warmup: (p) => 10 * p.period, gates: [...LEVEL_GATES, "with", "against"],
    levels: (p) => ({ lo: p.lo, hi: p.hi }), auto: "minmax",
    terms: { with: "Longs while +DI > −DI, shorts while −DI > +DI", against: "Longs while −DI > +DI, shorts while +DI > −DI" },
    compute: (b, p) => {
      const r = adx(b.high, b.low, b.close, p.period), n = r.adx.length, dir = new Int8Array(n);
      for (let i = 0; i < n; i++) dir[i] = sign(r.pdi[i] - r.ndi[i]);
      return { value: r.adx, dir, lines: [{ name: "ADX", data: r.adx }, { name: "+DI", data: r.pdi, dash: [3, 3], color: "#26a69a" }, { name: "−DI", data: r.ndi, dash: [3, 3], color: "#ef5350" }] };
    },
  },
  atr: {
    name: "ATR (points)", group: "Regime & volatility", pane: "sub", kind: "level",
    params: [int("period", "Period", 14, 2, 500), LO(5, 0, 500, 0.5), HI(40, 0, 500, 0.5)],
    label: (p) => `ATR ${p.period}`, warmup: (p) => 10 * p.period, gates: LEVEL_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi }), auto: "minmax",
    compute: (b, p) => valueOnly(`ATR ${p.period}`, atr(b.high, b.low, b.close, p.period)),
  },
  efficiency: {
    name: "Efficiency ratio", group: "Regime & volatility", pane: "sub", kind: "level",
    params: [int("length", "Length", 20, 2, 500), LO(0.3, 0, 1, 0.05), HI(0.6, 0, 1, 0.05)],
    label: (p) => `Efficiency ${p.length}`, warmup: (p) => p.length + 2, gates: LEVEL_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi }), range: [0, 1],
    hint: "Kaufman: net move over the path travelled. 1 is a straight line, 0 pure chop.",
    compute: (b, p) => valueOnly(`ER ${p.length}`, efficiencyRatio(b.close, p.length)),
  },
  chop: {
    name: "Choppiness", group: "Regime & volatility", pane: "sub", kind: "level",
    params: [int("length", "Length", 14, 2, 200), LO(38.2, 0, 100, 0.5), HI(61.8, 0, 100, 0.5)],
    label: (p) => `Chop ${p.length}`, warmup: (p) => p.length + 2, gates: LEVEL_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi }), range: [0, 100],
    compute: (b, p) => valueOnly(`Chop ${p.length}`, choppiness(b.high, b.low, b.close, p.length)),
  },
  adrused: {
    name: "ADR used (day's range / its average)", group: "Regime & volatility", pane: "sub", kind: "level",
    params: [int("days", "Average over (sessions)", 10, 2, 40), LO(0.5, 0, 5, 0.05), HI(0.9, 0, 5, 0.05)],
    label: (p) => `ADR used ${p.days}`, warmup: () => 0, warmupSessions: (p) => p.days + 3, gates: LEVEL_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi }), auto: "minmax",
    hint: "The day's 08:30-15:00 CT range so far against the average full RTH range of the previous sessions; blank outside RTH (so a gate on it refuses overnight entries). The $1,250 bot halves its size from 0.9.",
    compute: (b, p) => valueOnly(`ADR used ${p.days}`, rthRangeUsed(b, p.days)),
  },
  volrel: {
    name: "ATR vs its session average", group: "Regime & volatility", pane: "sub", kind: "level",
    params: [int("period", "ATR period", 14, 2, 200), int("days", "Average over (sessions)", 10, 2, 40), LO(1, 0, 5, 0.05), HI(2, 0, 5, 0.05)],
    label: (p) => `ATR ratio ${p.period}/${p.days}`, warmup: (p) => 10 * p.period, warmupSessions: (p) => p.days + 3, gates: LEVEL_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi }), auto: "minmax",
    hint: "The ATR at each 08:30-15:00 CT bar against the average of the previous sessions' RTH ATR: is today busier than usual? Blank outside RTH. The $1,250 MACD fade trades only from 1.",
    compute: (b, p) => valueOnly(`ATR ratio`, rthAtrRatio(b, atr(b.high, b.low, b.close, p.period), p.days)),
  },
  relvol: {
    name: "Relative volume", group: "Regime & volatility", pane: "sub", kind: "level",
    params: [int("length", "Average over (bars)", 20, 2, 2000), LO(1.5, 0, 20, 0.1), HI(3, 0, 20, 0.1)],
    label: (p) => `RelVol ${p.length}`, warmup: (p) => p.length + 2, gates: LEVEL_GATES,
    levels: (p) => ({ lo: p.lo, hi: p.hi }), auto: "minmax",
    hint: "The bar's volume over its average, the bar itself included.",
    compute: (b, p) => {
      const avg = sma(b.volume, p.length), n = avg.length, v = nanArr(n);
      for (let i = 0; i < n; i++) if (avg[i] > 0) v[i] = b.volume[i] / avg[i];
      return valueOnly(`RelVol ${p.length}`, v);
    },
  },
  zigzag: {
    name: "Swing line (zig-zag, hindsight)", group: "Price", pane: "price", kind: "price", hindsight: true,
    params: [num("size", "Swing size (% of price)", 0.13, 0.02, 2, 0.01,
                 "A swing ends when price comes back this share of the price from its extreme: 0.13% is about 37 points at 29,000, 0.064% about 18.")],
    label: (p) => `Swings ${p.size}%`, warmup: () => 2000, gates: [],
    hint: "The real swing highs and lows joined as a line. Drawn with hindsight, as every zig-zag is: a high or low is known only once price has come back from it, and the last leg moves until it does. So it draws and never gates. research/databox_swings.mjs places the databox's turns on it.",
    compute: (b, p) => { const v = zigzagLine(b, p.size); return { line: v, lines: [{ name: `Swings ${p.size}%`, data: v }] }; },
  },
  zerolag: {
    name: "Smooth price (zero-lag, hindsight)", group: "Price", pane: "price", kind: "price", hindsight: true,
    params: [int("length", "Smoothing (bars)", 20, 2, 500, "As an EMA's length: the curve's smoothness.")],
    label: (p) => `Zero-lag ${p.length}`, warmup: (p) => 10 * p.length, gates: [],
    hint: "The curve an EMA of this length would draw if it could see ahead: the EMA run forward, then back. It has no lag because each point uses the bars after it, so it is drawn with hindsight and never gates. Put an EMA of the same length beside it: the gap between them is the EMA's lag.",
    compute: (b, p) => { const v = zeroLagLine(b.close, p.length); return { line: v, lines: [{ name: `Zero-lag ${p.length}`, data: v }] }; },
  },
};

// ── gates ──
// The wording follows the study: "the upper band" for Bollinger, "the prior
// day's high" for the day levels, the numbers themselves for an oscillator.
export function gateLabel(type, mode, p = {}) {
  const S = STUDIES[type];
  if (!S || mode === "off") return "Off — draw only";
  if (S.terms && S.terms[mode]) return S.terms[mode];
  const lv = S.levels ? S.levels(p) : {};
  if (S.kind === "price") return mode === "with" ? "Longs above it, shorts below" : "Longs below it, shorts above";
  if (S.kind === "band") {
    const t = S.terms;
    return {
      with: `Longs above ${t.mid}, shorts below`, against: `Longs below ${t.mid}, shorts above`,
      nochase: `Longs only under ${t.hi}, shorts only over ${t.lo}`, fade: `Longs only under ${t.lo}, shorts only over ${t.hi}`,
      inside: `Either side, only between ${t.lo} and ${t.hi}`, outside: `Either side, only beyond ${t.lo} or ${t.hi}`,
      beyond: `Longs only over ${t.hi}, shorts only under ${t.lo}`,
    }[mode];
  }
  return {
    with: `Longs above ${lv.mid}, shorts below`, against: `Longs below ${lv.mid}, shorts above`,
    nochase: `Longs only under ${lv.hi}, shorts only over ${lv.lo}`, fade: `Longs only under ${lv.lo}, shorts only over ${lv.hi}`,
    above: `Either side, only at ${lv.lo} or more`, below: `Either side, only at ${lv.hi} or less`,
    inside: `Either side, only from ${lv.lo} to ${lv.hi}`, outside: `Either side, only under ${lv.lo} or over ${lv.hi}`,
    beyond: `Longs only over ${lv.hi}, shorts only under ${lv.lo}`,
  }[mode] || mode;
}

// ── resolution: a study as given (by the page, a URL or a tool) -> a whole one ──
export function resolveStudy(st, { strict = false } = {}) {
  if (!st || typeof st !== "object" || Array.isArray(st)) throw new Error("a study must be an object like {type, tf, params, gate}");
  const S = STUDIES[st.type];
  if (!S) throw new Error(`unknown study type "${st.type}"; one of ${Object.keys(STUDIES).join(", ")}`);
  if (strict) {
    // label and gateText are what the chart reports a study as; passing one back is fine
    const bad = Object.keys(st).filter((k) => !["id", "type", "tf", "params", "gate", "exit", "color", "hidden", "label", "gateText"].includes(k));
    if (bad.length) throw new Error(`unknown study key${bad.length > 1 ? "s" : ""} ${bad.join(", ")}; a study takes type, tf, params, gate, exit`);
  }
  const tf = st.tf == null || st.tf === "" ? 0 : Math.trunc(Number(st.tf));
  if (!(tf === 0 || STUDY_TFS.includes(tf))) throw new Error(`${st.type}: timeframe ${st.tf} is not one of 0 (the signal's), ${STUDY_TFS.join(", ")}`);
  const params = {};
  for (const d of S.params) params[d.key] = d.default;
  for (const [k, raw] of Object.entries(st.params || {})) {
    const d = S.params.find((x) => x.key === k);
    if (!d) {
      if (strict) throw new Error(`unknown ${st.type} param "${k}"; valid: ${S.params.map((x) => x.key).join(", ") || "none"}`);
      continue;
    }
    if (d.type === "select") {
      if (!d.options.some((o) => o[0] === raw)) throw new Error(`${st.type}.${k}: "${raw}" is not one of ${d.options.map((o) => o[0]).join(", ")}`);
      params[k] = raw;
      continue;
    }
    const x = Number(raw);
    if (!Number.isFinite(x)) throw new Error(`${st.type}.${k} must be a number`);
    if (strict && (x < d.min || x > d.max)) throw new Error(`${st.type}.${k} = ${x} is outside ${d.min}..${d.max}`);
    params[k] = Math.min(d.max, Math.max(d.min, d.type === "int" ? Math.round(x) : x));
  }
  const gate = st.gate == null || st.gate === "" ? "off" : String(st.gate);
  if (gate !== "off" && !S.gates.includes(gate)) throw new Error(`${st.type} gate "${gate}" is not one of off, ${S.gates.join(", ")}`);
  const out = { type: st.type, tf, params, gate };
  // exit "against": the study also closes a trade its direction reads against (buildStudyExit)
  if (st.exit != null && st.exit !== "" && st.exit !== "off") {
    if (st.exit !== "against") throw new Error(`${st.type} exit "${st.exit}" is not one of off, against`);
    if (!["trend", "osc", "price"].includes(S.kind) && !S.gates.includes("with")) throw new Error(`${st.type} has no direction to exit on`);
    out.exit = "against";
  }
  if (st.id != null) out.id = String(st.id);
  if (typeof st.color === "string" && /^#[0-9a-f]{6}$/i.test(st.color)) out.color = st.color;
  if (st.hidden) out.hidden = true;
  return out;
}
export const resolveStudies = (list, opts) => {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error("studies must be an array");
  return list.map((s) => resolveStudy(s, opts));
};
export const studyLabel = (st) => `${STUDIES[st.type].label(st.params)}${st.tf ? ` · ${st.tf}m` : ""}`;
export const isGating = (st) => !!st && !!st.gate && st.gate !== "off";
// What changes the trades: only gating studies, and only these fields of them.
// The part of a study list that changes trades, for cache keys: the gates, and the studies set to
// exit (st.exit), which change trades without gating (critic round 4: exit-only studies were
// dropped, so a cached plain run was reused).
export const gateKey = (studies) => (studies || []).filter((s) => isGating(s) || s.exit === "against").map((s) => [s.type, s.tf, s.params, s.gate, s.exit || "off"]);

// How far back a study needs data before the window, in minutes, on the signal
// timeframe `sigTf`. Bars become minutes padded 1.6x, plus 3 days: 7/5 for weekends,
// 24/23 for the daily break, and holidays and early closes, so even a long warm-up on
// long bars covers its count. Sessions become calendar days, 7/5 for weekends plus 4 for
// holidays. A study that declares both reads one through the other (an ATR averaged over
// sessions, a session's delta smoothed over bars), so it needs the two end to end
// (fuzz-found: the ATR ratio at 200 / 40 read 1e-4 off with only the larger).
export function studyWarmupMin(st, sigTf = 1) {
  const S = STUDIES[st.type], p = st.params, tf = st.tf || sigTf;
  const bars = S.warmup ? S.warmup(p, tf) : 0, sessions = S.warmupSessions ? S.warmupSessions(p, tf) : 0;
  const byBars = bars > 0 ? Math.ceil(bars * tf * 1.6) + 3 * 1440 : 0;
  const bySessions = sessions > 0 ? Math.ceil((sessions * 7) / 5 + 4) * 1440 : 0;
  return byBars + bySessions;
}

// ── computing, cached per bar set ──
// A bar set (the full history on the server, the window blob in the page) keys
// a small cache of its resamples and of the studies computed on them.
const CACHE = new WeakMap();
function memo(bars, key, make) {
  let m = CACHE.get(bars);
  if (!m) CACHE.set(bars, (m = new Map()));
  if (m.has(key)) { const v = m.get(key); m.delete(key); m.set(key, v); return v; }
  const v = make();
  m.set(key, v);
  while (m.size > 32) m.delete(m.keys().next().value);
  return v;
}
export const studyBars = (bars1m, tf) => memo(bars1m, `bars:${tf}`, () => resample(bars1m, tf));

// One study on its own bars: { bars, out }. `sigBars` are reused as the study's
// bars when the timeframes match, so a same-timeframe study is read bar for bar.
export function computeStudy(bars1m, st, sigTf = 1, sigBars = null) {
  const tf = st.tf || sigTf;
  const b = sigBars && (sigBars.tfMin || 1) === tf ? sigBars : studyBars(bars1m, tf);
  // a study that reads more than its settings (the databox's learned model) adds that to the key
  const D = STUDIES[st.type], extra = D.cacheKey ? `:${D.cacheKey()}` : "";
  const out = memo(b, `study:${st.type}:${JSON.stringify(st.params)}${extra}`, () => D.compute(b, st.params));
  return { bars: b, out, tf };
}

// One more step of src/indicators.mjs ema(): the EMA if the next bar closed at x (seeded on x).
const emaNext = (prev, x, span) => (Number.isFinite(prev) ? (2 / (span + 1)) * x + (1 - 2 / (span + 1)) * prev : x);

// A study on a longer timeframe as it reads on the forming bar, at each signal bar: what a
// live chart of that timeframe shows as each shorter bar closes. Built from the last CLOSED
// study bar and the signal bar's close, so it uses nothing later; at each longer bar's close it
// is that bar's value. For drawing only: gates and research read closed bars. Null when the
// study has no forming step (studies' `forming`) or is on the signal's timeframe.
export function formingSeries(bars1m, st, sigTf, sigBars) {
  const D = STUDIES[st.type], { bars: b, out } = computeStudy(bars1m, st, sigTf, sigBars);
  if (!D.forming || b === sigBars || (st.tf || sigTf) <= sigTf) return null;
  const step = D.forming(b, st.params, out);
  if (!step) return null;
  const map = closedIndexMap(sigBars, b), n = sigBars.close.length, sMs = (sigBars.tfMin || 1) * 60000, tMs = (b.tfMin || 1) * 60000;
  const lines = out.lines.map((l) => ({ ...l, data: new Float64Array(n).fill(NaN) }));
  for (let k = 0; k < n; k++) {
    const c = map[k];
    if (c < 0) continue;
    if (b.ts[c] + tMs === sigBars.ts[k] + sMs) { lines.forEach((l, j) => (l.data[k] = out.lines[j].data[c])); continue; }
    const v = step(c, sigBars.close[k]);
    lines.forEach((l, j) => (l.data[k] = v[j]));
  }
  return { lines };
}

// For each signal bar, the last study bar that had closed by the time it did
// (-1 before the first). A bar opening at ts with timeframe T closes at ts + T.
export function closedIndexMap(sigBars, stBars) {
  const sMs = (sigBars.tfMin || 1) * 60000, tMs = (stBars.tfMin || 1) * 60000;
  const n = sigBars.ts.length, m = stBars.ts.length, out = new Int32Array(n);
  let j = -1;
  for (let k = 0; k < n; k++) {
    const closeK = sigBars.ts[k] + sMs;
    while (j + 1 < m && stBars.ts[j + 1] + tMs <= closeK) j++;
    out[k] = j;
  }
  return out;
}

// For strategies: the direction of a fast / slow EMA pair on a longer timeframe
// built from their own bars, at each of those bars, read from the last longer
// bar that had closed: +1, -1, or 0 (not known yet, or level). With the EMAs as
// read, for drawing. The $1,250 Donchian's 10-minute 9 / 21 filter.
export function htfEmaTrend(bars, htfMin, fast, slow) {
  const tf = bars.tfMin || 1, htf = Math.max(tf, Math.trunc(htfMin) || tf);
  const n = bars.close.length, dir = new Int8Array(n);
  const f = new Float64Array(n).fill(NaN), s = new Float64Array(n).fill(NaN);
  const T = htf === tf ? bars : resample(bars, htf);
  const ef = ema(T.close, Math.max(1, Math.trunc(fast) || 9)), es = ema(T.close, Math.max(1, Math.trunc(slow) || 21));
  const map = T === bars ? null : closedIndexMap(bars, T);
  for (let k = 0; k < n; k++) {
    const j = map ? map[k] : k;
    if (j < 0) continue;
    f[k] = ef[j]; s[k] = es[j];
    dir[k] = Math.sign(ef[j] - es[j]) || 0;
  }
  return { dir, fast: f, slow: s, tf: htf };
}
// The signal bars an htfEmaTrend needs before the first bar it is read on: ten lengths of its
// slower EMA on the longer bars, and one of them to close, in bars of the signal timeframe. A
// strategy's warm-up counts its own bars, so it must say so (fuzz-found: donchian_1250's EMA
// 373 on 51-minute bars needed 3,730 of them, about 190 days, and its warm-up gave 23).
export function htfWarmupBars(sigTf, htfMin, fast, slow) {
  const tf = Math.max(1, Math.trunc(sigTf) || 1), htf = Math.max(tf, Math.trunc(htfMin) || tf);
  const len = Math.max(Math.max(1, Math.trunc(fast) || 9), Math.max(1, Math.trunc(slow) || 21));
  return Math.ceil(((10 * len + 1) * htf) / tf);
}

// A study's reading at every signal bar -- what a decision at that bar's close
// could know. `v` is the value the gate compares (an oscillator's value, a
// position in a band, a price level), `dir` a direction where the kind has one.
export function studyOnSignal(bars1m, sigBars, st) {
  const S = STUDIES[st.type];
  const { bars: b, out } = computeStudy(bars1m, st, sigBars.tfMin || 1, sigBars);
  const n = sigBars.close.length, C = sigBars.close;
  const map = b === sigBars ? null : closedIndexMap(sigBars, b);
  const v = new Float64Array(n).fill(NaN), dir = new Int8Array(n);
  for (let k = 0; k < n; k++) {
    const j = map ? map[k] : k;
    if (j < 0) continue;
    if (S.kind === "price") {
      const x = out.line[j];
      v[k] = x;
      if (Number.isFinite(x)) dir[k] = sign(C[k] - x);
    } else if (S.kind === "band") {
      const lo = out.lo[j], hi = out.hi[j], m = out.mid ? out.mid[j] : NaN;
      if (!(Number.isFinite(lo) && Number.isFinite(hi) && hi > lo)) continue;
      // 0.5 at the band's own middle where it has one strictly inside it
      if (m > lo && m < hi) v[k] = C[k] < m ? (0.5 * (C[k] - lo)) / (m - lo) : 0.5 + (0.5 * (C[k] - m)) / (hi - m);
      else v[k] = (C[k] - lo) / (hi - lo);
    } else {
      if (out.value) v[k] = out.value[j];
      if (out.dir) { dir[k] = out.dir[j]; if (!out.value) v[k] = out.dir[j]; }
    }
  }
  return { st, S, v, dir, hasDir: S.kind === "price" || !!out.dir, levels: S.levels ? S.levels(st.params) : null };
}

// Whether an entry of direction d may open on signal bar k. An indicator that is
// not yet warm (NaN, or no direction) fails every gate.
export function gatePasses(r, k, d) {
  const mode = r.st.gate, kind = r.S.kind, v = r.v[k], L = r.levels;
  if (mode === "off") return true;
  if (mode === "with" || mode === "against") {
    const want = mode === "with" ? d : -d;
    if (kind === "osc" || kind === "band") return Number.isFinite(v) && (want === 1 ? v > L.mid : v < L.mid);
    return r.dir[k] === want;
  }
  if (!Number.isFinite(v)) return false;
  switch (mode) {
    case "nochase": return d === 1 ? v < L.hi : v > L.lo;
    case "fade": return d === 1 ? v < L.lo : v > L.hi;
    case "beyond": return d === 1 ? v > L.hi : v < L.lo;
    case "above": return v >= L.lo;
    case "below": return v <= L.hi;
    case "inside": return v >= L.lo && v <= L.hi;
    case "outside": return v < L.lo || v > L.hi;
    default: return false;
  }
}

// Every gating study at once, over the signal bars: (k, d) -> true to allow.
// A study as an exit (st.exit === "against"): its direction, read on each signal bar exactly as a
// gate reads it (the last closed bar of its timeframe), closes a long when it reads -1 and a short
// when it reads +1, at the next open. An exitSig mask: 1 closes a long, 2 a short (src/engine.mjs).
export function buildStudyExit(bars1m, sigBars, studies) {
  const rs = (studies || []).filter((st) => st && st.exit === "against").map((st) => studyOnSignal(bars1m, sigBars, st));
  if (!rs.length) return null;
  const n = sigBars.close.length, m = new Int8Array(n);
  for (const r of rs) {
    if (!r.hasDir) throw new Error(`study ${r.st.type} has no direction to exit on`);
    for (let k = 0; k < n; k++) m[k] |= r.dir[k] === -1 ? 1 : r.dir[k] === 1 ? 2 : 0;
  }
  return m;
}

export function buildEntryGate(bars1m, sigBars, studies) {
  const rs = (studies || []).filter(isGating).map((st) => studyOnSignal(bars1m, sigBars, st));
  if (!rs.length) return null;
  return (k, d) => { for (const r of rs) if (!gatePasses(r, k, d)) return false; return true; };
}

// ── edge: the strategy's trades split by the study's state at their signal ──
// The state is read at the signal bar (the bar whose close decided the entry),
// exactly as a gate would read it, so a bucket's numbers are what gating on it
// would have kept, before any knock-on effect on the trades that follow.
function acc() { return { trades: 0, net: 0, wins: 0, gw: 0, gl: 0 }; }
function add(a, pnl) { a.trades++; a.net += pnl; if (pnl > 0) { a.wins++; a.gw += pnl; } else a.gl -= pnl; }
const fin = (a) => ({ trades: a.trades, net: Math.round(a.net), winRate: a.trades ? Math.round((a.wins / a.trades) * 1000) / 10 : null,
                      profitFactor: a.gl > 0 ? Math.round((a.gw / a.gl) * 1000) / 1000 : a.gw > 0 ? null : 0 });
const fmt = (x) => (Number.isInteger(x) || Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : +x.toPrecision(3) + "");

export function studyEdge(trades, reading, { split = Y2026 } = {}) {
  const r = reading, kind = r.S.kind, L = r.levels;
  const tables = [];
  const table = (title, keys, labels, keyOf) => {
    const all = keys.map(() => acc()), y = keys.map(() => acc());
    let unread = 0;
    for (const t of trades) {
      const k = t.sigIdx;
      const b = k == null || k < 0 ? -1 : keyOf(k, t.dir);
      if (b < 0) { unread++; continue; }
      add(all[b], t.pnl);
      if (t.entryTime >= split) add(y[b], t.pnl);
    }
    tables.push({ title, rows: keys.map((key, i) => ({ key, label: labels[i], all: fin(all[i]), y2026: fin(y[i]) })), unread });
  };
  const withAgainst = (title, fn) => table(title, ["with", "against"], ["with", "against"], (k, d) => { const s = fn(k); return s === d ? 0 : s === -d ? 1 : -1; });

  if (kind === "price") withAgainst("Close vs the line at the signal (with = long above, short below)", (k) => r.dir[k]);
  if (kind === "trend" || (kind === "level" && r.hasDir)) {
    withAgainst(kind === "trend" ? "Its direction at the signal" : "+DI vs −DI at the signal", (k) => r.dir[k]);
  }
  if ((kind === "osc" && L.lo !== L.hi) || kind === "band") {
    // Four zones, by side: a short mirrors a long (over the upper level is to a
    // short what under the lower is to a long).
    const t = r.S.terms;
    const lo = kind === "band" ? t.lo : fmt(L.lo), hi = kind === "band" ? t.hi : fmt(L.hi), mid = kind === "band" ? t.mid : fmt(L.mid);
    const labels = kind === "band"
      ? [`long under ${lo} · short over ${hi}`, `long between ${lo} and ${mid} · short between ${mid} and ${hi}`,
         `long between ${mid} and ${hi} · short between ${lo} and ${mid}`, `long over ${hi} · short under ${lo}`]
      : [`long < ${lo} · short > ${hi}`, `long ${lo}–${mid} · short ${mid}–${hi}`, `long ${mid}–${hi} · short ${lo}–${mid}`, `long > ${hi} · short < ${lo}`];
    table("By zone at the signal: fading an extreme → chasing one", ["fade", "against", "with", "chase"], labels, (k, d) => {
      const v = r.v[k];
      if (!Number.isFinite(v)) return -1;
      if (d === 1) return v < L.lo ? 0 : v < L.mid ? 1 : v <= L.hi ? 2 : 3;
      return v > L.hi ? 0 : v > L.mid ? 1 : v >= L.lo ? 2 : 3;
    });
  } else if (kind === "osc") {
    table("Side of zero at the signal", ["with", "against"], ["with (long above 0, short below)", "against"], (k, d) => {
      const v = r.v[k];
      if (!Number.isFinite(v) || v === L.mid) return -1;
      return (v > L.mid) === (d === 1) ? 0 : 1;
    });
  }
  if (kind === "level") {
    // Quintiles of the value over these trades' signals.
    const vals = [];
    for (const t of trades) { const v = t.sigIdx >= 0 ? r.v[t.sigIdx] : NaN; if (Number.isFinite(v)) vals.push(v); }
    vals.sort((a, b) => a - b);
    if (vals.length >= 10) {
      const cut = [0.2, 0.4, 0.6, 0.8].map((q) => vals[Math.floor(q * (vals.length - 1))]);
      const edges = [vals[0], ...cut, vals[vals.length - 1]];
      const labels = [0, 1, 2, 3, 4].map((i) => `Q${i + 1}  ${fmt(edges[i])}–${fmt(edges[i + 1])}`);
      table("Quintiles of its value at the signal (Q1 lowest)", ["q1", "q2", "q3", "q4", "q5"], labels, (k) => {
        const v = r.v[k];
        if (!Number.isFinite(v)) return -1;
        let q = 0;
        while (q < 4 && v > cut[q]) q++;
        return q;
      });
    }
  }
  return { label: studyLabel(r.st), type: r.st.type, gate: r.st.gate, tables };
}

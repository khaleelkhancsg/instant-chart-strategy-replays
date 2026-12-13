// Line events (breaks, fakeouts, retests, bounces) on one bar series: shared by line_events.mjs and line_exits.mjs.
// Definitions are documented at the top of line_events.mjs. eventsOn(T)[line][event] is an Int8Array of calls on T's
// bars; eventsOn(T)[line].value is the line (price lines) or the gap (MACD lines) on each bar.

import { ema, macd } from "../src/indicators.mjs";

const FIRST = 8 * 60 + 30;
export const FAKE = 3, RETEST = 10, HOLD = 10, TOUCH = 0.15;

// ── lines and events on one bar series ──
export const LINES = ["EMA 3", "EMA 13", "EMA 12", "EMA 26", "VWAP", "MACD zero", "MACD signal"];
export const EVENTS = ["break", "fakeout", "retest", "bounce"];
export const MODES = ["1m", "5m", "both"];
export function rthVwap(T) {
  const n = T.close.length, v = new Float64Array(n).fill(NaN); let td = -1, pv = 0, vv = 0;
  for (let i = 0; i < n; i++) {
    if (T.tday[i] !== td) { td = T.tday[i]; pv = 0; vv = 0; }
    const ct = T.ctMin[i]; if (ct < FIRST || ct >= 15 * 60 + 15) continue;
    const tp = (T.high[i] + T.low[i] + T.close[i]) / 3; pv += tp * T.volume[i]; vv += T.volume[i]; v[i] = vv > 0 ? pv / vv : T.close[i];
  }
  return v;
}
// events[line][event] = Int8Array(n) of calls on this series' bars
export function eventsOn(T) {
  const n = T.close.length, C = T.close, H = T.high, L = T.low;
  const mc = macd(C, 12, 26, 9);
  const price = { "EMA 3": ema(C, 3), "EMA 13": ema(C, 13), "EMA 12": ema(C, 12), "EMA 26": ema(C, 26), VWAP: rthVwap(T) };
  const gaps = { "MACD zero": mc.line, "MACD signal": mc.hist };
  const out = {};
  for (const ln of LINES) {
    const ev = Object.fromEntries(EVENTS.map((e) => [e, new Int8Array(n)]));
    const X = price[ln], G = gaps[ln];
    // the side of each bar, and whether it touches the line
    const side = new Int8Array(n), touch = new Uint8Array(n);
    if (X) {
      for (let t = 0; t < n; t++) { if (!Number.isFinite(X[t])) continue; side[t] = C[t] > X[t] ? 1 : C[t] < X[t] ? -1 : 0; touch[t] = side[t] === 1 ? (L[t] <= X[t] ? 1 : 0) : side[t] === -1 ? (H[t] >= X[t] ? 1 : 0) : 0; }
    } else {
      let sum = 0; const q = [];
      for (let t = 0; t < n; t++) {
        const g = G[t]; side[t] = g > 0 ? 1 : g < 0 ? -1 : 0;
        const avg = q.length >= 50 ? sum / q.length : NaN;
        if (t > 0 && Number.isFinite(avg) && side[t] && side[t] === side[t - 1] && Math.abs(G[t - 1]) <= TOUCH * avg && Math.abs(g) > Math.abs(G[t - 1])) touch[t] = 1;
        q.push(Math.abs(g)); sum += Math.abs(g); if (q.length > 100) sum -= q.shift();
      }
    }
    let lastAt = -1e9, lastDir = 0, retested = true, sideStart = 0, td = -1;
    for (let t = 1; t < n; t++) {
      // VWAP starts afresh each session: no break from yesterday's line
      if (ln === "VWAP" && T.tday[t] !== td) { td = T.tday[t]; lastAt = -1e9; lastDir = 0; retested = true; sideStart = t; if (!side[t - 1] || T.tday[t - 1] !== td) continue; }
      const s = side[t], p = side[t - 1];
      if (!s) continue;
      if (p && s !== p) {
        ev.break[t] = s;
        if (lastDir === -s && t - lastAt <= FAKE) ev.fakeout[t] = s;
        lastAt = t; lastDir = s; retested = false; sideStart = t;
      } else if (s === p && touch[t]) {
        if (!retested && lastDir === s && t - lastAt <= RETEST) { ev.retest[t] = s; retested = true; }
        else if (t - sideStart >= HOLD && !touch[t - 1]) ev.bounce[t] = s;
      }
    }
    ev.value = X || G;
    out[ln] = ev;
  }
  return out;
}


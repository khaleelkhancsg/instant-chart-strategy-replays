// The learned databox. ISOMORPHIC (the page, the server and the fit command run it).
//
// The person labels stretches of the chart with what the whole box should read there (Long,
// Potentially short, Short, Potentially long, Neutral; DATABOX codes 1-5). A multinomial logistic
// model is fitted to every label so far, and the databox study draws its reading as a "Learned"
// lane. Labels may be made with hindsight; the model cannot use any: every feature at bar i is
// built from bars up to and including i, so the lane is what a live box could have shown.
//
// Features (FEATURES below), each in ATRs so a quiet day and a wild one read alike, clipped at
// +-6: the 1m EMA 12/26 and 3/13 gaps and their last change, the 1m MACD 12/26/9 histogram and
// its 1- and 3-bar changes, price against the 1m EMA 13 and 26, the same EMA / MACD readings on
// the last CLOSED 5-minute bar, price against the RTH VWAP and VWAP's 15-minute slope, the last
// 5, 15 and 30 minutes' moves, and the 30-bar efficiency ratio.
//
// Fit: softmax regression on standardised features, classes weighted to count equally, L2
// penalty; the reading is the class with the highest probability averaged over the last
// `smooth` bars (1, 3 or 5). The penalty and smoothing are chosen by leave-one-group-out
// cross-validation over the labels (groups of nearby labels held out together), and the
// held-out accuracy is reported beside the in-sample one: a model that only matches labels it
// was shown has memorised them.

import { ema, macd, atr } from "./indicators.mjs";
import { resample } from "./resample.mjs";

export const FEATURES = [
  "1m EMA 12/26 gap", "1m EMA 12/26 gap change", "1m EMA 3/13 gap", "1m EMA 3/13 gap change",
  "1m MACD histogram", "1m MACD histogram change", "1m MACD histogram 3-bar change",
  "price - 1m EMA 13", "price - 1m EMA 26",
  "5m EMA 12/26 gap", "5m EMA 12/26 gap change", "5m MACD histogram", "5m MACD histogram change", "price - 5m EMA 26",
  "price - RTH VWAP", "RTH VWAP 15-minute slope",
  "5-minute move", "15-minute move", "30-minute move", "30-bar efficiency ratio",
];
export const D = FEATURES.length;
// 1-minute bars a reading needs behind it: ten lengths of the 5-minute EMA 26 + signal 9
export const MODEL_WARMUP = 10 * (26 + 9) * 5 + 30;
export const CODES = [1, 2, 3, 4, 5];
export const CODE_NAMES = ["", "Long", "Potentially short", "Short", "Potentially long", "Neutral"];

let MODEL = null, SEQ = 0;
export function setDataboxModel(m) { MODEL = m && Array.isArray(m.W) ? m : null; SEQ++; }
export function databoxModel() { return MODEL; }
// changes whenever the model is set, so a cached study result made with an older model is not reused
export function databoxModelKey() { return MODEL ? SEQ : 0; }

const FIRST = 8 * 60 + 30, RTH_END = 15 * 60, MIN = 60000;
const clip = (x) => (Number.isFinite(x) ? Math.max(-6, Math.min(6, x)) : 0);

// Row-major n x D features of 1-minute bars ({ts, open, high, low, close, volume, tday, ctMin}).
export function features(b) {
  const n = b.close.length, C = b.close, F = new Float64Array(n * D);
  const a1 = atr(b.high, b.low, C, 14), e3 = ema(C, 3), e12 = ema(C, 12), e13 = ema(C, 13), e26 = ema(C, 26), m = macd(C, 12, 26, 9).hist;
  // the last closed 5-minute bar at each minute
  const bb = resample(b, 5), a5 = atr(bb.high, bb.low, bb.close, 14), f12 = ema(bb.close, 12), f26 = ema(bb.close, 26), m5 = macd(bb.close, 12, 26, 9).hist;
  const k5 = new Int32Array(n).fill(-1);
  for (let i = 0, k = -1; i < n; i++) { while (k + 1 < bb.ts.length && bb.ts[k + 1] + 5 * MIN <= b.ts[i] + MIN) k++; k5[i] = k; }
  // the RTH VWAP (typical price x volume, 08:30-15:00 CT), NaN outside: the indicator's vwapStep
  const vw = new Float64Array(n).fill(NaN);
  { let td = -1, pv = 0, vv = 0, on = false; for (let i = 0; i < n; i++) { const ct = b.ctMin[i]; if (ct < FIRST || ct >= RTH_END) { on = false; continue; }
      if (b.tday[i] !== td || !on) { td = b.tday[i]; pv = 0; vv = 0; } on = true;
      const v = b.volume && b.volume[i] > 0 ? b.volume[i] : 0, tp = (b.high[i] + b.low[i] + C[i]) / 3; pv += tp * v; vv += v; vw[i] = vv > 0 ? pv / vv : tp; } }
  for (let i = 0; i < n; i++) {
    const a = a1[i], o = i * D;
    if (!(a > 0) || i < 30) continue;
    const g = e12[i] - e26[i], gp = e12[i - 1] - e26[i - 1], f = e3[i] - e13[i], fp = e3[i - 1] - e13[i - 1];
    F[o] = clip(g / a); F[o + 1] = clip((g - gp) / a); F[o + 2] = clip(f / a); F[o + 3] = clip((f - fp) / a);
    F[o + 4] = clip(m[i] / a); F[o + 5] = clip((m[i] - m[i - 1]) / a); F[o + 6] = clip((m[i] - m[i - 3]) / a);
    F[o + 7] = clip((C[i] - e13[i]) / a); F[o + 8] = clip((C[i] - e26[i]) / a);
    const k = k5[i], A = k >= 1 ? a5[k] : NaN;
    if (A > 0) { const G = f12[k] - f26[k], Gp = f12[k - 1] - f26[k - 1]; F[o + 9] = clip(G / A); F[o + 10] = clip((G - Gp) / A); F[o + 11] = clip(m5[k] / A); F[o + 12] = clip((m5[k] - m5[k - 1]) / A); F[o + 13] = clip((C[i] - f26[k]) / A); }
    if (Number.isFinite(vw[i])) { F[o + 14] = clip((C[i] - vw[i]) / a); if (Number.isFinite(vw[i - 15])) F[o + 15] = clip((vw[i] - vw[i - 15]) / a); }
    F[o + 16] = clip((C[i] - C[i - 5]) / a); F[o + 17] = clip((C[i] - C[i - 15]) / a); F[o + 18] = clip((C[i] - C[i - 30]) / a);
    let path = 0; for (let j = i - 29; j <= i; j++) path += Math.abs(C[j] - C[j - 1]); F[o + 19] = path > 0 ? Math.abs(C[i] - C[i - 30]) / path : 0;
  }
  return F;
}

// Class probabilities (n x K, row-major) of every bar.
export function probabilities(F, model) {
  const n = F.length / D, K = model.classes.length, P = new Float64Array(n * K), z = new Float64Array(K);
  for (let i = 0; i < n; i++) {
    let mx = -Infinity;
    for (let c = 0; c < K; c++) { const w = model.W[c]; let s = w[D]; for (let j = 0; j < D; j++) s += w[j] * ((F[i * D + j] - model.mean[j]) / model.sd[j]); z[c] = s; if (s > mx) mx = s; }
    let t = 0; for (let c = 0; c < K; c++) { z[c] = Math.exp(z[c] - mx); t += z[c]; }
    for (let c = 0; c < K; c++) P[i * K + c] = z[c] / t;
  }
  return P;
}

// The reading of every bar: the class with the highest probability averaged over the last `smooth` bars.
export function readings(F, model, smooth = model.smooth || 1) {
  const n = F.length / D, K = model.classes.length, P = probabilities(F, model), out = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    let best = -1, bc = 0;
    for (let c = 0; c < K; c++) { let s = 0; for (let j = Math.max(0, i - smooth + 1); j <= i; j++) s += P[j * K + c]; if (s > best) { best = s; bc = c; } }
    out[i] = model.classes[bc];
  }
  return out;
}

// The model's reading of each 1-minute bar as DATABOX codes (0 where it cannot read yet).
export function learnedCodes(b, model = MODEL) {
  if (!model) return null;
  const F = features(b), r = readings(F, model), a = atr(b.high, b.low, b.close, 14);
  for (let i = 0; i < r.length; i++) if (!(a[i] > 0) || i < 30) r[i] = 0;
  return r;
}

// ── fitting ──
// X: row-major m x D, y: class index per row (0..K-1), K classes. Returns {mean, sd, W} with W[c] = D weights + bias.
export function fitSoftmax(X, y, K, { lambda = 0.01, iters = 400 } = {}) {
  const m = y.length, mean = new Float64Array(D), sd = new Float64Array(D);
  for (let i = 0; i < m; i++) for (let j = 0; j < D; j++) mean[j] += X[i * D + j] / m;
  for (let i = 0; i < m; i++) for (let j = 0; j < D; j++) sd[j] += (X[i * D + j] - mean[j]) ** 2 / m;
  for (let j = 0; j < D; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const Z = new Float64Array(m * D); for (let i = 0; i < m; i++) for (let j = 0; j < D; j++) Z[i * D + j] = (X[i * D + j] - mean[j]) / sd[j];
  // classes count equally
  const cnt = new Float64Array(K); for (const c of y) cnt[c]++;
  const wt = new Float64Array(m); let wsum = 0; for (let i = 0; i < m; i++) { wt[i] = 1 / cnt[y[i]]; wsum += wt[i]; } for (let i = 0; i < m; i++) wt[i] /= wsum;
  // Adam on the weighted mean cross-entropy + lambda/2 |W|^2 (bias not penalised)
  const P = K * (D + 1), w = new Float64Array(P), g = new Float64Array(P), m1 = new Float64Array(P), m2 = new Float64Array(P), z = new Float64Array(K);
  const lr = 0.05, b1 = 0.9, b2 = 0.999;
  for (let it = 1; it <= iters; it++) {
    g.fill(0);
    for (let i = 0; i < m; i++) {
      let mx = -Infinity;
      for (let c = 0; c < K; c++) { let s = w[c * (D + 1) + D]; for (let j = 0; j < D; j++) s += w[c * (D + 1) + j] * Z[i * D + j]; z[c] = s; if (s > mx) mx = s; }
      let t = 0; for (let c = 0; c < K; c++) { z[c] = Math.exp(z[c] - mx); t += z[c]; }
      for (let c = 0; c < K; c++) { const d = (z[c] / t - (c === y[i] ? 1 : 0)) * wt[i], o = c * (D + 1); for (let j = 0; j < D; j++) g[o + j] += d * Z[i * D + j]; g[o + D] += d; }
    }
    for (let c = 0; c < K; c++) for (let j = 0; j < D; j++) g[c * (D + 1) + j] += lambda * w[c * (D + 1) + j];
    for (let p = 0; p < P; p++) { m1[p] = b1 * m1[p] + (1 - b1) * g[p]; m2[p] = b2 * m2[p] + (1 - b2) * g[p] * g[p]; w[p] -= (lr * (m1[p] / (1 - b1 ** it))) / (Math.sqrt(m2[p] / (1 - b2 ** it)) + 1e-8); }
  }
  const W = []; for (let c = 0; c < K; c++) W.push(Array.from(w.subarray(c * (D + 1), (c + 1) * (D + 1))));
  return { mean: Array.from(mean), sd: Array.from(sd), W };
}

// Labels: [{from, to, code}] (bar times, ms, inclusive). Later labels win where they overlap.
// slices: [{F (features of a stretch of bars), rows: [{i, code, label}]}], one per stretch of nearby labels,
// built by the caller from the bars (databox_fit.mjs); label is the label's index. Cross-validation holds
// out labels (up to 8 groups of them), not stretches, so two labels on one day still check each other.
export function fitLabels(slices, labels, { lambdas = [0.001, 0.01, 0.1], smooths = [1, 3, 5], iters = 400 } = {}) {
  const classes = CODES.filter((c) => slices.some((s) => s.rows.some((r) => r.code === c)));
  if (classes.length < 2) throw new Error("label at least two different readings before recalculating (the model needs something to tell apart)");
  const cls = (code) => classes.indexOf(code), K = classes.length;
  const stack = (keep) => { const rows = slices.flatMap((s) => s.rows.filter(keep).map((r) => [s, r])), X = new Float64Array(rows.length * D), y = new Int32Array(rows.length);
    rows.forEach(([s, r], k) => { X.set(s.F.subarray(r.i * D, (r.i + 1) * D), k * D); y[k] = cls(r.code); }); return { X, y }; };
  // share of the kept labelled bars the model reads as labelled, and the same with each reading counted equally
  const score = (model, keep, smooth) => { let n = 0, ok = 0; const pc = new Map();
    for (const s of slices) { const rows = s.rows.filter(keep); if (!rows.length) continue; const r = readings(s.F, model, smooth);
      for (const row of rows) { n++; const hit = r[row.i] === row.code ? 1 : 0; ok += hit; const q = pc.get(row.code) || [0, 0]; q[0]++; q[1] += hit; pc.set(row.code, q); } }
    const bal = [...pc.values()].reduce((a, q) => a + q[1] / q[0], 0) / Math.max(1, pc.size);
    return { n, acc: n ? ok / n : NaN, balanced: bal, byClass: Object.fromEntries([...pc].map(([c, q]) => [CODE_NAMES[c], { n: q[0], acc: q[1] / q[0] }])) }; };
  const mk = (fit, smooth, lambda) => ({ ...fit, classes, smooth, lambda });
  const used = [...new Set(slices.flatMap((s) => s.rows.map((r) => r.label)))].sort((p, q) => p - q);
  const G = Math.min(8, used.length), groupOf = new Map(used.map((l, k) => [l, k % G]));
  const folds = (lambda) => (G >= 2 ? Array.from({ length: G }, (_, g) => { const { X, y } = stack((r) => groupOf.get(r.label) !== g);
    return { g, fit: new Set(y).size >= 2 ? fitSoftmax(X, y, K, { lambda, iters }) : null }; }) : []);
  let best = null; const grid = [];
  for (const lambda of lambdas) {
    const fs = folds(lambda);
    for (const smooth of smooths) {
      let n = 0, ok = 0, bal = 0, nb = 0;
      for (const f of fs) { if (!f.fit) continue; const sc = score(mk(f.fit, smooth, lambda), (r) => groupOf.get(r.label) === f.g, smooth); if (!sc.n) continue; n += sc.n; ok += sc.acc * sc.n; bal += sc.balanced; nb++; }
      const row = { lambda, smooth, heldOut: n ? ok / n : NaN, heldOutBalanced: nb ? bal / nb : NaN };
      grid.push(row);
      if (Number.isFinite(row.heldOutBalanced) && (!best || row.heldOutBalanced > best.heldOutBalanced)) best = row;
    }
  }
  const lambda = best ? best.lambda : 0.01, smooth = best ? best.smooth : 3;
  const { X, y } = stack(() => true), model = mk(fitSoftmax(X, y, K, { lambda, iters }), smooth, lambda);
  const inSample = score(model, () => true, smooth), ho = best ? grid.find((r) => r.lambda === lambda && r.smooth === smooth) : null;
  model.report = { fitted: new Date().toISOString(), labels: labels.length, bars: inSample.n, classes: classes.map((c) => CODE_NAMES[c]),
    inSample: inSample.acc, inSampleBalanced: inSample.balanced, byClass: inSample.byClass,
    heldOut: ho ? ho.heldOut : null, heldOutBalanced: ho ? ho.heldOutBalanced : null, heldOutGroups: G >= 2 ? G : 0, grid,
    weights: Object.fromEntries(classes.map((c, k) => [CODE_NAMES[c], Object.fromEntries(FEATURES.map((f, j) => [f, +model.W[k][j].toFixed(3)]))])) };
  model.version = 1;
  return model;
}

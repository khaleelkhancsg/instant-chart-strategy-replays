// The MACD fade ($1,250 book) on red-folder news days: how its trades did on release days, by release, before and after
// the release, and against ordinary days.
//
//   node --max-old-space-size=8192 research/macd_news_days.mjs
//
// The person (2026-12-01): "check the historical news days and the pnl of the MACD trades on those days".
// - The book: macd_fade_1250 as shipped, $1,250 settings, the lab's engine, data/mnq_1m_beta.bin (2019-05 to 2026-10-30).
// - News days: the official calendar (src/news_calendar.mjs RED_FOLDER: CPI, NFP, PPI, FOMC, the Fed's press conference,
//   retail sales, FOMC minutes, GDP, PCE), by the release's date. A trade belongs to its trading day.
// - Against chance: for each period, the news days' mean day P&L less the other days', set against 10,000 random draws
//   of the same number of days from all the book's trading days (a permutation test, two-sided). Days with no trade
//   count as $0, so a rule that skips trades is judged on the days it would have skipped.
// - 2025 and 2026 are read first (the person's weighting); 2019-2024 is the check.
//
// RESULT (run 2026-12-01; 4,189 trades):
// - News days as a whole are no different: 2025 + 2026, news days -$12 a trade against +$23 on other days, -$54 a day,
//   p 0.25 against random same-size day sets; 2019-2024 +$8 a day, p 0.71.
// - CPI days stand out in 2025 and 2026 only: -$79 and -$100 a trade (21 days together, -$202 a day, p 0.050);
//   2019-2024 exactly average (+$0 a day, p 1.0). Picked from nine release kinds after looking: a lead.
// - On 2025-26 news days, trades entered before the first release made +$72 a trade, after it -$32; 2019-2024 the
//   other way (-$11 before, -$1 after). FOMC: 2025 +$32, 2026 -$82 a trade. Nothing holds across periods.
// - Pass rates (research/macd_news_skip.mjs): skipping CPI days 2025 33.2% -> 26.6%, 2026 55.9% -> 66.2%, forward
//   41.6% -> 41.6%, 2019-2024 31.7% -> 31.6%; skipping every news day 26.0 / 67.7 / 48.1 / 24.5. Better in 2026, worse in
//   2025 and 2019-2024: no consistent gain, nothing ships. (The book loses money outside 2026: -$5,529 in 2025.)

import { loadBars } from "../src/data.mjs";
import { runStrategy } from "../src/run.mjs";
import { RED_FOLDER } from "../src/news_calendar.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import { configOf } from "./lib_eval1250.mjs";

const DAY = 86400000, MIN = 60000;
const { bars } = loadBars("data/mnq_1m_beta.bin");
const cfg = await configOf("macd_fade_1250", {}, "1250");
const trades = runStrategy(bars, cfg.s, cfg.params, cfg.exec, { filter: cfg.filter, studies: cfg.studies }).trades;
const dateOf = (td) => new Date(td * DAY).toISOString().slice(0, 10);

// the releases by date: their kinds and times
const news = new Map();
for (const [ms, kind] of RED_FOLDER) { const d = new Date(ms).toISOString().slice(0, 10); const a = news.get(d) || []; a.push({ ms, kind }); news.set(d, a); }

// every RTH trading day in the data, with the book's net that day ($0 if it did not trade)
const dayNet = new Map();
for (let i = 0; i < bars.count; i++) { const ct = bars.ctMin[i]; if (ct >= 510 && ct < 900) dayNet.set(bars.tday[i], dayNet.get(bars.tday[i]) || 0); }
for (const t of trades) dayNet.set(t.tday, (dayNet.get(t.tday) || 0) + t.pnl);

const PERIODS = [["2025", "2025-01-01", "2026-01-01"], ["2026 (to Oct 30)", "2026-01-01", "2026-11-01"], ["2025 + 2026", "2025-01-01", "2026-11-01"], ["2019-2024", "2019-01-01", "2025-01-01"], ["all", "2019-01-01", "2026-11-01"]];
const inP = (d, p) => d >= p[1] && d < p[2];
const KINDS = ["CPI", "NFP", "PPI", "FOMC", "PRESSER", "RETAIL", "MINUTES", "GDP", "PCE"];
const money = (x) => (Number.isFinite(x) ? (x >= 0 ? "+$" : "-$") + Math.abs(Math.round(x)).toLocaleString() : "—");
const stats = (ts) => { let n = 0, net = 0, w = 0, gw = 0, gl = 0; for (const t of ts) { n++; net += t.pnl; if (t.pnl > 0) { w++; gw += t.pnl; } else gl -= t.pnl; } return { n, net, win: n ? (100 * w) / n : NaN, pf: gl > 0 ? gw / gl : NaN, per: n ? net / n : NaN }; };
const row = (label, ts, days) => { const s = stats(ts); return `  ${label.padEnd(30)}${String(days ?? "").padStart(6)}${String(s.n).padStart(7)}${money(s.net).padStart(10)}${(Number.isFinite(s.win) ? s.win.toFixed(1) + "%" : "—").padStart(8)}${(Number.isFinite(s.pf) ? s.pf.toFixed(2) : "—").padStart(6)}${money(s.per).padStart(8)}`; };

// permutation test: news days' mean day net less the rest, against random same-size sets of days
function perm(p, isNews) {
  const days = [...dayNet.keys()].filter((td) => inP(dateOf(td), p)), v = days.map((td) => dayNet.get(td)), f = days.map((td) => isNews(dateOf(td)));
  const k = f.filter(Boolean).length, tot = v.reduce((a, z) => a + z, 0);
  if (!k || k === days.length) return null;
  const diff = (sumK) => sumK / k - (tot - sumK) / (days.length - k);
  const real = diff(v.reduce((a, z, i) => a + (f[i] ? z : 0), 0)), r = mulberry32(20261201);
  let asExtreme = 0; const N = 10000, idx = days.map((_, i) => i);
  for (let s = 0; s < N; s++) { for (let i = 0; i < k; i++) { const j = i + Math.floor(r() * (idx.length - i)); [idx[i], idx[j]] = [idx[j], idx[i]]; } let sk = 0; for (let i = 0; i < k; i++) sk += v[idx[i]]; if (Math.abs(diff(sk)) >= Math.abs(real)) asExtreme++; }
  return { k, days: days.length, real, p: asExtreme / N };
}

console.log(`macd_fade_1250 ($1,250 settings) on red-folder news days; ${trades.length} trades, data/mnq_1m_beta.bin to 2026-10-30\n`);
const head = `  ${"".padEnd(30)}${"days".padStart(6)}${"trades".padStart(7)}${"net".padStart(10)}${"won".padStart(8)}${"PF".padStart(6)}${"$/tr".padStart(8)}`;
for (const p of PERIODS) {
  const T = trades.filter((t) => inP(dateOf(t.tday), p)), isNewsDay = (t) => news.has(dateOf(t.tday));
  const nd = [...dayNet.keys()].filter((td) => inP(dateOf(td), p)), ndN = nd.filter((td) => news.has(dateOf(td))).length;
  console.log(`${p[0]}`); console.log(head);
  console.log(row("every day", T, nd.length));
  console.log(row("news days (any release)", T.filter(isNewsDay), ndN));
  console.log(row("other days", T.filter((t) => !isNewsDay(t)), nd.length - ndN));
  for (const k of KINDS) {
    const has = (d) => (news.get(d) || []).some((e) => e.kind === k);
    const kd = nd.filter((td) => has(dateOf(td))).length;
    if (kd) console.log(row(`  ${k} days`, T.filter((t) => has(dateOf(t.tday))), kd));
  }
  // on news days: trades entered before the day's first release, and after it
  const before = [], after = [], near = [];
  for (const t of T.filter(isNewsDay)) {
    const ev = news.get(dateOf(t.tday)), first = Math.min(...ev.map((e) => e.ms));
    if (t.entryTime < first) before.push(t); else after.push(t);
    if (ev.some((e) => Math.abs(t.entryTime - e.ms) <= 30 * MIN)) near.push(t);
  }
  console.log(row("  news day, entered before it", before)); console.log(row("  news day, entered after it", after)); console.log(row("  within 30 min of a release", near));
  const pr = perm(p, (d) => news.has(d));
  if (pr) console.log(`  day P&L, news days less other days: ${money(pr.real)} a day (${pr.k} of ${pr.days} days); as large by chance p = ${pr.p.toFixed(3)}`);
  for (const k of ["CPI", "NFP", "FOMC"]) { const q = perm(p, (d) => (news.get(d) || []).some((e) => e.kind === k)); if (q) console.log(`  ${k} days less the rest: ${money(q.real)} a day (${q.k} days), p = ${q.p.toFixed(3)}`); }
  console.log("");
}

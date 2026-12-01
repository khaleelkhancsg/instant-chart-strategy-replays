// What skipping red-folder days would do to macd_fade_1250's pass rate ($1,250 eval, calendar windows, closed trades).
// A follow-up to research/macd_news_days.mjs, written after seeing it: CPI was picked from nine release kinds there, so
// "skip CPI days" is a lead whatever this shows.
//
//   node --max-old-space-size=8192 research/macd_news_skip.mjs
//
// Each variant is the engine's own news rule ('noentry', src/run.mjs newsWindowMask) with a window wide enough to cover
// the whole session around the chosen releases (10 hours before and after), so the book opens nothing on those days.

import { loadBars } from "../src/data.mjs";
import { runStrategy } from "../src/run.mjs";
import { replayWindow, OUTCOME } from "../src/challenge.mjs";
import { RED_FOLDER } from "../src/news_calendar.mjs";
import { configOf } from "./lib_eval1250.mjs";

const DAY = 86400000, D = (s) => Date.parse(s + "T00:00:00Z");
const { bars } = loadBars("data/mnq_1m_beta.bin");
const LAST = bars.ts[bars.count - 1];
const cfg = await configOf("macd_fade_1250", {}, "1250");
const PERIODS = [["2025", "2025-01-01", "2026-01-01"], ["2026 Jan-Jul 14", "2026-01-01", "2026-07-15"], ["forward Jul 15-Sep 30", "2026-07-15", "2026-10-01"], ["2019-2024", "2019-05-06", "2025-01-01"]];
const startsOf = (lo, hi) => { const out = []; for (let s = bars.ts[0] + Math.ceil((lo - bars.ts[0]) / DAY) * DAY; s < hi && s + 30 * DAY <= LAST; s += DAY) out.push(s); return out; };
const rate = (tr, [, a, b]) => { const S = startsOf(D(a), D(b)); return (100 * S.filter((s) => replayWindow(tr, s, cfg.rules).outcome === OUTCOME.PASS).length) / S.length; };
const net = (tr, [, a, b]) => tr.filter((t) => t.entryTime >= D(a) && t.entryTime < D(b)).reduce((s, t) => s + t.pnl, 0);
const run = (events) => runStrategy(bars, cfg.s, cfg.params, events ? { ...cfg.exec, newsRule: "noentry", newsBeforeMin: 600, newsAfterMin: 600 } : cfg.exec,
  { filter: cfg.filter, studies: cfg.studies, ...(events ? { newsEvents: events } : {}) }).trades;
const V = [["shipped (trades every day)", null], ["skip CPI days", RED_FOLDER.filter((r) => r[1] === "CPI")], ["skip CPI and FOMC days", RED_FOLDER.filter((r) => r[1] === "CPI" || r[1] === "FOMC")], ["skip every red-folder day", RED_FOLDER]];
console.log(`macd_fade_1250, $1,250 eval, calendar pass rate (net $) by period\n${"".padEnd(28)}${PERIODS.map((p) => p[0].padStart(24)).join("")}`);
for (const [name, ev] of V) { const tr = run(ev); console.log(`${name.padEnd(28)}${PERIODS.map((p) => `${rate(tr, p).toFixed(1)}% (${Math.round(net(tr, p)) >= 0 ? "+" : "-"}$${Math.abs(Math.round(net(tr, p))).toLocaleString()})`.padStart(24)).join("")}`); }

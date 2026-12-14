// App orchestration.
//
// The responsiveness trick: the strategy module and the rules engine are the
// SAME ES modules the server runs, imported straight into the page. A parameter
// change therefore re-runs the real backtest over the visible window locally —
// no request, no round trip, no server-side state. The only thing that goes over
// the network is the one-off window blob and the (debounced) 5-year sweep.

import { ChartView, Navigator, fmtUsd } from "/chart.js";
import { initDataPanel } from "/datapanel.js";
import { runStrategy } from "/src/run.mjs";
import { replayWindow, DEFAULT_RULES } from "/src/challenge.mjs";
import { DEFAULT_EXEC } from "/src/engine.mjs";
import { NO_FILTER } from "/src/filters.mjs";
import { indexAtOrAfter, resample } from "/src/resample.mjs";
import { windowSpan, DEFAULT_TAIL_MIN } from "/src/window.mjs";
import { EVALS, EVAL_IDS, DEFAULT_EVAL, evalBase, evalKeys } from "/src/evals.mjs";
import { STUDIES, STUDY_TFS, resolveStudy, studyLabel, isGating, gateLabel, computeStudy, formingSeries, studyBars } from "/src/studies.mjs";
import { describeEntry, describeExit, eventText, explainLines, num as fmtNum, px as fmtPx } from "/src/explain.mjs";
import { newsBetween, NEWS_KINDS } from "/src/news.mjs";
import { newsMarks, newsSpans, newsClock } from "/ui.mjs";
import { FORWARD_2026, Y2026, wilson, houseRates, runRecord, compareRuns, flips, linkSettings, linkDiff, logPosition, logValue, LOG_TRACK, sessionView, stepDays, pickerRows } from "/ui.mjs";
import { loadIndicator, defaultProps, plotters, audit, formingProblems, Problems } from "/tradovate/mock/runtime.mjs";
import { setDataboxModel, databoxModel, CODE_NAMES } from "/src/databox_model.mjs";
import { DATABOX_COLORS } from "/src/studies.mjs";

// A chart popped out into a window of its own (?pop=1&tf=M) follows the window that opened
// it and keeps nothing: what the page remembers between visits stays the main window's.
const QS = new URLSearchParams(location.search), POP = QS.get("pop") === "1";
function saveLocal(key, value) { if (!POP) localStorage.setItem(key, value); }
// This page's windows share one channel: the crosshair, and the main window's state.
const BC = typeof BroadcastChannel === "function" ? new BroadcastChannel("mnq-chart") : null;
// The charts on screen: the main one, and the right-hand one while split.
const charts = () => (S.split && S.chart2 ? [S.chart, S.chart2] : [S.chart]);
// The plain chart (strategies/plain_chart.mjs): no strategy, so no trades, P&L panes or sweep.
const plainChart = () => !!(S.strategyDesc && S.strategyDesc.chartOnly);

// The 1-minute x-position a resampled bar should be drawn at: the middle of the
// minutes it covers. srcLast+1 is the exclusive end, so the centre of bar k is
// halfway between srcFirst[k] and srcLast[k]+1. At 1-minute that is i + 0.5,
// which is exactly where that candle's centre falls.
function barCentre(tf, idx, fallback) {
  if (!tf || !tf.srcFirst || idx == null || idx < 0 || idx >= tf.srcFirst.length) {
    return (fallback || 0) + 0.5;
  }
  return (tf.srcFirst[idx] + tf.srcLast[idx] + 1) / 2;
}

const _centreCache = new WeakMap();
function centresOf(tf) {
  const hit = _centreCache.get(tf);
  if (hit) return hit;
  const n = tf.srcFirst ? tf.srcFirst.length : 0;
  const out = new Float64Array(n);
  for (let k = 0; k < n; k++) out[k] = (tf.srcFirst[k] + tf.srcLast[k] + 1) / 2;
  _centreCache.set(tf, out);
  return out;
}

const $ = (id) => document.getElementById(id);
const DAY = 86400000;

// ─────────────────────── parameter descriptors ───────────────────────
// A `bool` descriptor is an on/off select over a boolean config value.
const onOff = (on = "On", off = "Off") => [["on", on], ["off", off]];
const EXEC_PARAMS = [
  { key: "contracts", label: "Contracts", type: "int", min: 1, max: 20, step: 1, default: 8,
    hint: "Up to 20 MNQ. Capped by 'Max contracts' below." },
  { key: "maxContracts", label: "Max contracts (firm cap)", type: "int", min: 1, max: 20, step: 1, default: 20,
    hint: "The account's per-position limit. Bounds both fixed and risk sizing." },
  { key: "slAtrMult", label: "Stop (× ATR)", type: "float", log: true, min: 0.25, max: 1000, step: 0.25, default: 2,
    hint: "Strategies that exit on their own signals ship with 1000 (no stop)." },
  { key: "tpMode", label: "Target set by", type: "select", default: "atr",
    options: [["atr", "ATR multiple"], ["rr", "Reward : risk (× the stop)"]] },
  { key: "tpAtrMult", label: "Target (× ATR)", type: "float", log: true, min: 0.25, max: 1000, step: 0.25, default: 12,
    hint: "1000 = no target, so the strategy's own exit decides." },
  { key: "tpRR", label: "Target (× stop, R:R mode)", type: "float", min: 0.1, max: 30, step: 0.1, default: 1.2 },
  { key: "tpMaxUsd", label: "Target at most $ on the position (0 = off)", type: "int", min: 0, max: 10000, step: 25, default: 0,
    hint: "Caps the target's distance at this many dollars for the size traded. The $1,250 MACD fade uses $600: 75 points at 4 lots." },
  { key: "maxBarsInTrade", label: "Time stop (bars)", type: "int", min: 0, max: 2000, step: 1, default: 0, hint: "0 = off" },
  { key: "staleBars", label: "Stale exit after (bars, 0 = off)", type: "int", min: 0, max: 500, step: 1, default: 0,
    hint: "Leave at the next open once a trade has run this many signal bars without ever being the distance below in its favour. The $1,250 bot's 40-minute exit is 20 two-minute bars at 1 ATR." },
  { key: "staleMfeAtr", label: "Stale exit unless (× ATR in favour)", type: "float", min: 0.05, max: 10, step: 0.05, default: 1 },
  { key: "flipOnOpposite", label: "Close on opposite signal", type: "select", bool: true, default: "on", options: onOff("Yes — and reverse", "No — hold"),
    hint: "Off for signals that are a persistent state rather than an event, which would otherwise thrash." },
  { key: "cooldownAfterStopMins", label: "After a stop, wait (mins)", type: "int", min: 0, max: 600, step: 5, default: 0,
    hint: "No re-entry in the same direction for this long after a stop-out. 0 = off." },
  { key: "sameBarReentry", label: "Re-enter on the exit bar", type: "select", bool: true, default: "off", options: onOff(),
    hint: "NOT tradeable — the re-entry fills at the bar's open, before the exit. Only to reproduce other tooling." },
  { key: "commissionModel", label: "Commission model", type: "select", default: "per-contract",
    options: [["per-contract", "Per contract (realistic)"], ["flat", "Flat per trade (legacy)"]],
    hint: "Legacy lite_backtester runs used flat $5/trade, which understates cost ~2-3× at 8-10 lots." },
  { key: "commissionPerSide", label: "Commission $/side/contract", type: "float", min: 0, max: 3, step: 0.05, default: 0.75 },
  { key: "commissionFlat", label: "Flat commission $/trade", type: "float", min: 0, max: 30, step: 0.5, default: 5 },
  { key: "slippageTicks", label: "Slippage (ticks/side)", type: "float", min: 0, max: 4, step: 0.25, default: 0 },
  { key: "sizingMode", label: "Position sizing", type: "select", default: "fixed",
    options: [["fixed", "Fixed contracts"], ["risk", "Constant $ risk per trade"]],
    hint: "MNQ's ATR ran ~6 pts in 2019 and ~28 in 2026. Fixed size means one stop cost 11% of the drawdown then and 52% now." },
  { key: "riskDollars", label: "Risk per trade $ (risk mode)", type: "int", min: 50, max: 1500, step: 25, default: 400 },
  // The engine's platform-side caps. Unlike the rules' daily stops, which only
  // block NEW entries, these close the open trade on realised + open P&L.
  { key: "dayProfitStopUsd", label: "Hard daily profit cap $ (0 = off)", type: "int", min: 0, max: 10000, step: 50, default: 0,
    hint: "Closes the open trade the moment the day is up this much, as a platform profit stop does. At half the target ($1,500 on $3,000) no day can break the consistency cap, so a window passes at the target instead of having to dilute one big day." },
  { key: "dayLossStopUsd", label: "Hard daily loss cap $ (0 = off)", type: "int", min: 0, max: 10000, step: 50, default: 0,
    hint: "Closes the open trade the moment the day is down this much -- a daily loss limit enforced on live P&L, as platforms do. The rules' 'Firm daily loss limit' only stops new entries." },
  { key: "dayLossStopMode", label: "Hard loss cap fills", type: "select", default: "price",
    options: [["price", "At the stop price (a gap fills worse)"], ["exact", "Exactly at the cap (platform liquidation)"]] },
  // Scale-in: a fraction at the signal, the rest once price moves the right way.
  { key: "scaleInFrac", label: "Scale-in: share at entry (0 = off)", type: "float", min: 0, max: 0.9, step: 0.05, default: 0,
    hint: "e.g. 0.5 = half at the signal, half once price has moved the trigger distance in the trade's favour." },
  { key: "scaleInTrigger", label: "Scale-in: add after (× ATR in favour)", type: "float", min: 0, max: 5, step: 0.05, default: 0.25 },
  { key: "scaleInWindowBars", label: "Scale-in: give up after (bars)", type: "int", min: 1, max: 500, step: 1, default: 10 },
  { key: "scaleInOrder", label: "Scale-in vs bracket, same bar", type: "select", default: "before",
    options: [["before", "Add first"], ["after", "Bracket first (pessimistic)"]] },
  { key: "scaleInSlipTicks", label: "Scale-in: extra slippage (ticks)", type: "float", min: 0, max: 8, step: 0.25, default: 0 },
  // The instrument. The data is MNQ; NQ is the same index at 10x the point value.
  { key: "pointValue", label: "Point value $ (MNQ 2, NQ 20)", type: "float", min: 0.5, max: 50, step: 0.5, default: 2 },
  { key: "tickSize", label: "Tick size (points)", type: "float", min: 0.25, max: 1, step: 0.25, default: 0.25 },
];

// How a signal becomes a position, and what a 1-minute bar cannot say -- the
// engine's order model and intrabar options (src/engine.mjs DEFAULT_EXEC). The
// "(old)" choices reproduce the engine before these were made explicit.
const ORDER_PARAMS = [
  { key: "entryType", label: "Entry order", type: "select", default: "market",
    options: [["market", "Market, at the next open"], ["stop", "Stop beyond the next open (the bot's)"], ["limit", "Limit back into the move"]],
    hint: "Stop: rests 'trigger' x ATR beyond the open of the bar after the signal, working from the bar after that, so only breakouts that follow through fill. donchian_shipped runs the bot's stop." },
  { key: "entryTriggerAtr", label: "Stop entry: trigger (× ATR)", type: "float", min: 0, max: 3, step: 0.05, default: 0.15 },
  { key: "entryLimitAtr", label: "Limit entry: offset (× ATR)", type: "float", min: 0, max: 5, step: 0.05, default: 0.25 },
  { key: "entryWindowBars", label: "Entry order works for (bars)", type: "int", min: 1, max: 200, step: 1, default: 10 },
  { key: "entryRefused", label: "A stop the open already passed", type: "select", default: "limit",
    options: [["limit", "Rests as a limit at the same price (the bot)"], ["optimistic", "Fills anyway (not achievable)"]],
    hint: "A platform refuses a stop on the wrong side of the market -- 40.8% of the Donchian bot's arms." },
  { key: "cancelOpposite", label: "Opposite signal cancels the order", type: "select", bool: true, default: "on", options: onOff() },
  { key: "tpFromFill", label: "Stop/limit entry: target from", type: "select", bool: true, default: "off",
    options: [["off", "The order's reference open"], ["on", "The fill price"]] },
  { key: "exitFirst", label: "Exits decided at a close fill", type: "select", bool: true, default: "on",
    options: [["on", "At the next open, first"], ["off", "After that bar's stop / target (old)"]],
    hint: "A flip, exit signal or time stop is decided on the closed bar and fills at the next open -- before that bar can touch the stop or target." },
  { key: "entryBarExits", label: "Entry bar can stop / target it", type: "select", bool: true, default: "on",
    options: [["on", "Yes -- the whole bar follows an open fill"], ["off", "No (old)"]] },
  { key: "sameBarTie", label: "Stop and target in one bar", type: "select", default: "stop",
    options: [["stop", "Stop first (pessimistic)"], ["target", "Target first"]] },
  { key: "tpGapFill", label: "Open gaps through the target", type: "select", default: "open",
    options: [["open", "Fills at the open"], ["level", "Fills at the target (old)"]] },
  { key: "entryGapFill", label: "Open gaps through an entry order", type: "select", default: "open",
    options: [["open", "Fills at the open"], ["level", "Fills at its price (old)"]] },
  { key: "fillBarStop", label: "Resting fill bar: stop counts if", type: "select", default: "touch",
    options: [["touch", "Touched (pessimistic)"], ["close", "Closed beyond"]] },
  { key: "limitFillTp", label: "Limit fill bar: target counts if", type: "select", default: "high",
    options: [["high", "Touched"], ["close", "Closed beyond"]] },
  { key: "sessionEndFlat", label: "A session that closes early", type: "select", default: "close",
    options: [["close", "Flattens at its last bar"], ["none", "Carries over (old)"]] },
  { key: "capEndsDay", label: "A fired platform cap ends the day", type: "select", bool: true, default: "on", options: onOff("Yes", "No (old)") },
  { key: "dayBreakerUsd", label: "Engine day breaker $ (0 = off)", type: "int", min: 0, max: 5000, step: 50, default: 0,
    hint: "No new orders, and working ones cancelled, once the day's realised P&L is this far down -- where the bot applies it. The rules' 'Your daily breaker' is the post-hoc version." },
  { key: "dayProfitBlockUsd", label: "Engine profit block $ (0 = off)", type: "int", min: 0, max: 10000, step: 50, default: 0 },
  { key: "dayMaxWins", label: "Day done after this many wins (0 = off)", type: "int", min: 0, max: 20, step: 1, default: 0,
    hint: "No new orders, and working ones cancelled, once the day has had this many winning trades, counted by net P&L." },
  { key: "dayMaxLosses", label: "Day done after this many losses (0 = off)", type: "int", min: 0, max: 20, step: 1, default: 0 },
  { key: "scaleOutFrac", label: "Scale-out: share banked (0 = off)", type: "float", min: 0, max: 0.9, step: 0.05, default: 0,
    hint: "Banks this share once price is the distance below in favour; the rest runs to the target with the stop unchanged." },
  { key: "scaleOutAtr", label: "Scale-out at (× ATR in favour)", type: "float", min: 0.1, max: 20, step: 0.1, default: 1 },
  { key: "flipOnAnySignal", label: "A same-way signal re-enters", type: "select", bool: true, default: "off", options: onOff(),
    hint: "Closes and re-enters on every new signal, for books whose trade is one signal-to-signal segment." },
];

// Funded stage. No consistency requirement here — a payout is unlocked by
// accumulating winning days worth more than a threshold.
const FUNDED_PARAMS = [
  { key: "winDayThreshold", label: "Winning day needs $", type: "int", min: 0, max: 2000, step: 25, default: 150 },
  { key: "winDaysRequired", label: "Winning days per payout", type: "int", min: 1, max: 30, step: 1, default: 5 },
  { key: "horizonDays", label: "Follow account for (days)", type: "int", min: 30, max: 730, step: 30, default: 180 },
  { key: "profitSplit", label: "Profit split %", type: "int", min: 10, max: 100, step: 5, default: 100,
    hint: "Assumed — set to your firm's actual split." },
  { key: "maxPayout", label: "Payout cap $ (0 = none)", type: "int", min: 0, max: 20000, step: 250, default: 0,
    hint: "Assumed — many firms cap early withdrawals." },
  { key: "minBuffer", label: "Profit that must stay in $", type: "int", min: 0, max: 5000, step: 100, default: 0,
    hint: "Assumed — some firms require a buffer above the starting balance." },
  { key: "resetWinDaysAfterPayout", label: "Winning days reset after a payout", type: "select", bool: true, default: "on", options: onOff("Yes", "No") },
];

// Signal gates, applied to any strategy. Defaults are off; the hints carry what
// the 198M-simulation filter search actually measured for each dimension.
const FILTER_PARAMS = [
  { key: "startCt", label: "Trade from (CT)", type: "time", min: 0, max: 1439, step: 5, default: 0, group: "Filters",
    hint: "Measured best-worst-half by window: RTH 08:30-15:00 36.2%, morning 35.4%, unrestricted 32.0%, afternoon 29.4%, late 12:30-15:00 only 20.9%." },
  { key: "endCt", label: "Trade until (CT)", type: "time", min: 0, max: 1440, step: 5, default: 1440, group: "Filters" },
  { key: "adxMin", label: "ADX minimum (0 = off)", type: "int", min: 0, max: 60, step: 1, default: 0, group: "Filters",
    hint: "adx>35 measured 35.4%, versus 34.2% with no regime gate at all." },
  { key: "adxMax", label: "ADX maximum (0 = off)", type: "int", min: 0, max: 60, step: 1, default: 0, group: "Filters" },
  { key: "effMin", label: "Efficiency ratio min", type: "float", min: 0, max: 1, step: 0.05, default: 0, group: "Filters",
    hint: "Kaufman ratio: net move / total path. 1 = a straight line, 0 = pure chop. The best single gate found — eff>0.5 scored 36.2%." },
  { key: "effMax", label: "Efficiency ratio max", type: "float", min: 0, max: 1, step: 0.05, default: 0, group: "Filters" },
  { key: "volMin", label: "ATR / its average, min", type: "float", min: 0, max: 3, step: 0.1, default: 0, group: "Filters" },
  { key: "volMax", label: "ATR / its average, max", type: "float", min: 0, max: 3, step: 0.1, default: 0, group: "Filters",
    hint: "Capping volatility HURT badly (25.1%) — it removes the dollar throughput needed to reach the target." },
  { key: "chopMin", label: "Choppiness min", type: "int", min: 0, max: 100, step: 1, default: 0, group: "Filters" },
  { key: "chopMax", label: "Choppiness max", type: "int", min: 0, max: 100, step: 1, default: 0, group: "Filters" },
  { key: "bwMin", label: "Bollinger bandwidth min", type: "float", min: 0, max: 0.1, step: 0.0005, default: 0, group: "Filters",
    hint: "(upper - lower) / middle of 2-sigma bands. A minimum skips squeezes; a maximum trades only them." },
  { key: "bwMax", label: "Bollinger bandwidth max", type: "float", min: 0, max: 0.1, step: 0.0005, default: 0, group: "Filters" },
  // The gate indicators' own periods, on the signal timeframe's bars.
  { key: "adxPeriod", label: "Filter ADX period", type: "int", min: 2, max: 100, step: 1, default: 14, group: "Filters" },
  { key: "atrPeriod", label: "Filter ATR period", type: "int", min: 2, max: 100, step: 1, default: 14, group: "Filters" },
  { key: "volMaPeriod", label: "ATR average length", type: "int", min: 2, max: 500, step: 1, default: 60, group: "Filters" },
  { key: "effPeriod", label: "Efficiency ratio period", type: "int", min: 2, max: 200, step: 1, default: 20, group: "Filters" },
  { key: "chopPeriod", label: "Choppiness period", type: "int", min: 2, max: 100, step: 1, default: 14, group: "Filters" },
  { key: "bwPeriod", label: "Bollinger period", type: "int", min: 2, max: 200, step: 1, default: 20, group: "Filters" },
];

const SESSION_PARAMS = [
  { key: "intradayOnly", label: "No overnight positions", type: "select", bool: true, default: "on",
    options: [["on", "Enforced — flat by deadline"], ["off", "Allow overnight holds"]],
    hint: "Most funded accounts require this. It truncates long-running winners, so it changes results a lot." },
  { key: "flattenCt", label: "Flatten by (CT)", type: "time", min: 0, max: 1439, step: 5, default: 15 * 60 + 5 },
  { key: "reopenCt", label: "Resume from (CT)", type: "time", min: 0, max: 1439, step: 5, default: 17 * 60 },
  { key: "noEntryMinsBeforeFlat", label: "No new entries (mins before flat)", type: "int", min: 0, max: 240, step: 5, default: 0,
    hint: "Entering minutes before the deadline pays commission for a trade that cannot develop." },
  { key: "newsRule", label: "Red-folder news", type: "select", default: "off",
    options: [["off", "Trade through it"], ["noentry", "No new trades around it"], ["flat", "Flat around it"]],
    hint: "ForexFactory's red-folder US releases, at the times the agencies published them: the jobs report, CPI, PPI, retail sales, advance GDP, PCE, the FOMC decision, its press conference and minutes. 'No new trades' opens nothing in the window and holds what is open; 'Flat' also closes it at the window's first bar. A bar that touches the window counts, so on 5-minute bars the rule acts up to a bar early." },
  { key: "newsBeforeMin", label: "News: minutes before", type: "int", min: 0, max: 120, step: 1, default: 5 },
  { key: "newsAfterMin", label: "News: minutes after", type: "int", min: 0, max: 120, step: 1, default: 5 },
];

const RULES_PARAMS = [
  { key: "profitTarget", label: "Profit target $", type: "int", min: 500, max: 20000, step: 100, default: 3000 },
  { key: "trailingDD", label: "Trailing drawdown $", type: "int", min: 250, max: 10000, step: 50, default: 2000 },
  { key: "trailingMode", label: "Drawdown trails on", type: "select", default: "eod",
    options: [["eod", "Daily closes (lenient)"], ["intraday", "Intraday peak (strict)"]],
    hint: "EOD trailing means an intraday spike you give back before the close does not tighten your floor." },
  { key: "lockAtBreakeven", label: "Floor locks at breakeven", type: "select", bool: true, default: "on", options: onOff("Yes — once the peak reaches the drawdown", "No — trails for ever"),
    hint: "Most firms stop trailing once the floor reaches the starting balance." },
  { key: "evaluateOn", label: "Breach measured on", type: "select", default: "realized",
    options: [["realized", "Realised P&L only"], ["intraday", "Open equity (per-trade MAE)"]],
    hint: "Real firms breach on live equity. 'Open equity' checks each trade's worst excursion, pessimistically ordered." },
  { key: "dailyLossLimit", label: "Firm daily loss limit $", type: "int", min: 0, max: 5000, step: 50, default: 1000,
    hint: "Soft lockout — stop for the session, resume next day. Never fails the account." },
  { key: "dailyProfitStop", label: "Daily profit stop $", type: "int", min: 0, max: 5000, step: 50, default: 1500,
    hint: "Stops NEW entries once the day's realised P&L reaches this. A trade already running is not closed, so one trade can make far more -- and the consistency rule then raises what the window needs. To cap the day itself, use 'Hard daily profit cap' under Execution." },
  { key: "circuitBreaker", label: "Your daily breaker $", type: "int", min: 0, max: 2000, step: 25, default: 150,
    hint: "Your own tighter stop. The single biggest pass-rate lever in this project's testing. 0 = off." },
  { key: "consistencyPct", label: "Consistency cap % (0 = off)", type: "int", min: 0, max: 100, step: 5, default: 50,
    hint: "No single day may exceed this share of total profit. A day counts at its net P&L, so the window must reach max(target, best day / cap): a $12,000 day at 50% means $24,000 before it can pass." },
  { key: "consistencyGatesPass", label: "Consistency blocks the pass", type: "select", bool: true, default: "on",
    options: [["on", "Yes — must dilute first"], ["off", "No — pass on target"]],
    hint: "The evaluation enforces this: reaching the target on one oversized day does not pass, the window must keep trading until the best day is under the cap. The equity panel draws what that raises the target to. Payouts have no consistency rule — they gate on winning days instead." },
  { key: "minTradingDays", label: "Min trading days", type: "int", min: 0, max: 30, step: 1, default: 0 },
  { key: "windowDays", label: "Window length (days)", type: "int", min: 5, max: 90, step: 1, default: 30 },
];

// ─────────────────────────────── state ───────────────────────────────
const S = {
  meta: null,
  strategyList: [],
  strategyTable: { rows: [] },   // measured rates, for the picker
  strategyDesc: null,
  strategyMod: null,
  params: {},
  exec: { ...DEFAULT_EXEC },
  rules: { ...DEFAULT_RULES },
  funded: {},
  filter: { ...NO_FILTER },
  eval: DEFAULT_EVAL,  // which evaluation's rules (src/evals.mjs)
  studies: [],         // indicators added to the chart (src/studies.mjs), some gating entries
  tv: [],              // Tradovate indicators on the chart (tradovate/mock/)
  editRight: false,    // split: the Indicators tab edits the right-hand chart's own
  tvLib: null,         // what can be added, and the tools they run on
  tvFocus: true,       // the chart given over to them: no trades, equity or daily panes
  htfDraw: "smooth",   // a longer-timeframe study drawn smooth (closed bars joined), live (forming bar) or as steps (a view preference)
  showSignals: false,  // mark every signal bar, entered or not (a view preference)
  showNews: true,      // mark red-folder releases (a view preference)
  why: null,           // the entry explained: { ts: its signal bar's open time }
  whyFolded: false,    // its card folded to the summary
  windowStart: null,
  blob: null,        // parsed window bars
  blobUrl: "",       // the request they came from
  winStartLocal: 0,  // index of the window start inside the blob
  winEndLocal: 0,    // index of the first bar at or after the window end
  tailMin: DEFAULT_TAIL_MIN,   // bars loaded past the window end, so its last trade can finish
  chart: null,
  nav: null,
  sweep: null,       // last full-history sweep result
  sweepStale: false, // params changed since that sweep ran
  sweeping: false,
  sweepTimer: 0,
  lastSweepKey: "",
  failedSweepKey: "", // settings the last sweep failed on, so they are not retried for ever
  chartTf: 0,         // the candle size picked in the toolbar, 0 for Auto
  zoom: "window",     // the view picked in the toolbar: day, week or window
  tab: null,          // the sidebar's open tab
  changedOnly: false, // Settings shows only what differs from the defaults
  run: null,          // the current settings' finished run (public/ui.mjs runRecord)
  runs: [],           // recent runs, newest first
  baseline: null,     // the run pinned to compare against
  booted: false,
};

// ───────────────────────── binary window parsing ─────────────────────────
function parseWindowBlob(ab) {
  const dv = new DataView(ab);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== "MNQW") throw new Error("bad window blob");
  const n = dv.getUint32(8, true);
  const startIdx = dv.getUint32(12, true);
  let off = 16;
  const f64 = (c) => { const a = new Float64Array(ab, off, c); off += c * 8; return a; };
  const f32 = (c) => { const a = new Float32Array(ab, off, c); off += c * 4; return a; };
  const i32 = (c) => { const a = new Int32Array(ab, off, c); off += c * 4; return a; };
  const i16 = (c) => { const a = new Int16Array(ab, off, c); off += c * 2; return a; };
  return {
    ts: f64(n), open: f32(n), high: f32(n), low: f32(n),
    close: f32(n), volume: f32(n), tday: i32(n), ctMin: i16(n),
    count: n, startIdx,
  };
}

// ─────────────────────────── sidebar rendering ───────────────────────────
// Minutes-of-day, shown as HH:MM so the control reads like the rule it encodes.
const hhmm = (v) => `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;

// `base`, when given, is what the setting starts from: a change from it is marked,
// and the ↺ beside the label goes back to it.
function buildParamControl(d, value, onChange, base) {
  const wrap = document.createElement("div");
  wrap.className = "param";
  wrap.dataset.find = `${d.label} ${d.key} ${d.hint || ""}`.toLowerCase();

  const head = document.createElement("div");
  head.className = "param-head";
  const lab = document.createElement("label");
  lab.textContent = d.label;
  head.appendChild(lab);

  let show = () => {};     // put a value on the control
  const changed = (v) => {
    onChange(v);
    if (base === undefined) return;
    wrap.classList.toggle("changed", v !== base);
    paintChanged();
  };
  if (base !== undefined) {
    wrap.classList.toggle("changed", value !== base);
    const text = d.options ? (d.options.find(([v]) => v === base) || [0, base])[1] : d.type === "time" ? hhmm(base) : base;
    const back = document.createElement("button");
    back.className = "param-back";
    back.textContent = "↺";
    back.title = `Back to the default: ${text}`;
    back.onclick = () => { show(base); changed(base); };
    head.appendChild(back);
  }

  if (d.type === "select") {
    wrap.appendChild(head);
    const sel = document.createElement("select");
    for (const [v, t] of d.options) {
      const o = document.createElement("option");
      o.value = v; o.textContent = t;
      if (v === value) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => changed(sel.value));
    show = (v) => { sel.value = v; };
    wrap.appendChild(sel);
  } else if (d.type === "time") {
    const val = document.createElement("span");
    val.className = "param-val";
    val.style.width = "62px";
    val.textContent = hhmm(value);
    head.appendChild(val);
    wrap.appendChild(head);

    const rng = document.createElement("input");
    rng.type = "range";
    rng.min = d.min; rng.max = d.max; rng.step = d.step; rng.value = value;
    wrap.appendChild(rng);
    show = (v) => { rng.value = v; val.textContent = hhmm(v); };
    rng.addEventListener("input", () => {
      const v = Number(rng.value);
      val.textContent = hhmm(v);
      changed(v);
    });
  } else if (d.type === "text") {
    wrap.appendChild(head);
    const box = document.createElement("input");
    box.type = "text";
    box.value = value ?? "";
    box.addEventListener("change", () => changed(box.value));
    show = (v) => { box.value = v ?? ""; };
    wrap.appendChild(box);
  } else {
    const num = document.createElement("input");
    num.type = "number";
    num.className = "param-val";
    num.value = value;
    num.min = d.min; num.max = d.max; num.step = d.step;
    head.appendChild(num);
    wrap.appendChild(head);

    const rng = document.createElement("input");
    rng.type = "range";
    if (d.log) { rng.min = 0; rng.max = LOG_TRACK; rng.step = 1; }
    else { rng.min = d.min; rng.max = d.max; rng.step = d.step; }
    const track = (v) => (d.log ? logPosition(v, d) : v);
    rng.value = track(value);
    wrap.appendChild(rng);

    show = (v) => { rng.value = track(v); num.value = v; };
    const emit = (raw) => {
      let v = Number(raw);
      if (!Number.isFinite(v)) return;
      v = Math.min(d.max, Math.max(d.min, v));
      if (d.type === "int") v = Math.round(v);
      show(v);
      changed(v);
    };
    rng.addEventListener("input", () => emit(d.log ? logValue(Number(rng.value), d) : rng.value));
    num.addEventListener("change", () => emit(num.value));
  }

  if (d.hint) {
    const h = document.createElement("div");
    h.className = "hint";
    h.textContent = d.hint;
    wrap.appendChild(h);
  }
  return wrap;
}

// Which groups are folded is a preference, kept across strategies and visits.
const FOLDED = (() => { try { return JSON.parse(localStorage.getItem("mnq.folded") || "{}"); } catch { return {}; } })();
function buildGroup(title, collapsed = false) {
  const g = document.createElement("div");
  g.className = "group" + ((title in FOLDED ? FOLDED[title] : collapsed) ? " collapsed" : "");
  const head = document.createElement("div");
  head.className = "group-head";
  head.innerHTML = `<span class="group-title">${title}</span><span class="group-changed"></span><span class="group-caret">▼</span>`;
  head.addEventListener("click", () => {
    FOLDED[title] = g.classList.toggle("collapsed");
    try { saveLocal("mnq.folded", JSON.stringify(FOLDED)); } catch { /* private mode */ }
  });
  const body = document.createElement("div");
  body.className = "group-body";
  g.appendChild(head); g.appendChild(body);
  g.body = body;
  return g;
}

// The sidebar has three tabs, because results and settings answer different
// questions: what happened, and what to try next. Results come first. The top bar and
// the line under the navigator stay in view whichever is open, and they carry the
// numbers to watch while a setting moves.
// How many settings differ from the strategy's own, by group and in all.
function paintChanged() {
  let total = 0;
  for (const g of $("paneSettings").querySelectorAll(".group")) {
    const n = g.querySelectorAll(".param.changed").length;
    g.querySelector(".group-changed").textContent = n || "";
    total += n;
  }
  $("changedCount").textContent = total ? ` ${total}` : "";
  if (S.changedOnly) filterSettings();
}
// Every chart's on screen, counted together.
const paintIndicatorCount = () => { const n = drawnSets().reduce((a, s) => a + s.studies.length + s.tv.length, 0); $("indicatorCount").textContent = n ? ` ${n}` : ""; };

// Narrow the settings to what the search names, or to what has changed. A match in a
// folded group shows while the filter is on; the folding itself is left as it was.
function filterSettings() {
  const words = $("setSearch").value.toLowerCase().split(/\s+/).filter(Boolean), pane = $("paneSettings");
  const on = words.length > 0 || S.changedOnly;
  let hits = 0;
  for (const g of pane.querySelectorAll(".group")) {
    const title = g.querySelector(".group-title").textContent.toLowerCase();
    let any = 0;
    for (const p of g.querySelectorAll(".param")) {
      const found = words.every((w) => title.includes(w) || p.dataset.find.includes(w));
      const show = found && (!S.changedOnly || p.classList.contains("changed"));
      p.classList.toggle("nomatch", !show);
      if (show) any++;
    }
    g.classList.toggle("nomatch", on && !any);
    hits += any;
  }
  pane.classList.toggle("filtering", on);
  $("setNone").classList.toggle("hidden", !on || hits > 0);
  $("setNone").textContent = S.changedOnly && !words.length ? "Nothing changed: these are the strategy's defaults." : "Nothing matches.";
}

const sideScroll = {};    // each tab keeps its place
function showTab(tab) {
  const panes = $("sidePanes");
  if (S.tab) sideScroll[S.tab] = panes.scrollTop;
  S.tab = tab;
  for (const b of $("sideTabs").querySelectorAll("button")) { const on = b.dataset.tab === tab; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); }
  for (const p of panes.querySelectorAll(".sidepane")) p.classList.toggle("on", p.dataset.tab === tab);
  panes.scrollTop = sideScroll[tab] || 0;
  try { saveLocal("mnq.tab", tab); } catch { /* private mode */ }
}

function renderSidebar() {
  const host = $("paneResults"), settings = $("paneSettings"), indicators = $("paneIndicators"), base = baseConfig();
  host.innerHTML = ""; settings.innerHTML = ""; indicators.innerHTML = "";

  // Live results first — it is what you watch while dragging a slider.
  const gStats = buildGroup("This window");
  gStats.body.innerHTML = `<div class="statgrid" id="statGrid"></div>`;
  host.appendChild(gStats);

  // …and the same view across every window in the dataset. One window is an
  // anecdote; this panel is the distribution the anecdote was drawn from.
  const gSweep = buildGroup("All windows");
  gSweep.body.innerHTML = `<div id="sweepPanel"></div>`;
  host.appendChild(gSweep);

  // What this run gained on the pinned one, and the runs before it.
  const gRuns = buildGroup("Compare runs");
  gRuns.body.innerHTML = `<div id="runsPanel"></div>`;
  host.appendChild(gRuns);

  // Every signal in the window, taken or blocked by a rule: click one to zoom to it.
  const gTrades = buildGroup("Trades in this window", true);
  gTrades.querySelector(".group-title").insertAdjacentHTML("beforeend", `<span id="tradeCount"></span>`);
  gTrades.body.innerHTML = `<div id="tradeTable"></div>`;
  host.appendChild(gTrades);

  const gBreak = buildGroup("P&L by hour and weekday", true);
  gBreak.body.innerHTML = `<div id="breakPanel"></div>`;
  host.appendChild(gBreak);

  // How the book's trades did in each state of every indicator added below.
  const gEdge = buildGroup("Indicator edge");
  gEdge.body.innerHTML = `<div id="edgePanel"></div>`;
  host.appendChild(gEdge);

  // Passing the evaluation is a gate, not the goal — this is what the same book
  // would actually pay out once funded.
  const gFund = buildGroup("Funded stage — payouts");
  gFund.body.innerHTML = `<div id="fundedPanel"></div>`;
  host.appendChild(gFund);

  // A plain chart has no results: what it is for takes their place (the rest stay built, hidden,
  // so nothing that paints them has to ask).
  const plain = plainChart();
  host.classList.toggle("plain", plain);
  if (plain) {
    const gPlain = buildGroup("Plain chart");
    gPlain.classList.add("plainnote");
    gPlain.body.innerHTML = `<div class="hint">No strategy: no signals, no trades and nothing to sweep, just the price. ` +
      `Add your own under <b>Indicators</b>, studies and Tradovate indicators alike. Split the chart (◫) or pop one out (⧉) ` +
      `and each chart takes indicators of its own.</div>` +
      `<div class="hint">To see how a strategy's trades did in an indicator's states, or to gate its entries, pick that strategy: the indicators stay.</div>`;
    host.prepend(gPlain);
    const note = document.createElement("div");
    note.className = "hint setplain";
    note.textContent = "A plain chart takes no trades, so nothing here changes it but the window's length (Combine rules) and the signal timeframe: the one an indicator set to “The signal's” is read on.";
    settings.appendChild(note);
  }

  // Signal params, declared by the strategy itself.
  const sig = buildGroup("Signal");
  const tfDesc = {
    key: "timeframeMin", label: "Signal timeframe (min)", type: "int",
    min: 1, max: 60, step: 1, default: S.strategyDesc.timeframeMin,
    hint: "THIS is the one that changes results. Bars are rebuilt clock-aligned from the 1-minute source, and the indicators, the signals and the trades are all recomputed on them — donchian_shipped goes from 4,188 trades at 2m to 2,005 at 5m. The 'Candles' picker above the chart only changes how the price is drawn.",
  };
  for (const d of [tfDesc, ...(S.strategyDesc.params || [])]) {
    sig.body.appendChild(buildParamControl(d, S.params[d.key], (v) => {
      S.params[d.key] = v;
      // A longer lookback can need more history than the window loaded.
      onParamsChanged(d.key === "timeframeMin" || warmupGrew());
    }, base.params[d.key] ?? d.default));
  }
  settings.appendChild(sig);

  // Each chart's own: split, a switch says which one the tab edits.
  if (!S.split) S.editRight = false;
  if (!POP && S.split) indicators.appendChild(buildSetPick());
  const set = editSet();
  indicators.appendChild(buildStudiesGroup(set));
  indicators.appendChild(buildTvGroup(set));

  // One control per descriptor, bound to a config object. A `bool` descriptor
  // shows on/off but stores a boolean; a key the object lacks shows its default.
  const bind = (group, descs, obj, baseObj, after = () => onParamsChanged()) => {
    const shown = (o, d) => {
      const raw = o[d.key] ?? (d.bool ? d.default === "on" : d.default);
      return d.bool ? (raw ? "on" : "off") : raw;
    };
    for (const d of descs) {
      group.body.appendChild(buildParamControl(d, shown(obj, d), (v) => {
        obj[d.key] = d.bool ? v === "on" : v;
        after(d);
      }, shown(baseObj, d)));
    }
    settings.appendChild(group);
  };
  bind(buildGroup("Execution & costs"), EXEC_PARAMS, S.exec, base.exec);
  bind(buildGroup("Order model & intrabar"), ORDER_PARAMS, S.exec, base.exec, () => onParamsChanged(warmupGrew()));
  // An active filter, or a longer filter period, can need more warm-up.
  bind(buildGroup("Signal filters", true), FILTER_PARAMS, S.filter, base.filter, () => onParamsChanged(warmupGrew()));
  // Allowing overnight holds needs a longer warm-up (src/window.mjs).
  bind(buildGroup("Session rules"), SESSION_PARAMS, S.exec, base.exec, () => onParamsChanged(warmupGrew()));
  bind(buildGroup("Combine rules"), RULES_PARAMS, S.rules, base.rules,
       (d) => (d.key === "windowDays" ? loadWindow(S.windowStart) : onParamsChanged()));
  bind(buildGroup("Funded stage rules", true), FUNDED_PARAMS, S.funded, base.funded);
  paintChanged();
  filterSettings();
  paintIndicatorCount();

  paintSweepStats();
  paintFundedStats();
  paintBreakdown();
  paintEdge();
  paintRuns();
  if (lastResult) paintTrades(lastResult.replay);
}

// ─────────────────────────── each chart's indicators ───────────────────────────
// Every chart draws a set of its own: studies and Tradovate indicators. The main chart's is
// S.studies / S.tv. The run reads it (its gates, the indicator edge), the address bar carries
// it and the chart link reports it. The right-hand chart of a split and a pop-out each draw a
// set of their own, for looking only: they gate nothing, so every chart shows the same trades.
const MAIN_SET = {
  id: "main", gates: true,
  get studies() { return S.studies; }, set studies(v) { S.studies = v; },
  get tv() { return S.tv; }, set tv(v) { S.tv = v; },
};
const RIGHT_SET = { id: "right", gates: false, studies: [], tv: [] };
const POP_SET = { id: "pop", gates: false, studies: [], tv: [] };
// What the main chart draws: in a pop-out, its own set; the main window's set still runs there,
// for the gates, so its trades are the main window's.
const leftSet = () => (POP ? POP_SET : MAIN_SET);
const drawnSets = () => (POP ? [POP_SET] : S.split ? [MAIN_SET, RIGHT_SET] : [MAIN_SET]);
// What the Indicators tab edits.
const editSet = () => (POP ? POP_SET : S.split && S.editRight ? RIGHT_SET : MAIN_SET);
// Studies drawn but not run, whose warm-up the window must still load.
const lookStudies = () => drawnSets().filter((s) => s !== MAIN_SET).flatMap((s) => s.studies);

// The right-hand chart's set is remembered between visits. A pop-out's is kept in its own
// address (?pst=&ptv=), so reloading it brings them back and the main window's stay its own.
function saveSet(set) {
  if (set === MAIN_SET) { saveStudies(); saveTv(); return; }
  const list = tvConfig(set.tv);
  if (set === RIGHT_SET) { try { saveLocal("mnq.right", JSON.stringify({ studies: set.studies, tv: list })); } catch { /* private mode */ } return; }
  const q = new URLSearchParams(location.search);
  if (set.studies.length) q.set("pst", studiesToUrl(set.studies)); else q.delete("pst");
  if (list.length) q.set("ptv", tvToUrl(list)); else q.delete("ptv");
  history.replaceState(null, "", `${location.pathname}?${q}${location.hash}`);
}
// A set saved as {studies, tv}: the studies resolved and given ids, the indicators read afresh.
async function loadSet(set, { studies = [], tv = [] }) {
  set.studies = adoptStudies(studies.flatMap((st) => { try { return [{ ...resolveStudy(st), gate: "off" }]; } catch { return []; } }));
  set.tv = [];
  for (const c of tv) { try { set.tv.push(await tvMake(c)); } catch { /* the file has gone */ } }
}
// One of the sets changed. The main chart's can move the trades (a gate) and the warm-up; another
// chart's only what is drawn, and perhaps the warm-up.
function setChanged(set) {
  if (set === MAIN_SET) { studiesChanged(); return; }
  saveSet(set);
  paintIndicatorCount();
  if (warmupGrew()) loadWindow(S.windowStart); else repaint();
}
// The split's two sets, side by side in the Indicators tab.
function buildSetPick() {
  const g = document.createElement("div");
  g.className = "setpick";
  const name = (m) => (m ? `${m < 60 ? `${m} min` : `${m / 60} h`}` : "Auto");
  g.innerHTML = `<div class="seg" role="group" aria-label="Which chart's indicators">` +
    `<button data-set="main" class="${S.editRight ? "" : "on"}">Left · ${name(S.chartTf)}</button>` +
    `<button data-set="right" class="${S.editRight ? "on" : ""}">Right · ${name(S.chartTf2)}</button></div>` +
    `<div class="hint">${S.editRight
      ? "The right-hand chart's own indicators, for looking: they gate nothing, so both charts show the same trades."
      : "The left-hand chart's indicators. They are the ones that can gate the strategy, and the ones the link carries."}</div>`;
  g.querySelector(".seg").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b || (b.dataset.set === "right") === S.editRight) return;
    S.editRight = b.dataset.set === "right";
    renderSidebar();
  };
  return g;
}

// ─────────────────────────── indicator studies ───────────────────────────
// Indicators the person adds to the chart, beside the strategy's own: each on its
// own timeframe, drawn on the price pane or in a pane of its own, and optionally
// gating the strategy's entries (src/studies.mjs).
const STUDY_COLORS = ["#f0b429", "#c678dd", "#56b6c2", "#ff9e64", "#9ece6a", "#7aa2f7", "#e0af68", "#f7768e", "#2ac3de", "#bb9af7"];
const OPEN_STUDIES = new Set();      // cards shown expanded, this visit
let studySeq = 0;
const nextStudyId = (list) => { const used = new Set(list.map((s) => s.id)); let id; do id = `s${++studySeq}`; while (used.has(id)); return id; };
const nextColor = (list) => STUDY_COLORS.find((c) => !list.some((s) => s.color === c)) || STUDY_COLORS[list.length % STUDY_COLORS.length];
// Ids and colours for studies arriving from a URL, a saved layout or the chart
// link: kept when given (and unique), otherwise the next free ones.
function adoptStudies(list) {
  const out = [];
  for (const st of list) {
    const usedC = new Set(out.map((s) => s.color)), usedI = new Set(out.map((s) => s.id));
    const color = st.color || STUDY_COLORS.find((c) => !usedC.has(c)) || STUDY_COLORS[out.length % STUDY_COLORS.length];
    let id = st.id && !usedI.has(st.id) ? st.id : null;
    while (!id || usedI.has(id)) id = `s${++studySeq}`;
    out.push({ ...st, id, color });
  }
  return out;
}

function saveStudies() {
  try { saveLocal("mnq.studies", JSON.stringify(S.studies)); } catch { /* private mode */ }
}
function studiesChanged() {
  saveStudies();
  const n = S.studies.length, g = S.studies.filter(isGating).length;
  const badge = $("studyCount");
  if (badge) badge.textContent = n ? ` · ${n}${g ? ` (${g} gating)` : ""}` : "";
  paintIndicatorCount();
  onParamsChanged(warmupGrew());
}

function addStudy(type, set) {
  const st = { ...resolveStudy({ type, tf: 0 }), id: nextStudyId(set.studies), color: nextColor(set.studies) };
  set.studies.push(st);
  OPEN_STUDIES.add(st.id);
  renderSidebar();
  setChanged(set);
}

function buildStudiesGroup(set) {
  const g = buildGroup("Indicators");
  g.querySelector(".group-title").insertAdjacentHTML("beforeend", `<span id="studyCount"></span>`);
  const pick = document.createElement("select");
  pick.className = "st-pick";
  const groups = new Map();
  for (const [type, d] of Object.entries(STUDIES)) {
    if (!groups.has(d.group)) groups.set(d.group, []);
    groups.get(d.group).push(`<option value="${type}">${d.name}</option>`);
  }
  pick.innerHTML = `<option value="">＋ Add an indicator…</option>` +
    [...groups].map(([name, opts]) => `<optgroup label="${name}">${opts.join("")}</optgroup>`).join("");
  pick.onchange = () => { const v = pick.value; pick.value = ""; if (v) addStudy(v, set); };
  g.body.appendChild(pick);
  for (const st of set.studies) g.body.appendChild(buildStudyCard(st, set));
  // how a study on a longer timeframe than the candles is drawn (a view preference, not the trades)
  if (set.studies.some((st) => st.tf && st.tf > (S.params.timeframeMin || 1))) {
    const d = { key: "htfDraw", label: "Longer-timeframe lines", type: "select", options: [["smooth", "Smooth: closed bars joined, as that chart draws them"], ["live", "Live: each minute, as its bar forms"], ["steps", "Steps: what was known at each minute"]] };
    g.body.appendChild(buildParamControl(d, S.htfDraw, (v) => { S.htfDraw = v; try { saveLocal("mnq.htf", v); } catch { /* private mode */ } repaint(); }));
  }
  const h = document.createElement("div");
  h.className = "hint";
  const plain = S.strategyDesc && S.strategyDesc.chartOnly;
  h.textContent = !set.gates
    ? (set.studies.length ? "A study on a longer timeframe is read from its last CLOSED bar for gates and trades; it is drawn as that timeframe's own chart draws it, closed bars joined (live or as steps under Longer-timeframe lines)."
                          : "Add indicators to this chart. They are its own: the other chart keeps its own, and neither changes the trades.")
    : plain
      ? "A plain chart: add indicators to look at the price through them. To see how a strategy's trades did in their states, or to gate its entries, pick that strategy."
      : set.studies.length
        ? "A gate refuses entries only: a refused signal still closes an opposite position, so a gate never changes how a trade exits. A study on a longer timeframe is read from its last CLOSED bar for gates and trades; it is drawn as that timeframe's own chart draws it, closed bars joined (live or as steps under Longer-timeframe lines)."
        : "Add indicators to see them beside the strategy's, and in “Indicator edge” how its trades did in each of their states. Set a gate to trade only the states you pick.";
  g.body.appendChild(h);
  const n = set.studies.length, gn = set.studies.filter(isGating).length;
  g.querySelector("#studyCount").textContent = n ? ` · ${n}${gn ? ` (${gn} gating)` : ""}` : "";
  return g;
}

function buildStudyCard(st, set) {
  const D = STUDIES[st.type];
  const card = document.createElement("div");
  card.className = "st-card" + (OPEN_STUDIES.has(st.id) ? " open" : "") + (st.hidden ? " hidden-st" : "");
  const head = document.createElement("div");
  head.className = "st-head";
  head.innerHTML =
    `<input type="color" class="st-color" value="${st.color}" title="Colour">` +
    `<span class="st-name"></span><span class="st-gate" title="This indicator gates the strategy's entries">GATE</span>` +
    `<button class="st-btn st-eye" title="Hide or show it on the chart">${st.hidden ? "◌" : "●"}</button>` +
    `<button class="st-btn st-x" title="Remove">✕</button>`;
  const name = head.querySelector(".st-name"), gateBadge = head.querySelector(".st-gate");
  name.dataset.id = st.id;
  // Only the main chart's gate, and only when there is a strategy to gate.
  const gates = set.gates && !plainChart();
  const refreshHead = () => {
    name.textContent = studyLabel(st) + (st.tf ? "" : ` · ${S.params.timeframeMin}m`);
    name.title = `${D.name} — click to ${card.classList.contains("open") ? "close" : "edit"}`;
    gateBadge.style.display = gates && isGating(st) ? "" : "none";
  };
  refreshHead();
  name.onclick = () => {
    card.classList.toggle("open");
    if (card.classList.contains("open")) OPEN_STUDIES.add(st.id); else OPEN_STUDIES.delete(st.id);
    refreshHead();
  };
  head.querySelector(".st-color").oninput = (e) => { st.color = e.target.value; saveSet(set); repaint(); };
  head.querySelector(".st-eye").onclick = (e) => {
    st.hidden = !st.hidden;
    e.target.textContent = st.hidden ? "◌" : "●";
    card.classList.toggle("hidden-st", !!st.hidden);
    saveSet(set); repaint();
  };
  head.querySelector(".st-x").onclick = () => {
    set.studies = set.studies.filter((x) => x !== st);
    OPEN_STUDIES.delete(st.id);
    renderSidebar();
    setChanged(set);
  };
  card.appendChild(head);

  const body = document.createElement("div");
  body.className = "st-body";
  const sigTf = S.params.timeframeMin;
  const tfDesc = { key: "tf", label: "Timeframe", type: "select", default: "0",
                   options: [["0", `The signal's (${sigTf} min)`], ...STUDY_TFS.map((m) => [String(m), m < 60 ? `${m} min` : `${m / 60} hour${m > 60 ? "s" : ""}`])],
                   hint: "Its own bars, rebuilt clock-aligned from the 1-minute data." };
  body.appendChild(buildParamControl(tfDesc, String(st.tf || 0), (v) => { st.tf = Number(v); refreshHead(); setChanged(set); }));
  // A gate's wording quotes the study's levels, so it is rebuilt when they move.
  const gateSlot = document.createElement("div");
  const buildGate = () => {
    gateSlot.innerHTML = "";
    if (!gates) return;
    const desc = { key: "gate", label: "Gate the strategy's entries", type: "select", default: "off",
                   options: [["off", "Off — draw only"], ...D.gates.map((m) => [m, gateLabel(st.type, m, st.params)])] };
    gateSlot.appendChild(buildParamControl(desc, st.gate, (v) => { st.gate = v; refreshHead(); setChanged(set); }));
  };
  for (const d of D.params) {
    body.appendChild(buildParamControl(d, st.params[d.key], (v) => {
      st.params[d.key] = v;
      refreshHead();
      if (d.key === "lo" || d.key === "hi") buildGate();
      setChanged(set);
    }));
  }
  buildGate();
  body.appendChild(gateSlot);
  if (D.hint) { const h = document.createElement("div"); h.className = "hint"; h.textContent = D.hint; body.appendChild(h); }
  card.appendChild(body);
  return card;
}

// A study on "the signal's" timeframe names it, so its card follows that slider.
function refreshStudyNames() {
  const list = editSet().studies;
  for (const el of document.querySelectorAll(".st-name[data-id]")) {
    const st = list.find((x) => x.id === el.dataset.id);
    if (st && !st.tf) el.textContent = `${studyLabel(st)} · ${S.params.timeframeMin}m`;
  }
}

// The studies a chart draws (its set's): each computed on its own bars and placed on
// the 1-minute axis -- at bar centres, or as steps from each bar's close for a
// timeframe longer than the signal's.
function studyOverlays(res, list) {
  refreshStudyNames();
  const sigTf = S.params.timeframeMin || 1, out = [], gates = list === S.studies && !plainChart();
  for (const st of list) {
    const D = STUDIES[st.type];
    const { bars: sb, out: o, tf } = computeStudy(S.blob, st, sigTf, res.tf);
    // A longer timeframe is drawn (a view preference; gates and trades read closed bars):
    //   smooth  each closed bar's value at its close, joined, as that timeframe's own chart draws it
    //   live    each minute, the value while its bar forms (EMA, EMA cross, MACD; else smooth)
    //   steps   each closed bar's value held until the next closes: what was known at each minute
    // (live on every minute, whatever the signal's timeframe: it is only drawn)
    const one = studyBars(S.blob, 1);
    const live = tf > sigTf && S.htfDraw === "live" ? formingSeries(S.blob, st, 1, one) : null;
    const step = tf > sigTf && !live && S.htfDraw === "steps";
    const map = live ? { localIdx: centresOf(one), stride: 1 }
      : tf > sigTf ? { localIdx: Float64Array.from(sb.srcLast, (v) => v + 1), stride: tf, step }
      : { localIdx: centresOf(sb), stride: tf };
    const lv = D.levels ? D.levels(st.params) : null;
    const guides = D.pane === "sub" && lv ? [...new Set([lv.lo, lv.mid, lv.hi].filter((v) => v != null && Number.isFinite(v)))] : [];
    out.push({
      key: `st:${st.id}`, name: studyLabel(st) + (st.tf ? "" : ` · ${sigTf}m`), color: st.color, pane: D.pane, hidden: !!st.hidden,
      gateText: gates && isGating(st) ? gateLabel(st.type, st.gate, st.params) : "",
      lines: live ? live.lines : o.lines, lanes: o.lanes || null, map, range: D.range || null, auto: D.auto || null, guides,
    });
  }
  return out;
}

// ──────────────────────────── Tradovate indicators ─────────────────────────────
// An indicator written for Tradovate, run by the mock of its runtime (tradovate/
// mock/) on this chart's own bars, so it can be looked at and its settings tried
// before it goes to the platform. Nothing leaves this machine: the code is the file
// on disk, the bars are the window's, and it runs here in the page.
const TV_WARMUP_MIN = 21 * 1440;     // three weeks: a 10-session average, and a slow EMA settled
const TV_MINUTES = [1, 2, 3, 5, 10, 15, 30, 60];
const OPEN_TV = new Set();           // cards shown expanded, this visit
// Indicators drawn on any chart on screen need the warm-up. The main window's own, in a
// pop-out, are carried for its address but neither drawn nor run.
const tvWarmupMin = () => (drawnSets().some((s) => s.tv.length) ? TV_WARMUP_MIN : 0);
// Given over to them, the chart shows them alone: the main window's choice, for its own. A
// plain chart has nothing else to show, so its candles stay the ones picked.
const tvFocused = () => !POP && !plainChart() && S.tv.length > 0 && S.tvFocus;
let tvSeq = 0;                       // each one's own id, for its card: two charts may run the same file

// An indicator from its file, with `props` over its defaults. Read fresh each time.
async function tvMake({ name, minutes, props = {}, hidden = false }) {
  const r = await fetch(`/api/tradovate/source?name=${encodeURIComponent(name)}`), src = await r.json();
  if (!r.ok) throw new Error(src.error);
  const mod = loadIndicator(src.source, S.tvLib.tools), d0 = defaultProps(mod), set = {};
  for (const [k, v] of Object.entries(props)) {
    if (!(k in d0)) throw new Error(`${name} has no setting "${k}"`);
    set[k] = typeof v === "string" ? coerceLike(d0[k], v) : v;
  }
  return { uid: ++tvSeq, name, source: src.source, mod, minutes: Number(minutes) || src.minutes, props: { ...d0, ...set }, hidden, plot: plotters(mod), key: "" };
}

// Its bars, built clock-aligned from the window's 1-minute bars once per size.
const tvBarCache = new WeakMap();
function tvBars(minutes) {
  let byMin = tvBarCache.get(S.blob);
  if (!byMin) tvBarCache.set(S.blob, byMin = new Map());
  if (!byMin.has(minutes)) {
    const tf = resample(S.blob, minutes), n = tf.close.length, rows = new Array(n);
    for (let i = 0; i < n; i++) rows[i] = { ts: tf.ts[i], o: tf.open[i], h: tf.high[i], l: tf.low[i], c: tf.close[i], v: tf.volume[i], td: tf.tday[i], ct: tf.ctMin[i] };
    byMin.set(minutes, { tf, rows });
  }
  return byMin.get(minutes);
}

// Run it when its bars or settings have changed. Whether it survives a forming bar
// is checked once they stop changing: that pass is most of the cost of a setting, and
// a slider sends one every few milliseconds.
function tvRun(ind) {
  const key = `${S.blob.ts[0]}:${S.blob.count}:${ind.minutes}:${JSON.stringify(ind.props)}`;
  if (ind.key === key) return;
  const { tf, rows } = tvBars(ind.minutes), t0 = performance.now();
  const a = audit(ind.mod, ind.source, rows, { props: ind.props, minutes: ind.minutes, forming: false });
  tvRunMs = performance.now() - t0;
  ind.run = a.run; ind.problems = a.problems; ind.tf = tf; ind.key = key; ind.formingKey = "";
  const titles = ind.mod.plots || { value: { title: ind.name } };
  ind.lines = Object.entries(titles).filter(([, d]) => !d.displayOnly)
    .map(([f, d]) => ({ name: d.title, data: Float64Array.from(a.run.rows, (r) => (typeof r[f] === "number" ? r[f] : NaN)) }));
  tvPaintChecks(ind);
  clearTimeout(tvFormingTimer);
  tvFormingTimer = setTimeout(tvCheckForming, 500);
}

let tvFormingTimer = 0;
function tvCheckForming() {
  clearTimeout(tvFormingTimer);
  for (const ind of drawnSets().flatMap((s) => s.tv)) {
    if (!ind.key || ind.formingKey === ind.key) continue;
    const { rows } = tvBars(ind.minutes), problems = new Problems();
    formingProblems(ind.mod, rows.slice(Math.max(0, rows.length - 4000)), { props: ind.props, minutes: ind.minutes, problems });
    ind.problems = [...ind.problems, ...problems.list()];
    ind.formingKey = ind.key;
    tvPaintChecks(ind);
  }
  queuePostState();
}

// On the chart each one is a study, so panes, the crosshair and the price scale
// take it as they take any other; `tv` tells the chart to draw it through the mock.
function tvOverlays(list) {
  return list.map((ind) => {
    tvRun(ind);
    return { key: `tv:${ind.name}`, name: `${ind.name} · ${ind.minutes}m`, color: "#9fb3c8", pane: ind.mod.areaChoice === "new" ? "sub" : "price",
             hidden: ind.hidden, lines: ind.lines, map: { localIdx: centresOf(ind.tf), stride: ind.minutes }, tv: ind };
  });
}

// The window's first day, 08:15-15:15 CT: what an indicator is looked at on.
const tvDayView = () => (S.blob.count ? sessionView(S.blob, S.winStartLocal, 1) : null);
function tvShowDay() {
  const v = tvFocused() ? tvDayView() : null;
  if (v) S.chart.zoomTo(v[0], v[1]);
}

function saveTv() {
  try { saveLocal("mnq.tv", JSON.stringify({ focus: S.tvFocus, list: tvConfig() })); } catch { /* private mode */ }
}
// What identifies each one: its name, its bars, and the settings changed.
function tvConfig(list = S.tv) {
  return list.map((ind) => {
    const d0 = defaultProps(ind.mod), props = {};
    for (const [k, v] of Object.entries(ind.props)) if (v !== d0[k]) props[k] = v;
    return { name: ind.name, minutes: ind.minutes, props, ...(ind.hidden ? { hidden: true } : {}) };
  });
}
// The main chart's are re-run with the strategy (the focus can hide its trades); another
// chart's only need drawing again.
async function tvChanged({ day = false, set = MAIN_SET } = {}) {
  saveSet(set);
  renderSidebar();
  paintIndicatorCount();
  if (warmupGrew()) await loadWindow(S.windowStart);
  else if (set === MAIN_SET) recompute();
  else repaint();
  if (day && set === MAIN_SET) tvShowDay();
}
async function addTv(name, set) {
  if (set.tv.some((x) => x.name === name)) return;
  try {
    set.tv.push(await tvMake({ name }));
  } catch (e) { toast(`${name}: ${e.message}`, true); return; }
  OPEN_TV.add(name);
  await tvChanged({ day: true, set });
}

// Numbers get a slider's range from the indicator's own restrictions.
function tvParamDesc(key, spec) {
  const s = spec && typeof spec === "object" ? spec : { def: spec };
  if (s.type === "boolean") return { key, label: key, type: "select", options: onOff(), bool: true };
  if (s.type === "enum") return { key, label: key, type: "select", options: Object.entries(s.enumSet || {}) };
  if (s.type !== "number") return { key, label: key, type: "text" };
  const r = s.restrictions || {}, step = r.step || 1;
  return { key, label: key, type: Number.isInteger(step) ? "int" : "float", step, min: r.min ?? 0, max: r.max ?? Math.max(10, Math.abs(s.def) * 4) };
}

function tvPaintChecks(ind, box = document.querySelector(`.tv-checks[data-uid="${ind.uid}"]`)) {
  if (!box) return;
  box.innerHTML = "";
  if (!ind.problems || !ind.problems.length) {
    box.innerHTML = `<div class="tv-check pass"><i>pass</i><span>${ind.formingKey ? "Well formed, and a forming bar changes nothing." : "Well formed. Checking forming bars…"}</span></div>`;
    return;
  }
  for (const p of ind.problems) {
    const b = document.createElement("button");
    b.className = `tv-check ${p.level}`;
    b.title = "Show the first bar it happened on";
    b.innerHTML = `<i>${p.level}</i><span></span>`;
    b.lastChild.textContent = p.text + (p.count > 1 ? ` (${p.count} times)` : "");
    b.onclick = () => { const c = ind.tf.srcFirst[p.bar]; for (const k of charts()) k.zoomTo(c - 60 * ind.minutes, c + 60 * ind.minutes); };
    box.appendChild(b);
  }
}

// How it fits at this zoom, from what the chart just drew.
function tvPaintFit(ind, f) {
  const el = document.querySelector(`.tv-fit[data-uid="${ind.uid}"]`);
  if (el) el.textContent = `${f.barW.toFixed(1)} px a bar · ${f.labels} labels` + (f.clash ? ` · ${f.clash.length} overlapping` : "");
}

function buildTvCard(ind, set) {
  const card = document.createElement("div");
  card.className = "st-card" + (OPEN_TV.has(ind.name) ? " open" : "") + (ind.hidden ? " hidden-st" : "");
  const head = document.createElement("div");
  head.className = "st-head";
  head.innerHTML = `<span class="st-name"></span>` +
    `<button class="st-btn st-re" title="Read the file again, keeping these settings">↻</button>` +
    `<button class="st-btn st-eye" title="Hide or show it on the chart">${ind.hidden ? "◌" : "●"}</button>` +
    `<button class="st-btn st-x" title="Remove">✕</button>`;
  const name = head.querySelector(".st-name");
  name.textContent = `${ind.name} · ${ind.minutes}m`;
  name.title = ind.mod.description || ind.name;
  name.onclick = () => {
    if (card.classList.toggle("open")) OPEN_TV.add(ind.name); else OPEN_TV.delete(ind.name);
  };
  head.querySelector(".st-re").onclick = async () => {
    try {
      const fresh = await tvMake({ ...tvConfig([ind])[0] });
      const list = set.tv.slice();
      list[list.indexOf(ind)] = fresh;
      set.tv = list;
      await tvChanged({ set });
      toast(`${ind.name} read again`);
    } catch (e) { toast(`${ind.name}: ${e.message}`, true); }
  };
  head.querySelector(".st-eye").onclick = () => { ind.hidden = !ind.hidden; tvChanged({ set }); };
  head.querySelector(".st-x").onclick = () => { set.tv = set.tv.filter((x) => x !== ind); OPEN_TV.delete(ind.name); tvChanged({ set }); };
  card.appendChild(head);

  const body = document.createElement("div");
  body.className = "st-body";
  body.insertAdjacentHTML("beforeend", `<div class="tv-checks" data-uid="${ind.uid}"></div><div class="tv-fit" data-uid="${ind.uid}"></div>`);
  const tfDesc = { key: "minutes", label: "Chart bars", type: "select", options: TV_MINUTES.map((m) => [String(m), `${m} min`]) };
  body.appendChild(buildParamControl(tfDesc, String(ind.minutes), (v) => { ind.minutes = Number(v); tvChanged({ set }); }));
  for (const [k, spec] of Object.entries(ind.mod.params || {})) {
    const d = tvParamDesc(k, spec), v = ind.props[k];
    body.appendChild(buildParamControl(d, d.bool ? (v ? "on" : "off") : v, (x) => { ind.props[k] = d.bool ? x === "on" : x; saveSet(set); tvRepaint(); }));
  }
  card.appendChild(body);
  tvPaintChecks(ind, body.querySelector(".tv-checks"));
  return card;
}

function buildTvGroup(set) {
  const g = buildGroup("Tradovate indicators");
  const pick = document.createElement("select");
  pick.className = "st-pick";
  const opts = (list) => list.map((x) => `<option value="${x.name}">${x.name.replace("builtin:", "")}</option>`).join("");
  pick.innerHTML = `<option value="">＋ Add a Tradovate indicator…</option>` +
    `<optgroup label="Yours">${opts(S.tvLib.mine)}</optgroup><optgroup label="Tradovate's own">${opts(S.tvLib.builtin)}</optgroup>`;
  pick.onchange = () => { const v = pick.value; pick.value = ""; if (v) addTv(v, set); };
  g.body.appendChild(pick);
  // The main chart can be given over to them; a plain chart has no strategy to hide.
  if (set === MAIN_SET && !POP && S.tv.length && !plainChart()) {
    const d = { key: "focus", label: "Chart shows", type: "select", options: [["on", "The indicator only"], ["off", "The indicator and the strategy"]] };
    g.body.appendChild(buildParamControl(d, S.tvFocus ? "on" : "off", (v) => { S.tvFocus = v === "on"; tvChanged({ day: true }); }));
  }
  for (const ind of set.tv) { tvRunSafe(ind); g.body.appendChild(buildTvCard(ind, set)); }
  const h = document.createElement("div");
  h.className = "hint";
  h.textContent = set.tv.length
    ? "Runs the file on this window's bars, here in the page. Edit the file, then ↻ reads it again. Day arrows walk the chart a day at a time."
    : "Try an indicator on the backtest's bars before it goes to Tradovate: how it looks, its settings, and what would go wrong there.";
  g.body.appendChild(h);
  return g;
}
const tvRunSafe = (ind) => { if (S.blob) tvRun(ind); };

// ───────────────────── indicator edge (from the sweep) ─────────────────────
function paintEdge() {
  const host = $("edgePanel");
  if (!host) return;
  if (!S.studies.length) {
    host.innerHTML = `<div class="sweep-empty">Add an indicator under <b>Indicators</b> to split this book's trades by its state at each signal.</div>`;
    return;
  }
  const sw = S.sweep;
  if (!sw || !sw.edge) {
    host.innerHTML = `<div class="sweep-empty">${S.sweeping ? "Sweeping…" : "The sweep fills this in."}</div>`;
    return;
  }
  const cell = (r, m) => {
    if (!r || !r.trades) return `<span class="bk-bar"></span><span class="bk-v">—</span>`;
    const w = (Math.abs(r.net) / m) * 50;
    return `<span class="bk-bar" title="${r.trades} trades · ${r.winRate}% won · PF ${r.profitFactor ?? "∞"} · ${fmtUsd(r.net)}">` +
           `<i class="${r.net >= 0 ? "pos" : "neg"}" style="width:${w.toFixed(1)}%"></i></span><span class="bk-v ${r.net >= 0 ? "pos" : "neg"}">${fmtK(r.net)}</span>`;
  };
  host.innerHTML = `<div class="${S.sweepStale ? "stale" : ""}">` + sw.edge.map((e) => {
    const st = S.studies.find((x) => x.id === e.id);
    const tables = e.tables.map((t) => {
      const mA = Math.max(1, ...t.rows.map((r) => Math.abs(r.all.net))), m26 = Math.max(1, ...t.rows.map((r) => Math.abs(r.y2026.net)));
      return `<div class="ek-title">${t.title}</div>` +
        `<div class="ek head"><span class="bk-h">All history</span><span class="bk-h">2026</span></div>` +
        t.rows.map((r) => `<div class="ek"><span class="ek-k" title="${r.label}">${r.label}<i>${r.all.trades} trades · ${r.all.winRate ?? "—"}% won${r.y2026.trades ? ` · 2026: ${r.y2026.trades}` : ""}</i></span>` +
                          `${cell(r.all, mA)}${cell(r.y2026, m26)}</div>`).join("");
    }).join("");
    return `<div class="ek-study"><div class="ek-name" style="color:${st ? st.color : "var(--text)"}">${e.label}${e.gate && e.gate !== "off" ? ` <span class="st-gate">GATE</span>` : ""}</div>${tables || `<div class="sweep-empty">Not enough readings.</div>`}</div>`;
  }).join("") +
  `<div class="sweep-foot">Every trade of the full run, by the indicator's state at its signal bar -- read as a gate would read it. Net P&amp;L; hover a bar for trades, win rate and profit factor. A gate also changes which trades follow, so confirm one with the pass rate.</div></div>`;
}

// ───────────────────── trades in this window ─────────────────────
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SKIP_WHY = { profitStop: "daily profit stop", breaker: "your daily breaker", dailyLoss: "firm daily limit", outside: "outside window" };
const ctClock = (m) => (m == null ? "" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
// The trading day a time falls in (its session opens at 17:00 CT the evening before).
const tradingDayOf = (ms) => S.blob.tday[Math.min(S.blob.count - 1, indexAtOrAfter(S.blob.ts, ms))];

function paintTrades(replay) {
  const host = $("tradeTable");
  if (!host || !S.blob) return;
  const ev = replay.events;
  $("tradeCount").textContent = ev.length ? ` · ${ev.length}` : "";
  if (!ev.length) { host.innerHTML = `<div class="sweep-empty">No signals in this window.</div>`; return; }
  const rows = ev.map((e, k) => {
    const t = e.t, d = new Date(tradingDayOf(t.entryTime) * DAY);
    const tip = `${t.dir === 1 ? "Long" : "Short"} ${t.contracts} @ ${t.entryPrice.toFixed(2)} → ${t.exitPrice.toFixed(2)}` +
                (e.taken ? ` · equity after ${fmtUsd(e.cum)}` : ` · blocked by ${SKIP_WHY[e.skip] || e.skip}`);
    return `<tr data-k="${k}" class="${!e.taken ? "skip" : t.pnl > 0 ? "pos" : "neg"}" title="${tip}">` +
      `<td>${WEEKDAY[d.getUTCDay()]} ${d.toISOString().slice(5, 10)} ${ctClock(t.entryCt)}</td>` +
      `<td>${t.dir === 1 ? "L" : "S"}${t.contracts}</td><td>${t.reason}</td>` +
      `<td class="num">${e.taken ? fmtUsd(t.pnl) : "skipped"}</td></tr>`;
  });
  host.innerHTML =
    `<table class="ttable"><thead><tr><th>Entry (CT)</th><th>Side</th><th>Exit</th><th class="num">P&amp;L</th></tr></thead>` +
    `<tbody>${rows.join("")}</tbody></table>` +
    `<div class="tt-foot"><span>Click a trade to see what triggered it</span><button class="mini" id="tradesCsv" title="Download this window's trades">CSV</button></div>`;
  host.querySelector("tbody").onclick = (me) => {
    const tr = me.target.closest("tr");
    if (!tr) return;
    const t = ev[+tr.dataset.k].t, pad = Math.max(45, (t.exitSrc - t.entrySrc) * 0.75);
    S.chart.zoomTo(Math.min(t.entrySrc, signalSrc(t)) - pad, t.exitSrc + pad);
    selectWhy(t);
  };
  $("tradesCsv").onclick = () => downloadCsv(`${S.strategyDesc.id}_${$("startDate").value}_trades.csv`, [
    ["entry_utc", "trading_day", "entry_ct", "side", "contracts", "entry_price", "exit_utc", "exit_price", "reason", "pnl", "fees",
     "taken", "skipped_by", "equity_after", "floor", "mae", "mfe", "bars"],
    ...ev.map((e) => {
      const t = e.t;
      return [isoMin(t.entryTime), new Date(tradingDayOf(t.entryTime) * DAY).toISOString().slice(0, 10), ctClock(t.entryCt),
              t.dir === 1 ? "long" : "short", t.contracts, t.entryPrice.toFixed(2), isoMin(t.exitTime), t.exitPrice.toFixed(2), t.reason,
              t.pnl.toFixed(2), (t.fees || 0).toFixed(2), e.taken, e.skip || "", e.taken ? e.cum.toFixed(2) : "", e.floor == null ? "" : e.floor.toFixed(2),
              t.mae == null ? "" : t.mae.toFixed(2), t.mfe == null ? "" : t.mfe.toFixed(2), t.bars];
    }),
  ]);
}

// ───────────────────── why: what triggered an entry ─────────────────────
// Click a trade (on the chart or in the list) or a signal marker: the chart
// marks what the rule read -- the level broken, the bars it came from, the
// order and its fill, the signal bar through the indicator panes -- and the
// card lists every condition with its reading, a mini-chart of the indicator,
// the order, the bracket and the exit. All of it is the strategy's own
// explain() (src/explain.mjs), whose verdict test.mjs holds to the signal.
// Kept by the signal bar's time, so it follows a re-run when a setting moves.
const centreOf = (tf, k) => (tf.srcFirst[k] + tf.srcLast[k] + 1) / 2;
const signalSrc = (t) => (lastResult && t.sigIdx >= 0 ? lastResult.res.tf.srcFirst[t.sigIdx] : t.entrySrc);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function selectWhy(t) {
  const tf = lastResult && lastResult.res.tf;
  const k = t && (t.sigIdx ?? t.k);
  S.why = tf && k != null && k >= 0 && k < tf.ts.length ? { ts: tf.ts[k] } : null;
  repaint();
  if (S.why) revealWhy(tf, k, t.exitSrc);
  queuePostState();
}

// Bring the signal bar and its trade into the part of the chart the card
// leaves free, zooming out only as far as that needs. A view that already
// shows them there is left alone.
function revealWhy(tf, k, exitSrc) {
  const c = S.chart, card = $("whyCard"), W = c.data && c.data.why;
  let a = tf.srcFirst[k];
  const b = Math.max(a + 1, exitSrc ?? tf.srcLast[Math.min(tf.ts.length - 1, k + 10)] + 1);
  // and what the marks show -- the lookback, the opening range -- up to three hours back
  if (W) for (const m of W.marks) { const x0 = m.x0 ?? m.x ?? (m.xs && m.xs[0]); if (Number.isFinite(x0) && x0 < a && a - x0 <= 180) a = x0; }
  const freeR = card && !card.classList.contains("hidden") ? Math.min(c.plotR, card.offsetLeft - 12) : c.plotR;
  const freeW = Math.max(120, freeR - c.plotL);
  const shown = (i) => i >= c.i0 && c.x(i) <= c.plotL + freeW;
  if (shown(a - 5) && shown(b)) return;
  const pad = Math.max(20, (b - a) * 0.15), need = b - a + 2 * pad;
  c.zoomTo(a - pad, a - pad + need * (c.plotW / freeW));
}

// A strategy mark (its bar indexes) on the 1-minute axis the chart draws in.
function markToLocal(m, tf) {
  const n = tf.ts.length, ok = (k) => k >= 0 && k < n;
  switch (m.type) {
    case "level": case "zone": return ok(m.k0) && ok(m.k1) ? { ...m, x0: tf.srcFirst[m.k0], x1: tf.srcLast[m.k1] + 1 } : null;
    case "dot": case "sub": return ok(m.k) ? { ...m, x: centreOf(tf, m.k) } : null;
    case "line": return ok(m.k0) && ok(m.k0 + m.v.length - 1) ? { ...m, xs: m.v.map((_, j) => centreOf(tf, m.k0 + j)) } : null;
    case "move": return ok(m.k0) && ok(m.k1) ? { ...m, x0: centreOf(tf, m.k0), x1: centreOf(tf, m.k1) } : null;
    case "span": return { ...m, x0: indexAtOrAfter(S.blob.ts, m.t0), x1: indexAtOrAfter(S.blob.ts, m.t1) };
    default: return null;
  }
}

// The selected signal's explanation, as the chart's `why` layer (and the card).
function whyLayer(res, trades) {
  const card = $("whyCard");
  const hide = () => { if (card) card.classList.add("hidden"); return null; };
  if (!S.why || !res.explain || plainChart()) return hide();
  const tf = res.tf, k = indexAtOrAfter(tf.ts, S.why.ts);
  if (k >= tf.ts.length || tf.ts[k] !== S.why.ts) { S.why = null; return hide(); }
  const e = res.explain(k);
  const t = trades.find((x) => x.sigIdx === k) || null;
  const marks = e.marks.map((m) => markToLocal(m, tf)).filter(Boolean);
  // the order, from the engine's account: placed at the next open, to its fill or end
  let order = null;
  const evs = e.events || [];
  const armed = evs.find((v) => v.what === "armed"), entered = evs.find((v) => v.what === "entered");
  if (armed) {
    const end = evs.find((v) => ["filled", "replaced", "cancelled", "expired"].includes(v.what));
    const last = Math.min(tf.ts.length - 1, end ? end.bar : armed.bar + armed.window);
    order = { x0: tf.srcFirst[armed.bar], x1: end && end.what === "filled" ? centreOf(tf, last) : tf.srcFirst[last], price: armed.px,
              label: `${armed.dir === 1 ? "buy" : "sell"} ${armed.limit ? "limit" : "stop"} ${fmtPx(armed.px)}` +
                     (end ? (end.what === "filled" ? (end.limit && !armed.limit ? ", refused, filled as a limit" : ", filled") : `, ${end.what}`) : "") };
  } else if (entered && entered.bar < tf.ts.length) {
    marks.push({ type: "dot", x: tf.srcFirst[entered.bar] + 0.5, price: entered.px, label: `next open ${fmtPx(entered.px)}`, color: "#e8eef5", small: true });
  }
  paintWhyCard(e, t, res, trades);
  return { entryTime: t ? t.entryTime : null, bar: [tf.srcFirst[k], tf.srcLast[k] + 1], marks, order };
}

// Every signal bar the engine saw, by what became of it, for the signals layer.
function signalMarks(res) {
  const tf = res.tf, sig = res.sig, out = [];
  if (!sig || !res.signals) return out;
  for (let k = 0; k < sig.length; k++) {
    if (!sig[k]) continue;
    const evs = res.signals.get(k) || [], has = (w) => evs.some((v) => v.what === w);
    const cls = has("entered") || has("filled") ? "entry" : has("armed") ? "order" : has("refused") || has("dropped") ? "refused" : "held";
    out.push({ k, x: centreOf(tf, k), price: sig[k] === 1 ? tf.low[k] : tf.high[k], dir: sig[k], cls });
  }
  return out;
}

// A condition's mini-chart: its series over the bars up to the signal (the
// last point), with its threshold dashed.
function sparkSvg(sp) {
  if (!sp || !sp.lines || !sp.lines.length) return "";
  const W = 92, H = 24, n = sp.k - sp.k0 + 1;
  let lo = Infinity, hi = -Infinity;
  for (const ln of sp.lines) for (const v of ln.v) if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
  for (const r of sp.refs) { if (r < lo) lo = r; if (r > hi) hi = r; }
  if (!Number.isFinite(lo)) return "";
  if (sp.lines.some((ln) => ln.kind === "hist")) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (!(hi > lo)) { hi += 1; lo -= 1; }
  const X = (j) => 2 + (n <= 1 ? W - 4 : (j / (n - 1)) * (W - 6)), Y = (v) => H - 2 - ((v - lo) / (hi - lo)) * (H - 4);
  let s = `<svg class="wc-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">`;
  for (const r of sp.refs) s += `<line x1="0" x2="${W}" y1="${Y(r).toFixed(1)}" y2="${Y(r).toFixed(1)}" class="ref"/>`;
  for (const ln of sp.lines) {
    if (ln.kind === "hist") {
      const z = Y(0);
      ln.v.forEach((v, j) => { if (v != null) s += `<rect x="${(X(j) - 0.7).toFixed(1)}" y="${Math.min(z, Y(v)).toFixed(1)}" width="1.4" height="${Math.max(0.6, Math.abs(Y(v) - z)).toFixed(1)}" fill="${v >= 0 ? "#26a69a" : "#ef5350"}" opacity="0.7"/>`; });
      continue;
    }
    let seg = [];
    const flush = () => { if (seg.length > 1) s += `<polyline points="${seg.join(" ")}" fill="none" stroke="${ln.color}" stroke-width="1.2"/>`; seg = []; };
    ln.v.forEach((v, j) => { if (v == null) flush(); else seg.push(`${X(j).toFixed(1)},${Y(v).toFixed(1)}`); });
    flush();
  }
  for (const ln of sp.lines) { const v = ln.v[ln.v.length - 1]; if (v != null && ln.kind !== "hist") s += `<circle cx="${X(n - 1).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="2.2" fill="${ln.color}"/>`; }
  s += `<line x1="${X(n - 1).toFixed(1)}" x2="${X(n - 1).toFixed(1)}" y1="0" y2="${H}" class="now"/>`;
  return s + "</svg>";
}

// One condition. A size condition that did not pass only shrinks the entry
// when the size left is above zero.
function checkRow(c, size = 1) {
  const shrunk = c.role === "size" && c.pass === false && size > 0;
  const st = c.pass === true ? "pass" : c.pass === false ? (shrunk ? "size" : "fail") : "info";
  const icon = c.pass === true ? "✓" : c.pass === false ? (shrunk ? "½" : "✗") : "·";
  return `<div class="wc-row ${st}"><i>${icon}</i><div class="wc-body"><div class="wc-l">${esc(c.label)}</div>` +
         `<div class="wc-v">${esc(c.text || "")}${c.note ? ` <span class="wc-n">— ${esc(c.note)}</span>` : ""}</div></div>${sparkSvg(c.spark)}</div>`;
}

function paintWhyCard(e, t, res, trades) {
  const card = $("whyCard");
  if (!card) return;
  const tf = res.tf, x = S.exec;
  const side = (d) => (d === 1 ? "long" : d === -1 ? "short" : "");
  const signal = e.checks.filter((c) => c.role === "trigger" || c.role === "gate" || (c.role === "info" && c.group !== "study"));
  const entry = e.checks.filter((c) => c.role === "size" || c.role === "entry" || (c.role === "info" && c.group === "study"));
  const evs = e.events || [];
  const head = t
    ? `<span class="wc-side ${side(t.dir)}">${t.dir === 1 ? "LONG" : "SHORT"} ${t.contracts}</span> @ ${fmtPx(t.entryPrice)} · ${ctClock(t.entryCt)} CT` +
      (t.taken ? ` · <b class="${t.pnl >= 0 ? "pos" : "neg"}">${fmtUsd(t.pnl)}</b>` : ` · <span class="dim">skipped: ${esc(SKIP_WHY[t.skip] || t.skip)}</span>`)
    : `<span class="wc-side ${side(e.dir)}">${e.dir === 1 ? "LONG" : e.dir === -1 ? "SHORT" : "NO"} SIGNAL</span> · ${esc(e.bar)} CT · no trade`;
  // the trades either side, for stepping through them
  const list = trades.filter((q) => q.sigIdx >= 0).sort((a, b) => a.entryTime - b.entryTime);
  let prev, next;
  if (t) { const i = list.indexOf(t); prev = i - 1; next = i + 1; }
  else { let j = list.findIndex((q) => q.sigIdx > e.k); if (j < 0) j = list.length; prev = j - 1; next = j; }
  let html = `<div class="wc-head"><div class="wc-h">${head}</div>` +
    `<button class="mini" data-go="${prev}" ${prev < 0 ? "disabled" : ""} title="Previous trade">◀</button>` +
    `<button class="mini" data-go="${next}" ${next >= list.length ? "disabled" : ""} title="Next trade">▶</button>` +
    `<button class="mini" data-fold title="${S.whyFolded ? "Show the details" : "Fold to the summary, to see the chart"}">${S.whyFolded ? "▾" : "▴"}</button>` +
    `<button class="mini" data-close title="Close (Esc)">✕</button></div>`;
  if (e.title) html += `<div class="wc-title">${esc(e.title)}</div>`;
  html += `<div class="wc-sec">Signal · the ${e.tfMin === 1 ? "1-min" : `${e.tfMin}-min`} bar ${esc(e.bar)} CT, read at its close</div>` + signal.map((c) => checkRow(c)).join("");
  if (entry.length) html += `<div class="wc-sec">${e.dir && !e.entryOk ? "Entry — refused" : "Entry"}${e.dir && e.size !== 1 && e.size > 0 ? ` · size × ${fmtNum(e.size)}` : ""}</div>` + entry.map((c) => checkRow(c, e.size)).join("");
  if (t) {
    html += `<div class="wc-sec">Order</div>` + evs.filter((v) => v.what === "flipped").map((v) => `<div class="wc-line">${esc(eventText(v, tf, x))}</div>`).join("") +
            describeEntry(t, tf, x, evs).map((l) => `<div class="wc-line">${esc(l)}</div>`).join("");
    html += `<div class="wc-sec">Exit</div><div class="wc-line">${esc(describeExit(t, tf, x, res.exitRule))}</div>`;
  } else if (evs.length) {
    html += `<div class="wc-sec">What the engine did</div>` + evs.map((v) => `<div class="wc-line">${esc(eventText(v, tf, x))}</div>`).join("");
  } else if (e.dir) {
    html += `<div class="wc-sec">What the engine did</div><div class="wc-line">Nothing recorded: the signal's bar is the last one loaded.</div>`;
  }
  for (const n of e.notes) html += `<div class="wc-note">${esc(n)}</div>`;
  card.innerHTML = html;
  card.classList.remove("hidden");
  card.classList.toggle("folded", !!S.whyFolded);
  card.onclick = (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-close")) { selectWhy(null); return; }
    if (b.hasAttribute("data-fold")) { S.whyFolded = !S.whyFolded; repaint(); return; }
    const q = list[+b.dataset.go];
    if (q) selectWhy(q);    // revealWhy brings it into view
  };
}

function downloadCsv(name, rows) {
  const cell = (v) => { const s = v == null ? "" : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv" }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const ciText = (ci) => (ci ? `${ci[0].toFixed(0)}–${ci[1].toFixed(0)}%` : "—");

// ───────────────────── P&L by hour and weekday ─────────────────────
const fmtK = (v) => { const a = Math.abs(v), s = v < 0 ? "-" : ""; return a >= 1000 ? `${s}$${(a / 1000).toFixed(a >= 1e5 ? 0 : 1)}k` : `${s}$${Math.round(a)}`; };
function paintBreakdown() {
  const host = $("breakPanel");
  if (!host) return;
  const sw = S.sweep;
  if (!sw || !sw.byHourCt) {
    host.innerHTML = `<div class="sweep-empty">${S.sweeping ? "Sweeping…" : "The sweep fills this in."}</div>`;
    return;
  }
  // Diverging bars: profit to the right of the centre line, loss to the left,
  // each column scaled to its own largest bucket.
  const table = (b, label, name, order) => {
    const keys = [...new Set([...b.all, ...b.y2026].map((r) => r.key))].sort((p, q) => order(p) - order(q));
    const get = (rows, k) => rows.find((r) => r.key === k);
    const top = (rows) => Math.max(1, ...rows.map((r) => Math.abs(r.net)));
    const mA = top(b.all), m26 = top(b.y2026);
    const cell = (r, m) => {
      if (!r) return `<span class="bk-bar"></span><span class="bk-v">—</span>`;
      const w = (Math.abs(r.net) / m) * 50;
      return `<span class="bk-bar" title="${r.trades} trades · ${((r.wins / r.trades) * 100).toFixed(0)}% won · ${fmtUsd(r.net)}">` +
             `<i class="${r.net >= 0 ? "pos" : "neg"}" style="width:${w.toFixed(1)}%"></i></span><span class="bk-v ${r.net >= 0 ? "pos" : "neg"}">${fmtK(r.net)}</span>`;
    };
    return `<div class="bk head"><span class="bk-k">${label}</span><span class="bk-h">All history</span><span class="bk-h">2026</span></div>` +
      keys.map((k) => `<div class="bk"><span class="bk-k">${name(k)}</span>${cell(get(b.all, k), mA)}${cell(get(b.y2026, k), m26)}</div>`).join("");
  };
  host.innerHTML = `<div class="${S.sweepStale ? "stale" : ""}">` +
    `<div class="sweep-label" style="margin-top:2px">Net P&amp;L by entry hour (CT)</div>` +
    table(sw.byHourCt, "Hour", (h) => String(h).padStart(2, "0"), (h) => (h + 7) % 24) +
    `<div class="sweep-label">Net P&amp;L by weekday</div>` +
    table(sw.byWeekday, "Day", (d) => WEEKDAY[d], (d) => (d + 6) % 7) +
    `<div class="sweep-foot">Hover a bar for its trades and win rate. The hour is the fill's; the weekday is the trading day the trade closed in. Thin buckets are noise.</div></div>`;
}

// ───────────────────── funded-stage payout panel ─────────────────────
function paintFundedStats() {
  const host = $("fundedPanel");
  if (!host) return;
  const f = S.sweep && S.sweep.funded;
  if (!f) {
    host.innerHTML = `<div class="sweep-empty">${
      S.sweeping ? "Simulating funded accounts…" : "The sweep fills this in."
    }</div>`;
    return;
  }

  const F = S.funded;
  const perMonth = f.meanTotalPaid / (f.horizonDays / 30.44);
  const sign = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "");
  const stillGoing = Math.max(0, 100 - f.reachedPayout - f.blownBeforeAnyPayout);

  host.innerHTML = `
    <div class="sweep-head ${S.sweepStale ? "stale" : ""}">
      <div class="sweep-rate" style="color:${f.reachedPayout >= 50 ? "var(--bull)" : "var(--warn)"}">
        ${f.reachedPayout.toFixed(0)}<span>%</span>
      </div>
      <div class="sweep-sub">
        reach a payout<br>
        <span class="k">${f.n} funded runs · ${f.horizonDays}d each</span>
      </div>
    </div>

    <div class="stackbar" title="got paid / blown before any payout / neither yet">
      <i class="sb-pass" style="width:${f.reachedPayout}%"></i>
      <i class="sb-fail" style="width:${f.blownBeforeAnyPayout}%"></i>
      <i class="sb-open" style="width:${stillGoing}%"></i>
    </div>
    <div class="stackkey">
      <span><b class="sb-pass"></b>${f.reachedPayout.toFixed(1)}% got paid</span>
      <span><b class="sb-fail"></b>${f.blownBeforeAnyPayout.toFixed(1)}% blown first</span>
    </div>

    <div class="statgrid" style="margin-top:9px">
      ${statCell("Median days to 1st payout", f.medianDaysToFirstPayout ?? "—")}
      ${statCell("Median 1st payout", f.medianFirstPayout == null ? "—" : fmtUsd(f.medianFirstPayout), "pos")}
      ${statCell("Median payouts / run", f.medianPayoutCount ?? 0)}
      ${statCell("Account survived", f.survived.toFixed(0) + "%")}
      ${statCell("Median total paid", fmtUsd(f.medianTotalPaid), sign(f.medianTotalPaid))}
      ${statCell("Mean total paid", fmtUsd(f.meanTotalPaid), sign(f.meanTotalPaid))}
      ${statCell("Implied $ / month", fmtUsd(perMonth), sign(perMonth))}
      ${statCell("Best run", fmtUsd(f.bestRun), "pos")}
    </div>

    <div class="sweep-foot">
      ${F.winDaysRequired} winning days over ${fmtUsd(F.winDayThreshold)} unlock a payout ·
      ${F.profitSplit}% split${F.maxPayout ? ` · capped ${fmtUsd(F.maxPayout)}` : ""}
      <br><span class="warn">Split, cap and buffer are assumptions — set them to your firm's terms.</span>
    </div>
  `;
}

// ───────────────────── runs, and the baseline they compare to ─────────────────────
// Every finished sweep is kept as a small record, here in this browser, so a change
// can be read against what came before it instead of from memory. Pin one and each
// later run shows as a difference from it, date by date: the windows it gained and
// the ones it lost, which a pass rate alone hides.
const RUNS_MAX = 40;
function loadRuns() {
  try {
    S.runs = JSON.parse(localStorage.getItem("mnq.runs") || "[]");
    S.baseline = JSON.parse(localStorage.getItem("mnq.baseline") || "null");
  } catch { /* private mode, or an older format */ }
}
function saveRuns() {
  try {
    saveLocal("mnq.runs", JSON.stringify(S.runs));
    saveLocal("mnq.baseline", JSON.stringify(S.baseline));
  } catch { /* private mode, or full: the page works without them */ }
}
function recordRun(r, key) {
  S.run = runRecord(r, { key, strategy: S.strategyDesc.id, name: S.strategyDesc.name, eval: r.eval, windowDays: S.rules.windowDays, hash: urlHash() });
  S.runs = [S.run, ...S.runs.filter((x) => x.key !== key)].slice(0, RUNS_MAX);
  saveRuns();
}
function pinRun(run) {
  S.baseline = run;
  saveRuns();
  paintRuns();
  paintHouse();
  toast(run ? "Pinned as the baseline" : "Baseline cleared");
}

// One setting of a link, in the sidebar's words.
const URL_NAME = { p: "params", x: "exec", r: "rules", f: "filter", u: "funded" };
function settingName(key, strategyId = S.strategyDesc.id) {
  if (key === "s") return "Strategy";
  if (key === "e") return "Evaluation";
  if (key === "data") return "Data";
  if (key === "st") return "Indicators";
  if (key === "tv") return "Tradovate indicators";
  const k = key.slice(key.indexOf(".") + 1), desc = S.strategyList.find((s) => s.id === strategyId);
  const own = desc && (desc.params || []).find((d) => d.key === k);
  return own ? own.label : SETTING_LABEL.get(k) || k;
}
function settingValue(key, v) {
  if (v != null) return key === "st" ? v.split("~").length : key === "tv" ? v.split("~").map((x) => x.split("!")[0]).join(", ") : v;
  // left out of the link: the strategy's own default, when it is the one on screen
  const dot = key.indexOf("."), group = dot > 0 ? URL_NAME[key.slice(0, dot)] : null;
  const d = group ? baseConfig()[group][key.slice(dot + 1)] : undefined;
  return d === undefined ? "default" : d;
}
// What a run set away from the strategy's defaults.
function changesText(run) {
  const list = [...linkSettings(run.hash)].filter(([k]) => k !== "s" && k !== "e").map(([k, v]) => `${settingName(k, run.strategy)} ${settingValue(k, v)}`);
  return list.length ? list.join(" · ") : "its defaults";
}
const signed = (v, dp = 1) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(dp)}`;
const clockOf = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayOf = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const whenOf = (ms) => (Date.now() - ms < 86400000 ? clockOf(ms) : dayOf(ms));

function compareHtml(base, now) {
  const c = compareRuns(base, now), diff = linkDiff(base.hash, now.hash);
  const cell = (v) => (v == null ? "—" : v.toFixed(1));
  const rows = c.rows.map(({ label, pair: p }) => {
    if (!p) return `<div class="cmp-row"><span>${label}</span><span>—</span><span>—</span><span>—</span><span></span></div>`;
    return `<div class="cmp-row"><span>${label}</span><span>${cell(p.rateBase)}</span><span>${cell(p.rateNow)}</span>` +
           `<span class="${p.change > 0 ? "pos" : p.change < 0 ? "neg" : ""}">${signed(p.change)}</span>` +
           `<span title="Windows that pass now and did not, and the reverse, of ${p.n}"><b class="pos">+${p.gained}</b> <b class="neg">−${p.lost}</b></span></div>`;
  }).join("");
  const money = (v) => (v == null ? "—" : fmtUsd(v));
  const extra = [
    ["2026 breached", base.y2026 && base.y2026.failRate.toFixed(1) + "%", now.y2026 && now.y2026.failRate.toFixed(1) + "%"],
    ["Trades, all history", base.trades.toLocaleString(), now.trades.toLocaleString()],
    ["Net P&L, all history", money(base.net), money(now.net)],
    ["Profit factor", base.pf == null ? "∞" : base.pf.toFixed(2), now.pf == null ? "∞" : now.pf.toFixed(2)],
  ].map(([k, a, b]) => `<div class="cmp-more"><span>${k}</span><span>${a ?? "—"}</span><span>${b ?? "—"}</span></div>`).join("");
  const shown = diff.filter((d) => d.key !== "s" && d.key !== "e");
  const what = base.strategy !== now.strategy ? `A different strategy: ${esc(base.name)}`
    : shown.length ? shown.map((d) => `${esc(settingName(d.key))} ${esc(settingValue(d.key, d.a))} → ${esc(settingValue(d.key, d.b))}`).join(" · ")
    : c.sameEval ? "Same settings" : "Same settings, another evaluation";
  const warn = [
    !c.sameEval ? `The baseline is on the ${EVALS[base.eval].label}, so these are different rules.` : "",
    !c.sameWindow ? `The baseline used ${base.windowDays}-day windows, not ${now.windowDays}.` : "",
  ].filter(Boolean).map((t) => `<div class="cmp-warn">${t}</div>`).join("");
  return `<div class="${S.sweepStale ? "stale" : ""}">
    <div class="cmp-what">${what}</div>${warn}
    <div class="cmp-row head"><span>Pass %</span><span>Base</span><span>Now</span><span>Change</span><span>Windows</span></div>
    ${rows}${extra}
    <div class="sweep-foot">${EVALS[now.eval].label}, calendar windows. 2026 holds about ${now.y2026 ? (now.y2026.n / now.windowDays).toFixed(1) : "5"} independent periods, so a gap under 10 points can be noise: judge it in both halves.</div>
  </div>`;
}

function paintRuns() {
  const host = $("runsPanel");
  if (!host) return;
  const base = S.baseline, now = S.run;
  let html = "";
  if (base) {
    html += `<div class="cmp-base"><span>Baseline ${base.y2026 ? base.y2026.rate.toFixed(1) + "%" : ""} · ${esc(base.strategy)} · ${whenOf(base.at)}</span>` +
            `<button class="mini" data-act="restore-base" title="Go back to the baseline's settings">Open</button>` +
            `<button class="mini" data-act="unpin" title="Stop comparing">✕</button></div>`;
    if (now) html += base.key === now.key ? `<div class="sweep-empty">This run is the baseline. Change a setting to compare.</div>` : compareHtml(base, now);
  } else {
    html += `<div class="sweep-empty">Pin a run, then every change shows as a difference from it, with the windows it gained and lost.</div>`;
  }
  if (now && (!base || base.key !== now.key)) html += `<button class="mini cmp-pin" data-act="pin" ${S.sweepStale ? "disabled" : ""} title="Keep this run to compare against (B)">Pin this run as the baseline</button>`;
  if (S.runs.length) {
    html += `<div class="sweep-label">Recent runs</div><div class="runlist">` + S.runs.map((r, k) =>
      `<div class="runrow${now && r.key === now.key ? " on" : ""}" data-i="${k}" title="Open this run's settings">
        <div class="run-top"><span class="run-t">${whenOf(r.at)}</span><span class="run-s">${esc(r.strategy)}</span>
          <span class="run-r">${r.y2026 ? r.y2026.rate.toFixed(1) : "—"}</span>
          <span class="run-q">${r.q1 ? r.q1.rate.toFixed(0) : "—"}·${r.q2 ? r.q2.rate.toFixed(0) : "—"}</span>
          <button class="st-btn run-pin${base && base.key === r.key ? " on" : ""}" data-act="pin-row" data-i="${k}" title="Pin as the baseline">⚑</button></div>
        <div class="run-c">${r.eval === "1250" ? "$1,250" : "$3,000"} · ${esc(changesText(r))}</div>
      </div>`).join("") + `</div><div class="tt-foot"><span>2026 pass, then Jan–Mar · Apr–Jul</span><button class="mini" data-act="clear">Clear</button></div>`;
  }
  host.innerHTML = html;
  host.onclick = (e) => {
    const b = e.target.closest("[data-act]"), row = e.target.closest(".runrow");
    const act = b && b.dataset.act;
    if (act === "pin") pinRun(S.run);
    else if (act === "unpin") pinRun(null);
    else if (act === "pin-row") pinRun(S.runs[+b.dataset.i]);
    else if (act === "restore-base") location.hash = S.baseline.hash;
    else if (act === "clear") { S.runs = S.run ? [S.run] : []; saveRuns(); paintRuns(); }
    else if (row) location.hash = S.runs[+row.dataset.i].hash;
  };
}

// ───────────────────── all-windows (sweep) panel ─────────────────────
function median(arr) {
  if (!arr.length) return null;
  const a = arr.slice().sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

// What the sweep says at a glance: the top bar's 2026 figure and the line under the
// navigator. Both name the evaluation's result on 2026, in its two halves, because
// that is what a result is judged on; all history is context.
function paintHouse() {
  const chip = $("houseChip"), line = $("navSummary"), sw = S.sweep;
  chip.classList.toggle("stale", !!S.sweepStale);
  line.classList.toggle("stale", !!S.sweepStale);
  if (!sw) {
    chip.innerHTML = `<div class="tstat-k">2026 pass</div><div class="tstat-v">${S.sweeping ? "…" : "—"}</div>`;
    line.innerHTML = `<span class="k">${plainChart() ? "A plain chart: no trades, so nothing to sweep. Click a date to go to it."
      : S.sweeping ? `sweeping all ${S.rules.windowDays}-day windows…` : "Every start date, coloured by outcome. Click to jump."}</span>`;
    return;
  }
  const { y2026: h, q1, q2, fwd } = houseRates(sw.windows, S.rules.windowDays), s = sw.summary;
  const n1 = (r) => (r ? r.rate.toFixed(1) : "—");
  const other = S.baseline && S.run && S.baseline.key !== S.run.key;     // not comparing a run with itself
  const pair = other ? compareRuns(S.baseline, S.run).rows[0].pair : null;
  const tone = pair ? (pair.change > 0 ? "pos" : pair.change < 0 ? "neg" : "") : "";
  S.nav.setFlips(other ? flips(S.baseline, S.run) : null);
  chip.innerHTML = h
    ? `<div class="tstat-k">2026 pass · ${EVALS[sw.eval || S.eval].label.replace(" eval", "")}</div>` +
      `<div class="tstat-v"><b>${h.rate.toFixed(1)}%</b> <span class="ci">${ciText(h.ci)}</span> <span class="hc-q">${n1(q1)} · ${n1(q2)}${fwd ? ` · <span title="Windows from Jul 15: bars no book was chosen on">${n1(fwd)} fwd</span>` : ""}</span>` +
      (pair ? ` <span class="hc-d ${tone}" title="Against the pinned baseline">${signed(pair.change)}</span>` : "") + `</div>`
    : `<div class="tstat-k">Pass, all history</div><div class="tstat-v"><b>${s.passRate.toFixed(1)}%</b></div>`;
  chip.title = h ? `Calendar windows that start in 2026: ${h.n}, about ${(h.n / S.rules.windowDays).toFixed(1)} independent periods, so the 95% interval is wide. Then Jan–Mar · Apr–Jul: a result has to hold in both.${fwd ? ` Then the windows from Jul 15, on bars no book was chosen on: ${fwd.n} of them, about ${(fwd.n / S.rules.windowDays).toFixed(1)} independent.` : ""}` : "";
  line.innerHTML =
    `<span class="k">${EVALS[sw.eval || S.eval].label}</span> · ` +
    (h ? `<span class="pass">2026 ${h.rate.toFixed(1)}% pass</span> <span class="k">(${ciText(h.ci)})</span> · Jan–Mar ${n1(q1)} · Apr–Jul ${n1(q2)}${fwd ? ` · <b>since Jul 15 ${n1(fwd)}</b> <span class="k">(${ciText(fwd.ci)})</span>` : ""} · <span class="fail">${h.failRate.toFixed(1)}% breached</span> · ` : "") +
    (pair ? `<span class="${tone}">${signed(pair.change)} on the baseline, +${pair.gained} −${pair.lost} windows</span> · ` : "") +
    `<span class="k">all history ${s.passRate.toFixed(1)}%${s.medianDaysToPass ? `, median ${s.medianDaysToPass}d to pass` : ""}</span>`;
}

function paintSweepStats() {
  paintHouse();
  const host = $("sweepPanel");
  if (!host) return;

  if (!S.sweep) {
    host.innerHTML = `<div class="sweep-empty">${
      S.sweeping ? `Sweeping every ${S.rules.windowDays}-day window…` : "Not run yet: it starts by itself."
    }</div>`;
    return;
  }

  const { windows, summary: s, stats: g } = S.sweep;
  const stale = S.sweepStale;

  const nets = windows.map((w) => w.netPnl);
  const passed = windows.filter((w) => w.outcome === "PASS");
  // What passing actually took. Above the target whenever the consistency rule
  // made a window dilute one big day first.
  const passNets = passed.map((w) => w.netPnl);
  const failed = windows.filter((w) => w.outcome === "FAIL");
  const sign = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "");

  // Pass rate by calendar year. The spec puts realistic outcomes anywhere from
  // ~63% (choppy) to ~85% (trending), so the spread across years is the honest
  // picture of what a single attempt is actually exposed to.
  const byYear = new Map();
  for (const w of windows) {
    const y = new Date(w.startMs).getUTCFullYear();
    if (!byYear.has(y)) byYear.set(y, { n: 0, pass: 0 });
    const b = byYear.get(y);
    b.n++;
    if (w.outcome === "PASS") b.pass++;
  }
  const maxYearN = Math.max(...[...byYear.values()].map((b) => b.n));
  const yearRows = [...byYear.entries()].map(([y, b]) => {
    const pct = (b.pass / b.n) * 100;
    // A part-year (the dataset starts mid-2021 and ends mid-2026) rests on far
    // fewer windows, so mark it rather than let it read as an equal peer.
    const partial = b.n < maxYearN * 0.8;
    return `<div class="yr${partial ? " partial" : ""}" title="${b.n} windows${partial ? " (partial year)" : ""}">
      <span class="yr-k">${y}${partial ? "*" : ""}</span>
      <span class="yr-bar"><i style="width:${pct.toFixed(1)}%"></i></span>
      <span class="yr-v">${pct.toFixed(0)}%</span>
    </div>`;
  }).join("") + `<div class="yr-note">* partial year — fewer windows behind the number</div>`;

  // The house check: 2026 leads, in its two halves, and all history follows.
  const W = S.rules.windowDays;
  const { y2026: h26, q1, q2, fwd } = houseRates(windows, W);
  const lead = h26 || { n: s.n, rate: s.passRate, failRate: s.failRate, openRate: s.openRate, ci: wilson(s.passRate / 100, s.n / W) };
  const noCost = !(S.exec.slippageTicks > 0);
  const gates = S.studies.filter(isGating).length;

  host.innerHTML = `
    <div class="sweep-head ${stale ? "stale" : ""}">
      <div class="sweep-rate">${lead.rate.toFixed(1)}<span>%</span></div>
      <div class="sweep-sub">
        ${h26 ? "2026 pass rate" : "pass rate"} · <span title="Approximate 95% interval, counting one independent sample per ${W} days of start dates (neighbouring windows share most of their days)">95% CI ${ciText(lead.ci)}</span><br>
        <span class="k">${EVALS[S.sweep.eval || S.eval].label} · ${lead.n.toLocaleString()} calendar windows${gates ? ` · ${gates} indicator gate${gates > 1 ? "s" : ""}` : ""}</span>
      </div>
    </div>

    <div class="stackbar" title="pass / fail / unresolved">
      <i class="sb-pass" style="width:${lead.rate}%"></i>
      <i class="sb-fail" style="width:${lead.failRate}%"></i>
      <i class="sb-open" style="width:${lead.openRate}%"></i>
    </div>
    <div class="stackkey">
      <span><b class="sb-pass"></b>${lead.rate.toFixed(1)}% pass</span>
      <span><b class="sb-fail"></b>${lead.failRate.toFixed(1)}% breached</span>
      <span><b class="sb-open"></b>${lead.openRate.toFixed(1)}% ran out of time</span>
    </div>

    ${h26 ? `
    <div class="statgrid" style="margin-top:9px">
      ${statCell("Jan–Mar", q1 ? `${q1.rate.toFixed(1)}% <span class="ci">${ciText(q1.ci)}</span>` : "—")}
      ${statCell("Apr–Jul", q2 ? `${q2.rate.toFixed(1)}% <span class="ci">${ciText(q2.ci)}</span>` : "—")}
      ${fwd ? statCell("Since Jul 15 (forward)", `${fwd.rate.toFixed(1)}% <span class="ci">${ciText(fwd.ci)}</span>`) : ""}
    </div>
    <div class="yr-note">${h26.n} windows, but only ≈${(h26.n / W).toFixed(1)} independent ${W}-day periods, hence the wide intervals${
      noCost ? `. <span class="warn">No slippage set: live fills pay about a tick a side.</span>` : ""}</div>` : ""}

    <div class="sweep-label">All history</div>
    <div class="statgrid">
      ${statCell("Pass rate", `${s.passRate.toFixed(1)}% <span class="ci">${ciText(wilson(s.passRate / 100, s.n / W))}</span>`)}
      ${statCell("Breached", s.failRate.toFixed(1) + "%")}
      ${statCell("Windows", s.n.toLocaleString())}
      ${statCell("Median days to pass", s.medianDaysToPass ?? "—")}
      ${statCell("Profit at pass (median / max)", passNets.length ? `${fmtUsd(median(passNets))} / ${fmtUsd(Math.max(...passNets))}` : "—")}
      ${statCell("Median net / window", fmtUsd(median(nets) ?? 0), sign(median(nets) ?? 0))}
      ${statCell("Best window", fmtUsd(Math.max(...nets)), "pos")}
      ${statCell("Worst window", fmtUsd(Math.min(...nets)), "neg")}
      ${statCell("Median trades / window", median(windows.map((w) => w.trades)) ?? 0)}
      ${statCell("Median breach margin", fmtUsd(median(failed.map((w) => w.minCushion).filter((v) => v != null)) ?? 0), "neg")}
    </div>

    <div class="sweep-label">Pass rate by year</div>
    <div class="yrs">${yearRows}</div>

    <div class="sweep-label">Full history (all ${g.n.toLocaleString()} trades)</div>
    <div class="statgrid">
      ${statCell("Net P&L", fmtUsd(g.pnl), sign(g.pnl))}
      ${statCell("Profit factor", Number.isFinite(g.profitFactor) ? g.profitFactor.toFixed(3) : "∞")}
      ${statCell("Expectancy", fmtUsd(g.expectancy, 2), sign(g.expectancy))}
      ${statCell("Trades / day", g.tradesPerDay.toFixed(2))}
      ${statCell("Win rate", g.winRate.toFixed(1) + "%")}
      ${statCell("Avg win / loss", `${fmtUsd(g.avgWin)} / ${fmtUsd(g.avgLoss)}`)}
    </div>

    <div class="sweep-foot tt-foot">${
      stale ? `<span class="warn">Parameters changed — re-sweeping…</span>`
            : `<span>${S.sweep.backtestMs}ms backtest + ${S.sweep.sweepMs}ms sweep · ${passed.length} pass / ${failed.length} breach</span>`
    }<button class="mini" id="sweepCsv" title="Download every window's result">CSV</button></div>
  `;
  $("sweepCsv").onclick = () => {
    const cols = Object.keys(windows[0] || {});
    downloadCsv(`${S.strategyDesc.id}_sweep.csv`, [
      cols.map((c) => (c === "startMs" ? "start_utc" : c)),
      ...windows.map((w) => cols.map((c) => (c === "startMs" ? isoMin(w[c]) : w[c]))),
    ]);
  };
}

// ───────────────────────────── recompute ─────────────────────────────
let rafPending = 0;
let rerunTimer = 0;
let lastRunMs = 0;
let lastResult = null;

function onParamsChanged(needsWarmupCheck = false) {
  if (needsWarmupCheck) { loadWindow(S.windowStart); return; }
  scheduleSweep();
  // A book that holds overnight loads all of history (src/window.mjs), so one run
  // can take most of a second. Run on every step, that would freeze the slider.
  clearTimeout(rerunTimer);
  if (lastRunMs > 100) { rerunTimer = setTimeout(recompute, 150); return; }
  if (rafPending) return;
  rafPending = requestAnimationFrame(() => { rafPending = 0; recompute(); });
}

function recompute() {
  if (!S.blob || !S.strategyMod) return;
  const t0 = performance.now();

  // explain + trace: why each signal fired, and what the engine did with it,
  // for the entry card and the signals layer (worked out only when asked).
  const run = runStrategy(S.blob, S.strategyMod, S.params, S.exec, { fromMs: S.windowStart, filter: S.filter, studies: S.studies, explain: true, trace: true });
  // The blob runs past the window end so a trade opened inside it can finish;
  // trades opened in that tail belong to the next window, not this one.
  const endMs = S.windowStart + S.rules.windowDays * DAY;
  const cut = run.trades.findIndex((t) => t.entryTime >= endMs);
  const res = cut < 0 ? run : { ...run, trades: run.trades.slice(0, cut) };
  // A window trade closed only because the loaded bars ran out would be cut short
  // of the exit the sweep gives it. Load a 10x longer tail and run again, until
  // the trade closes or the bars reach the end of the data (an overnight hold
  // with no exit signal can run for months).
  const lastT = res.trades[res.trades.length - 1];
  if (lastT && lastT.reason === "EOD" && S.blob.ts[S.blob.ts.length - 1] < S.meta.endMs) {
    S.tailMin *= 10;
    return loadWindow(S.windowStart, { keepTail: true });
  }
  const replay = replayWindow(res.trades, S.windowStart, S.rules);
  const ms = performance.now() - t0;
  lastRunMs = ms;

  lastResult = { res, replay };
  paintChart(res, replay);
  paintStats(res, replay);
  paintTrades(replay);
  queueHash();

  $("perf").innerHTML =
    `<b>${ms.toFixed(1)} ms</b> local re-run<br>${res.tf.close.length.toLocaleString()} × ${S.params.timeframeMin}m bars` +
    (res.signalsGated ? `<br><span style="color:var(--warn)">${res.signalsGated} signals gated</span>` : "") +
    (res.studyGated ? `<br><span style="color:var(--warn)" title="Signal bars whose entry an indicator gate refuses">${res.studyGated} entries refused by indicators</span>` : "");
  queuePostState();
}

function paintChart(res, replay) {
  const blob = S.blob;

  // Rules decide which signals actually became trades, so annotate the strategy's
  // trades with the replay's verdict rather than drawing two separate sets.
  const byKey = new Map();
  for (const e of replay.events) byKey.set(e.k, e);

  // Declared here rather than below because the trade mapping needs it to place
  // each fill at the centre of its own bar.
  const tf = res.tf;

  const trades = res.trades.map((t, k) => {
    const e = byKey.get(k);
    return {
      ...t,
      // Centre of the bar the fill belongs to, not its first minute. Candles
      // are drawn centred on their span, so an endpoint pinned to the span's
      // EDGE sits half a candle off the candle it refers to -- which is what
      // made entries look like they happened a bar after the signal.
      xStart: barCentre(tf, t.entryIdx, t.entrySrc),
      xEnd: barCentre(tf, t.exitIdx, t.exitSrc),
      taken: e ? e.taken : false,
      skip: e ? e.skip : "outside",
      cum: e ? e.cum : null,
    };
  });

  const equityPts = replay.events.filter((e) => e.taken).map((e) => ({
    x: e.t.exitSrc, cum: e.cum, floor: e.floor, pnl: e.t.pnl, need: e.need,
  }));

  const dayBars = replay.days.map((d) => ({
    ...d,
    xStart: indexAtOrAfter(blob.ts, d.firstMs),
    xEnd: indexAtOrAfter(blob.ts, d.lastMs),
  }));

  const priceOverlays = (res.overlays || []).filter((o) => o.pane !== "sub");
  const subOverlays = (res.overlays || []).filter((o) => o.pane === "sub");
  const why = whyLayer(res, trades);

  // Given over to Tradovate indicators, the chart is theirs, with candles of their size. A
  // plain chart is bare the same way, with the candles picked.
  const focus = tvFocused(), candleMin = focus ? S.tv[0].minutes : S.chartTf;
  const bare = focus || plainChart();
  S.chart.setTimeframe(candleMin);
  $("chartTf").value = String(candleMin);
  $("chartTf").disabled = focus;

  // Each chart draws its own indicators (leftSet, RIGHT_SET).
  const own = leftSet();
  const data = {
    token: `${S.windowStart}:${blob.count}`,
    bars: blob,
    trades: bare ? [] : trades,
    replay: bare ? null : replay,
    equityPts,
    dayBars,
    priceOverlays: bare ? [] : priceOverlays,
    subOverlays: bare ? [] : subOverlays,
    studyOverlays: [...studyOverlays(res, own.studies), ...tvOverlays(own.tv)],
    focus: bare,
    why: bare ? null : why,
    signalMarks: !bare && S.showSignals ? signalMarks(res) : null,
    // The news marks are the market's, so a plain chart keeps them.
    ...chartNews(blob, focus),
    // Overlays are indexed in signal-timeframe space; stride lets the renderer
    // convert a 1-minute pixel budget into a sane sampling step.
    // Overlay points land at the CENTRE of the bar that produced them, for the
    // same reason. srcLast put a 5-minute MACD value on the right-hand edge of
    // its own candle, so the indicator read half a candle ahead of the price it
    // was computed from.
    tfToLocal: { localIdx: centresOf(tf), stride: S.params.timeframeMin || 1 },
    lockX: replay.lockMs ? indexAtOrAfter(blob.ts, replay.lockMs) : null,
    // Where the evaluation actually ended — pass or breach, whichever came first.
    resolveX: !bare && (replay.passMs ?? replay.failMs) != null
      ? indexAtOrAfter(blob.ts, replay.passMs ?? replay.failMs) : null,
    title: focus ? `MNQ · ${S.tv.map((x) => x.name).join(" + ")}` : plainChart() ? "MNQ" : `MNQ · ${S.strategyDesc.name}`,
    initialView: (focus && tvDayView()) || presetView(S.winStartLocal),
  };
  S.chart.setData(data);
  // The right-hand chart: the same data and trades, its own candles and its own indicators.
  if (S.split && S.chart2) S.chart2.setData({ ...data, studyOverlays: [...studyOverlays(res, RIGHT_SET.studies), ...tvOverlays(RIGHT_SET.tv)] });
}

// ──────────────────────────── the zoom presets ────────────────────────────
// A day, five trading days, or the window. The choice holds as the window moves, so
// the arrows walk through a day at a time; [ and ] walk the view within the bars.
const PRESET_DAYS = { day: 1, week: 5 };
function presetView(i) {
  const days = PRESET_DAYS[S.zoom];
  return days && S.blob.count ? sessionView(S.blob, i, days) : [S.winStartLocal, Math.min(S.blob.count, S.winEndLocal + 1)];
}
function paintZoom() {
  for (const b of $("zoomPick").querySelectorAll("button")) b.classList.toggle("on", b.dataset.zoom === S.zoom);
}
function setZoom(mode) {
  S.zoom = mode;
  try { saveLocal("mnq.zoom", mode); } catch { /* private mode */ }
  paintZoom();
  const c = S.chart, whole = c.i1 - c.i0 >= (S.winEndLocal - S.winStartLocal) * 0.9;
  // from the selected trade if there is one, then wherever the view is looking
  const tf = lastResult && lastResult.res.tf, k = S.why && tf ? indexAtOrAfter(tf.ts, S.why.ts) : -1;
  const at = k >= 0 && k < tf.ts.length ? tf.srcFirst[k] : whole ? S.winStartLocal : Math.floor((c.i0 + c.i1) / 2);
  const v = presetView(at);
  for (const k of charts()) k.zoomTo(v[0], v[1]);
}
function pageView(dir) {
  const days = PRESET_DAYS[S.zoom];
  for (const c of charts()) {
    if (!days) { const w = c.i1 - c.i0; c.zoomTo(c.i0 + dir * w, c.i1 + dir * w); continue; }
    const v = sessionView(S.blob, stepDays(S.blob, Math.ceil(c.i0), dir * days), days);
    c.zoomTo(v[0], v[1]);
  }
}

// Redraw without re-running anything: a study's colour or visibility changed.
function repaint() { if (lastResult) paintChart(lastResult.res, lastResult.replay); }

// An indicator's setting moved. The strategy's trades have not, so only the
// indicator runs again: at most once a frame, or on a pause in the drag if a run
// takes longer than that, which keeps the slider moving whatever the script costs.
let tvRaf = 0, tvPause = 0, tvRunMs = 0;
function tvRepaint() {
  const go = () => { tvRaf = 0; repaint(); queueHash(); };
  clearTimeout(tvPause);
  if (tvRunMs > 50) tvPause = setTimeout(go, 120);
  else if (!tvRaf) tvRaf = requestAnimationFrame(go);
}

function statCell(k, v, cls = "") {
  return `<div class="stat"><div class="stat-k">${k}</div><div class="stat-v ${cls}">${v}</div></div>`;
}

function paintStats(res, replay) {
  const st = replay.stats;
  const R = replay.rules;

  const badge = $("verdict").firstElementChild;
  badge.className = "badge " + (replay.outcome === "PASS" ? "pass" : replay.outcome === "FAIL" ? "fail" : "open");
  badge.textContent = replay.outcome === "IN_PROGRESS" ? "UNRESOLVED" : replay.outcome;

  // The consistency rule can raise what this window must reach above the target.
  const needed = Math.max(R.profitTarget, st.profitNeeded || 0);
  const raised = needed > R.profitTarget + 0.5;
  const pct = Math.max(0, Math.min(100, (st.netPnl / needed) * 100));
  const sign = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "");

  $("statGrid").innerHTML =
    `<div class="stat wide">
       <div class="stat-k">Net P&amp;L · target ${fmtUsd(R.profitTarget)}${raised
         ? ` <span class="warn">→ ${fmtUsd(needed)}: best day ${fmtUsd(st.bestDay)} is over ${R.consistencyPct}%</span>` : ""}</div>
       <div class="stat-v ${sign(st.netPnl)}">${fmtUsd(st.netPnl)}</div>
       <div class="progress"><div style="width:${pct}%"></div></div>
     </div>` +
    statCell("Trades taken", st.trades) +
    statCell("Skipped by rules", st.skipped, st.skipped ? "neg" : "") +
    statCell("Win rate", st.winRate.toFixed(1) + "%") +
    statCell("Profit factor", Number.isFinite(st.profitFactor) ? st.profitFactor.toFixed(2) : "∞") +
    statCell("Expectancy", fmtUsd(st.expectancy, 2), sign(st.expectancy)) +
    statCell("Trading days", st.tradingDays) +
    statCell("Best day", fmtUsd(st.bestDay), sign(st.bestDay)) +
    statCell("Consistency", st.netPnl > 0 ? st.consistencyRatio.toFixed(0) + "%" + (st.consistencyBreached ? " ⚠" : "") : "—",
             st.netPnl > 0 && st.consistencyRatio > R.consistencyPct ? "neg" : "") +
    statCell("Closest to breach", st.minCushion == null ? "—" : fmtUsd(st.minCushion),
             st.minCushion != null && st.minCushion < 500 ? "neg" : "") +
    statCell("Floor now", fmtUsd(st.finalFloor) + (st.locked ? " 🔒" : "")) +
    statCell("Days used", `${st.daysUsed} / ${R.windowDays}`) +
    // Fees for trades that were ACTUALLY taken before the window resolved — not
    // the whole 30 days, which would count trades that never happened.
    statCell("Commission", fmtUsd(replay.events.reduce((a, e) => a + (e.taken ? e.t.fees : 0), 0)), "neg");

  $("topStats").innerHTML =
    `<div class="tstat"><div class="tstat-k">Net P&amp;L</div><div class="tstat-v ${sign(st.netPnl)}">${fmtUsd(st.netPnl)}</div></div>` +
    `<div class="tstat"><div class="tstat-k">Trades</div><div class="tstat-v">${st.trades}${st.skipped ? ` <span style="color:var(--dim)">+${st.skipped} skipped</span>` : ""}</div></div>` +
    `<div class="tstat"><div class="tstat-k">Win rate</div><div class="tstat-v">${st.winRate.toFixed(1)}%</div></div>` +
    `<div class="tstat"><div class="tstat-k">Profit factor</div><div class="tstat-v">${Number.isFinite(st.profitFactor) ? st.profitFactor.toFixed(2) : "∞"}</div></div>` +
    `<div class="tstat"><div class="tstat-k">Closest to breach</div><div class="tstat-v ${st.minCushion != null && st.minCushion < 500 ? "neg" : ""}">${st.minCushion == null ? "—" : fmtUsd(st.minCushion)}</div></div>`;
}

// ─────────────────────────── window loading ───────────────────────────
// Windows start where the sweep's do -- the data's first bar plus whole days --
// so the window on screen is always one the sweep scored.
function snapToSweep(ms) {
  const last = Math.floor((S.meta.endMs - S.rules.windowDays * DAY - S.meta.startMs) / DAY);
  return S.meta.startMs + Math.max(0, Math.min(last, Math.round((ms - S.meta.startMs) / DAY))) * DAY;
}

async function loadWindow(startMs, { keepTail = false } = {}) {
  startMs = snapToSweep(startMs);
  S.windowStart = startMs;
  if (!keepTail) S.tailMin = DEFAULT_TAIL_MIN;
  // Warm-up and tail as src/window.mjs sets them: enough history before the
  // window for the strategy's indicators to match the full-history run, and
  // enough after it for the window's last trade to finish. test.mjs checks the
  // result against the sweep for every strategy.
  // The studies the other charts only draw need their warm-up too.
  const span = windowSpan(S.strategyMod, S.params, { tailMin: S.tailMin, filter: S.filter, exec: S.exec, studies: [...S.studies, ...lookStudies()] });
  const warmupMin = Math.max(span.warmupMin, tvWarmupMin()), tailMin = span.tailMin;
  S.loadedWarmupMin = warmupMin;

  const url = `/api/window?start=${startMs}&days=${S.rules.windowDays}&warmupMin=${warmupMin}&tailMin=${tailMin}&data=${S.data}`;
  // Opening a link asks twice, for the strategy and then its settings, and a book
  // that holds overnight is 70 MB of bars.
  if (url !== S.blobUrl) {
    S.blob = parseWindowBlob(await fetch(url).then((r) => r.arrayBuffer()));
    S.blob.rolls = S.meta.meta?.rollovers || [];   // percentages are of each contract's own price
    S.blobUrl = url;
  }
  S.winStartLocal = indexAtOrAfter(S.blob.ts, startMs);
  S.winEndLocal = indexAtOrAfter(S.blob.ts, startMs + S.rules.windowDays * DAY);

  // The box shows the trading day the window opens on (its session starts the
  // evening before), so a typed date comes back as the same date.
  const first = S.blob.tday[Math.min(S.winStartLocal, S.blob.tday.length - 1)];
  $("startDate").value = new Date(first * DAY).toISOString().slice(0, 10);
  const end = new Date(startMs + S.rules.windowDays * DAY);
  $("winRange").textContent = `→ ${end.toISOString().slice(0, 10)}`;
  $("winRange").title = `${(S.winEndLocal - S.winStartLocal).toLocaleString()} 1-minute bars in this window`;
  if (S.nav) {
    // A plain chart has no sweep to colour the strip, which still picks the date.
    if (plainChart()) S.nav.set([], [S.meta.startMs, S.meta.endMs], startMs);
    else {
      if (S.nav.windows && !S.nav.windows.length) S.nav.windows = null;    // back from one: its sweep is coming
      S.nav.cursorMs = startMs; S.nav.draw();
    }
  }

  const settled = recompute();   // a promise while a longer tail is still loading
  scheduleSweep();
  return settled;
}

// The current settings need more history before the window than is loaded.
function warmupGrew() {
  const need = windowSpan(S.strategyMod, S.params, { filter: S.filter, exec: S.exec, studies: [...S.studies, ...lookStudies()] }).warmupMin;
  return Math.max(need, tvWarmupMin()) > (S.loadedWarmupMin || 0);
}

function stepWindow(days) {
  const lo = S.meta.startMs;
  const hi = S.meta.endMs - S.rules.windowDays * DAY;
  loadWindow(Math.max(lo, Math.min(hi, S.windowStart + days * DAY)));
}

// ──────────────────────── full-history sweep ────────────────────────
// Colour and visibility are only how a study is drawn.
const studyConfig = () => S.studies.map(({ id, type, tf, params, gate }) => ({ id, type, tf, params, gate }));
function sweepKey() {
  return JSON.stringify([S.data, S.strategyDesc.id, S.eval, S.params, S.exec, S.rules, S.funded, S.filter, studyConfig()]);
}

function scheduleSweep() {
  clearTimeout(S.sweepTimer);
  if (plainChart()) return;          // no trades, nothing to sweep
  // The window panel updates instantly, but the sweep needs the server and all
  // 1.77M bars — so flag the numbers as stale the moment they stop being true.
  if (S.sweep && sweepKey() !== S.lastSweepKey && !S.sweepStale) {
    S.sweepStale = true;
    paintSweepStats();
    paintRuns();
  }
  S.sweepTimer = setTimeout(runSweep, 700);
}

async function runSweep() {
  if (POP || plainChart()) return;   // a pop-out has no sidebar to sweep for, a plain chart no trades
  const key = sweepKey(), strategyId = S.strategyDesc.id;
  if (S.sweeping) return;
  if (key === S.lastSweepKey) {
    // The settings came back to what was last swept, so its numbers are true again.
    if (S.sweepStale) { S.sweepStale = false; paintSweepStats(); paintRuns(); }
    return;
  }
  S.sweeping = true;
  $("runSweep").disabled = true;
  if (!S.sweep) paintSweepStats();

  try {
    const r = await fetch("/api/sweep", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        strategyId: S.strategyDesc.id, eval: S.eval, data: S.data,
        params: S.params, exec: S.exec, rules: S.rules, funded: S.funded, filter: S.filter,
        studies: studyConfig(),
        stepDays: 1,
      }),
    }).then((x) => x.json());

    if (r.error) throw new Error(r.error);
    if (strategyId !== S.strategyDesc.id) return;   // answers a strategy no longer on screen
    S.lastSweepKey = key;
    S.sweep = r;
    // The settings may have moved while it ran, and then this is already old.
    S.sweepStale = sweepKey() !== key;
    if (!S.sweepStale) recordRun(r, key);

    S.nav.set(r.windows, [S.meta.startMs, S.meta.endMs], S.windowStart);
    paintSweepStats();
    paintFundedStats();
    paintBreakdown();
    paintEdge();
    paintRuns();
  } catch (e) {
    toast(e.message, true);
    S.failedSweepKey = key;
    S.sweepStale = !!S.sweep;     // what is shown is still the last good settings'
    paintSweepStats();
    $("navSummary").innerHTML = `<span class="k">sweep failed</span>`;
  } finally {
    S.sweeping = false;
    $("runSweep").disabled = plainChart();
    // A timer that fired while this ran found a sweep going and gave up, so the
    // newest settings are still owed one.
    const now = sweepKey();
    if (now !== S.lastSweepKey && now !== S.failedSweepKey) scheduleSweep();
    queuePostState();
  }
}

// ─────────────────────────────── the chart link ───────────────────────────────
// The page tells the server what it shows -- strategy, every setting, the window
// on screen, the visible range, the trade under the cursor, the window's result
// and the sweep's -- whenever that changes, and applies changes the server pushes
// to it. The MCP server's chart_state / chart_apply tools are the other end, so a
// prompt beside the chart can read it and drive it.
const isoMin = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : null);
// The entry the card explains, in words: its conditions, what the engine did,
// the order and the exit.
function whySnapshot(tr) {
  const res = lastResult && lastResult.res;
  if (!S.why || !res || !res.explain) return null;
  const tf = res.tf, k = indexAtOrAfter(tf.ts, S.why.ts);
  if (k >= tf.ts.length || tf.ts[k] !== S.why.ts) return null;
  const e = res.explain(k), t = res.trades.find((x) => x.sigIdx === k) || null;
  return {
    signalBar: isoMin(tf.ts[k]), barCt: e.bar, dir: e.dir === 1 ? "long" : e.dir === -1 ? "short" : "none", entryAllowed: e.entryOk,
    why: explainLines(e), engine: (e.events || []).map((v) => eventText(v, tf, S.exec)),
    ...(t ? { trade: tr(t), order: describeEntry(t, tf, S.exec, e.events || []), exit: describeExit(t, tf, S.exec, res.exitRule) } : {}),
  };
}

function chartSnapshot(appliedId, applyError) {
  const rp = lastResult && lastResult.replay, st = rp && rp.stats;
  const c = S.chart, cb = c && c.data && c.data.bars;
  const tr = (t) => ({ entry: isoMin(t.entryTime), exit: isoMin(t.exitTime), dir: t.dir === 1 ? "long" : "short", contracts: t.contracts,
                       entryPrice: +t.entryPrice.toFixed(2), exitPrice: +t.exitPrice.toFixed(2), reason: t.reason, pnl: +t.pnl.toFixed(2) });
  return {
    appliedId, applyError,
    strategy: S.strategyDesc && S.strategyDesc.id, strategyName: S.strategyDesc && S.strategyDesc.name,
    eval: S.eval,
    data: S.data, dataEnds: isoMin(S.meta.endMs),
    params: S.params, exec: S.exec, rules: S.rules, filter: S.filter, funded: S.funded,
    studies: S.studies.map((st) => ({ id: st.id, type: st.type, tf: st.tf, params: st.params, gate: st.gate, label: studyLabel(st),
                                      ...(isGating(st) ? { gateText: gateLabel(st.type, st.gate, st.params) } : {}), ...(st.hidden ? { hidden: true } : {}) })),
    tradovate: { chartOnly: S.tvFocus, indicators: S.tv.map((ind, k) => ({ ...tvConfig()[k], problems: ind.problems || [] })) },
    window: { start: isoMin(S.windowStart), tradingDay: $("startDate").value, end: isoMin(S.windowStart + S.rules.windowDays * DAY) },
    view: cb && cb.count ? { from: isoMin(cb.ts[Math.max(0, Math.floor(c.i0))]), to: isoMin(cb.ts[Math.min(cb.count - 1, Math.ceil(c.i1) - 1)]), candleMin: c.candleMin(), zoom: S.zoom } : null,
    // Split: the right-hand chart's candles and its own indicators, which gate nothing.
    rightChart: S.split && S.chart2 ? { candleMin: S.chart2.candleMin(), studies: RIGHT_SET.studies.map((st) => ({ type: st.type, tf: st.tf, params: st.params, label: studyLabel(st) })),
                                        tradovate: tvConfig(RIGHT_SET.tv) } : null,
    result: rp ? { outcome: rp.outcome, net: Math.round(st.netPnl), trades: st.trades, skipped: st.skipped, winRate: +st.winRate.toFixed(1),
                   bestDay: Math.round(st.bestDay), profitNeeded: Math.round(st.profitNeeded),
                   closestToBreach: st.minCushion == null ? null : Math.round(st.minCushion), resolvedAt: isoMin(rp.passMs ?? rp.failMs) } : null,
    trades: rp ? rp.events.slice(0, 300).map((e) => ({ ...tr(e.t), taken: e.taken, ...(e.skip ? { skipped: e.skip } : {}) })) : [],
    hoveredTrade: window._hoverTrade ? { ...tr(window._hoverTrade), taken: window._hoverTrade.taken } : null,
    explained: whySnapshot(tr),
    sweep: S.sweep ? { ...S.sweep.summary, eval: S.sweep.eval, stale: !!S.sweepStale, funded: S.sweep.funded || null,
                       ...(S.sweep.edge && S.sweep.edge.length ? { indicatorEdge: S.sweep.edge } : {}) } : null,
    baseline: S.baseline ? { strategy: S.baseline.strategy, eval: S.baseline.eval, at: new Date(S.baseline.at).toISOString(), settings: changesText(S.baseline),
                             compared: S.run ? compareRuns(S.baseline, S.run).rows.map(({ label, pair }) => ({ period: label, ...pair })) : null } : null,
  };
}
function postState(appliedId, applyError) {
  if (POP) return;          // chart_state reads the main window
  fetch("/api/chart/state", { method: "POST", headers: { "content-type": "application/json" },
                              body: JSON.stringify(chartSnapshot(appliedId, applyError)) }).catch(() => {});
}
let postTimer = 0;
function queuePostState() { clearTimeout(postTimer); postTimer = setTimeout(() => postState(), 250); }

// Settings from outside -- the chart link, or a URL -- applied through the same
// paths the sidebar uses. Values read from a URL are strings, and take the type
// of the setting they replace.
async function applySettings(m) {
  if (m.strategy && !S.strategyList.some((s) => s.id === m.strategy)) throw new Error(`unknown strategy "${m.strategy}"`);
  const startMs = m.date ? Date.parse(m.date + "T00:00:00Z") : S.windowStart;
  if (!Number.isFinite(startMs)) throw new Error(`"${m.date}" is not a date (use YYYY-MM-DD)`);
  if (m.eval != null && !EVALS[String(m.eval)]) throw new Error(`unknown eval "${m.eval}"; one of ${EVAL_IDS.join(", ")}`);
  if (m.data != null && !DATA_LABEL[m.data]) throw new Error(`no bars called "${m.data}": latest or main`);
  // checked before anything changes, so a bad study leaves the page as it was
  const studies = m.studies == null ? null : adoptStudies(m.studies.map((st) => resolveStudy(st, { strict: !m.fromUrl })));
  const tv = m.tradovate == null ? null : await Promise.all(m.tradovate.map(tvMake));
  const keysOf = (o) => new Set(Object.keys(o));
  const check = (what, obj, valid) => {
    const bad = Object.keys(obj || {}).filter((k) => !valid.has(k));
    if (bad.length) throw new Error(`unknown ${what} key${bad.length > 1 ? "s" : ""}: ${bad.join(", ")}`);
  };
  if (m.data != null && m.data !== S.data) await switchData(m.data, { load: false });
  if (m.strategy && m.strategy !== S.strategyDesc.id) await selectStrategy(m.strategy);
  if (m.eval != null) setEval(String(m.eval));
  if (m.reset) Object.assign(S, baseConfig());
  if (studies) { S.studies = studies; saveStudies(); }
  if (tv) S.tv = tv;
  const focus = m.tvFocus ?? m.chartOnly;
  if (focus != null) S.tvFocus = !!focus;
  if (tv || focus != null) saveTv();
  check("params", m.params, new Set([...(S.strategyMod.params || []).map((d) => d.key), "timeframeMin"]));
  check("exec", m.exec, keysOf(S.meta.defaults.exec));
  check("rules", m.rules, keysOf(S.meta.defaults.rules));
  check("filter", m.filter, new Set([...Object.keys(NO_FILTER), ...FILTER_PARAMS.map((d) => d.key)]));
  check("funded", m.funded, keysOf(S.meta.defaults.funded));
  for (const name of ["params", "exec", "rules", "filter", "funded"]) {
    const o = { ...(m[name] || {}) };
    if (m.fromUrl) for (const k of Object.keys(o)) o[k] = coerceLike(S[name][k], o[k]);
    Object.assign(S[name], o);
  }
  renderEvalTabs();
  renderSidebar();
  await loadWindow(startMs);
  if (tv) tvShowDay();
  tvCheckForming();      // the state that goes back reports the finished checks
  if (m.sweep) {
    // an automatic sweep may already be running, for settings just replaced
    while (S.sweeping) await new Promise((r) => setTimeout(r, 100));
    S.lastSweepKey = "";
    await runSweep();
  }
}
// A change pushed by the chart link, confirmed with the state that results.
async function applyChange(m) {
  try {
    await applySettings(m);
    clearTimeout(postTimer);
    postState(m.id);
  } catch (e) {
    postState(m.id, e.message);
  }
}
function connectChartLink() {
  const es = new EventSource("/api/chart/events");
  es.addEventListener("apply", (ev) => { try { applyChange(JSON.parse(ev.data)); } catch { /* malformed: ignore */ } });
}

// ─────────────────────────────── the evaluation tabs ───────────────────────────────
// The $3,000 and $1,250 evaluations (src/evals.mjs). Switching resets what an eval
// decides -- the firm's numbers, and the strategy's own settings for that eval --
// and keeps every other change made since the strategy was picked.
function setEval(id) {
  if (id === S.eval) return;
  const owned = evalKeys(S.strategyMod), before = baseConfig(), keep = {};
  for (const g of ["params", "exec", "rules", "filter"]) {
    keep[g] = {};
    for (const [k, v] of Object.entries(S[g]))
      if (!owned.has(`${g}.${k}`) && JSON.stringify(v) !== JSON.stringify(before[g][k])) keep[g][k] = v;
  }
  S.eval = id;
  const after = baseConfig();
  for (const g of ["params", "exec", "rules", "filter"]) S[g] = { ...after[g], ...keep[g] };
  try { saveLocal("mnq.eval", id); } catch { /* private mode */ }
}
async function switchEval(id) {
  if (id === S.eval || !EVALS[id]) return;
  setEval(id);
  renderEvalTabs();
  renderSidebar();
  await loadWindow(S.windowStart);
  toast(`${EVALS[id].label}: ${EVALS[id].blurb}`);
}
function renderEvalTabs() {
  const host = $("evalTabs");
  host.innerHTML = EVAL_IDS.map((id) =>
    `<button role="tab" data-eval="${id}" aria-selected="${id === S.eval}" class="${id === S.eval ? "on" : ""}" title="${EVALS[id].blurb} (E switches)">${EVALS[id].label}</button>`).join("");
  const own = S.strategyMod && S.strategyMod.evals && S.strategyMod.evals[S.eval];
  const list = own ? ["params", "exec", "filter", "rules"].flatMap((g) => Object.entries(own[g] || {}).map(([k, v]) =>
    `${(SETTING_LABEL.get(k) || k).toLowerCase()} ${/Usd$/.test(k) ? fmtUsd(v) : v}`)) : [];
  $("evalDesc").textContent = EVALS[S.eval].blurb + (list.length ? ` · this strategy's own for it: ${list.join(", ")}` : "");
}
// A setting's sidebar label, without its units and "(0 = off)" notes.
const SETTING_LABEL = new Map([...EXEC_PARAMS, ...ORDER_PARAMS, ...SESSION_PARAMS, ...RULES_PARAMS, ...FILTER_PARAMS, ...FUNDED_PARAMS]
  .map((d) => [d.key, d.label.replace(/\s*\([^)]*\)\s*$/, "").replace(/\s*\$$/, "")]));

// ─────────────────────────────── the address bar ───────────────────────────────
// The URL carries the strategy, the window, the evaluation, the indicators and
// every setting that differs from the strategy's own defaults under that eval
// (#s=<id>&d=<trading day>&e=1250&x.slippageTicks=1 ...), so a view can be
// bookmarked, shared or reloaded and come back exactly.
const URL_GROUPS = { p: "params", x: "exec", r: "rules", f: "filter", u: "funded" };
function baseConfig() {
  return { ...evalBase(S.strategyMod, S.eval), funded: { ...S.meta.defaults.funded } };
}
// Studies in the address bar: type:tf:key=value,...:gate:colour, joined by "~",
// with only the params that differ from the study's defaults.
function studiesToUrl(list) {
  return list.map((st) => {
    const d0 = resolveStudy({ type: st.type }).params;
    const ps = Object.entries(st.params).filter(([k, v]) => v !== d0[k]).map(([k, v]) => `${k}=${v}`).join(",");
    return [st.type, st.tf || 0, ps, st.gate === "off" ? "" : st.gate, (st.color || "").replace("#", ""), st.hidden ? "h" : ""].join(":").replace(/:+$/, "");
  }).join("~");
}
function studiesFromUrl(s) {
  if (!s) return [];
  return s.split("~").filter(Boolean).map((part) => {
    const [type, tf, ps, gate, color, hidden] = part.split(":");
    const params = {};
    for (const kv of (ps || "").split(",").filter(Boolean)) { const i = kv.indexOf("="); if (i > 0) params[kv.slice(0, i)] = kv.slice(i + 1); }
    for (const [k, v] of Object.entries(params)) { const n = Number(v); if (v.trim() !== "" && !Number.isNaN(n)) params[k] = n; }
    return { type, tf: Number(tf) || 0, params, gate: gate || "off", ...(color ? { color: "#" + color } : {}), ...(hidden === "h" ? { hidden: true } : {}) };
  });
}
// Tradovate indicators: name!minutes!key=value,... joined by "~".
const tvToUrl = (list) => list.map((c) => [c.name, c.minutes, Object.entries(c.props).map(([k, v]) => `${k}=${v}`).join(","), c.hidden ? "h" : ""].join("!").replace(/!+$/, "")).join("~");
function tvFromUrl(s) {
  if (!s) return [];
  return s.split("~").filter(Boolean).map((part) => {
    const [name, minutes, ps, hidden] = part.split("!"), props = {};
    for (const kv of (ps || "").split(",").filter(Boolean)) { const i = kv.indexOf("="); if (i > 0) props[kv.slice(0, i)] = kv.slice(i + 1); }
    return { name, minutes: Number(minutes) || 0, props, hidden: hidden === "h" };
  });
}
function coerceLike(current, raw) {
  if (raw === "null") return null;
  if (typeof current === "boolean") return raw === "true";
  if (typeof current === "number" || current == null) {
    const n = Number(raw);
    if (raw.trim() !== "" && !Number.isNaN(n)) return n;
    return current == null ? (raw === "true" ? true : raw === "false" ? false : raw) : current;
  }
  return raw;
}
function urlHash() {
  const q = new URLSearchParams(), base = baseConfig();
  q.set("s", S.strategyDesc.id);
  q.set("d", $("startDate").value);
  q.set("data", S.data);
  if (S.eval !== DEFAULT_EVAL) q.set("e", S.eval);
  if (S.studies.length) q.set("st", studiesToUrl(S.studies));
  if (S.tv.length) q.set("tv", tvToUrl(tvConfig()));
  if (S.tv.length && !S.tvFocus) q.set("tvf", "0");
  for (const [g, name] of Object.entries(URL_GROUPS))
    for (const [k, v] of Object.entries(S[name]))
      if (typeof v !== "function" && !Object.is(v, base[name][k]) && JSON.stringify(v) !== JSON.stringify(base[name][k])) q.set(`${g}.${k}`, String(v));
  return "#" + q.toString();
}
// Kept as well, so a visit with no link opens where the last one left off.
let hashTimer = 0;
function queueHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    if (!S.booted) return;
    const h = urlHash();
    if (h !== location.hash) history.replaceState(null, "", h);
    try { saveLocal("mnq.last", h); } catch { /* private mode */ }
    if (!POP && BC) BC.postMessage({ type: "state", hash: h });
  }, 300);
}
// And what was in view, in time, for the same window.
function saveView() {
  const c = S.chart, b = S.blob;
  if (!S.booted || !b || !b.count) return;
  const at = (i) => b.ts[Math.max(0, Math.min(b.count - 1, Math.round(i)))];
  try { saveLocal("mnq.view", JSON.stringify({ start: S.windowStart, from: at(c.i0), to: at(c.i1 - 1) })); } catch { /* private mode */ }
}
function restoreView() {
  try {
    const v = JSON.parse(localStorage.getItem("mnq.view") || "null");
    if (v && v.start === S.windowStart) S.chart.zoomTo(indexAtOrAfter(S.blob.ts, v.from), indexAtOrAfter(S.blob.ts, v.to) + 1);
  } catch { /* private mode, or an older format */ }
}
function readHash() {
  const q = new URLSearchParams(location.hash.slice(1));
  if (!q.get("s")) return null;
  // A link names its eval and indicators whenever they are not the defaults.
  const m = { strategy: q.get("s"), date: q.get("d") || null, data: q.get("data") || null, reset: true, fromUrl: true,
              eval: q.get("e") || DEFAULT_EVAL, studies: studiesFromUrl(q.get("st")),
              tradovate: tvFromUrl(q.get("tv")), tvFocus: q.get("tvf") !== "0" };
  for (const name of Object.values(URL_GROUPS)) m[name] = {};
  for (const [k, v] of q) {
    const i = k.indexOf("."), name = i > 0 ? URL_GROUPS[k.slice(0, i)] : null;
    if (name) m[name][k.slice(i + 1)] = v;
  }
  return m;
}

// ─────────────────────────────── misc UI ───────────────────────────────
let toastTimer = 0;
function toast(msg, isErr = false) {
  const el = $("toast");
  el.textContent = msg;
  el.className = "toast" + (isErr ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3500);
}

// Red-folder releases in the window: the marks, and the news rule's windows when one is set.
function chartNews(blob, focus) {
  if (focus || !S.showNews || !blob.count) return { news: null, newsSpans: null };
  const ev = newsBetween(blob.ts[0], blob.ts[blob.count - 1] + 60000), ts = blob.ts.subarray(0, blob.count);
  const ruled = S.exec.newsRule === "noentry" || S.exec.newsRule === "flat";
  return { news: newsMarks(ts, ev, NEWS_KINDS), newsSpans: ruled ? newsSpans(ts, ev, S.exec.newsBeforeMin, S.exec.newsAfterMin) : null };
}

function tradeTooltip(t, ev) {
  const el = $("tooltip");
  const C = S.hoverChart || S.chart;
  const sg = !t && C && C.hoverSignal;
  const nw = !t && !sg && C && C.hoverNews;
  if (nw && ev) {
    const blob = C.data.bars;
    el.innerHTML = `<div class="t-head" style="color:#ff6b6b">RED-FOLDER NEWS · ${esc(newsClock(nw, blob.ts, blob.ctMin))}</div>` +
      nw.kinds.map((k) => `<div class="t-ev">${esc(NEWS_KINDS[k] ? NEWS_KINDS[k].label : k)}</div>`).join("") +
      (S.exec.newsRule === "noentry" || S.exec.newsRule === "flat"
        ? `<div class="t-hint">${S.exec.newsRule === "flat" ? "Flat" : "No new trades"} from ${+S.exec.newsBeforeMin || 0} min before to ${+S.exec.newsAfterMin || 0} min after</div>`
        : `<div class="t-hint">Session rules → Red-folder news to stand aside</div>`);
    el.classList.remove("hidden");
    el.style.left = Math.min(window.innerWidth - el.offsetWidth - 8, ev.clientX + 14) + "px";
    el.style.top = Math.min(window.innerHeight - el.offsetHeight - 8, ev.clientY + 14) + "px";
    return;
  }
  if (!t && !sg) { el.classList.add("hidden"); return; }
  const row = (k, v, cls = "") => `<div class="row"><span>${k}</span><span class="${cls}">${v}</span></div>`;
  const res = lastResult && lastResult.res;
  const e = res && res.explain ? res.explain(t ? t.sigIdx : sg.k) : null;
  if (sg) {
    // a signal marker: what fired, and what the engine did with it
    const evs = (e && e.events) || [];
    // what refused the entry, when the strategy or a study did
    const no = e && e.dir && !e.entryOk ? e.checks.filter((c) => (c.role === "size" || c.role === "entry") && c.pass === false) : [];
    el.innerHTML = `<div class="t-head" style="color:${sg.dir === 1 ? "var(--bull)" : "var(--bear)"}">${sg.dir === 1 ? "LONG" : "SHORT"} SIGNAL · ${esc(e ? e.bar : "")} CT</div>` +
      (e && e.title ? `<div class="t-why">${esc(e.title)}</div>` : "") +
      evs.map((v) => `<div class="t-ev">${esc(eventText(v, res.tf, S.exec))}</div>`).join("") +
      no.map((c) => `<div class="t-ev" style="color:#ffb4b2">✗ ${esc(c.label)}${c.text ? `: ${esc(c.text)}` : ""}</div>`).join("") +
      `<div class="t-hint">Click for what triggered it</div>`;
    el.classList.remove("hidden");
    el.style.left = Math.min(window.innerWidth - el.offsetWidth - 8, ev.clientX + 14) + "px";
    el.style.top = Math.min(window.innerHeight - el.offsetHeight - 8, ev.clientY + 14) + "px";
    return;
  }
  const dir = t.dir === 1 ? "LONG" : "SHORT";
  const color = !t.taken ? "var(--dim)" : t.pnl > 0 ? "var(--bull)" : "var(--bear)";
  el.innerHTML =
    `<div class="t-head" style="color:${color}">${dir} ${t.contracts} @ ${t.entryPrice.toFixed(2)}${t.taken ? "" : " · SKIPPED"}</div>` +
    (e && e.title ? `<div class="t-why">${esc(e.title)}</div>` : "") +
    (t.taken
      ? row("P&L", fmtUsd(t.pnl, 2), t.pnl > 0 ? "" : "") + row("Exit", `${t.exitPrice.toFixed(2)} (${t.reason})`)
      : row("Blocked by", { profitStop: "daily profit stop", breaker: "your daily breaker", dailyLoss: "firm daily limit", outside: "outside window" }[t.skip] || t.skip)) +
    row("Stop / target", `${t.stop.toFixed(2)} / ${t.target.toFixed(2)}`) +
    row("MAE / MFE", `${fmtUsd(t.mae)} / ${fmtUsd(t.mfe)}`) +
    row("Bars held", t.bars) +
    row("Entered", `${new Date(tradingDayOf(t.entryTime) * DAY).toISOString().slice(0, 10)} ${ctClock(t.entryCt)} CT`) +
    (t.taken && t.cum != null ? row("Equity after", fmtUsd(t.cum)) : "") +
    `<div class="t-hint">Click for what triggered it</div>`;
  el.classList.remove("hidden");
  const pad = 14;
  el.style.left = Math.min(window.innerWidth - el.offsetWidth - 8, ev.clientX + pad) + "px";
  el.style.top = Math.min(window.innerHeight - el.offsetHeight - 8, ev.clientY + pad) + "px";
}

// ─────────────────────────────── the strategy picker ───────────────────────────────
// Every book by its full name, grouped by family with the best first and favourites
// on top. The rates are the measured table's, at each book's defaults, under the
// evaluation in force: what the book is worth trying for. The sweep measures the
// settings actually on screen.
const FAVS = (() => { try { return new Set(JSON.parse(localStorage.getItem("mnq.favs") || "[]")); } catch { return new Set(); } })();
let pickAt = -1;
function paintPicker() {
  const whole = (v) => (v == null ? "" : v.toFixed(0));
  const groups = pickerRows(S.strategyList, S.strategyTable.rows, S.eval, FAVS, $("stratSearch").value);
  $("stratCols").textContent = `2026 pass, ${EVALS[S.eval].label}, a tick of slippage a side · Jan–Mar·Apr–Jul`;
  $("stratList").innerHTML = groups.map((g) => `<div class="pk-head">${g.title}</div>` + g.books.map((s) => {
    const b = s.book;
    return `<div class="pk-row${s.id === S.strategyDesc.id ? " current" : ""}" role="option" data-id="${s.id}" title="${esc(s.description || s.name)}">` +
      `<button class="pk-star${s.fav ? " on" : ""}" data-star="${s.id}" tabindex="-1" title="${s.fav ? "Remove from favourites" : "Add to favourites"}">★</button>` +
      `<span class="pk-name">${esc(s.name)}</span><span class="pk-rate">${b ? b.rate.toFixed(1) : s.chartOnly ? "" : "—"}</span>` +
      `<span class="pk-q">${b && b.q1 != null ? `${whole(b.q1)}·${whole(b.q2)}` : ""}</span></div>`;
  }).join("")).join("") || `<div class="sweep-empty">Nothing matches.</div>`;
  pickAt = -1;
}
const pickerOpen = () => !$("stratPop").classList.contains("hidden");
function openPicker() {
  const pop = $("stratPop"), at = $("stratBtn").getBoundingClientRect();
  pop.style.top = `${at.bottom + 4}px`;
  pop.style.left = `${Math.max(6, at.left)}px`;
  $("stratSearch").value = "";
  paintPicker();
  pop.classList.remove("hidden");
  $("stratBtn").setAttribute("aria-expanded", "true");
  $("stratSearch").focus();
  const cur = pop.querySelector(".pk-row.current");
  if (cur) cur.scrollIntoView({ block: "center" });
}
function closePicker() {
  $("stratPop").classList.add("hidden");
  $("stratBtn").setAttribute("aria-expanded", "false");
}
function movePick(step) {
  const rows = [...$("stratList").querySelectorAll(".pk-row")];
  if (!rows.length) return;
  pickAt = Math.max(0, Math.min(rows.length - 1, pickAt + step));
  rows.forEach((r, k) => r.classList.toggle("at", k === pickAt));
  rows[pickAt].scrollIntoView({ block: "nearest" });
}
function pickStrategy(id) {
  closePicker();
  if (id !== S.strategyDesc.id) selectStrategy(id);
}
function bindPicker() {
  $("stratBtn").onclick = () => (pickerOpen() ? closePicker() : openPicker());
  $("stratSearch").addEventListener("input", paintPicker);
  $("stratSearch").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { movePick(e.key === "ArrowDown" ? 1 : -1); e.preventDefault(); }
    else if (e.key === "Enter") {
      const rows = $("stratList").querySelectorAll(".pk-row"), row = rows[Math.max(0, pickAt)];
      if (row) pickStrategy(row.dataset.id);
    }
  });
  $("stratList").addEventListener("click", (e) => {
    const star = e.target.closest("[data-star]"), row = e.target.closest(".pk-row");
    if (star) {
      const id = star.dataset.star;
      if (!FAVS.delete(id)) FAVS.add(id);
      try { saveLocal("mnq.favs", JSON.stringify([...FAVS])); } catch { /* private mode */ }
      paintPicker();
      $("stratSearch").focus();
    } else if (row) pickStrategy(row.dataset.id);
  });
  document.addEventListener("mousedown", (e) => { if (pickerOpen() && !e.target.closest("#stratPop, #stratBtn")) closePicker(); });
}

// ─────────────────────────────── boot ───────────────────────────────
const FIRST_BOOK = "donchian_1250", FIRST_EVAL = "1250";

async function selectStrategy(id) {
  S.strategyDesc = S.strategyList.find((s) => s.id === id) || S.strategyList[0];
  // also when the switch came from the chart link or a URL
  $("stratName").textContent = S.strategyDesc.name;
  $("stratBtn").title = `${S.strategyDesc.name} (S)`;
  $("strategyDesc").textContent = S.strategyDesc.description || "";
  const mod = await import(`/strategies/${S.strategyDesc.file}?t=${Date.now()}`);
  S.strategyMod = mod.default;
  // Adopt the strategy's own risk envelope if it ships one, since stop width and
  // sizing are part of the result, not incidental settings around it. Same for
  // its regime gate and daily overlays — a config does not reproduce without them
  // -- and for its settings on the evaluation in force (src/evals.mjs).
  const b = evalBase(S.strategyMod, S.eval);
  S.params = b.params; S.exec = b.exec; S.filter = b.filter; S.rules = b.rules;
  renderEvalTabs();
  // Old sweep belongs to a different strategy — drop it rather than show numbers
  // that no longer describe anything on screen.
  S.sweep = null;
  S.run = null;
  S.sweepStale = false;
  S.lastSweepKey = "";
  // A plain chart: the figures a strategy has step aside (style.css), and the sidebar opens on
  // the indicators, which are what it is for.
  const plain = plainChart();
  document.body.classList.toggle("plainchart", plain);
  $("runSweep").disabled = plain;
  if (plain && S.booted) showTab("indicators");
  renderSidebar();
  await loadWindow(S.windowStart);
}

// Which bars the page shows: the latest (every bar the store holds) or the frozen file every
// published figure was measured on. A link names them; otherwise the last choice, and the latest
// on a first visit.
const fetchMeta = (name) => fetch(`/api/meta?data=${encodeURIComponent(name)}`).then((r) => r.json());
const DATA_LABEL = { latest: "Latest bars", main: "Published (to Jul 14)" };
function paintDataset() {
  const day = (ms) => new Date(ms).toISOString().slice(0, 10), list = S.meta.datasets || [], sel = $("dataSet");
  $("datasetInfo").textContent = `${S.meta.bars.toLocaleString()} 1-min bars · ${day(S.meta.startMs)} → ${day(S.meta.endMs)}`;
  sel.innerHTML = list.map((d) => `<option value="${d.name}">${DATA_LABEL[d.name] || d.name}</option>`).join("");
  sel.value = S.data;
  sel.classList.toggle("hidden", list.length < 2);
}
async function switchData(name, { load = true } = {}) {
  if (!DATA_LABEL[name]) throw new Error(`no bars called "${name}": latest or main`);
  if (name === S.data) return;
  const meta = await fetchMeta(name);
  S.meta = meta;
  S.data = meta.data;
  try { saveLocal("mnq.data", S.data); } catch { /* private mode */ }
  paintDataset();
  // A sweep and a window from the other bars describe nothing on screen.
  S.sweep = null; S.run = null; S.sweepStale = false; S.lastSweepKey = ""; S.blobUrl = "";
  const hi = S.meta.endMs - S.rules.windowDays * DAY;
  S.windowStart = Math.max(S.meta.startMs, Math.min(hi, S.windowStart));
  if (load) { await loadWindow(S.windowStart); queueHash(); }
  toast(S.data === "latest" ? `Latest bars, to ${new Date(S.meta.endMs).toISOString().slice(0, 10)}: windows from Jul 15 on are the forward period` : "Published bars, frozen at Jul 14 2026: the figures in the README");
}

async function boot() {
  if (POP) { document.body.classList.add("chartfull", "pop"); document.title = `MNQ chart · ${Number(QS.get("tf")) || "auto"} min · pop-out`; }
  try { S.data = localStorage.getItem("mnq.data") === "main" ? "main" : "latest"; } catch { S.data = "latest"; }
  S.meta = await fetchMeta(S.data);
  S.data = S.meta.data;
  S.exec = { ...S.meta.defaults.exec };
  S.rules = { ...S.meta.defaults.rules };
  S.funded = { ...S.meta.defaults.funded };
  S.filter = { ...NO_FILTER };

  paintDataset();
  $("dataSet").onchange = (e) => switchData(e.target.value).catch((err) => toast(err.message, true));

  S.strategyList = await fetch("/api/strategies").then((r) => r.json());
  if (!S.strategyList.length) { toast("No strategies found in strategies/", true); return; }
  S.tvLib = await fetch("/api/tradovate").then((r) => r.json());
  // A pop-out's own indicators, from its address: at first, the chart's it was popped from.
  if (POP) await loadSet(POP_SET, { studies: studiesFromUrl(QS.get("pst")), tv: tvFromUrl(QS.get("ptv")) });
  S.strategyTable = await fetch("/api/strategies/table").then((r) => r.json()).catch(() => ({ rows: [] }));
  loadRuns();
  bindPicker();

  let tab = "results";
  try { tab = localStorage.getItem("mnq.tab") || tab; } catch { /* private mode */ }
  showTab($("sideTabs").querySelector(`[data-tab="${tab}"]`) ? tab : "results");
  $("sideTabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) showTab(b.dataset.tab); });
  $("setSearch").addEventListener("input", filterSettings);
  $("changedOnly").onclick = (e) => {
    S.changedOnly = !S.changedOnly;
    e.currentTarget.classList.toggle("on", S.changedOnly);
    e.currentTarget.setAttribute("aria-pressed", String(S.changedOnly));
    filterSettings();
  };

  S.chart = new ChartView($("chartWrap"));
  S.chart.onHoverTrade = (t) => { window._hoverTrade = t; if (!t) tradeTooltip(null); queuePostState(); };
  S.chart.onHoverSignal = (sg) => { if (!sg && !window._hoverTrade) tradeTooltip(null); };
  S.chart.onHoverNews = (nw) => { if (!nw && !window._hoverTrade && !S.chart.hoverSignal) tradeTooltip(null); };
  // Red-folder releases on the chart: shown unless turned off, a view preference, kept.
  try { S.showNews = localStorage.getItem("mnq.news") !== "0"; } catch { S.showNews = true; }
  try { const v = localStorage.getItem("mnq.htf"); S.htfDraw = v === "steps" || v === "live" ? v : "smooth"; } catch { S.htfDraw = "smooth"; }
  const newsBtn = $("newsToggle");
  const paintNewsBtn = () => { newsBtn.classList.toggle("on", S.showNews); newsBtn.setAttribute("aria-pressed", String(S.showNews)); };
  paintNewsBtn();
  newsBtn.onclick = () => {
    S.showNews = !S.showNews;
    try { saveLocal("mnq.news", S.showNews ? "1" : "0"); } catch { /* private mode */ }
    paintNewsBtn();
    repaint();
  };
  // A trade or a signal marker clicked: what triggered it (the card has its own close).
  S.chart.onClick = (hit) => { if (hit) selectWhy(hit.trade || hit.signal); };
  S.chart.onTradovateDrawn = tvPaintFit;
  // Every signal bar on the chart, entered or not: a view preference, kept.
  try { S.showSignals = localStorage.getItem("mnq.signals") === "1"; } catch { /* private mode */ }
  const sigBtn = $("sigToggle");
  const paintSigBtn = () => { sigBtn.classList.toggle("on", S.showSignals); sigBtn.setAttribute("aria-pressed", String(S.showSignals)); };
  paintSigBtn();
  sigBtn.onclick = () => {
    S.showSignals = !S.showSignals;
    try { saveLocal("mnq.signals", S.showSignals ? "1" : "0"); } catch { /* private mode */ }
    paintSigBtn();
    repaint();
  };

  // Candle size is a VIEW setting, so it is deliberately not part of the
  // strategy config and never triggers a re-run — the trades on screen are the
  // same trades whatever size the candles are drawn at. Remembered between
  // visits because it is a preference, not part of a result.
  const tfSel = $("chartTf");
  try { S.chartTf = POP ? Number(QS.get("tf")) || 0 : Number(localStorage.getItem("mnq.candles")) || 0; } catch { /* private mode */ }
  tfSel.value = String(S.chartTf);
  S.chart.setTimeframe(S.chartTf);
  tfSel.addEventListener("change", () => {
    S.chartTf = Number(tfSel.value) || 0;
    try { saveLocal("mnq.candles", String(S.chartTf)); } catch { /* private mode */ }
    S.chart.setTimeframe(S.chartTf);
    queuePostState();
  });
  try { const z = localStorage.getItem("mnq.zoom"); if (z === "day" || z === "week") S.zoom = z; } catch { /* private mode */ }
  paintZoom();
  $("zoomPick").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setZoom(b.dataset.zoom); });
  $("pagePrev").onclick = () => pageView(-1);
  $("pageNext").onclick = () => pageView(1);
  $("chartWrap").addEventListener("mousemove", (e) => {
    S.hoverChart = S.chart;
    if (e.target.closest("#whyCard")) { $("tooltip").classList.add("hidden"); return; }   // the card is not the chart
    tradeTooltip(window._hoverTrade, e);
  });
  $("chartWrap").addEventListener("mouseleave", () => tradeTooltip(null));

  // ── the view: the P&L panes, the split, the pop-out, the linked crosshairs ──
  // The equity and daily P&L panes: shown unless switched off (P), a view preference, kept.
  // A pop-out opens without them: it is there for a second timeframe.
  try { S.showBook = POP ? false : localStorage.getItem("mnq.book") !== "0"; } catch { S.showBook = true; }
  const bookBtn = $("bookBtn");
  const paintBook = () => {
    bookBtn.classList.toggle("on", S.showBook);
    bookBtn.setAttribute("aria-pressed", String(S.showBook));
    for (const c of [S.chart, S.chart2]) if (c) c.setShowBook(S.showBook);
  };
  const toggleBook = () => { S.showBook = !S.showBook; try { saveLocal("mnq.book", S.showBook ? "1" : "0"); } catch { /* private mode */ } paintBook(); };
  bookBtn.onclick = toggleBook;
  paintBook();

  // A pointer over any chart, in this window or another, puts the same minute (and, over
  // the price pane, the same price) under the other charts' crosshairs.
  const linkHover = (from, pt) => {
    for (const c of charts()) if (c !== from) c.showLinked(pt);
    if (BC) BC.postMessage({ type: "hover", pt });
  };
  S.chart.onHoverMove = (pt) => linkHover(S.chart, pt);

  // Drawings (lines and boxes on the prices): one list, kept in time and price, shown on every
  // chart in this window and kept between visits.
  try { S.drawings = JSON.parse(localStorage.getItem("mnq.drawings") || "[]"); } catch { S.drawings = []; }
  if (!Array.isArray(S.drawings)) S.drawings = [];
  const drawBtns = [...document.querySelectorAll(".drawbtn")];
  const paintTool = () => drawBtns.forEach((b) => { const on = b.dataset.tool === S.tool; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
  S.setTool = (t) => { S.tool = t || null; for (const c of charts()) c.setTool(S.tool); paintTool(); };
  S.drawingsChanged = () => { try { saveLocal("mnq.drawings", JSON.stringify(S.drawings)); } catch { /* private mode */ } for (const c of charts()) c.requestDraw(); };
  S.hookDrawings = (c) => { c.setDrawings(S.drawings); c.onDrawingsChange = S.drawingsChanged; c.onToolDone = () => S.setTool(null); hookBoxLabels(c); };
  initBoxLabels();
  S.hookDrawings(S.chart);
  drawBtns.forEach((b) => (b.onclick = () => S.setTool(S.tool === b.dataset.tool ? null : b.dataset.tool)));
  $("drawClear").onclick = () => { if (!S.drawings.length) return; S.drawings.length = 0; for (const c of charts()) c.setDrawings(S.drawings); S.drawingsChanged(); };
  if (BC) BC.onmessage = (ev) => {
    const m = ev.data || {};
    if (m.type === "hover") for (const c of charts()) c.showLinked(m.pt);
    // A pop-out goes where the main window goes: the address carries every setting, and
    // the page applies a new one as it would a pasted link.
    else if (m.type === "state" && POP && m.hash && m.hash !== location.hash) location.hash = m.hash;
  };

  // Split (V): a second chart on the right with candles of its own. The zoom presets,
  // paging and reset move both; the mouse zooms and pans each on its own.
  let split = { on: false, tf: 5 };
  try { split = { ...split, ...JSON.parse(localStorage.getItem("mnq.split") || "{}") }; } catch { /* private mode, or an older format */ }
  S.chartTf2 = Number(split.tf) || 0;
  const tfSel2 = $("chartTf2"), splitBtn = $("splitBtn");
  tfSel2.value = String(S.chartTf2);
  const saveSplit = () => { try { saveLocal("mnq.split", JSON.stringify({ on: !!S.split, tf: S.chartTf2 })); } catch { /* private mode */ } };
  const setSplit = (on) => {
    S.split = !!on;
    if (S.split && !S.chart2) {
      const c = new ChartView($("chartWrap2"));
      c.onHoverTrade = (t) => { window._hoverTrade = t; if (!t) tradeTooltip(null); };
      c.onHoverSignal = (sg) => { if (!sg && !window._hoverTrade) tradeTooltip(null); };
      c.onHoverNews = (nw) => { if (!nw && !window._hoverTrade && !c.hoverSignal) tradeTooltip(null); };
      c.onClick = (hit) => { if (hit) selectWhy(hit.trade || hit.signal); };
      c.onHoverMove = (pt) => linkHover(c, pt);
      S.hookDrawings(c);
      c.onTradovateDrawn = tvPaintFit;
      $("chartWrap2").addEventListener("mousemove", (e) => { S.hoverChart = c; tradeTooltip(window._hoverTrade, e); });
      $("chartWrap2").addEventListener("mouseleave", () => tradeTooltip(null));
      S.chart2 = c;
    }
    $("chartWrap2").hidden = !S.split;
    $("tfPick2").hidden = !S.split;
    $("chartTfLabel").textContent = S.split ? "Left" : "Candles";
    splitBtn.setAttribute("aria-pressed", String(S.split));
    if (S.split) {
      S.chart2.setShowBook(S.showBook);
      S.chart2.setTimeframe(S.chartTf2);
      // its own indicators may want more history than is loaded
      if (S.blob && warmupGrew()) loadWindow(S.windowStart); else repaint();
      if (S.chart.data) S.chart2.zoomTo(S.chart.i0, S.chart.i1);      // opening on what the left shows
    } else if (S.chart2) S.chart.showLinked(null);
    if (S.booted) renderSidebar();      // the Indicators tab's Left / Right, and its count
    saveSplit();
  };
  splitBtn.onclick = () => setSplit(!S.split);
  tfSel2.addEventListener("change", () => {
    S.chartTf2 = Number(tfSel2.value) || 0;
    if (S.chart2) S.chart2.setTimeframe(S.chartTf2);
    saveSplit();
    if (S.split && !POP) renderSidebar();      // the Left / Right switch names the candles
  });
  // A pop-out is one chart.
  if (split.on && !POP) setSplit(true);

  // Pop out: this page in a window of its own, for a second monitor. It follows this one
  // over the channel (the day, the strategy, every setting) with candles of its own, and
  // the crosshairs follow each other. Its indicators are its own, starting from the popped
  // chart's: the right-hand one's when split. Chrome and Edge can put it on the other screen
  // (they ask once for leave to place windows); otherwise it opens here, to be dragged across.
  $("popBtn").onclick = () => {
    const tf = S.split ? S.chartTf2 : S.chartTf === 1 ? 5 : 1;
    const from = S.split ? RIGHT_SET : MAIN_SET, q = new URLSearchParams({ pop: "1", tf: String(tf) }), tvList = tvConfig(from.tv);
    if (from.studies.length) q.set("pst", studiesToUrl(from.studies.map((st) => ({ ...st, gate: "off" }))));
    if (tvList.length) q.set("ptv", tvToUrl(tvList));
    const url = `${location.origin}${location.pathname}?${q}${urlHash()}`;
    const w = window.open(url, `mnq-pop-${Date.now()}`, "popup,width=1280,height=800");
    if (!w) { toast("The browser blocked the new window: allow pop-ups for this page", true); return; }
    if (window.getScreenDetails) window.getScreenDetails().then((d) => {
      const other = d.screens.find((sc) => sc !== d.currentScreen);
      if (other && !w.closed) { w.moveTo(other.availLeft, other.availTop); w.resizeTo(other.availWidth, other.availHeight); }
    }).catch(() => { /* not allowed: it stays on this screen */ });
  };

  S.nav = new Navigator($("nav"), (ms) => {
    const hi = S.meta.endMs - S.rules.windowDays * DAY;
    loadWindow(Math.max(S.meta.startMs, Math.min(hi, ms)));
  });
  // 2026 alone by default: on all seven years it gets a sliver of the strip.
  try { S.nav.span = localStorage.getItem("mnq.nav") === "all" ? "all" : "2026"; } catch { /* private mode */ }
  const paintNavSpan = () => { for (const b of $("navSpan").querySelectorAll("button")) b.classList.toggle("on", b.dataset.span === S.nav.span); };
  paintNavSpan();
  $("navSpan").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    S.nav.span = b.dataset.span;
    try { saveLocal("mnq.nav", S.nav.span); } catch { /* private mode */ }
    paintNavSpan();
    S.nav.draw();
  });

  // A link opens what it names. Without one, the last visit's view comes back, and
  // a first visit opens on the book to beat, in the year results are judged on.
  let resumed = false;
  try {
    const last = location.hash ? null : localStorage.getItem("mnq.last");
    if (last) { history.replaceState(null, "", last); resumed = true; }
  } catch { /* private mode */ }
  S.windowStart = Y2026;
  const fromUrl = readHash();
  const urlStart = fromUrl && fromUrl.date ? Date.parse(fromUrl.date + "T00:00:00Z") : NaN;
  if (Number.isFinite(urlStart)) S.windowStart = urlStart;
  if (!fromUrl) {
    try {
      const e = localStorage.getItem("mnq.eval");
      S.eval = e && EVALS[e] ? e : FIRST_EVAL;
      const saved = JSON.parse(localStorage.getItem("mnq.studies") || "[]");
      S.studies = adoptStudies(saved.flatMap((st) => { try { return [{ ...resolveStudy(st), id: st.id, color: st.color, hidden: st.hidden }]; } catch { return []; } }));
      const tv = JSON.parse(localStorage.getItem("mnq.tv") || "null");
      if (tv) {
        S.tvFocus = tv.focus !== false;
        for (const c of tv.list || []) { try { S.tv.push(await tvMake(c)); } catch { /* the file has gone */ } }
      }
    } catch { /* private mode, or a layout from an older version */ }
  }
  $("evalTabs").addEventListener("click", (e) => { const b = e.target.closest("button[data-eval]"); if (b) switchEval(b.dataset.eval); });
  const first = S.strategyList.find((s) => s.id === FIRST_BOOK) || S.strategyList[0];
  await selectStrategy(fromUrl && S.strategyList.some((s) => s.id === fromUrl.strategy) ? fromUrl.strategy : first.id);
  if (fromUrl) await applySettings(fromUrl).catch((e) => toast(`The link's settings: ${e.message}`, true));
  // The right-hand chart's own indicators, as last left. The first time, it takes a copy of the
  // left's (gates off) and keeps its own from then on.
  if (!POP) {
    let right = null;
    try { right = JSON.parse(localStorage.getItem("mnq.right") || "null"); } catch { /* private mode, or an older format */ }
    await loadSet(RIGHT_SET, right || { studies: S.studies, tv: tvConfig(S.tv) });
    if (!right) saveSet(RIGHT_SET);
    paintIndicatorCount();
    if (S.split && (RIGHT_SET.studies.length || RIGHT_SET.tv.length)) { if (warmupGrew()) await loadWindow(S.windowStart); else repaint(); }
  }
  if (resumed) restoreView();
  S.booted = true;
  queueHash();
  window.addEventListener("pagehide", saveView);
  if (!POP) connectChartLink();
  // A link pasted into this tab, or the back button through edited links.
  window.addEventListener("hashchange", () => {
    const m = readHash();
    if (m && location.hash !== urlHash()) applySettings(m).catch((e) => toast(`The link's settings: ${e.message}`, true));
  });

  $("prevWin").onclick = () => stepWindow(-1);
  $("nextWin").onclick = () => stepWindow(1);
  $("startDate").onchange = (e) => {
    const ms = Date.parse(e.target.value + "T00:00:00Z");
    if (Number.isFinite(ms)) loadWindow(ms);
  };
  $("runSweep").onclick = () => { S.lastSweepKey = ""; runSweep(); };
  $("reloadStrategies").onclick = async () => {
    S.strategyList = await fetch("/api/strategies/reload").then((r) => r.json());
    toast(`Loaded ${S.strategyList.length} strategies`);
    await selectStrategy(S.strategyList.some((s) => s.id === S.strategyDesc.id) ? S.strategyDesc.id : S.strategyList[0].id);
  };
  // Back to the strategy as it ships -- its own risk envelope, gate and daily
  // overlays, as selectStrategy() sets them -- not the generic defaults, which
  // would quietly swap its stop, target and size for 2 / 12 ATR at 8 lots.
  $("resetParams").onclick = () => {
    Object.assign(S, baseConfig());
    renderSidebar();
    loadWindow(S.windowStart);
  };

  initDataPanel();
  const help = $("keysHelp"), toggleHelp = () => help.classList.toggle("hidden");
  $("keysBtn").onclick = toggleHelp;
  help.onclick = toggleHelp;
  // Full screen: just the chart and its panes (style.css body.chartfull). The browser's own
  // full screen is asked for on top, and leaving it (its Esc) leaves the mode. Where the
  // browser refuses, the chart still fills the window. The chart re-sizes itself (its
  // ResizeObserver).
  const fullBtn = $("fullBtn"), isFull = () => document.body.classList.contains("chartfull");
  // ƒx (I): this chart's indicators. In full screen and in a pop-out the sidebar is away, so
  // they open beside the chart on their own (style.css body.indside); otherwise the sidebar
  // turns to its Indicators tab.
  const indBtn = $("indBtn");
  const setIndSide = (on) => {
    document.body.classList.toggle("indside", on);
    indBtn.classList.toggle("on", on);
    indBtn.setAttribute("aria-pressed", String(on));
  };
  const toggleInd = () => {
    if (isFull()) { setIndSide(!document.body.classList.contains("indside")); return; }
    showTab("indicators");
    document.body.classList.add("side-open");       // a narrow window's drawer
  };
  indBtn.onclick = toggleInd;
  const setFull = (on) => {
    document.body.classList.toggle("chartfull", on || POP);
    if (!on && !POP) setIndSide(false);
    fullBtn.setAttribute("aria-pressed", String(on));
    fullBtn.title = on ? "Leave full screen (F or Esc)" : "Full screen: just the chart and its panes (F). Esc or F again returns.";
    const root = document.documentElement;
    if (on && !document.fullscreenElement && root.requestFullscreen) root.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  };
  fullBtn.onclick = () => setFull(!isFull());
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && isFull()) setFull(false); });
  // On a narrow screen the sidebar is a drawer, closed by a click on the chart.
  $("sideToggle").onclick = () => document.body.classList.toggle("side-open");
  $("main").addEventListener("mousedown", (e) => { if (!e.target.closest("#sideToggle")) document.body.classList.remove("side-open"); });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pickerOpen()) { closePicker(); return; }
    if (e.key === "Escape" && !help.classList.contains("hidden")) { toggleHelp(); return; }
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;     // the browser's own
    if (e.key === "Escape" && S.tool) { S.setTool(null); return; }
    if ((e.key === "Delete" || e.key === "Backspace") && charts().some((c) => c.selDrawing >= 0)) { charts().find((c) => c.selDrawing >= 0).deleteSelectedDrawing(); for (const c of charts()) c.setDrawings(S.drawings); e.preventDefault(); return; }
    if (e.key === "Escape" && S.why) { selectWhy(null); return; }
    if (e.key === "Escape" && isFull()) { setFull(false); return; }
    if (e.key === "f") { setFull(!isFull()); e.preventDefault(); return; }
    if (e.key === "p") { toggleBook(); return; }
    if (e.key === "v") { if (!POP) setSplit(!S.split); return; }
    if (e.key === "i") { toggleInd(); return; }
    if (e.key === "/") { showTab("settings"); $("setSearch").focus(); e.preventDefault(); return; }
    if (e.key === "?") { toggleHelp(); return; }
    if (e.key === "s") { openPicker(); e.preventDefault(); return; }
    if (e.key === "ArrowLeft") { stepWindow(e.shiftKey ? -7 : -1); e.preventDefault(); }
    else if (e.key === "ArrowRight") { stepWindow(e.shiftKey ? 7 : 1); e.preventDefault(); }
    else if (e.key === "r") for (const c of charts()) c.resetView();
    else if (e.key === "1") setZoom("day");
    else if (e.key === "2") setZoom("week");
    else if (e.key === "3") setZoom("window");
    else if (e.key === "[") pageView(-1);
    else if (e.key === "]") pageView(1);
    else if (e.key === "b" && S.run && !S.sweepStale) pinRun(S.run);
    else if (e.key === "e") switchEval(EVAL_IDS[(EVAL_IDS.indexOf(S.eval) + 1) % EVAL_IDS.length]);
  });
}

// Debug handle: lets the console (and the verification scripts) inspect exactly
// what the chart was handed, rather than re-deriving it and testing a copy.
window.lab = { S, get chart() { return S.chart; }, get last() { return lastResult; }, recompute };

boot().catch((e) => { console.error(e); toast(e.message, true); });

// ── the learned databox (src/databox_model.mjs, databox_fit.mjs) ──
// The label tool drags out a stretch of time; a menu asks what the whole box should read there.
// Labels are saved on the server (data/databox_labels.json). Recalculate fits the model to all of
// them and the databox indicator draws its reading as a "Learned" row.
S.boxLabels = [];
const coloredLabels = () => S.boxLabels.map((l) => ({ ...l, color: DATABOX_COLORS[l.code] }));
function hookBoxLabels(c) {
  c.setBoxLabels(coloredLabels());
  c.onBoxLabel = (sel) => boxLabelMenu(sel, null);
  c.onBoxLabelClick = ({ index, x, y }) => boxLabelMenu({ x, y, ...S.boxLabels[index] }, index);
}
function paintBoxLabels() { for (const c of charts()) c.setBoxLabels(coloredLabels()); const n = $("boxLabelCount"); if (n) n.textContent = S.boxLabels.length ? String(S.boxLabels.length) : ""; }
async function saveBoxLabels() {
  paintBoxLabels();
  try { const r = await fetch("/api/databox/labels", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ labels: S.boxLabels }) }); if (!r.ok) throw new Error((await r.json()).error); }
  catch (e) { boxReport("The labels were not saved: " + e.message, true); }
}
function closeBoxMenu() { const m = document.getElementById("boxLabelMenu"); if (m) m.remove(); }
// index null: a new stretch; otherwise the label clicked, which can be changed or removed
function boxLabelMenu(sel, index) {
  closeBoxMenu();
  const m = document.createElement("div");
  m.id = "boxLabelMenu"; m.className = "boxmenu"; m.setAttribute("role", "menu");
  const span = `${new Date(sel.from).toISOString().slice(0, 16).replace("T", " ")} - ${new Date(sel.to).toISOString().slice(11, 16)} UTC`;
  m.innerHTML = `<div class="bm-title">${index == null ? "The box should read" : "This label"} <span class="bm-span">${span}</span></div>`;
  for (const code of [1, 2, 3, 4, 5]) {
    const b = document.createElement("button");
    b.innerHTML = `<span class="bm-sw" style="background:${DATABOX_COLORS[code]}"></span>${CODE_NAMES[code]}`;
    b.onclick = () => { if (index == null) S.boxLabels.push({ from: sel.from, to: sel.to, code }); else S.boxLabels[index] = { ...S.boxLabels[index], code }; closeBoxMenu(); saveBoxLabels(); };
    m.append(b);
  }
  if (index != null) { const del = document.createElement("button"); del.className = "bm-del"; del.textContent = "Remove this label"; del.onclick = () => { S.boxLabels.splice(index, 1); closeBoxMenu(); saveBoxLabels(); }; m.append(del); }
  const cancel = document.createElement("button"); cancel.className = "bm-cancel"; cancel.textContent = "Cancel"; cancel.onclick = closeBoxMenu; m.append(cancel);
  document.body.append(m);
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(4, Math.min(innerWidth - w - 4, sel.x + 8)) + "px"; m.style.top = Math.max(4, Math.min(innerHeight - h - 4, sel.y + 8)) + "px";
}
function boxReport(text, bad = false) {
  let p = document.getElementById("boxFitReport");
  if (!p) { p = document.createElement("div"); p.id = "boxFitReport"; p.className = "boxreport"; document.body.append(p); }
  p.classList.toggle("bad", bad);
  p.innerHTML = `<button class="br-close" title="Close">✕</button><pre></pre>`;
  p.querySelector("pre").textContent = text;
  p.querySelector(".br-close").onclick = () => p.remove();
}
async function fitBoxModel() {
  const btn = $("boxFit"); if (btn) { btn.disabled = true; btn.textContent = "Fitting…"; }
  try {
    const r = await fetch("/api/databox/fit", { method: "POST" }), o = await r.json();
    if (!r.ok) throw new Error(o.error || "the fit failed");
    setDataboxModel(o.model);
    // the Learned row is drawn by the databox indicator on 1-minute bars: add one if the chart has none
    const set = editSet();
    if (!set.studies.some((st) => st.type === "databox" && st.tf === 1)) {
      const st = { ...resolveStudy({ type: "databox", tf: 1 }), id: nextStudyId(set.studies), color: nextColor(set.studies) };
      set.studies.push(st); OPEN_STUDIES.add(st.id); renderSidebar();
    }
    setChanged(set);
    boxReport(o.text);
  } catch (e) { boxReport("Recalculate: " + e.message, true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = "Recalculate"; } }
}
async function initBoxLabels() {
  try { const r = await fetch("/api/databox/labels"); if (r.ok) S.boxLabels = (await r.json()) || []; } catch { /* no server */ }
  try { const r = await fetch("/api/databox/model"); if (r.ok) { const m = await r.json(); if (m) { setDataboxModel(m); if (S.studies.some((st) => st.type === "databox")) repaintStudies(); } } } catch { /* no model */ }
  paintBoxLabels();
  const fit = $("boxFit"); if (fit) fit.onclick = fitBoxModel;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeBoxMenu(); });
}
// the model arrived after the studies were drawn: draw them again with the Learned row
function repaintStudies() { onParamsChanged(warmupGrew()); }

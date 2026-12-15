# The 60% loop (research/pass60_lab.mjs)

The person (2026-12-15): "run the batch strategies. trying to improve the pass rate to at least 60%. Continue until this is
achieved." Later, mid-run: use levels (pivots, S/R, VWAP) for entries and exits, not static RR; an AI check before each trade;
risk geometry and preservation; press size after wins; the 30-day clock doesn't matter, focus on pass rates; size each day from
the downloaded data.

## The bar (written before batch 1)

- Accounts: 50K ($3,000 / $2,000 EOD trailing / $1,000 daily) and 25K (the lab's $1,250 / $1,000 / $600), 50% consistency.
- Pass rate: calendar starts, live equity (`evaluateOn: 'intraday'`), 1 tick slippage, `data/mnq_1m_beta.bin`.
- Selection: worst of 2025 H1, 2025 H2, 2026 Q1, 2026 Apr 1 - Jul 14 >= 60%.
- Confirmation, once per frozen candidate: forward starts Jul 15 - Sep 30 >= 60% and above the coin-flip twin (10 seeds).

## Measures used (each its own trials file)

| measure | file | trials | what went wrong, if anything |
|---|---|---|---|
| 30-day clock | pass60_trials.jsonl | 1,866 | the clock binds: protecting the account turns failures into run-outs |
| no clock (pass of finished) | pass60_trials_noclock.jsonl | 1,998 | a book that hardly trades "passed 100%" in a median 280 days |
| 90 days (pass of finished) | pass60_trials_90d.jsonl | 2,920 | same flaw: 91% still open at 90 days read as 100% |
| **90 days, open = not passed** (cut by the data's end = unknown) | pass60_trials_90dv2.jsonl | 3,510 | the honest one |

## Batches (90-day, open = not passed)

1 size x day breaker x day profit block; 2 target / stop / stale exit; 3 hours and signal lookback / ADX / efficiency (72
invalid combinations skipped); 4 account-state sizing (cushion, need, clock); 5 level gates (VWAP, pivots, prior day, opening
range, IB, swings, value area, week levels; with / against / no chase / fade / inside / outside) and exits at levels;
6 walk-forward logistic "AI" check (refitted monthly on closed trades; skips the bottom 20 / 35 / 50%), run on the 90-day
measure before the open fix only: it lowered pass rates; 7 breakeven, trailing stops, stop after 1-3 losers; 8 press after
wins, house money, press + shrink near the floor; 9 the best gates x sizing x loss stops stacked; 10 day-tailored sizing (VXN
expected move, 10-day range, both; capped; half size on red-folder days), alone and on top of the best state rule.

## Results

- 25K: three settings passed selection, all `donchian_eff_rth` 2 lots, 1.25 ATR target, 5 ATR stop, 40-bar stale exit, week
  levels "no chase" gate, 1 lot pressing to 2 after a win (with a stop after 0, 1 or 2 losers): selection worst 60.2 / 64.6 /
  65.2. Forward, frozen: 34.6 / 39.7 / 35.9% (twins 22.4 / 30.7 / 23.2). NOT CONFIRMED. The forward bars have now been used
  for 3 confirmations.
- 50K: best selection worst 58.6% (donchian_shipped, lookback 20, week-levels no-chase gate, stop after 1 loser, lots scaled
  by the VXN's expected move around 7, cap 1.5x): 58.6 / 72.3 / 74.4 / 60. Not a candidate; not forward-tested.
- What helped in selection: level gates (week levels / pivots / VWAP side), pressing after wins, a stop after 1-2 losers,
  VXN-scaled size. What did not: the AI filter, breakeven and trailing stops, exits at levels, cushion-only shrinking.

## Why the loop stopped (2026-12-15)

3,510 settings on one measure; the best selection scores fell 25-30 points on the forward months, the size of drop selection
alone predicts. The forward months are the only bars nothing was chosen on, and each confirmation spends them. A 60% that holds
needs bars after Oct 30 (a working TopstepX key, `npm run data:pull`) to confirm against.

## Batch 11 (2026-12-15): stops and targets in other volatilities, and risk sizing

The person: "what about with adjusted stops and take profits? obviously considering risk and general volatility". The bracket
(and entry trigger) measured in: the book's 14-bar ATR (28 minutes), a 60-, 195- or 600-bar ATR (2 hours, a session, about 3
sessions), or the VXN's expected move for the day, each scaled to the 14-bar ATR's 2019-2024 median; target 0.75-2.5, stop
1.5-6; the book's own sizing (with its pressing / day rule) or risk sizing ($R = lots x median stop $ a lot x 0.75 / 1 / 1.25).
800 trials. (A first try, research/geometry_vol.mjs, deleted: it set exec.atrPeriod, which the brackets do not read, and risk
sizes too small to buy a lot.)
- The 28-minute ATR is the best ruler on both accounts: 25K best worst-period 64.4% (target 1.25, stop 4; below the 65.2%
  already found), 50K 58.6% (equal to the best). 2-hour ATR: 29.5 / 58.6; a session: 16.8 / 32.4; 3 sessions: 26.7 / 35.6;
  the VXN's daily move: 12.4 / 22.1.
- Risk sizing (fixed dollars at the stop) is worse than the books' own sizing everywhere: 25K best 54.4, 50K best 28.2.
- No new candidates; nothing forward-tested.

## The $600 daily limit (2026-12-15)

The person: "the daily limit for 25k is 600 dollars, the max loss limit is 1000. Is this what was noted when testing?"
- The $1,000 max loss was modelled as the platform has it: EOD trailing, locked at the start once the EOD peak reaches
  +$1,000, breached on live equity (a trade's worst point).
- The $600 daily limit was modelled only as the rules replay's soft lockout: no new trade once the day's CLOSED P&L was at
  -$600. The books as shipped (donchian_1250, donchian_shipped) also carry the engine's exact day cap, so for them it was
  right. The loop's 25K book (donchian_eff_rth) does not, so a trade could carry the day past -$600 and count in full.
- How often (25K best, 1 lot / 2 after a win, 2025-01 to 2026-10-30): 27 of 354 trading days (7.6%) touched -$600 live,
  20 of them still past it at the trade's close; 21 single trades lost more than $600 (worst -$1,499).
- Batch 13 re-scores with the limit enforced live (research/pass60_lab.mjs `dll`: the trade closed the moment the day's
  live P&L touches -$600, and the day over). 25K best: 66.3 / 95.7 / 66.7 / 53.3, worst 53.3 (65.2 before); held back
  35.9% either way. Not a candidate. The shipped books are unchanged (they already cap).
- mnqDonchian1m.js's 25K preset now enforces it live (the stop no further than the day limit, booked at the limit once
  commission is counted); verify_1m.mjs holds it to the engine's exact $600 cap, 365 of 365 trades.

## The loop again with the day limit enforced live (2026-12-15, `--dll`, research/pass60_trials_90dv2dll.jsonl)

The person: "rerun the 60% loop with the live $600 limit". Every setting's trades go through the per-combine replay with the
day limit enforced live ($600 on the 25K, $1,000 on the 50K): a trade is closed the moment the day's live P&L touches the
limit, the day is over; the engine's own day cap is off so it acts once, at the size traded.
- A first run kept a liquidated trade's deeper worst point, so the trailing floor saw losses it never took (it also made
  batch 13's 53.3% too low); fixed, the run deleted and redone.
- Checked against the engine's exact cap on the books that have one: the same pass rates in 15 of 16 periods. The odd one
  (50K shipped, Apr-Jul: 44.8 against 37.1) is two days (Jun 9, Aug 5) where the engine stops a stop-entry out on its fill
  bar at the capped stop, counting a high that may have printed before the fill; the replay counts only what is known to
  come after it. Market-entry books (the 25K ones) fill at the open: exact.
- 4,296 settings, batches 1-5 and 7-12. Best: 25K 62.0% worst period, 50K 55.2%.
- One candidate: 25K donchian_eff_rth, 2 lots, target 1.25 / stop 4 ATR, out after 40 minutes, 08:30-14:00, prior-day
  levels "no chase", stop after 1 loser: 65.7 / 62.0 / 63.3 / 77.1. Forward (Jul 15 - Sep 30 starts): 0.0% passed, every
  combine failed (twin 13.8%). Its win rate went from 74.1% (2025) and 72.4% (2026 to Jul 14) to 62.4% Jul 15 - Oct 30,
  under its 68.9% break-even: -$2,743 (Aug -$1,615, Oct -$1,862). NOT CONFIRMED.
- The held-back months have now been used for 9 confirmations; they no longer test anything cleanly.

## Same book, both accounts (2026-12-15)

Held back (Jul 15 - Sep 30 starts, 90-day clock, live day limit, twins 10 seeds):
- 25K donchian_shipped (its 25K settings): 43.6% pass, twin 29.1%; selection 46.4 / 40.8 / 17.8 / 41.0.
- 25K donchian_1250: 44.9%, twin 42.4%; selection 53.6 / 37.5 / 76.7 / 52.4.
- 50K donchian_shipped: 56.4%, twin 28.1%; selection 43.6 / 46.2 / 21.1 / 44.8.
The same book passes 13 points less on the 25K in these months, with the same lead over its twin as in
selection: about 2.5 independent samples, so within noise. None confirmed.

## Thousands of made-up charts (2026-12-15)

research/stochastic_pass.mjs, the three shipped set-ups, 90-day clock, live equity, costs in.
- 2,000 random-walk charts (every 1-minute bar's direction flipped): no-edge pass rate 27.0% on the 25K, 23.1% on the 50K.
  Real, 2025 - Oct 2026: 25K donchian_1250 50.8% (2 of 2,000 charts as high), 50K donchian_shipped 41.7% (2), 25K
  donchian_shipped 39.5% (32). One period's no-edge 5-95% range is about 5-50%, so single-period gaps are noise.
- 5,000 combines of real days reshuffled in 5-day blocks, per pool (25K 1250 / 25K shipped / 50K shipped):
  all 47.0 / 38.3 / 37.2; 2025 45.0 / 41.9 / 42.5; 2026 to Jul 14 58.9 / 35.5 / 28.3; held back 38.5 / 36.6 / 43.0.
  Unshuffled runs reproduce the calendar rate (all: 50.7 vs 50.8, 39.3 vs 39.5, 39.3 vs 41.7).

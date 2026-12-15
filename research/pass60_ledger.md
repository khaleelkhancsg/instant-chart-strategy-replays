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

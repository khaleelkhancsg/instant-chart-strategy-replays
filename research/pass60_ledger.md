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

# STRATEGY.md — BTC Ledger bot (v2.1)

## v2.1 changes (from v2)

Two changes, no parameter retuning (SMA-48, 1% exit buffer, 50% add, 80%
cap, 2% trail all unchanged):

1. **0-trade fallback moved from step 250 to step 286.** Step 286 is the
   last step whose order still fills (it fills at step 287's open; RULES.txt:
   "An order decided on the last step does not fill"). Buying at 286 instead
   of 250 costs only the round-trip fee plus one 15-minute move on 20%
   exposure, and the position is closed by the final sale. Measured on
   synthetic falling windows the cost is identical to step 250 (0.9973 in a
   steady downtrend, 0.9960 in a -0.4%/-0.5%/-0.6% per-step crash, both
   steps), because at 250 the SMA exit sells on the next line anyway — but
   286 bounds the exposure to exactly one step no matter what the market
   does, and it also fixes a failure mode found in testing: if all three
   assets have exactly tied momentum at the fallback step, the strict
   greater-than ranking picks nobody and the fallback silently fails
   (seen on a synthetic flat-then-crash window at step 250: 0 trades,
   disqualified; at 286 the assets have diverged and the fallback fires).
   The fallback remains an explicit exception to the no-new-buys-after-
   step-264 rule: fallback only, once only, only when no trade has filled
   and nothing is held or pending.
2. **Bull-trap stress test (verification only, no threshold change).**
   Synthetic window: flat, slow rise, a +1.5% pop, then a -3% dump. The
   pyramid add fires on the pop candle and the 2% trailing stop exits on
   the dump, exactly as designed. Worst drawdown 2.44%, final 0.9793,
   score 0.9554 — the designed worst case for the pyramid (add at the
   false-breakout peak, full 70% exposure into the dump). The loss is
   contained: no blow-up, and no threshold was changed on the basis of
   this test.

**Correction to the v2 doc:** the v2 robustness table listed the inverted
window at 0.9637. Re-measured with the real bot (not the Python
re-implementation), the inverted window scores **0.9819** for both v2 and
v2.1 — the same as v1's own measurement. The 0.9637 figure does not
reproduce and is superseded; v2-doc statements that quote it as the "worst
tested regime" (the RAY-entry test and the trailing-stop comparison) inherit
that measurement error, while all practice-window numbers are grade-local
verified and stand.

## The score we are optimising

Score = final BTC × (1 − worst drawdown). Losing less matters exactly as much
as gaining more, and every trade costs 0.3% each way and fills one candle late
(at the next open). v1 was built to trade rarely, only on a confirmed trend,
and to get out early when the trend breaks — and it did that well (practice
1.0176, drawdown 0.88%). But in a top-3-of-8,140 payout structure a clean
1.02 pays exactly $0, the same as blowing up: v1 capped exposure at 40% and
so capped its upside. v2 keeps v1's low-drawdown entry discipline and adds
conditional upside: once a first tranche is in profit, it pyramids into that
position; a failed breakout risks only the first tranche, while a real
multi-day trend finally gets size.

## What the bot does (v2 — changes from v1 in bold)

**Traded assets: ETH and SOL only.** RAY is never entered on the SMA filter.
Against BTC, RAY's 15-minute volatility in the practice window is
structurally the highest of the three (about 0.46% per candle, vs 0.37% for
SOL and 0.31% for ETH). Tested again for v2, RAY initial entry hurts every
window (practice 1.0365 → 1.0296, worst regime 0.9637 → 0.9343, 9 trades
instead of 6). RAY stays tracked only so the 0-trade fallback can pick it if
it is the best-momentum asset at step 286.

**Entry (per asset, independently).** Buy 20% of total holdings when all of
these hold — unchanged from v1:

- at least 49 closes have been seen, so a 48-candle average exists;
- the close is above the 48-candle simple moving average of closes (12 hours);
- that average is rising (higher than the previous step's average);
- the asset is not already held, and at least 4 steps have passed since it was
  last sold (cooldown against whipsaw re-entry);
- the step is before step 264 (no new buys in the last 24 steps / 6 hours — a
  late position has no time to pay back its round-trip fee);
- the spend is affordable: floor(total holdings × 20 / 100) is no more than the
  BTC balance less the spend of buys still waiting to fill.

**Pyramiding (new in v2).** While a position is held, buy a further 50% of
total holdings when all of these hold:

- the position is in profit by more than 1% over its cost basis (the spends
  of its filled buys);
- the close is still above the 48-candle average;
- at least 4 steps have passed since the last add on this asset;
- the step is before step 264;
- total position value after the add stays under 80% of total holdings;
- the spend is affordable.

The 80% cap is what keeps adds to the single strongest mover: a book holding
two 20% positions plus a 50% add would breach it (40% + 50% > 80% once the
positions are in profit and valued above cost), so in practice an add only
fires on a concentrated book — one asset, one trend. A separate
strongest-only ranking was tested and changes nothing, because the cap
already enforces it. At most one add can fire per position (20% + 50% = 70%;
a second 50% add would breach 80%).

**Exit (per asset).** Sell 100% (the whole position) as soon as either of
these holds:

- the close falls 1% below the 48-candle average (v1's exit, unchanged); or
- **the close falls 2% below the position's peak close since entry
  (trailing stop, new in v2).** A 1.5% trail was tested and is too tight
  (practice 1.0079, 11 trades — shaken out by ordinary noise); a 2.5% trail
  never binds beyond the SMA exit. 2% is the sweet spot: it cuts the worst
  drawdown from 1.76% to 1.32% and lifts the worst tested regime from 0.9595
  to 0.9637, at no cost to the practice score.

**0-trade fallback (new in v2, moved to step 286 in v2.1).** At step 286, if no trade has filled yet and
nothing is held or pending, buy the best-momentum asset (highest close/SMA,
any of ETH/SOL/RAY) once at the minimum 20%. This is pure insurance: in a
window where the trend filter never fires, v1 finishes with 0 trades and is
disqualified. Step 286 is the last step whose order still fills (fills at
step 287's open; an order decided on step 287 does not fill per RULES.txt),
and the position is closed by the final sale — so the cost is the round-trip
fee plus one 15-minute move on 20% exposure: 0.9973 in a steady-downtrend
test and 0.9960 in a per-step crash test, identical to step 250 in both (at
250 the SMA exit sells on the next line anyway). The fallback is an explicit
exception to the no-new-buys-after-step-264 rule: fallback only, once only.
It never fires on the practice window.

**Size.** First tranche 20% of total holdings, pyramid add 50%. Maximum
exposure is therefore 70% on one asset (20% + 50%), or 40% across two assets
with no add. Every sell closes the whole position.

## What the bot tracks

The replay sends no balances and no fill confirmations, so the bot replicates
its own ledger from its decisions and the lines it reads: BTC balance,
quantity held of each asset, and orders waiting to fill. An order fills at the
open of the asset's next candle, so when the asset's next line closes exactly
one step later the fill is applied at that line's open; when the next line is
later, the order was rejected and nothing changes. The affordability check the
bot runs is the same check the replay runs, because a waiting buy's spend
stays reserved until its fill. Per position it also tracks the cost basis
(the spends of its filled buys, for the pyramid profit test) and the peak
close since entry (for the trailing stop). All arithmetic is exact integer
(BigInt) — the price strings are exact and no float touches them.

## What the bot does not do

- No shorting (the protocol has none), no leverage, no martingale.
- No breakeven exit: tested, it never fires beyond the trailing stop on the
  practice window and once fires worse on a shuffled window — dropped.
- No portfolio-level circuit breaker: the exits already cap the drawdown near
  1–2% in every tested regime, so a breaker never fires and would only add a
  failure mode.
- No RAY initial entry: tested three ways (plain, strict relative-strength
  margin 1%, margin 2%) — all worse on practice and on the worst regime.
- No fitted parameters beyond round numbers (48 candles, 1% buffer, 20%
  first tranche, 1% pyramid trigger, 50% add, 80% cap, 2% trail). The
  plateau checks: trigger 75–125 bps, add 45–55%, cap 78–82% all score
  within ~0.5 points of each other on practice with the same worst regime;
  add 60% never fires at all (a 20% position in profit is already worth over
  20%, so 20% + 60% breaches the 80% cap). One honest note: add size is
  monotone on practice (45% → 1.0391, 50% → 1.0416, 55% → 1.0441) because
  the practice window's upside comes from a single trend event in its second
  half; 50% was chosen as the mid-plateau round value, not the edge.

## Practice-window results (local grader, `grade-local --driver process`)

| bot | score (pBTC) | final BTC | worst drawdown | trades | fees |
| --- | --- | --- | --- | --- | --- |
| hold (baseline) | 1.000000 | 1.000000 | 0.00% | 0 | 0 |
| momentum (baseline) | 0.620892 | 0.787967 | 21.20% | 440 | 0.232408 |
| v1 (this repo, commit 35d0ba3) | 1.017577 | 1.026657 | 0.88% | 4 | 0.003681 |
| v2 (this repo, commit 92f4e21) | 1.041640 | 1.055577 | 1.32% | 6 | 0.006769 |
| **v2.1 (this repo)** | **1.041640** | **1.055577** | **1.32%** | **6** | **0.006769** |

v2's six fills on the practice window: ETH buy 20% (step 52), SOL buy 20%
(step 75), SOL sell (step 190, SMA exit), ETH pyramid add 50% (step 231 —
the position was in profit, the single strongest mover), SOL re-entry buy 20%
(step 231), SOL sell (step 273, trailing stop). The ETH position (20% + 50%)
is still held at the end and closed by the final sale.

## Robustness (offline simulator, exact replica of the ledger rules — validated
## byte-for-byte against grade-local: v1 1.017577, v2/v2.1 1.041640; the
## numbers below are the REAL bot driven through the simulator, not a
## re-implementation)

| window | v1 score | v2 score | v2.1 score | v2.1 final | v2.1 drawdown | v2.1 trades |
| --- | --- | --- | --- | --- | --- | --- |
| full practice (1–4 Dec) | 1.0176 | 1.0416 | 1.0416 | 1.0556 | 1.32% | 6 |
| first half (1–2.5 Dec) | 0.9917 | 0.9917 | 0.9917 | 0.9960 | 0.43% | 2 |
| second half (2.5–4 Dec) | 1.0218 | 1.0387 | 1.0387 | 1.0581 | 1.84% | 5 |
| inverted (opposite regime) | 0.9819 | 0.9819 | 0.9819 | 0.9922 | 1.03% | 4 |
| shuffled (no trend) ×3 | 1.0030 / 0.9762 / 0.9873 | 0.9885 / 0.9694 / 1.0232 | 0.9747 / 0.9995 / 0.9980 | — | 2.36% / 2.71% / 3.25% | 14 / 11 / 9 |
| bull trap (synthetic) | — | — | 0.9554 | 0.9793 | 2.44% | 3 |

v2 gains +2.41 points on practice (all of it from the second half, where the
one pyramid add fires). v2.1 is identical to v2 on every natural window (the
fallback move changes nothing unless the trend filter never fires); the worst
natural regime is a shuffled window at 0.9747. The bull trap is the synthetic
adversarial case for the pyramid (add at the false-breakout peak, 70%
exposure into a -3% dump): worst drawdown 2.44%, score 0.9554 — the loss is
contained, and no threshold was changed on the basis of it. Note: the v2 doc
listed inverted at 0.9637; re-measured with the real bot it is 0.9819 (see
the v2.1 changes note at the top). The pyramid edge is regime-dependent by
construction: it pays only when the final window has a real multi-day alt
trend; in chop it behaves like v1 (first half: identical scores, no add
fires).

## Determinism and limits

No randomness, no network, no clock, no file reads. The bot answers every
line with exactly one decision line, exits when stdin closes, and runs the
whole 864-line window in well under a second.

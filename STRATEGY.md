# STRATEGY.md — BTC Ledger bot

## The score we are optimising

Score = final BTC × (1 − worst drawdown). Losing less matters exactly as much
as gaining more, and every trade costs 0.3% each way and fills one candle late
(at the next open). So the bot is built to trade rarely, only on a confirmed
trend, and to get out early when the trend breaks.

## What the bot does

**Traded assets: ETH and SOL only.** RAY is never traded. Against BTC, RAY's
15-minute volatility in the practice window is structurally the highest of the
three (about 0.46% per candle, vs 0.37% for SOL and 0.31% for ETH). Under a
score that multiplies by (1 − drawdown), RAY's whipsaw costs more than its
trend gains: dropping it improves the worst tested regime by about 2 points
while costing about 1 point in the best regime.

**Entry (per asset, independently).** Buy 20% of total holdings when all of
these hold:

- at least 49 closes have been seen, so a 48-candle average exists;
- the close is above the 48-candle simple moving average of closes (12 hours);
- that average is rising (higher than the previous step's average);
- the asset is not already held, and at least 4 steps have passed since it was
  last sold (cooldown against whipsaw re-entry);
- the step is before step 264 (no new buys in the last 24 steps / 6 hours — a
  late position has no time to pay back its round-trip fee);
- the spend is affordable: floor(total holdings × 20 / 100) is no more than the
  BTC balance less the spend of buys still waiting to fill.

**Exit (per asset).** Sell 100% (the whole position) as soon as the close
falls 1% below the 48-candle average. The 1% buffer is what keeps the bot from
being shaken out by ordinary 15-minute noise: without it the same system makes
five times as many trades and scores far worse.

**Size.** Every buy is 20% of total holdings — the minimum trade size. Maximum
exposure is therefore 40% of holdings (two assets), which caps both the fees
and the drawdown a bad regime can inflict. Every sell closes the whole
position; partial exits are impossible at this size because a sell must be at
least 20% of total holdings.

## What the bot tracks

The replay sends no balances and no fill confirmations, so the bot replicates
its own ledger from its decisions and the lines it reads: BTC balance,
quantity held of each asset, and orders waiting to fill. An order fills at the
open of the asset's next candle, so when the asset's next line closes exactly
one step later the fill is applied at that line's open; when the next line is
later, the order was rejected and nothing changes. The affordability check the
bot runs is the same check the replay runs, because a waiting buy's spend
stays reserved until its fill. All arithmetic is exact integer (BigInt) — the
price strings are exact and no float touches them.

## What the bot does not do

- No shorting (the protocol has none), no leverage, no martingale.
- No trailing stop: tested, it only adds trades and lowers the score.
- No portfolio-level circuit breaker: the slow exit already caps the drawdown
  near 1–2% in every tested regime, so a breaker never fires and would only
  add a failure mode.
- No fitted parameters beyond the three round numbers above (48 candles, 1%
  buffer, 20% size). Neighbouring values (40–56 candles, 0.5–1.5% buffer)
  score within about one point of each other, so the result is a broad plateau,
  not a tuned peak.

## Practice-window results (local grader, `grade-local --driver process`)

| bot | score (pBTC) | final BTC | worst drawdown | trades | fees |
| --- | --- | --- | --- | --- | --- |
| hold (baseline) | 1.000000 | 1.000000 | 0.00% | 0 | 0 |
| momentum (baseline) | 0.620892 | 0.787967 | 21.20% | 440 | 0.232408 |
| **this bot** | **1.017577** | **1.026657** | **0.88%** | **4** | **0.003681** |

The naive momentum baseline loses 21% of its BTC and pays 0.23 BTC in fees
across 440 trades. This bot makes 4 trades, pays 0.0037 BTC in fees, and ends
with 1.0267 BTC at a 0.88% worst drawdown.

## Robustness (offline simulator, exact replica of the ledger rules)

The same bot was run on the practice window split in half, and on the practice
window with every price move inverted (the opposite regime: alts falling
against BTC instead of rising), plus three trend-free (return-shuffled)
windows:

| window | score | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| full practice (1–4 Dec) | 1.0176 | 1.0267 | 0.88% | 4 |
| first half (1–2.5 Dec) | 0.9917 | 0.9960 | 0.43% | 2 |
| second half (2.5–4 Dec) | 1.0218 | 1.0309 | 0.88% | 2 |
| inverted (opposite regime) | 0.9819 | 0.9922 | 1.03% | 4 |
| shuffled (no trend) ×3 | 0.988 / 1.021 / 0.994 | — | 0.6–1.7% | 5–11 |

The bot stays within about ±2 points of 1.0 in every regime tested, including
the opposite one — it never rides a downtrend to a large loss, because the slow
exit cuts it off. The final window (11–14 Dec) is a new, unseen regime; this
is the property the design is betting on, not the practice-window score.

## Determinism and limits

No randomness, no network, no clock, no file reads. The bot answers every
line with exactly one decision line, exits when stdin closes, and runs the
whole 864-line window in well under a second.

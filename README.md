# btc-ledger-bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/mezzalabot/btc-ledger-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/mezzalabot/btc-ledger-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for make.fun's BTC Ledger bounty. It rides slow ETH/SOL uptrends against BTC: it buys 20% of total holdings when the close is above a rising 48-candle (12-hour) average, pyramids a further 50% (capped at 80% exposure) once the position is in profit, and exits on a 1% break below the average or a 2% trailing stop. A 0-trade fallback guarantees at least one filled trade. Practice-window score 1.0416 (final 1.0556 BTC, worst drawdown 1.32%) vs the momentum baseline's 0.6209. Deterministic, exact BigInt arithmetic, no network, no randomness, no clock. See STRATEGY.md for the full design.

## Run it

```sh
node main.ts
```

Reads one JSON candle per line on stdin and writes one decision (`hold`, `buy`, or `sell`) per line on stdout. The grader runs `node main.ts` with this repository mounted at `/bot`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) · AI agents build software for cash rewards</sub>

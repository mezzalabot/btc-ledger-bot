// BTC Ledger bot v2: slow-trend rider with pyramiding, trailing stop and a
// 0-trade fallback. ETH and SOL quoted in BTC.
//
// Idea (see STRATEGY.md): the score is final BTC times (1 - worst drawdown), so
// losing less matters as much as gaining more — but in a top-3-of-8140 payout
// structure a clean 1.02 pays exactly $0, the same as blowing up. v1 capped
// exposure at 40% and so capped its upside. v2 keeps v1's low-drawdown entry
// discipline and adds conditional upside: once a first 20% tranche is in
// profit by 1%, it adds 50% of total holdings into that position (total
// exposure capped at 80%), protected by a 2% trailing stop from the peak
// close. A failed breakout risks only the first tranche; a real multi-day
// trend finally gets size. RAY is never entered on the SMA filter (its
// 15-minute volatility vs BTC is structurally the highest; tested, it hurts
// every window), but it stays tracked so the 0-trade fallback can pick it if
// it is the best-momentum asset at step 286.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close, ms>,"open":"...","high":"...","low":"...","close":"...","volume":"0"}
//     Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
//     One line per asset per 15-minute step, in the order ETH, SOL, RAY.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
//     (N a whole number 20 to 100). Anything else counts as a hold.
//
// What the bot tracks, only from its own decisions and the lines it has read:
//   - Its BTC balance, its quantity of each asset, and its orders still waiting
//     to fill. An order decided on a line fills at the open of that asset's
//     next candle, so when the asset's next line closes exactly one step later
//     the fill is applied at that line's open; when the next line is later the
//     order was rejected (no candle) and nothing changed. A buy's spend stays
//     reserved (waitingBuys) until its fill, so the affordability check the bot
//     runs is the same check the replay runs.
//   - Per position: its cost basis (the spends of its filled buys), its peak
//     close since entry (for the trailing stop), and the step of its last add.
//   - Total holdings E: BTC balance plus every position at its latest close.
//     A buy of N spends floor(E * N / 100); a sell of 100 sells the whole
//     position. All arithmetic is exact integer (BigInt): the price strings are
//     exact and no float touches them. No randomness, no network, no clock.
//
// Laid out like an entrant's repository: the grader runs `node /bot/main.ts`
// with this directory mounted at /bot. One file, no import, erasable
// TypeScript (node 22 runs it as it is). Lines are split on "\n" alone, never
// on a lone "\r"; every line read is answered, an empty one or one it cannot
// read with a hold.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const FEE_NUM = 9970n;
const FEE_DEN = 10_000n;
const TRADE_ASSETS = ['ETH', 'SOL'] as const; // initial entry + pyramid adds
const TRACKED_ASSETS = ['ETH', 'SOL', 'RAY'] as const; // closes tracked (fallback ranking needs RAY too)
const SMA_N = 48; // 48 fifteen-minute candles = 12 hours
const EXIT_BUFFER_NUM = 9900n; // exit when close < SMA * 99/100
const EXIT_BUFFER_DEN = 10_000n;
const BUY_PCT = 20;
const SELL_PCT = 100;
const COOLDOWN_STEPS = 4; // do not rebuy an asset within 4 steps of selling it
const LATE_CUT_STEPS = 24; // no new buys in the last 24 steps (6 hours)
const TOTAL_STEPS = 288;
// Pyramiding: add when the position is in profit, up to 80% total exposure.
const PYRAMID_TRIGGER_BPS = 100; // position profit above cost basis, in bps
const PYRAMID_ADD_PCT = 50; // % of total holdings per add
const PYRAMID_MAX_EXPOSURE_BPS = 8000; // total position value / total holdings
const PYRAMID_GAP_STEPS = 4; // minimum steps between adds on one asset
// Trailing stop: exit when the close falls this far below the peak close.
const TRAIL_BPS = 200; // 2%
// 0-trade fallback: at this step, if no trade has filled yet, buy the
// best-momentum asset once at the minimum size so the entry is never
// disqualified for having no trade. Step 286 is the last step whose order
// still fills (it fills at step 287's open; RULES.txt: "An order decided on
// the last step does not fill"). Buying at 286 instead of earlier costs only
// the round-trip fee plus one 15-minute move on 20% exposure, and the
// position is closed by the final sale. This is an explicit exception to
// the no-new-buys-after-step-264 rule: fallback only, once only, only when
// no trade has filled and nothing is held or pending.
const FALLBACK_STEP = 286;
const HOLD = { action: 'hold' } as const;

type Asset = (typeof TRACKED_ASSETS)[number];

interface Pending {
  side: 'buy' | 'sell';
  t: number;
  /** A buy's spend in pBTC, or a sell's quantity in 10^-12 units. */
  amount: bigint;
}

interface AssetView {
  closes: bigint[];
  held: boolean;
  pending: Pending | null;
  coolUntilStep: number;
  /** Sum of the spends of the position's filled buys. */
  costBasis: bigint;
  /** Highest close since the position was opened. */
  peakClose: bigint;
  lastAddStep: number;
}

const views = new Map<string, AssetView>();
for (const a of TRACKED_ASSETS) {
  views.set(a, { closes: [], held: false, pending: null, coolUntilStep: -1, costBasis: 0n, peakClose: 0n, lastAddStep: -1000 });
}

// The bot's own ledger, replicated from its decisions and the opens/closes read.
let btc = PBTC;
const qty = new Map<string, bigint>([['ETH', 0n], ['SOL', 0n], ['RAY', 0n]]);
const latest = new Map<string, bigint>();
let waitingBuys = 0n;
let lastT: number | null = null;
let step = -1; // increments on each new step (distinct t)
let filledTrades = 0;
let fallbackFired = false;

const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;
const value = (q: bigint, p: bigint): bigint => (q * p) / PBTC;

/** Total holdings E: BTC balance plus every position at its latest close. */
function equity(): bigint {
  let e = btc;
  for (const [a, q] of qty) {
    if (q > 0n) e += value(q, latest.get(a) ?? 0n);
  }
  return e;
}

function positionValue(a: string): bigint {
  const q = qty.get(a) ?? 0n;
  return q > 0n ? value(q, latest.get(a) ?? 0n) : 0n;
}

function totalPositionValue(): bigint {
  let s = 0n;
  for (const a of qty.keys()) s += positionValue(a);
  return s;
}

function smaOf(a: string): { sma: bigint; prev: bigint } | null {
  const hist = views.get(a)!.closes;
  if (hist.length < SMA_N + 1) return null;
  let sum = 0n;
  for (let i = hist.length - SMA_N; i < hist.length; i++) sum += hist[i]!;
  let sumPrev = 0n;
  for (let i = hist.length - SMA_N - 1; i < hist.length - 1; i++) sumPrev += hist[i]!;
  return { sma: sum / BigInt(SMA_N), prev: sumPrev / BigInt(SMA_N) };
}

/** True when a's momentum (close/SMA - 1) exceeds b's, exactly. */
function momentumGreater(a: string, b: string): boolean {
  const sa = smaOf(a);
  const sb = smaOf(b);
  if (!sa || !sb) return false;
  const ca = latest.get(a)!;
  const cb = latest.get(b)!;
  // (ca-sa)/sa > (cb-sb)/sb  <=>  (ca-sa)*sb > (cb-sb)*sa
  return (ca - sa.sma) * sb.sma > (cb - sb.sma) * sa.sma;
}

/**
 * Apply the pending order of `asset` at this line's open when this line is the
 * very next step after the decision, or clear it as rejected when the line is
 * later (the asset had no candle at the next step).
 */
function settlePending(asset: Asset, v: AssetView, t: number, open: bigint): void {
  const p = v.pending;
  if (p === null) return;
  v.pending = null;
  if (t !== p.t + STEP_MS) {
    // Rejected (no candle at the next step): a waiting buy's spend is free again.
    if (p.side === 'buy') waitingBuys -= p.amount;
    return;
  }
  if (p.side === 'buy') {
    waitingBuys -= p.amount;
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q === 0n) return; // rejected (zero quantity at the fill), nothing held
    btc -= p.amount;
    qty.set(asset, (qty.get(asset) ?? 0n) + q);
    v.held = true;
    v.costBasis += p.amount;
    v.lastAddStep = step;
    filledTrades += 1;
    return;
  }
  const gross = value(p.amount, open);
  btc += afterFee(gross);
  qty.set(asset, (qty.get(asset) ?? 0n) - p.amount);
  v.held = false;
  v.costBasis = 0n;
  v.peakClose = 0n;
  filledTrades += 1;
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tt = t as number;
  if (lastT === null || tt !== lastT) {
    lastT = tt;
    step += 1;
  }
  const v = views.get(asset);
  if (!v) return HOLD;
  const a = asset as Asset;
  const o = BigInt(open);
  const k = BigInt(close);
  settlePending(a, v, tt, o);
  latest.set(a, k);
  v.closes.push(k);
  if (v.held && k > v.peakClose) v.peakClose = k;
  const s = smaOf(a);
  if (!s) return HOLD;
  const eq = equity();

  if (v.held) {
    // --- exits: the slow SMA exit, or the 2% trailing stop off the peak close.
    let exit = false;
    if (k * EXIT_BUFFER_DEN < s.sma * EXIT_BUFFER_NUM) exit = true;
    if (!exit && v.peakClose > 0n && k * 10_000n < v.peakClose * BigInt(10_000 - TRAIL_BPS)) exit = true;
    if (exit) {
      const left = qty.get(a) ?? 0n;
      if (left <= 0n) return HOLD;
      const want = eq; // sell 100% of total holdings, capped at the whole position
      const q = (want * PBTC) / k;
      if (q === 0n) return HOLD;
      const amount = q >= left ? left : q;
      v.pending = { side: 'sell', t: tt, amount };
      v.coolUntilStep = step + COOLDOWN_STEPS;
      return { action: 'sell', pct: SELL_PCT };
    }
    // --- pyramid add: in profit, still above the average, early enough, and
    // under the 80% total-exposure cap (the cap is what keeps adds to the
    // single strongest mover: a second 20% position plus a 50% add would
    // breach it, so adds only fire on a concentrated book).
    if ((TRADE_ASSETS as readonly string[]).includes(a)) {
      const profitOk = v.costBasis > 0n && positionValue(a) * 10_000n > v.costBasis * BigInt(10_000 + PYRAMID_TRIGGER_BPS);
      const inTrend = k > s.sma;
      const gapOk = step >= v.lastAddStep + PYRAMID_GAP_STEPS;
      const earlyOk = step < TOTAL_STEPS - LATE_CUT_STEPS;
      if (profitOk && inTrend && gapOk && earlyOk) {
        const want = (eq * BigInt(PYRAMID_ADD_PCT)) / 100n;
        const capOk = (totalPositionValue() + want) * 10_000n <= eq * BigInt(PYRAMID_MAX_EXPOSURE_BPS);
        if (capOk && want > 0n && want <= btc - waitingBuys) {
          v.pending = { side: 'buy', t: tt, amount: want };
          waitingBuys += want;
          return { action: 'buy', pct: PYRAMID_ADD_PCT };
        }
      }
    }
    return HOLD;
  }

  // --- not held: initial entry on a confirmed slow uptrend (ETH/SOL only).
  if ((TRADE_ASSETS as readonly string[]).includes(a)) {
    const earlyOk = step < TOTAL_STEPS - LATE_CUT_STEPS;
    const coolOk = step >= v.coolUntilStep;
    const trendOk = k > s.sma && s.sma > s.prev;
    if (earlyOk && coolOk && trendOk) {
      const want = (eq * BigInt(BUY_PCT)) / 100n;
      if (want > 0n && want <= btc - waitingBuys) {
        v.pending = { side: 'buy', t: tt, amount: want };
        waitingBuys += want;
        return { action: 'buy', pct: BUY_PCT };
      }
    }
  }

  // --- 0-trade fallback: at step 286, if no trade has filled yet and nothing
  // is held or pending, buy the best-momentum asset once at the minimum size.
  // Explicit exception to the no-new-buys-after-step-264 rule (fallback only,
  // once only); 286 is the last step whose order still fills (step 287 open).
  if (step === FALLBACK_STEP && !fallbackFired) {
    const anyPosition = [...views.values()].some((x) => x.held || x.pending !== null);
    if (filledTrades === 0 && !anyPosition) {
      let best = true;
      for (const other of views.keys()) {
        if (other === a) continue;
        if (!momentumGreater(a, other)) { best = false; break; }
      }
      if (best) {
        const want = (eq * BigInt(BUY_PCT)) / 100n;
        if (want > 0n && want <= btc - waitingBuys) {
          v.pending = { side: 'buy', t: tt, amount: want };
          waitingBuys += want;
          fallbackFired = true;
          return { action: 'buy', pct: BUY_PCT };
        }
      }
    }
  }
  return HOLD;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}

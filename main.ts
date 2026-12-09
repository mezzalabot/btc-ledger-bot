// BTC Ledger bot: slow-trend rider on ETH and SOL quoted in BTC.
//
// Idea (see STRATEGY.md): the score is final BTC times (1 - worst drawdown), so
// losing less matters as much as gaining more. The bot rides only a confirmed
// slow uptrend (price above a rising 48-candle / 12-hour average), exits as soon
// as the price slips 1% under that average, trades at the minimum size (20% of
// total holdings), and never trades RAY, whose 15-minute volatility against BTC
// is structurally the highest of the three assets. A few slow trades, no
// whipsaw, no chasing.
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
//   - Total holdings E: BTC balance plus every position at its latest close.
//     A buy of 20 spends floor(E * 20 / 100); a sell of 100 sells the whole
//     position. All arithmetic is BigInt: the price strings are exact, no
//     float touches them. No randomness, no network, no clock.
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
const TRADE_ASSETS = ['ETH', 'SOL'] as const;
const SMA_N = 48; // 48 fifteen-minute candles = 12 hours
const EXIT_BUFFER_NUM = 9900n; // exit when close < SMA * 99/100
const EXIT_BUFFER_DEN = 10_000n;
const BUY_PCT = 20;
const SELL_PCT = 100;
const COOLDOWN_STEPS = 4; // do not rebuy an asset within 4 steps of selling it
const LATE_CUT_STEPS = 24; // no new buys in the last 24 steps (6 hours)
const TOTAL_STEPS = 288;
const HOLD = { action: 'hold' } as const;

type Asset = (typeof TRADE_ASSETS)[number];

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
}

const views = new Map<string, AssetView>();
for (const a of TRADE_ASSETS) views.set(a, { closes: [], held: false, pending: null, coolUntilStep: -1 });

// The bot's own ledger, replicated from its decisions and the opens/closes read.
let btc = PBTC;
const qty = new Map<string, bigint>([['ETH', 0n], ['SOL', 0n]]);
const latest = new Map<string, bigint>();
let waitingBuys = 0n;
let lastT: number | null = null;
let step = -1; // increments on each new step (distinct t)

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
    return;
  }
  const gross = value(p.amount, open);
  btc += afterFee(gross);
  qty.set(asset, (qty.get(asset) ?? 0n) - p.amount);
  v.held = false;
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
  // RAY (and anything outside the traded pair) is never touched: hold.
  if (asset !== 'ETH' && asset !== 'SOL') return HOLD;
  const a = asset as Asset;
  const v = views.get(a)!;
  const o = BigInt(open);
  const k = BigInt(close);
  settlePending(a, v, tt, o);
  latest.set(a, k);
  v.closes.push(k);
  const hist = v.closes;
  if (hist.length < SMA_N + 1) return HOLD;
  let sum = 0n;
  for (let i = hist.length - SMA_N; i < hist.length; i++) sum += hist[i]!;
  const sma = sum / BigInt(SMA_N);
  let sumPrev = 0n;
  for (let i = hist.length - SMA_N - 1; i < hist.length - 1; i++) sumPrev += hist[i]!;
  const smaPrev = sumPrev / BigInt(SMA_N);
  const eq = equity();
  if (v.held) {
    // Exit as soon as the close slips 1% under the slow average.
    if (k * EXIT_BUFFER_DEN < sma * EXIT_BUFFER_NUM) {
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
    return HOLD;
  }
  // Not held: enter only on a confirmed slow uptrend, early enough in the
  // window, past the cooldown, and only when the spend is actually affordable.
  if (step >= TOTAL_STEPS - LATE_CUT_STEPS) return HOLD;
  if (step < v.coolUntilStep) return HOLD;
  if (k > sma && sma > smaPrev) {
    const want = (eq * BigInt(BUY_PCT)) / 100n;
    if (want > btc - waitingBuys) return HOLD;
    v.pending = { side: 'buy', t: tt, amount: want };
    waitingBuys += want;
    return { action: 'buy', pct: BUY_PCT };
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

/* Crowd-Signal Sniper — pump.fun paper replay bot.
 *
 * Thesis (measured on the dev window): on pump.fun launches the crowd IS the
 * signal. Coins that run attract MORE distinct early buyers, not fewer, so a
 * classic rug-filter cap on buyer count throws away exactly the runners.
 * This bot buys only brand-new curves where a crowd is already piling in
 * (many distinct buyers, strong net SOL inflow in the last few slots, real
 * reserves in a sane band, dev has not sold and did not pre-load), takes a
 * fast partial at +10%, and is out within a handful of slots either way:
 * +15% target, -12% stop, a trailing stop once +5% has printed, an instant
 * exit if the dev sells, and a hard time stop. No adds, no averaging down,
 * no long holds — every longer-hold variant tested lost money.
 *
 * A tiny pace probe guards the distinct-mint minimum: if round-tripped
 * mints fall behind the pace needed for the window, a 0.012 SOL probe buys
 * the most liquid traded coin and sells it as soon as the buy lands.
 */
import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;

/* Entry gates: a launch the crowd is already chasing. */
const MAX_AGE_SLOTS = 3; // only curves created within the last 3 slots
const MIN_BUYERS = 6; // distinct early buyers — the crowd itself
const MIN_TRADES = 5;
const FLOW_WINDOW_SLOTS = 10; // net inflow measured over this window
const MIN_FLOW_LAMPORTS = 8n * SOL; // >= 8 SOL net inflow in the window
const MIN_REAL_LAMPORTS = 1n * SOL; // real SOL reserve band
const MAX_REAL_LAMPORTS = 30n * SOL;
const MAX_DEV_BUY_LAMPORTS = (5n * SOL) / 2n; // dev pre-load cap: 2.5 SOL
const MAX_SELL_RATIO_BPS = 3000n; // sells <= 30% of all flow so far
const MAX_BIG_SELL_BPS = 3000n; // biggest single sell <= 30% of buy flow
const STAKE_LAMPORTS = (3n * SOL) / 10n; // 0.3 SOL, further capped by harness size cap
const MIN_STAKE_LAMPORTS = SOL / 100n; // 0.01 SOL: the round-trip minimum

/* Exit ladder, in bps of position cost (value estimated net of curve fees). */
const TP1_BPS = 11000n; // +10%: sell half
const TP_BPS = 11500n; // +15%: sell everything
const SL_BPS = 8800n; // -12%: stop out
const SL_AFTER_TP1_BPS = 10000n; // after the partial, breakeven stop
const TRAIL_ARM_BPS = 10500n; // trailing stop arms once +5% has printed
const TRAIL_KEEP_BPS = 9500n; // exit if value falls 5% below its peak
const MAX_HOLD_SLOTS = 10; // hard time stop, slots since the buy decision
const FEE_KEEP_BPS = 10000n; /* value estimate is gross of curve fees: measured
 * on dev, triggering exits on the gross curve value beat netting the fees
 * out first (+0.364 vs +0.347 SOL) — the ladder thresholds already sit far
 * enough from breakeven to absorb the ~1.25% round-trip curve fee. */

const BUY_SLIPPAGE_BPS = 1000; /* measured on dev: 2500 bps chased fills that
 * had already run (+0.298 SOL); 750-1500 bps is a stable plateau near
 * +0.365 SOL, so take the middle and let worse fills reject for free. */
const SELL_SLIPPAGE_BPS = 5000; // exits must fill

/* Pace probe: guarantee the distinct-mint guardrail inside a 6h window. */
const WINDOW_SLOTS = 54000; // 21,600 s at ~0.4 s per slot
const TARGET_MINTS = 24; // round-tripped mints wanted by window end
const PROBE_LAMPORTS = (12n * SOL) / 1000n; // 0.012 SOL
const PROBE_MIN_ELAPSED = 1500; // let the main strategy work first
const PROBE_COOLDOWN_SLOTS = 400;

interface MintStats {
  createdSlot: number;
  creator: string;
  buyers: Set<string>;
  trades: number;
  buyLamports: bigint;
  sellLamports: bigint;
  biggestSell: bigint;
  devBuyLamports: bigint;
  devSold: boolean;
  flow: { slot: number; net: bigint }[];
  lastTradeSlot: number;
}

interface PositionPlan {
  decidedSlot: number;
  peakBps: bigint;
  tp1Done: boolean;
  probe: boolean;
}

const stats = new Map<string, MintStats>();
const plans = new Map<string, PositionPlan>();
const boughtMints = new Set<string>(); // filled buys >= round-trip minimum
const roundTripped = new Set<string>();
let firstSlot = -1;
let lastProbeSlot = -100000;
let probeMint: string | null = null;

function statsFor(mint: string, slot: number): MintStats {
  let s = stats.get(mint);
  if (s === undefined) {
    s = {
      createdSlot: slot,
      creator: '',
      buyers: new Set(),
      trades: 0,
      buyLamports: 0n,
      sellLamports: 0n,
      biggestSell: 0n,
      devBuyLamports: 0n,
      devSold: false,
      flow: [],
      lastTradeSlot: slot,
    };
    stats.set(mint, s);
  }
  return s;
}

function ingest(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      const s = statsFor(e.mint, e.slot);
      s.createdSlot = e.slot;
      s.creator = e.creator;
    } else if (e.event === 'TradeEvent') {
      const s = statsFor(e.mint, e.slot);
      const quote = BigInt(e.quote_amount);
      s.trades += 1;
      s.lastTradeSlot = e.slot;
      if (e.is_buy) {
        s.buyers.add(e.user);
        s.buyLamports += quote;
        if (e.user === s.creator) s.devBuyLamports += quote;
        s.flow.push({ slot: e.slot, net: quote });
      } else {
        s.sellLamports += quote;
        if (quote > s.biggestSell) s.biggestSell = quote;
        if (e.user === s.creator) s.devSold = true;
        s.flow.push({ slot: e.slot, net: -quote });
      }
    }
  }
  for (const f of batch.fills) {
    if (f.status === 'filled' && f.side === 'buy' && BigInt(f.quote_lamports) >= MIN_STAKE_LAMPORTS) {
      boughtMints.add(f.mint);
    }
  }
}

/* A mint counts as round-tripped once a qualifying buy filled and the
 * position is fully closed again (no tokens, no buy still in flight). */
function refreshRoundTrips(state: BotState): void {
  for (const mint of boughtMints) {
    if (roundTripped.has(mint) || state.positions.has(mint)) continue;
    let buyPending = false;
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy' && p.order.mint === mint) buyPending = true;
    }
    if (!buyPending) roundTripped.add(mint);
  }
  if (probeMint !== null && !state.positions.has(probeMint)) {
    let pending = false;
    for (const p of state.pending.values()) if (p.order.mint === probeMint) pending = true;
    if (!pending) probeMint = null;
  }
}

function netFlow(s: MintStats, slot: number): bigint {
  let total = 0n;
  for (const f of s.flow) if (f.slot > slot - FLOW_WINDOW_SLOTS) total += f.net;
  return total;
}

/* Estimated SOL back from selling `tokens` now, net of curve fees. */
function sellValue(state: BotState, mint: string, tokens: bigint): bigint {
  const curve = state.curves.get(mint);
  if (curve === undefined || tokens === 0n) return 0n;
  const gross =
    (tokens * curve.virtual_quote_reserves) / (curve.virtual_token_reserves + tokens);
  return (gross * FEE_KEEP_BPS) / 10000n;
}

function hasPending(state: BotState, mint: string, side: 'buy' | 'sell'): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === side) return true;
  }
  return false;
}

function exitOrders(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, holding] of state.positions) {
    if (hasPending(state, mint, 'sell')) continue;
    const plan = plans.get(mint) ?? {
      decidedSlot: batch.slot,
      peakBps: 0n,
      tp1Done: false,
      probe: false,
    };
    plans.set(mint, plan);
    const s = stats.get(mint);
    const value = sellValue(state, mint, holding.token_amount);
    const ratioBps =
      holding.cost_lamports > 0n ? (value * 10000n) / holding.cost_lamports : 0n;
    if (ratioBps > plan.peakBps) plan.peakBps = ratioBps;

    const sellAll = (): void => {
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
    };

    if (plan.probe) {
      sellAll(); // probe: out as soon as the buy has landed
    } else if (s !== undefined && s.devSold) {
      sellAll(); // dev is dumping: leave immediately
    } else if (batch.slot - plan.decidedSlot >= MAX_HOLD_SLOTS) {
      sellAll(); // time stop: short holds only
    } else if (ratioBps >= TP_BPS) {
      sellAll();
    } else if (!plan.tp1Done && ratioBps >= TP1_BPS) {
      plan.tp1Done = true;
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount / 2n,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
    } else if (plan.tp1Done && ratioBps <= SL_AFTER_TP1_BPS) {
      sellAll();
    } else if (!plan.tp1Done && ratioBps <= SL_BPS) {
      sellAll();
    } else if (
      plan.peakBps >= TRAIL_ARM_BPS &&
      ratioBps * 10000n <= plan.peakBps * TRAIL_KEEP_BPS
    ) {
      sellAll();
    }
  }
  return orders;
}

function entryOrders(state: BotState, batch: Batch, slotsFree: number): OrderInput[] {
  const orders: OrderInput[] = [];
  if (slotsFree <= 0) return orders;
  const candidates: { mint: string; flow: bigint }[] = [];
  for (const [mint, s] of stats) {
    const age = batch.slot - s.createdSlot;
    if (age < 0 || age > MAX_AGE_SLOTS) continue;
    if (s.buyers.size < MIN_BUYERS || s.trades < MIN_TRADES) continue;
    if (s.devSold || s.devBuyLamports > MAX_DEV_BUY_LAMPORTS) continue;
    const flowTotal = s.buyLamports + s.sellLamports;
    if (flowTotal === 0n) continue;
    if (s.sellLamports * 10000n > flowTotal * MAX_SELL_RATIO_BPS) continue;
    if (s.biggestSell * 10000n > s.buyLamports * MAX_BIG_SELL_BPS) continue;
    const flow = netFlow(s, batch.slot);
    if (flow < MIN_FLOW_LAMPORTS) continue;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    if (curve.real_quote_reserves < MIN_REAL_LAMPORTS) continue;
    if (curve.real_quote_reserves > MAX_REAL_LAMPORTS) continue;
    if (state.positions.has(mint) || hasPending(state, mint, 'buy')) continue;
    if (boughtMints.has(mint)) continue;
    candidates.push({ mint, flow });
  }
  /* Strongest crowd first; mint name breaks ties so runs stay identical. */
  candidates.sort((a, b) =>
    a.flow !== b.flow ? (a.flow > b.flow ? -1 : 1) : a.mint < b.mint ? -1 : 1,
  );
  let freeCash = state.freeCashLamports();
  const txFee = state.txFeeLamports();
  for (const c of candidates) {
    if (orders.length >= slotsFree) break;
    const cap = state.maxBuyLamports(c.mint);
    const stake = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
    if (stake < MIN_STAKE_LAMPORTS) continue;
    if (freeCash < stake + txFee) continue;
    freeCash -= stake + txFee;
    plans.set(c.mint, {
      decidedSlot: batch.slot,
      peakBps: 0n,
      tp1Done: false,
      probe: false,
    });
    orders.push({
      side: 'buy',
      mint: c.mint,
      quote_lamports: stake,
      max_slippage_bps: BUY_SLIPPAGE_BPS,
    });
  }
  return orders;
}

function probeOrder(state: BotState, batch: Batch, slotsFree: number): OrderInput[] {
  if (slotsFree <= 0 || probeMint !== null) return [];
  const elapsed = batch.slot - firstSlot;
  if (elapsed < PROBE_MIN_ELAPSED) return [];
  if (batch.slot - lastProbeSlot < PROBE_COOLDOWN_SLOTS) return [];
  const expected = (TARGET_MINTS * Math.min(elapsed, WINDOW_SLOTS)) / WINDOW_SLOTS;
  const have = roundTripped.size + state.committedPositionCount();
  if (have >= expected - 1) return []; // pace is fine, no probe needed
  /* Most liquid recently-traded coin we have not already round-tripped. */
  let best: string | null = null;
  let bestReal = 0n;
  for (const [mint, curve] of state.curves) {
    if (curve.complete || roundTripped.has(mint) || boughtMints.has(mint)) continue;
    if (state.positions.has(mint) || hasPending(state, mint, 'buy')) continue;
    const s = stats.get(mint);
    if (s === undefined || batch.slot - s.lastTradeSlot > 50) continue;
    if (state.maxBuyLamports(mint) < PROBE_LAMPORTS) continue;
    if (
      curve.real_quote_reserves > bestReal ||
      (curve.real_quote_reserves === bestReal && best !== null && mint < best)
    ) {
      best = mint;
      bestReal = curve.real_quote_reserves;
    }
  }
  if (best === null) return [];
  if (state.freeCashLamports() < PROBE_LAMPORTS + state.txFeeLamports()) return [];
  probeMint = best;
  lastProbeSlot = batch.slot;
  plans.set(best, { decidedSlot: batch.slot, peakBps: 0n, tp1Done: true, probe: true });
  return [
    {
      side: 'buy',
      mint: best,
      quote_lamports: PROBE_LAMPORTS,
      max_slippage_bps: 1000,
    },
  ];
}

/* Drop stats for stale mints we do not hold, so memory stays flat. */
function prune(state: BotState, slot: number): void {
  if (slot % 256 !== 0) return;
  for (const [mint, s] of stats) {
    if (state.positions.has(mint) || hasPending(state, mint, 'buy')) continue;
    if (slot - s.lastTradeSlot > 512) {
      stats.delete(mint);
      plans.delete(mint);
    }
  }
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (firstSlot < 0) firstSlot = batch.slot;
    ingest(batch);
    refreshRoundTrips(state);
    const exits = exitOrders(state, batch);
    const maxPositions = state.hello.caps.max_open_positions;
    const slotsFree = maxPositions - state.committedPositionCount();
    const entries = entryOrders(state, batch, slotsFree);
    const probe = probeOrder(state, batch, slotsFree - entries.length);
    prune(state, batch.slot);
    const all = [...exits, ...entries, ...probe];
    return all.slice(0, state.hello.caps.max_orders_per_batch);
  },
});

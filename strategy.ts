// EarlyFlow — a young-curve inflow paper-trading bot for the pump.fun replay
// harness (agent-fun/replay/v2).
//
// Idea, in one paragraph: most bonding curves on this tape lose money for
// late buyers, so the bot only buys young curves that are already showing
// real, broad-based inflow — many distinct buyers, buys outnumbering sells,
// price up, and net SOL flowing in faster than the curve is growing — and
// then exits fast (a tight stop, a modest take-profit, an outflow trigger,
// a hard hold cap). A creator filter skips coins from creators whose earlier
// coins never grew. Tiny scout buys probe young curves and are sold back as
// soon as the buy lands.
//
// Everything here is deterministic: every decision comes from the batches
// the harness sends, in slot order. No clock, no randomness, no network.

import type { Batch, Bot, BotState, ChainEvent, OrderInput } from './vendor/makefun-bot.ts';

export interface EarlyFlowParams {
  // Entry: curve age in slots.
  entryAgeMinSlots: number;
  entryAgeMaxSlots: number;
  // Entry: real SOL reserves band.
  reserveMinSol: number;
  reserveMaxSol: number;
  // Entry: signal window in slots.
  signalWindowSlots: number;
  minBuys: number;
  minDistinctBuyers: number;
  minPriceRisePct: number;
  minInflowSol: number;
  minInflowSharePct: number;
  // Entry: creator filter — skip a creator whose earlier coins all peaked
  // below this many SOL of real reserves.
  creatorPeakMinSol: number;
  // Position sizing.
  stakeSol: number;
  // Exits.
  stopLossPct: number;
  takeProfitPct: number;
  outflowSol: number;
  outflowWindowSlots: number;
  maxHoldSlots: number;
  // Scouts: tiny probe buys, sold back once the buy lands.
  scoutSol: number;
  scoutTargetCoins: number;
  scoutMinBuys: number;
  // Slippage guard on every order, in basis points.
  maxSlippageBps: number;
}

export const DEFAULT_PARAMS: EarlyFlowParams = {
  entryAgeMinSlots: 60,
  entryAgeMaxSlots: 900,
  reserveMinSol: 1,
  reserveMaxSol: 12,
  signalWindowSlots: 30,
  minBuys: 6,
  minDistinctBuyers: 8,
  minPriceRisePct: 10,
  minInflowSol: 5,
  minInflowSharePct: 65,
  creatorPeakMinSol: 4,
  stakeSol: 0.1,
  stopLossPct: 8,
  takeProfitPct: 25,
  outflowSol: 0.25,
  outflowWindowSlots: 12,
  maxHoldSlots: 400,
  scoutSol: 0.012,
  scoutTargetCoins: 21,
  scoutMinBuys: 3,
  maxSlippageBps: 1000,
};

interface Trade {
  slot: number;
  isBuy: boolean;
  user: string;
  quoteLamports: bigint;
}

interface PricePoint {
  slot: number;
  virtualQuote: bigint;
  virtualToken: bigint;
}

interface CurveMemory {
  mint: string;
  createdSlot: number | null;
  creator: string | null;
  trades: Trade[];
  prices: PricePoint[];
  // Highest real SOL reserves this coin has ever shown.
  peakRealSol: number;
  entered: boolean;
  scouted: boolean;
}

interface HeldInfo {
  entrySlot: number;
  // Cost per token in lamports, from the filled account (cost / tokens).
  costPerTokenNum: bigint;
  costPerTokenDen: bigint;
  isScout: boolean;
}

function solToLamports(sol: number): bigint {
  return BigInt(Math.round(sol * 1_000_000_000));
}

/** True when price a/b rose by at least pct% over price c/d (bigint cross-multiply). */
function roseByAtLeast(
  aNum: bigint,
  aDen: bigint,
  bNum: bigint,
  bDen: bigint,
  pct: number,
): boolean {
  if (aDen <= 0n || bDen <= 0n || aNum <= 0n || bNum <= 0n) return false;
  // a/b >= (c/d) * (100 + pct) / 100
  return aNum * bDen * 100n >= bNum * aDen * BigInt(100 + pct);
}

/** True when price a/b fell by at least pct% under price c/d. */
function fellByAtLeast(
  aNum: bigint,
  aDen: bigint,
  bNum: bigint,
  bDen: bigint,
  pct: number,
): boolean {
  if (aDen <= 0n || bDen <= 0n || aNum <= 0n || bNum <= 0n) return false;
  return aNum * bDen * 100n <= bNum * aDen * BigInt(100 - pct);
}

export function createStrategy(params: EarlyFlowParams = DEFAULT_PARAMS): Bot {
  const curves = new Map<string, CurveMemory>();
  const held = new Map<string, HeldInfo>();
  let scoutCount = 0;

  function memoryFor(mint: string): CurveMemory {
    let m = curves.get(mint);
    if (m === undefined) {
      m = {
        mint,
        createdSlot: null,
        creator: null,
        trades: [],
        prices: [],
        peakRealSol: 0,
        entered: false,
        scouted: false,
      };
      curves.set(mint, m);
    }
    return m;
  }

  // Creator -> (mint -> {peak real SOL, created slot}). Only coins seen so far.
  const creatorCoins = new Map<string, Map<string, { peak: number; createdSlot: number | null }>>();

  function noteTrade(ev: Extract<ChainEvent, { event: 'TradeEvent' }>): void {
    const m = memoryFor(ev.mint);
    m.trades.push({
      slot: ev.slot,
      isBuy: ev.is_buy,
      user: ev.user,
      quoteLamports: BigInt(ev.sol_amount),
    });
    m.prices.push({
      slot: ev.slot,
      virtualQuote: BigInt(ev.virtual_quote_reserves),
      virtualToken: BigInt(ev.virtual_token_reserves),
    });
    const realSol = Number(BigInt(ev.real_quote_reserves)) / 1e9;
    if (realSol > m.peakRealSol) m.peakRealSol = realSol;
    if (m.creator !== null) {
      const coins = creatorCoins.get(m.creator);
      const rec = coins?.get(ev.mint);
      if (coins !== undefined && rec !== undefined) rec.peak = m.peakRealSol;
    }
    // Keep history bounded: windows are 30/12 slots, entries span 900.
    const cutoff = ev.slot - 1200;
    while (m.trades.length > 0 && m.trades[0].slot < cutoff) m.trades.shift();
    while (m.prices.length > 0 && m.prices[0].slot < cutoff) m.prices.shift();
  }

  function noteCreate(ev: Extract<ChainEvent, { event: 'CreateEvent' }>): void {
    const m = memoryFor(ev.mint);
    m.createdSlot = ev.slot;
    m.creator = ev.creator;
    m.prices.push({
      slot: ev.slot,
      virtualQuote: BigInt(ev.virtual_quote_reserves),
      virtualToken: BigInt(ev.virtual_token_reserves),
    });
    let coins = creatorCoins.get(ev.creator);
    if (coins === undefined) {
      coins = new Map();
      creatorCoins.set(ev.creator, coins);
    }
    if (!coins.has(ev.mint)) coins.set(ev.mint, { peak: 0, createdSlot: ev.slot });
  }

  /** Price of the curve at the latest known point, or null. Marks can arrive
      with an older slot than the last trade, so this scans instead of taking
      the last element. */
  function latestPrice(m: CurveMemory): PricePoint | null {
    let best: PricePoint | null = null;
    for (const p of m.prices) if (best === null || p.slot >= best.slot) best = p;
    return best;
  }

  /** Price at or before (slot - window), else the earliest point in the window. */
  function windowStartPrice(m: CurveMemory, slot: number, window: number): PricePoint | null {
    const start = slot - window;
    let best: PricePoint | null = null;
    let earliest: PricePoint | null = null;
    for (const p of m.prices) {
      if (p.slot <= start && (best === null || p.slot >= best.slot)) best = p;
      if (p.slot >= start && (earliest === null || p.slot < earliest.slot)) earliest = p;
    }
    return best ?? earliest;
  }

  function windowTrades(m: CurveMemory, slot: number, window: number): Trade[] {
    const start = slot - window;
    return m.trades.filter((t) => t.slot > start);
  }

  /** Creator filter: false when the creator's earlier coins all peaked low.
      Only coins created before this one count as "earlier". */
  function creatorPasses(m: CurveMemory): boolean {
    if (m.creator === null || m.createdSlot === null) return true;
    const coins = creatorCoins.get(m.creator);
    if (coins === undefined) return true;
    let earlier = 0;
    let best = 0;
    for (const [mint, rec] of coins) {
      if (mint === m.mint) continue;
      if (rec.createdSlot === null || rec.createdSlot >= m.createdSlot) continue;
      earlier++;
      if (rec.peak > best) best = rec.peak;
    }
    if (earlier === 0) return true;
    return best >= params.creatorPeakMinSol;
  }

  function entrySignal(state: BotState, m: CurveMemory, slot: number): boolean {
    if (m.createdSlot === null) return false;
    const age = slot - m.createdSlot;
    if (age < params.entryAgeMinSlots || age > params.entryAgeMaxSlots) return false;
    const curve = state.curves.get(m.mint);
    if (curve === undefined || curve.complete) return false;
    const realSol = Number(curve.real_quote_reserves) / 1e9;
    if (realSol < params.reserveMinSol || realSol > params.reserveMaxSol) return false;
    if (m.entered || held.has(m.mint)) return false;
    if (!creatorPasses(m)) return false;

    const trades = windowTrades(m, slot, params.signalWindowSlots);
    let buys = 0;
    let sells = 0;
    let netFlow = 0n;
    const buyers = new Set<string>();
    for (const t of trades) {
      if (t.isBuy) {
        buys++;
        buyers.add(t.user);
        netFlow += t.quoteLamports;
      } else {
        sells++;
        netFlow -= t.quoteLamports;
      }
    }
    if (buys < params.minBuys) return false;
    if (buyers.size < params.minDistinctBuyers) return false;
    if (buys < sells) return false;

    const now = latestPrice(m);
    const then = windowStartPrice(m, slot, params.signalWindowSlots);
    if (now === null || then === null) return false;
    if (
      !roseByAtLeast(
        now.virtualQuote,
        now.virtualToken,
        then.virtualQuote,
        then.virtualToken,
        params.minPriceRisePct,
      )
    ) {
      return false;
    }

    const inflowFloor = solToLamports(params.minInflowSol);
    const shareFloor = (curve.real_quote_reserves * BigInt(params.minInflowSharePct)) / 100n;
    const floor = inflowFloor > shareFloor ? inflowFloor : shareFloor;
    return netFlow >= floor;
  }

  function scoutSignal(state: BotState, m: CurveMemory, slot: number): boolean {
    if (m.createdSlot === null) return false;
    if (scoutCount >= params.scoutTargetCoins) return false;
    if (m.entered || m.scouted || held.has(m.mint)) return false;
    const age = slot - m.createdSlot;
    if (age < params.entryAgeMinSlots || age > params.entryAgeMaxSlots) return false;
    const curve = state.curves.get(m.mint);
    if (curve === undefined || curve.complete) return false;
    const realSol = Number(curve.real_quote_reserves) / 1e9;
    if (realSol < params.reserveMinSol || realSol > params.reserveMaxSol) return false;
    const trades = windowTrades(m, slot, params.signalWindowSlots);
    let buys = 0;
    let netFlow = 0n;
    for (const t of trades) {
      if (t.isBuy) {
        buys++;
        netFlow += t.quoteLamports;
      } else {
        netFlow -= t.quoteLamports;
      }
    }
    return buys >= params.scoutMinBuys && netFlow > 0n;
  }

  function exitReason(state: BotState, m: CurveMemory, slot: number, info: HeldInfo): string | null {
    const curve = state.curves.get(m.mint);
    if (curve === undefined || curve.complete) return 'complete';
    if (slot - info.entrySlot > params.maxHoldSlots) return 'age-cap';
    const now = latestPrice(m);
    if (now === null) return null;
    if (
      fellByAtLeast(
        now.virtualQuote,
        now.virtualToken,
        info.costPerTokenNum,
        info.costPerTokenDen,
        params.stopLossPct,
      )
    ) {
      return 'stop';
    }
    if (
      roseByAtLeast(
        now.virtualQuote,
        now.virtualToken,
        info.costPerTokenNum,
        info.costPerTokenDen,
        params.takeProfitPct,
      )
    ) {
      return 'take-profit';
    }
    const recent = windowTrades(m, slot, params.outflowWindowSlots);
    let netFlow = 0n;
    for (const t of recent) netFlow += t.isBuy ? t.quoteLamports : -t.quoteLamports;
    if (netFlow <= -solToLamports(params.outflowSol)) return 'outflow';
    return null;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      for (const ev of batch.events) {
        if (ev.event === 'TradeEvent') noteTrade(ev);
        else if (ev.event === 'CreateEvent') noteCreate(ev);
        else {
          const m = memoryFor(ev.mint);
          const curve = state.curves.get(ev.mint);
          if (curve !== undefined) {
            const realSol = Number(curve.real_quote_reserves) / 1e9;
            if (realSol > m.peakRealSol) m.peakRealSol = realSol;
          }
        }
      }
      // Marks refresh the latest reserves of held / pending mints.
      for (const mark of batch.marks) {
        const m = curves.get(mark.mint);
        if (m !== undefined) {
          m.prices.push({
            slot: mark.slot,
            virtualQuote: BigInt(mark.virtual_quote_reserves),
            virtualToken: BigInt(mark.virtual_token_reserves),
          });
          const realSol = Number(BigInt(mark.real_quote_reserves)) / 1e9;
          if (realSol > m.peakRealSol) m.peakRealSol = realSol;
        }
      }

      // Learn positions the harness reports: record cost basis on first sight.
      for (const [mint, holding] of state.positions) {
        if (!held.has(mint)) {
          const m = curves.get(mint);
          held.set(mint, {
            entrySlot: slot,
            costPerTokenNum: holding.cost_lamports,
            costPerTokenDen: holding.token_amount,
            isScout: m !== undefined && m.scouted && !m.entered,
          });
        }
      }
      // Drop bookkeeping for positions that are gone.
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint)) held.delete(mint);
      }

      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;
      const stake = solToLamports(params.stakeSol);
      const scoutStake = solToLamports(params.scoutSol);
      // Orders already sent and not yet filled: never double them. A second
      // sell of a position with a sell pending, or a second buy on a mint
      // with a buy pending, is rejected by the harness.
      const pendingBuyMints = new Set<string>();
      const pendingSellMints = new Set<string>();
      for (const p of state.pending.values()) {
        if (p.order.side === 'buy') pendingBuyMints.add(p.order.mint);
        else pendingSellMints.add(p.order.mint);
      }

      // 1. Exits first: scouts sell back as soon as the buy lands, main
      //    positions sell on stop / take-profit / outflow / age cap.
      for (const [mint, holding] of state.positions) {
        if (orders.length >= maxOrders) break;
        if (pendingSellMints.has(mint)) continue;
        const info = held.get(mint);
        if (info === undefined) continue;
        if (info.isScout) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: params.maxSlippageBps,
          });
          continue;
        }
        const m = curves.get(mint);
        if (m === undefined) continue;
        if (exitReason(state, m, slot, info) !== null) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: params.maxSlippageBps,
          });
        }
      }

      // 2. Entries: young curves with a broad inflow signal.
      const openSpots =
        state.hello.caps.max_open_positions - state.committedPositionCount();
      if (openSpots > 0 && state.freeCashLamports() >= stake + state.txFeeLamports()) {
        let entries = 0;
        for (const m of curves.values()) {
          if (entries >= openSpots) break;
          if (orders.length >= maxOrders) break;
          if (state.freeCashLamports() - BigInt(entries) * (stake + state.txFeeLamports()) < stake + state.txFeeLamports()) break;
          if (pendingBuyMints.has(m.mint)) continue;
          if (!entrySignal(state, m, slot)) continue;
          const curve = state.curves.get(m.mint);
          if (curve === undefined) continue;
          // The harness caps a buy at 1% of the curve's real reserves
          // (max_order_bps_of_real_reserve: 100), so a flat 0.1 SOL stake
          // can only buy curves holding 10 SOL or more. Size the buy down
          // to the cap instead of skipping the curve, keeping it above the
          // 0.01 SOL guardrail minimum with margin.
          const cap = state.maxBuyLamports(m.mint);
          const amount = cap < stake ? cap : stake;
          if (amount < solToLamports(0.012)) continue;
          orders.push({
            side: 'buy',
            mint: m.mint,
            quote_lamports: amount,
            max_slippage_bps: params.maxSlippageBps,
          });
          m.entered = true;
          entries++;
        }
      }

      // 3. Scouts: tiny probes on young curves with early buying, paced to
      //    the target count; each is sold back once its buy lands.
      if (scoutCount < params.scoutTargetCoins && state.freeCashLamports() >= scoutStake + state.txFeeLamports()) {
        for (const m of curves.values()) {
          if (orders.length >= maxOrders) break;
          if (scoutCount >= params.scoutTargetCoins) break;
          if (pendingBuyMints.has(m.mint)) continue;
          if (!scoutSignal(state, m, slot)) continue;
          if (state.maxBuyLamports(m.mint) < scoutStake) continue;
          orders.push({
            side: 'buy',
            mint: m.mint,
            quote_lamports: scoutStake,
            max_slippage_bps: params.maxSlippageBps,
          });
          m.scouted = true;
          scoutCount++;
        }
      }

      return orders;
    },
  };
}

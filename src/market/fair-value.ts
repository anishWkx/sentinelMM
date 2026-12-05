import type { OrderBookSnapshot } from '../orderbook/order-book';
import type { OrderFlowMetrics } from './order-flow';

export interface FairValueResult {
  readonly midPriceTicks: number | null;
  readonly micropriceTicks: number | null;
  readonly orderBookImbalance: number;
  readonly fairValueTicks: number | null;
}

/**
 * Computes order-book imbalance, microprice, and causal fair-value estimate.
 * Returns null prices when the book is empty, one-sided, locked, crossed, or invalid.
 */
export function computeOrderBookImbalance(bidVolume: number, askVolume: number): number {
  const denom = bidVolume + askVolume;
  if (denom <= 0 || !Number.isFinite(denom)) {
    return 0;
  }
  return (bidVolume - askVolume) / denom;
}

export function computeFairValue(
  book: OrderBookSnapshot,
  flow: OrderFlowMetrics,
  options: { imbalanceWeight?: number; flowWeight?: number } = {},
): FairValueResult {
  if (book.health !== 'VALID' || book.bestBidTicks === null || book.bestAskTicks === null) {
    return {
      midPriceTicks: book.midPriceTicks,
      micropriceTicks: null,
      orderBookImbalance: 0,
      fairValueTicks: null,
    };
  }

  const bestBid = book.bestBidTicks;
  const bestAsk = book.bestAskTicks;
  const topBidQty = book.bids[0]?.totalQtyLots ?? 0;
  const topAskQty = book.asks[0]?.totalQtyLots ?? 0;

  const midPriceTicks = (bestBid + bestAsk) / 2;
  const topDenom = topBidQty + topAskQty;
  const micropriceTicks =
    topDenom > 0 ? (bestBid * topAskQty + bestAsk * topBidQty) / topDenom : midPriceTicks;

  // Depth-weighted OBI across visible top levels
  const bidDepth = book.bids.reduce((acc, lvl) => acc + lvl.totalQtyLots, 0);
  const askDepth = book.asks.reduce((acc, lvl) => acc + lvl.totalQtyLots, 0);
  const obi = computeOrderBookImbalance(bidDepth, askDepth);

  const spread = Math.max(1, bestAsk - bestBid);
  const halfSpread = spread / 2;
  const imbalanceWeight = options.imbalanceWeight ?? 0.35;
  const flowWeight = options.flowWeight ?? 0.25;

  const rawFairValue =
    micropriceTicks +
    imbalanceWeight * obi * halfSpread +
    flowWeight * flow.normalizedFlow * halfSpread;

  // Keep fair value within a bounded neighborhood of the BBO to prevent wild extrapolation
  const fairValueTicks = Math.max(bestBid - spread, Math.min(bestAsk + spread, rawFairValue));

  return {
    midPriceTicks,
    micropriceTicks,
    orderBookImbalance: obi,
    fairValueTicks,
  };
}

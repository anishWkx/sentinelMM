import { computeOrderBookImbalance } from '../market/fair-value';
import type { OrderBookSnapshot } from '../orderbook/order-book';

export interface ImbalanceObservation {
  readonly weightedObi: number;
  readonly obiDelta: number;
  readonly totalVisibleDepth: number;
  readonly baselineDepth: number;
  readonly liquidityRatio: number;
  readonly liquidityWithdrawal: boolean;
}

/**
 * Tracks multi-level order-book imbalance, OBI jump velocity, and sudden
 * liquidity withdrawals relative to an exponential depth baseline.
 */
export class ImbalanceDetector {
  private prevObi = 0;
  private baselineDepth: number | null = null;
  private readonly depthAlpha: number;
  private readonly withdrawalThresholdRatio: number;

  public constructor(options: { depthAlpha?: number; withdrawalThresholdRatio?: number } = {}) {
    this.depthAlpha = options.depthAlpha ?? 0.1;
    this.withdrawalThresholdRatio = options.withdrawalThresholdRatio ?? 0.4;
  }

  public update(book: OrderBookSnapshot): ImbalanceObservation {
    let weightedBid = 0;
    let weightedAsk = 0;
    let rawDepth = 0;

    for (let i = 0; i < book.bids.length; i += 1) {
      const weight = 1 / (1 + i * 0.5);
      const qty = book.bids[i]!.totalQtyLots;
      weightedBid += qty * weight;
      rawDepth += qty;
    }

    for (let i = 0; i < book.asks.length; i += 1) {
      const weight = 1 / (1 + i * 0.5);
      const qty = book.asks[i]!.totalQtyLots;
      weightedAsk += qty * weight;
      rawDepth += qty;
    }

    const weightedObi = computeOrderBookImbalance(weightedBid, weightedAsk);
    const obiDelta = weightedObi - this.prevObi;
    this.prevObi = weightedObi;

    if (this.baselineDepth === null) {
      this.baselineDepth = Math.max(1, rawDepth);
    } else if (rawDepth > 0) {
      this.baselineDepth = this.depthAlpha * rawDepth + (1 - this.depthAlpha) * this.baselineDepth;
    }

    const base = Math.max(1, this.baselineDepth);
    const liquidityRatio = rawDepth / base;
    const liquidityWithdrawal = liquidityRatio < this.withdrawalThresholdRatio;

    return {
      weightedObi,
      obiDelta,
      totalVisibleDepth: rawDepth,
      baselineDepth: base,
      liquidityRatio,
      liquidityWithdrawal,
    };
  }

  public reset(): void {
    this.prevObi = 0;
    this.baselineDepth = null;
  }
}

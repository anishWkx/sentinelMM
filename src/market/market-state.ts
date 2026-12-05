import type {
  BookHealthStatus,
  MarketRegime,
  PriceTicks,
  QtyLots,
  SequenceNumber,
  Side,
  TimestampMs,
  ToxicityState,
} from '../core/types';
import type { OrderBookSnapshot } from '../orderbook/order-book';
import { computeFairValue } from './fair-value';
import type { OrderFlowMetrics } from './order-flow';
import type { VolatilityEstimate } from './volatility';

export interface LastTradeInfo {
  readonly priceTicks: PriceTicks;
  readonly qtyLots: QtyLots;
  readonly side: Side;
  readonly timestamp: TimestampMs;
}

export type FreshnessStatus = 'FRESH' | 'STALE' | 'DISCONNECTED' | 'INVALID';

export interface MarketStateSnapshot {
  readonly symbol: string;
  readonly timestamp: TimestampMs;
  readonly sequence: SequenceNumber;
  readonly freshness: FreshnessStatus;
  readonly bookHealth: BookHealthStatus;
  readonly bestBidTicks: PriceTicks | null;
  readonly bestAskTicks: PriceTicks | null;
  readonly midPriceTicks: number | null;
  readonly spreadTicks: number | null;
  readonly micropriceTicks: number | null;
  readonly fairValueTicks: number | null;
  readonly bidDepthLots: number;
  readonly askDepthLots: number;
  readonly orderBookImbalance: number;
  readonly obiDelta: number;
  readonly liquidityRatio: number;
  readonly lastTrade: LastTradeInfo | null;
  readonly signedTradeFlowLots: number;
  readonly tradeIntensityPerSecond: number;
  readonly normalizedTradeFlow: number;
  readonly volatilityTicks: number;
  readonly varianceTicksSq: number;
  readonly volatilityRatio: number;
  readonly volatilityWarmedUp: boolean;
  readonly momentumTicks: number;
  readonly toxicityScore: number;
  readonly toxicityState: ToxicityState;
  readonly recentMarkoutTicks: number | null;
  readonly regime: MarketRegime;
}

export function buildMarketStateSnapshot(params: {
  book: OrderBookSnapshot;
  timestamp: TimestampMs;
  sequence: SequenceNumber;
  freshness: FreshnessStatus;
  flow: OrderFlowMetrics;
  volatility: VolatilityEstimate;
  lastTrade: LastTradeInfo | null;
  obiDelta: number;
  liquidityRatio: number;
  momentumTicks: number;
  toxicityScore: number;
  toxicityState: ToxicityState;
  recentMarkoutTicks: number | null;
  regime: MarketRegime;
  imbalanceWeight?: number;
}): MarketStateSnapshot {
  const { book } = params;
  const effectiveHealth: BookHealthStatus =
    params.freshness === 'STALE'
      ? 'STALE'
      : params.freshness === 'INVALID'
        ? 'INVALID'
        : book.health;

  const adjustedBook: OrderBookSnapshot = {
    ...book,
    health: effectiveHealth,
  };

  const fv = computeFairValue(adjustedBook, params.flow, {
    ...(params.imbalanceWeight !== undefined ? { imbalanceWeight: params.imbalanceWeight } : {}),
  });
  const bidDepthLots = book.bids.reduce((acc, lvl) => acc + lvl.totalQtyLots, 0);
  const askDepthLots = book.asks.reduce((acc, lvl) => acc + lvl.totalQtyLots, 0);

  return {
    symbol: book.symbol,
    timestamp: params.timestamp,
    sequence: params.sequence,
    freshness: params.freshness,
    bookHealth: effectiveHealth,
    bestBidTicks: book.bestBidTicks,
    bestAskTicks: book.bestAskTicks,
    midPriceTicks: fv.midPriceTicks,
    spreadTicks: book.spreadTicks,
    micropriceTicks: fv.micropriceTicks,
    fairValueTicks: fv.fairValueTicks,
    bidDepthLots,
    askDepthLots,
    orderBookImbalance: fv.orderBookImbalance,
    obiDelta: params.obiDelta,
    liquidityRatio: params.liquidityRatio,
    lastTrade: params.lastTrade,
    signedTradeFlowLots: params.flow.signedTradeFlowLots,
    tradeIntensityPerSecond: params.flow.tradeIntensityPerSecond,
    normalizedTradeFlow: params.flow.normalizedFlow,
    volatilityTicks: params.volatility.volatilityTicks,
    varianceTicksSq: params.volatility.varianceTicksSq,
    volatilityRatio: params.volatility.volatilityRatio,
    volatilityWarmedUp: params.volatility.isWarmedUp,
    momentumTicks: params.momentumTicks,
    toxicityScore: params.toxicityScore,
    toxicityState: params.toxicityState,
    recentMarkoutTicks: params.recentMarkoutTicks,
    regime: params.regime,
  };
}

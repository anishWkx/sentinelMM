import { asPriceTicks, asQtyLots } from '../core/precision';
import type {
  InstrumentSpec,
  OrderIntent,
  PriceTicks,
  QtyLots,
  SignedLots,
  TimestampMs,
} from '../core/types';
import type { MarketStateSnapshot } from '../market/market-state';

export interface QuoteProposal {
  readonly bidPriceTicks: PriceTicks | null;
  readonly bidQtyLots: QtyLots | null;
  readonly askPriceTicks: PriceTicks | null;
  readonly askQtyLots: QtyLots | null;
  readonly suppressed: boolean;
  readonly action: 'QUOTE_TWO_SIDED' | 'QUOTE_BID_ONLY' | 'QUOTE_ASK_ONLY' | 'SUPPRESS' | 'CANCEL_ALL';
  readonly reason: string;
}

export function generatePassiveQuotes(params: {
  state: MarketStateSnapshot;
  instrument: InstrumentSpec;
  reservationPriceTicks: number;
  targetSpreadTicks: number;
  baseQtyLots: number;
  inventoryLots: SignedLots;
  softMaxInventoryLots: number;
  allowDefensiveSuppression: boolean;
  defensiveExtremeScore: number;
}): QuoteProposal {
  const { state, instrument } = params;

  if (
    state.freshness !== 'FRESH' ||
    state.bookHealth !== 'VALID' ||
    state.fairValueTicks === null ||
    state.bestBidTicks === null ||
    state.bestAskTicks === null
  ) {
    return {
      bidPriceTicks: null,
      bidQtyLots: null,
      askPriceTicks: null,
      askQtyLots: null,
      suppressed: true,
      action: 'CANCEL_ALL',
      reason: `Unsafe market state: freshness=${state.freshness}, bookHealth=${state.bookHealth}`,
    };
  }

  if (params.allowDefensiveSuppression && state.regime === 'ABNORMAL') {
    return {
      bidPriceTicks: null,
      bidQtyLots: null,
      askPriceTicks: null,
      askQtyLots: null,
      suppressed: true,
      action: 'CANCEL_ALL',
      reason: 'Abnormal market regime detected',
    };
  }

  if (
    params.allowDefensiveSuppression &&
    state.toxicityState === 'DEFENSIVE' &&
    state.toxicityScore >= params.defensiveExtremeScore
  ) {
    return {
      bidPriceTicks: null,
      bidQtyLots: null,
      askPriceTicks: null,
      askQtyLots: null,
      suppressed: true,
      action: 'CANCEL_ALL',
      reason: `Extreme toxicity suppression (score=${state.toxicityScore.toFixed(2)})`,
    };
  }

  const halfSpread = params.targetSpreadTicks / 2;
  let rawBid = Math.floor(params.reservationPriceTicks - halfSpread);
  let rawAsk = Math.ceil(params.reservationPriceTicks + halfSpread);

  // Keep passive MM quotes from accidentally crossing the opposite top of book
  if (rawBid >= state.bestAskTicks) {
    rawBid = state.bestAskTicks - 1;
  }
  if (rawAsk <= state.bestBidTicks) {
    rawAsk = state.bestBidTicks + 1;
  }

  rawBid = Math.max(1, Math.min(instrument.maxPriceTicks - 1, rawBid));
  rawAsk = Math.max(rawBid + 1, Math.min(instrument.maxPriceTicks, rawAsk));

  const inv = params.inventoryLots as number;
  const softMax = Math.max(1, params.softMaxInventoryLots);
  const absInvRatio = Math.min(1, Math.abs(inv) / softMax);

  // Toxicity and inventory size scaling
  let toxSizeScale = 1.0;
  if (params.allowDefensiveSuppression) {
    if (state.toxicityState === 'CAUTION') {
      toxSizeScale = 0.7;
    } else if (state.toxicityState === 'DEFENSIVE') {
      toxSizeScale = 0.4;
    }
  }

  const baseScaled = Math.max(1, Math.round(params.baseQtyLots * toxSizeScale));
  const bidReduction = inv > 0 ? Math.max(0.2, 1 - absInvRatio * 0.8) : 1.0;
  const askReduction = inv < 0 ? Math.max(0.2, 1 - absInvRatio * 0.8) : 1.0;

  let quoteBid = inv < softMax;
  let quoteAsk = inv > -softMax;

  // One-sided directional toxicity protection: suppress exposed side when volume-weighted flow is strongly toxic
  if (params.allowDefensiveSuppression && state.toxicityState === 'DEFENSIVE') {
    if (state.normalizedTradeFlow > 0.55) {
      quoteAsk = false;
    } else if (state.normalizedTradeFlow < -0.55) {
      quoteBid = false;
    }
  }

  const bidQtyNum = quoteBid ? Math.max(1, Math.round(baseScaled * bidReduction)) : 0;
  const askQtyNum = quoteAsk ? Math.max(1, Math.round(baseScaled * askReduction)) : 0;

  const bidPriceTicks = quoteBid ? asPriceTicks(rawBid, instrument) : null;
  const bidQtyLots = quoteBid ? asQtyLots(Math.min(instrument.maxQtyLots, bidQtyNum), instrument) : null;
  const askPriceTicks = quoteAsk ? asPriceTicks(rawAsk, instrument) : null;
  const askQtyLots = quoteAsk ? asQtyLots(Math.min(instrument.maxQtyLots, askQtyNum), instrument) : null;

  if (!quoteBid && !quoteAsk) {
    return {
      bidPriceTicks: null,
      bidQtyLots: null,
      askPriceTicks: null,
      askQtyLots: null,
      suppressed: true,
      action: 'SUPPRESS',
      reason: 'Both quote sides suppressed by inventory/toxicity guards',
    };
  }

  const action =
    quoteBid && quoteAsk
      ? 'QUOTE_TWO_SIDED'
      : quoteBid
        ? 'QUOTE_BID_ONLY'
        : 'QUOTE_ASK_ONLY';

  return {
    bidPriceTicks,
    bidQtyLots,
    askPriceTicks,
    askQtyLots,
    suppressed: false,
    action,
    reason:
      action === 'QUOTE_TWO_SIDED'
        ? `Quoting spread=${rawAsk - rawBid}t tox=${state.toxicityState}`
        : `One-sided ${action} (inv=${inv}, tox=${state.toxicityState})`,
  };
}

export function buildQuoteIntents(params: {
  proposal: QuoteProposal;
  symbol: string;
  prefix: string;
  decisionId: string;
  timestamp: TimestampMs;
}): OrderIntent[] {
  const intents: OrderIntent[] = [];
  if (params.proposal.bidPriceTicks !== null && params.proposal.bidQtyLots !== null) {
    intents.push({
      clientOrderId: `${params.prefix}-${params.decisionId}-B`,
      symbol: params.symbol,
      side: 'BID',
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      priceTicks: params.proposal.bidPriceTicks,
      qtyLots: params.proposal.bidQtyLots,
      createdAt: params.timestamp,
      decisionId: params.decisionId,
    });
  }
  if (params.proposal.askPriceTicks !== null && params.proposal.askQtyLots !== null) {
    intents.push({
      clientOrderId: `${params.prefix}-${params.decisionId}-A`,
      symbol: params.symbol,
      side: 'ASK',
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      priceTicks: params.proposal.askPriceTicks,
      qtyLots: params.proposal.askQtyLots,
      createdAt: params.timestamp,
      decisionId: params.decisionId,
    });
  }
  return intents;
}

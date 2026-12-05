import type { DecisionTrace, Side, SignedLots } from '../core/types';
import type { MarketStateSnapshot } from '../market/market-state';
import { computeReservationPrice } from './inventory-skew';
import { buildQuoteIntents, generatePassiveQuotes } from './quote-generator';
import { computeTargetSpreadTicks } from './spread-controller';
import type { MarketMakerStrategy, StrategyContext, StrategyDecision } from './strategy-interface';

abstract class BaseMarketMaker implements MarketMakerStrategy {
  public abstract readonly strategyId: string;
  private decisionSeq = 0;

  protected nextDecisionId(): string {
    this.decisionSeq += 1;
    return `${this.strategyId}-dec-${this.decisionSeq}`;
  }

  public abstract evaluate(
    state: MarketStateSnapshot,
    inventoryLots: SignedLots,
    context: StrategyContext,
  ): StrategyDecision;
}

/**
 * Baseline 1: Fixed-spread quoting around mid-price.
 * Ignores volatility, inventory skew, and toxic order flow.
 */
export class FixedSpreadBaselineStrategy extends BaseMarketMaker {
  public readonly strategyId = 'baseline-fixed-spread';

  public evaluate(
    state: MarketStateSnapshot,
    inventoryLots: SignedLots,
    context: StrategyContext,
  ): StrategyDecision {
    const decisionId = this.nextDecisionId();
    const anchor = state.midPriceTicks ?? 0;
    const spread = Math.max(context.config.minSpreadTicks, context.config.baseHalfSpreadTicks * 2);

    const proposal = generatePassiveQuotes({
      state,
      instrument: context.instrument,
      reservationPriceTicks: anchor,
      targetSpreadTicks: spread,
      baseQtyLots: context.config.defaultQuoteSizeLots,
      inventoryLots,
      softMaxInventoryLots: Number.MAX_SAFE_INTEGER,
      allowDefensiveSuppression: false,
      defensiveExtremeScore: Number.POSITIVE_INFINITY,
    });

    return buildDecision(decisionId, this.strategyId, state, inventoryLots, anchor, 0, spread, proposal, context);
  }
}

/**
 * Baseline 2: Volatility-adaptive quoting around mid-price.
 * Widens spread with EWMA volatility, but ignores inventory skew and toxicity.
 */
export class VolatilityAdaptiveBaselineStrategy extends BaseMarketMaker {
  public readonly strategyId = 'baseline-vol-adaptive';

  public evaluate(
    state: MarketStateSnapshot,
    inventoryLots: SignedLots,
    context: StrategyContext,
  ): StrategyDecision {
    const decisionId = this.nextDecisionId();
    const anchor = state.midPriceTicks ?? 0;
    const spread = computeTargetSpreadTicks(
      context.config,
      {
        volatilityTicks: state.volatilityTicks,
        toxicityState: 'NORMAL',
        regime: 'NORMAL',
        liquidityRatio: state.liquidityRatio,
      },
      { useVolatility: true, useToxicity: false },
    );

    const proposal = generatePassiveQuotes({
      state,
      instrument: context.instrument,
      reservationPriceTicks: anchor,
      targetSpreadTicks: spread,
      baseQtyLots: context.config.defaultQuoteSizeLots,
      inventoryLots,
      softMaxInventoryLots: Number.MAX_SAFE_INTEGER,
      allowDefensiveSuppression: false,
      defensiveExtremeScore: Number.POSITIVE_INFINITY,
    });

    return buildDecision(decisionId, this.strategyId, state, inventoryLots, anchor, 0, spread, proposal, context);
  }
}

/**
 * Baseline 3: Inventory-aware Avellaneda–Stoikov quoting with volatility adaptation,
 * without toxicity detection or regime suppression.
 */
export class InventoryAwareBaselineStrategy extends BaseMarketMaker {
  public readonly strategyId = 'baseline-inventory-aware';

  public evaluate(
    state: MarketStateSnapshot,
    inventoryLots: SignedLots,
    context: StrategyContext,
  ): StrategyDecision {
    const decisionId = this.nextDecisionId();
    const fair = state.fairValueTicks ?? state.midPriceTicks ?? 0;
    const { reservationPriceTicks, inventorySkewTicks } = computeReservationPrice(
      fair,
      inventoryLots,
      state.varianceTicksSq,
      context.config,
    );
    const spread = computeTargetSpreadTicks(
      context.config,
      {
        volatilityTicks: state.volatilityTicks,
        toxicityState: 'NORMAL',
        regime: 'NORMAL',
        liquidityRatio: state.liquidityRatio,
      },
      { useVolatility: true, useToxicity: false },
    );

    const proposal = generatePassiveQuotes({
      state,
      instrument: context.instrument,
      reservationPriceTicks,
      targetSpreadTicks: spread,
      baseQtyLots: context.config.defaultQuoteSizeLots,
      inventoryLots,
      softMaxInventoryLots: context.softMaxInventoryLots,
      allowDefensiveSuppression: false,
      defensiveExtremeScore: Number.POSITIVE_INFINITY,
    });

    return buildDecision(
      decisionId,
      this.strategyId,
      state,
      inventoryLots,
      reservationPriceTicks,
      inventorySkewTicks,
      spread,
      proposal,
      context,
    );
  }
}

export function buildDecision(
  decisionId: string,
  strategyId: string,
  state: MarketStateSnapshot,
  inventoryLots: SignedLots,
  reservationPriceTicks: number,
  inventorySkewTicks: number,
  targetSpreadTicks: number,
  proposal: ReturnType<typeof generatePassiveQuotes>,
  context: StrategyContext,
): StrategyDecision {
  const intents = buildQuoteIntents({
    proposal,
    symbol: context.instrument.symbol,
    prefix: context.clientOrderIdPrefix,
    decisionId,
    timestamp: state.timestamp,
  });

  const cancelSides: Side[] = [];
  if (proposal.bidPriceTicks === null && !proposal.suppressed) {
    cancelSides.push('BID');
  }
  if (proposal.askPriceTicks === null && !proposal.suppressed) {
    cancelSides.push('ASK');
  }

  const trace: DecisionTrace = {
    decisionId,
    timestamp: state.timestamp,
    sequence: state.sequence,
    strategyId,
    bookHealth: state.bookHealth,
    midPriceTicks: state.midPriceTicks,
    micropriceTicks: state.micropriceTicks,
    fairValueTicks: state.fairValueTicks,
    reservationPriceTicks: state.fairValueTicks !== null || state.midPriceTicks !== null ? reservationPriceTicks : null,
    targetSpreadTicks,
    inventoryLots,
    inventorySkewTicks,
    imbalance: state.orderBookImbalance,
    volatilityTicks: state.volatilityTicks,
    toxicityState: state.toxicityState,
    regime: state.regime,
    proposedBidTicks: proposal.bidPriceTicks,
    proposedBidQty: proposal.bidQtyLots,
    proposedAskTicks: proposal.askPriceTicks,
    proposedAskQty: proposal.askQtyLots,
    suppressed: proposal.suppressed,
    action: proposal.action,
    reason: proposal.reason,
    riskOutcomes: [],
  };

  return {
    intents,
    cancelSides,
    cancelAll: proposal.action === 'CANCEL_ALL' || proposal.action === 'SUPPRESS',
    trace,
  };
}

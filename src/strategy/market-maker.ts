import type { SignedLots } from '../core/types';
import type { MarketStateSnapshot } from '../market/market-state';
import { buildDecision } from './baseline-strategy';
import { computeReservationPrice } from './inventory-skew';
import { generatePassiveQuotes } from './quote-generator';
import { computeTargetSpreadTicks } from './spread-controller';
import type { MarketMakerStrategy, StrategyContext, StrategyDecision } from './strategy-interface';

/**
 * Full SentinelMM Market-Making Strategy:
 * Integrates microprice/OBI/flow fair value, EWMA volatility, Avellaneda–Stoikov
 * inventory skew, toxicity state hysteresis, regime protection, and explainable
 * structured decision traces. Never bypasses RiskGuardian.
 */
export class SentinelMMStrategy implements MarketMakerStrategy {
  public readonly strategyId = 'sentinel-mm-v1';
  private decisionSeq = 0;

  public evaluate(
    state: MarketStateSnapshot,
    inventoryLots: SignedLots,
    context: StrategyContext,
  ): StrategyDecision {
    this.decisionSeq += 1;
    const decisionId = `${this.strategyId}-dec-${this.decisionSeq}`;

    const fair = state.fairValueTicks ?? state.midPriceTicks ?? 0;
    const { reservationPriceTicks, inventorySkewTicks } = computeReservationPrice(
      fair,
      inventoryLots,
      state.varianceTicksSq,
      context.config,
    );

    const targetSpreadTicks = computeTargetSpreadTicks(
      context.config,
      {
        volatilityTicks: state.volatilityTicks,
        toxicityState: state.toxicityState,
        regime: state.regime,
        liquidityRatio: state.liquidityRatio,
        midPriceTicks: state.midPriceTicks,
        makerFeeBps: context.instrument.makerFeeBps,
      },
      { useVolatility: true, useToxicity: true },
    );

    const proposal = generatePassiveQuotes({
      state,
      instrument: context.instrument,
      reservationPriceTicks,
      targetSpreadTicks,
      baseQtyLots: context.config.defaultQuoteSizeLots,
      inventoryLots,
      softMaxInventoryLots: context.softMaxInventoryLots,
      allowDefensiveSuppression: true,
      defensiveExtremeScore: context.config.toxicityDefensiveThreshold * 1.4,
    });

    return buildDecision(
      decisionId,
      this.strategyId,
      state,
      inventoryLots,
      reservationPriceTicks,
      inventorySkewTicks,
      targetSpreadTicks,
      proposal,
      context,
    );
  }
}

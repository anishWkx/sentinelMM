import type { StrategyConfig } from '../core/config';
import type { MarketRegime, ToxicityState } from '../core/types';

export interface SpreadInputs {
  readonly volatilityTicks: number;
  readonly toxicityState: ToxicityState;
  readonly regime: MarketRegime;
  readonly liquidityRatio: number;
  readonly midPriceTicks?: number | null;
  readonly makerFeeBps?: number;
}

/** Max non-compounding stress premium above the volatility-adjusted spread (1.0 + 1.25 = 2.25x). */
const MAX_STRESS_PREMIUM = 1.25;

/**
 * Computes bounded, non-overlapping target spread in integer ticks:
 * 1. Base half-spread + linear EWMA volatility width.
 * 2. Non-compounding stress premium taking max(toxicityPremium, regimePremium) +
 *    bounded liquidity premium, capped at MAX_STRESS_PREMIUM (<= 2.25x vol spread)
 *    so volatility, regime, and toxicity signals are never triple-counted.
 * 3. Cost-aware floor when instrument makerFeeBps > 0 (round-trip maker fee ticks).
 */
export function computeTargetSpreadTicks(
  config: StrategyConfig,
  inputs: SpreadInputs,
  options: { useVolatility?: boolean; useToxicity?: boolean } = {},
): number {
  const useVol = options.useVolatility ?? true;
  const useTox = options.useToxicity ?? true;

  let halfSpread = config.baseHalfSpreadTicks;

  if (useVol) {
    halfSpread += config.volatilitySpreadMultiplier * inputs.volatilityTicks;
  }

  let stressPremium = 0;
  if (useTox) {
    let toxPremium = 0;
    if (inputs.toxicityState === 'CAUTION') {
      toxPremium = 0.35;
    } else if (inputs.toxicityState === 'DEFENSIVE') {
      toxPremium = 0.85;
    }

    // Regime adjusts non-volatility dimensions without double-charging EWMA volatility
    let regimePremium = 0;
    if (inputs.regime === 'LOW_LIQUIDITY') {
      regimePremium = 0.45;
    } else if (inputs.regime === 'TRENDING') {
      regimePremium = 0.2;
    } else if (inputs.regime === 'HIGH_VOLATILITY') {
      regimePremium = 0.25;
    }

    const liqPremium = inputs.liquidityRatio < 0.5 ? 0.2 : 0;
    stressPremium = Math.min(MAX_STRESS_PREMIUM, Math.max(toxPremium, regimePremium) + liqPremium);
  }

  let feeFloorTicks = config.minSpreadTicks;
  if (
    inputs.makerFeeBps !== undefined &&
    inputs.makerFeeBps > 0 &&
    inputs.midPriceTicks !== undefined &&
    inputs.midPriceTicks !== null &&
    inputs.midPriceTicks > 0
  ) {
    const roundTripFeeTicks = Math.ceil((inputs.midPriceTicks * 2 * inputs.makerFeeBps) / 10_000);
    feeFloorTicks = Math.max(feeFloorTicks, roundTripFeeTicks);
  }

  const totalSpread = Math.round(halfSpread * 2 * (1 + stressPremium));
  return Math.max(feeFloorTicks, Math.min(config.maxSpreadTicks, totalSpread));
}

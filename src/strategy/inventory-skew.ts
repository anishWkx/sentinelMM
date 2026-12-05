import type { StrategyConfig } from '../core/config';
import type { SignedLots } from '../core/types';

export interface ReservationPriceResult {
  readonly reservationPriceTicks: number;
  readonly inventorySkewTicks: number;
}

/**
 * Computes Avellaneda–Stoikov reservation price in price ticks:
 *   r = fairValueTicks - q * gamma * varianceTicksSq * timeHorizonSteps
 *
 * Units:
 *   - fairValueTicks: ticks
 *   - q (inventoryLots): lots
 *   - gamma (riskAversionGamma): 1 / (lots * ticks)
 *   - varianceTicksSq: ticks^2 / step
 *   - timeHorizonSteps: steps
 *   => skew is strictly in ticks.
 */
export function computeReservationPrice(
  fairValueTicks: number,
  inventoryLots: SignedLots,
  varianceTicksSq: number,
  config: StrategyConfig,
): ReservationPriceResult {
  const rawSkew =
    (inventoryLots as number) *
    config.riskAversionGamma *
    varianceTicksSq *
    config.timeHorizonSteps;

  const maxSkew = Math.max(2, Math.min(12, Math.round(config.maxSpreadTicks * 0.12)));
  const clampedSkew = Math.max(-maxSkew, Math.min(maxSkew, rawSkew));

  return {
    reservationPriceTicks: fairValueTicks - clampedSkew,
    inventorySkewTicks: -clampedSkew,
  };
}

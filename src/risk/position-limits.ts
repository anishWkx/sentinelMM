import type { ProtectedRiskConfig } from '../core/config';
import { computeNotionalTickLots } from '../core/precision';
import type { OrderIntent, SignedLots } from '../core/types';

export interface ExposureState {
  readonly currentInventoryLots: SignedLots;
  readonly reservedBidLots: number;
  readonly reservedAskLots: number;
  readonly openOrderCount: number;
}

export function checkPositionAndOrderLimits(
  intent: OrderIntent,
  exposure: ExposureState,
  riskConfig: ProtectedRiskConfig,
): string[] {
  const reasons: string[] = [];

  if (intent.qtyLots <= 0) {
    reasons.push('Order quantity must be strictly positive');
  }

  if (intent.qtyLots > riskConfig.maxOrderQtyLots) {
    reasons.push(
      `Order qty ${intent.qtyLots} exceeds maxOrderQtyLots (${riskConfig.maxOrderQtyLots})`,
    );
  }

  try {
    const notional = computeNotionalTickLots(intent.priceTicks, intent.qtyLots);
    if (notional > riskConfig.maxOrderNotionalTickLots) {
      reasons.push(
        `Order notional ${notional} exceeds maxOrderNotionalTickLots (${riskConfig.maxOrderNotionalTickLots})`,
      );
    }
  } catch {
    reasons.push('Order notional arithmetic overflow');
  }

  if (exposure.openOrderCount >= riskConfig.maxOutstandingOrders) {
    reasons.push(
      `Outstanding orders ${exposure.openOrderCount} reached maxOutstandingOrders (${riskConfig.maxOutstandingOrders})`,
    );
  }

  const inv = exposure.currentInventoryLots as number;
  if (intent.side === 'BID') {
    const worstCaseLong = inv + exposure.reservedBidLots + intent.qtyLots;
    // Allow strictly exposure-reducing buy only if currently short beyond max and reducing it;
    // otherwise enforce hard inventory ceiling.
    if (worstCaseLong > riskConfig.maxInventoryLots) {
      reasons.push(
        `Worst-case long exposure ${worstCaseLong} exceeds maxInventoryLots (${riskConfig.maxInventoryLots})`,
      );
    }
  } else {
    const worstCaseShort = inv - exposure.reservedAskLots - intent.qtyLots;
    if (worstCaseShort < -riskConfig.maxInventoryLots) {
      reasons.push(
        `Worst-case short exposure ${worstCaseShort} breaches -maxInventoryLots (-${riskConfig.maxInventoryLots})`,
      );
    }
  }

  return reasons;
}

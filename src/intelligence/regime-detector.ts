import type { BookHealthStatus, MarketRegime } from '../core/types';
import type { FreshnessStatus } from '../market/market-state';

export interface RegimeInputs {
  readonly bookHealth: BookHealthStatus;
  readonly freshness: FreshnessStatus;
  readonly volatilityRatio: number;
  readonly liquidityRatio: number;
  readonly normalizedMomentum: number;
}

export function classifyMarketRegime(inputs: RegimeInputs): MarketRegime {
  if (
    inputs.freshness !== 'FRESH' ||
    inputs.bookHealth === 'CROSSED' ||
    inputs.bookHealth === 'LOCKED' ||
    inputs.bookHealth === 'STALE' ||
    inputs.bookHealth === 'INVALID' ||
    inputs.bookHealth === 'EMPTY'
  ) {
    return 'ABNORMAL';
  }

  if (inputs.bookHealth === 'ONE_SIDED' || inputs.liquidityRatio < 0.35) {
    return 'LOW_LIQUIDITY';
  }

  if (inputs.volatilityRatio >= 2.2) {
    return 'HIGH_VOLATILITY';
  }

  if (Math.abs(inputs.normalizedMomentum) >= 1.75) {
    return 'TRENDING';
  }

  return 'NORMAL';
}

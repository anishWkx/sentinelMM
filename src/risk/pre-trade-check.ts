import type { ProtectedRiskConfig } from '../core/config';
import type { InstrumentSpec, OrderIntent, TimestampMs } from '../core/types';
import type { MarketStateSnapshot } from '../market/market-state';
import { checkLossAndDrawdownLimits, type LossLimitState } from './loss-limits';
import { checkPositionAndOrderLimits, type ExposureState } from './position-limits';

export interface PreTradeCheckInput {
  readonly intent: OrderIntent;
  readonly instrument: InstrumentSpec;
  readonly marketState: MarketStateSnapshot;
  readonly exposure: ExposureState;
  readonly lossState: LossLimitState;
  readonly ordersInRateWindow: number;
  readonly killSwitchActive: boolean;
  readonly killSwitchReason: string | null;
  readonly guardianHealthy: boolean;
  readonly executionConsistent: boolean;
  readonly nowMs: TimestampMs;
}

export interface PreTradeCheckResult {
  readonly approved: boolean;
  readonly reasons: readonly string[];
  readonly shouldTripKillSwitch: boolean;
}

export function runPreTradeChecks(
  input: PreTradeCheckInput,
  riskConfig: ProtectedRiskConfig,
): PreTradeCheckResult {
  const reasons: string[] = [];
  let shouldTripKillSwitch = false;

  // Fail closed if guardian or execution state is unhealthy
  if (!input.guardianHealthy) {
    reasons.push('Risk Guardian unavailable (fail-closed)');
  }
  if (!input.executionConsistent) {
    reasons.push('Execution state inconsistency detected (fail-closed)');
  }
  if (input.killSwitchActive) {
    reasons.push(`Kill switch active: ${input.killSwitchReason ?? 'unspecified'}`);
  }

  // Instrument & tick/lot validation
  if (input.intent.symbol !== input.instrument.symbol) {
    reasons.push(`Invalid symbol ${input.intent.symbol}`);
  }
  if (
    !Number.isSafeInteger(input.intent.priceTicks) ||
    input.intent.priceTicks <= 0 ||
    input.intent.priceTicks > input.instrument.maxPriceTicks
  ) {
    reasons.push('Invalid price ticks');
  }
  if (
    !Number.isSafeInteger(input.intent.qtyLots) ||
    input.intent.qtyLots <= 0 ||
    input.intent.qtyLots > input.instrument.maxQtyLots
  ) {
    reasons.push('Invalid quantity lots');
  }

  // Market data freshness and book validity
  if (input.marketState.freshness !== 'FRESH') {
    reasons.push(`Market data not fresh (${input.marketState.freshness})`);
  }
  if (
    input.marketState.bookHealth === 'STALE' ||
    input.marketState.bookHealth === 'INVALID' ||
    input.marketState.bookHealth === 'CROSSED' ||
    input.marketState.bookHealth === 'LOCKED' ||
    input.marketState.bookHealth === 'EMPTY'
  ) {
    reasons.push(`Unsafe book health (${input.marketState.bookHealth})`);
  }
  const ageMs = input.nowMs - input.marketState.timestamp;
  if (ageMs < 0 || ageMs > riskConfig.maxMarketDataStaleMs) {
    reasons.push(`Market data stale (${ageMs}ms > ${riskConfig.maxMarketDataStaleMs}ms)`);
  }

  // Order rate check
  if (input.ordersInRateWindow >= riskConfig.maxOrdersPerWindow) {
    reasons.push(
      `Order rate ${input.ordersInRateWindow} reached maxOrdersPerWindow (${riskConfig.maxOrdersPerWindow})`,
    );
  }

  // Position, notional & outstanding order checks
  reasons.push(...checkPositionAndOrderLimits(input.intent, input.exposure, riskConfig));

  // Loss & drawdown checks
  const lossResult = checkLossAndDrawdownLimits(input.lossState, riskConfig);
  if (!lossResult.passed) {
    reasons.push(...lossResult.reasons);
    shouldTripKillSwitch = lossResult.shouldTripKillSwitch;
  }

  return {
    approved: reasons.length === 0,
    reasons,
    shouldTripKillSwitch,
  };
}

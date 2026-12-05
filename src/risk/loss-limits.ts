import type { ProtectedRiskConfig } from '../core/config';
import type { LedgerUnits } from '../core/types';

export interface LossLimitState {
  readonly netPnlLedgerUnits: LedgerUnits;
  readonly peakEquityLedgerUnits: LedgerUnits;
  readonly currentEquityLedgerUnits: LedgerUnits;
}

export interface LossCheckResult {
  readonly passed: boolean;
  readonly shouldTripKillSwitch: boolean;
  readonly reasons: readonly string[];
  readonly drawdownLedgerUnits: number;
}

export function checkLossAndDrawdownLimits(
  state: LossLimitState,
  riskConfig: ProtectedRiskConfig,
): LossCheckResult {
  const reasons: string[] = [];
  let shouldTripKillSwitch = false;

  if (state.netPnlLedgerUnits <= -riskConfig.maxSessionLossLedgerUnits) {
    reasons.push(
      `Session loss ${state.netPnlLedgerUnits} breached -maxSessionLossLedgerUnits (-${riskConfig.maxSessionLossLedgerUnits})`,
    );
    shouldTripKillSwitch = true;
  }

  const drawdown = Math.max(0, state.peakEquityLedgerUnits - state.currentEquityLedgerUnits);
  if (drawdown >= riskConfig.maxDrawdownLedgerUnits) {
    reasons.push(
      `Drawdown ${drawdown} reached maxDrawdownLedgerUnits (${riskConfig.maxDrawdownLedgerUnits})`,
    );
    shouldTripKillSwitch = true;
  }

  return {
    passed: reasons.length === 0,
    shouldTripKillSwitch,
    reasons,
    drawdownLedgerUnits: drawdown,
  };
}

import type { LedgerUnits, SignedLots, TimestampMs } from '../core/types';

export interface EquityPoint {
  readonly step: number;
  readonly timestamp: TimestampMs;
  readonly midPriceTicks: number | null;
  readonly inventoryLots: SignedLots;
  readonly realizedPnlLedgerUnits: LedgerUnits;
  readonly unrealizedPnlLedgerUnits: LedgerUnits;
  readonly feesLedgerUnits: LedgerUnits;
  readonly netPnlLedgerUnits: LedgerUnits;
  readonly equityLedgerUnits: LedgerUnits;
}

export interface DrawdownMetrics {
  readonly maxDrawdownLedgerUnits: number;
  readonly peakEquityLedgerUnits: number;
  readonly currentDrawdownLedgerUnits: number;
}

export function computeDrawdownMetrics(curve: readonly EquityPoint[]): DrawdownMetrics {
  let peak = 0;
  let maxDrawdown = 0;
  let currentDrawdown = 0;

  for (const pt of curve) {
    if (pt.equityLedgerUnits > peak) {
      peak = pt.equityLedgerUnits;
    }
    const dd = Math.max(0, peak - pt.equityLedgerUnits);
    if (dd > maxDrawdown) {
      maxDrawdown = dd;
    }
    currentDrawdown = dd;
  }

  return {
    maxDrawdownLedgerUnits: maxDrawdown,
    peakEquityLedgerUnits: peak,
    currentDrawdownLedgerUnits: currentDrawdown,
  };
}

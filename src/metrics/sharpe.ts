import type { EquityPoint } from './drawdown';

export interface SharpeResult {
  readonly sharpeRatio: number | null;
  readonly sampleCount: number;
  readonly meanStepReturnLedgerUnits: number;
  readonly stdDevStepReturnLedgerUnits: number;
  readonly annualizationFactor: number;
  readonly note: string;
}

/**
 * Computes Sharpe ratio over discrete equity-change intervals.
 * - Requires at least `minSamples` (default 20) intervals; otherwise returns null.
 * - Handles zero return variance safely (returns null rather than NaN/Infinity).
 * - Assumes step intervals represent `stepIntervalMs` simulation steps annualized
 *   across a 252-day * 6.5-hour equity-session convention (explicitly synthetic).
 */
export function computeSharpeRatio(
  curve: readonly EquityPoint[],
  options: { minSamples?: number; stepIntervalMs?: number } = {},
): SharpeResult {
  const minSamples = options.minSamples ?? 20;
  const stepIntervalMs = Math.max(100, options.stepIntervalMs ?? 250);
  const periodsPerYear = (252 * 6.5 * 3600 * 1000) / stepIntervalMs;
  const annualizationFactor = Math.sqrt(periodsPerYear);

  if (curve.length < 2) {
    return {
      sharpeRatio: null,
      sampleCount: 0,
      meanStepReturnLedgerUnits: 0,
      stdDevStepReturnLedgerUnits: 0,
      annualizationFactor,
      note: 'Insufficient equity observations',
    };
  }

  const diffs: number[] = [];
  for (let i = 1; i < curve.length; i += 1) {
    diffs.push(curve[i]!.equityLedgerUnits - curve[i - 1]!.equityLedgerUnits);
  }

  if (diffs.length < minSamples) {
    return {
      sharpeRatio: null,
      sampleCount: diffs.length,
      meanStepReturnLedgerUnits: 0,
      stdDevStepReturnLedgerUnits: 0,
      annualizationFactor,
      note: `Insufficient samples (${diffs.length} < ${minSamples})`,
    };
  }

  const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const variance =
    diffs.reduce((acc, val) => acc + (val - mean) ** 2, 0) / Math.max(1, diffs.length - 1);
  const stdDev = Math.sqrt(variance);

  if (stdDev <= 1e-12) {
    return {
      sharpeRatio: null,
      sampleCount: diffs.length,
      meanStepReturnLedgerUnits: mean,
      stdDevStepReturnLedgerUnits: 0,
      annualizationFactor,
      note: 'Zero return dispersion (no volatility)',
    };
  }

  return {
    sharpeRatio: (mean / stdDev) * annualizationFactor,
    sampleCount: diffs.length,
    meanStepReturnLedgerUnits: mean,
    stdDevStepReturnLedgerUnits: stdDev,
    annualizationFactor,
    note: `Annualized from ${diffs.length} step intervals (${stepIntervalMs}ms/step)`,
  };
}

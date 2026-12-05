import type { MarkoutRecord } from '../intelligence/toxicity-detector';

export interface HorizonMarkoutSummary {
  readonly horizonSteps: number;
  readonly sampleCount: number;
  readonly meanMarkoutTicks: number;
  readonly adverseSelectionCount: number;
}

export interface MarkoutAnalytics {
  readonly totalEvaluated: number;
  readonly overallWeightedMarkoutTicks: number | null;
  readonly adverseSelectionCostTicksLots: number;
  readonly byHorizon: readonly HorizonMarkoutSummary[];
}

export function computeMarkoutAnalytics(records: readonly MarkoutRecord[]): MarkoutAnalytics {
  if (records.length === 0) {
    return {
      totalEvaluated: 0,
      overallWeightedMarkoutTicks: null,
      adverseSelectionCostTicksLots: 0,
      byHorizon: [],
    };
  }

  const grouped = new Map<number, { weightedSum: number; totalQty: number; count: number; adverseCount: number }>();
  let totalWeighted = 0;
  let totalQty = 0;
  let adverseCost = 0;

  for (const rec of records) {
    totalWeighted += rec.markoutTicks * rec.fillQty;
    totalQty += rec.fillQty;
    if (rec.markoutTicks < 0) {
      adverseCost += Math.abs(rec.markoutTicks) * rec.fillQty;
    }

    const bucket = grouped.get(rec.horizonSteps) ?? {
      weightedSum: 0,
      totalQty: 0,
      count: 0,
      adverseCount: 0,
    };
    bucket.weightedSum += rec.markoutTicks * rec.fillQty;
    bucket.totalQty += rec.fillQty;
    bucket.count += 1;
    if (rec.markoutTicks < 0) {
      bucket.adverseCount += 1;
    }
    grouped.set(rec.horizonSteps, bucket);
  }

  const byHorizon: HorizonMarkoutSummary[] = Array.from(grouped.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([horizonSteps, b]) => ({
      horizonSteps,
      sampleCount: b.count,
      meanMarkoutTicks: b.totalQty > 0 ? b.weightedSum / b.totalQty : 0,
      adverseSelectionCount: b.adverseCount,
    }));

  return {
    totalEvaluated: records.length,
    overallWeightedMarkoutTicks: totalQty > 0 ? totalWeighted / totalQty : null,
    adverseSelectionCostTicksLots: adverseCost,
    byHorizon,
  };
}

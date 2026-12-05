import { asLedgerUnits, asSignedLots, asTimestampMs } from '../../src/core';
import { computeSharpeRatio, runStrategyBenchmark, type EquityPoint } from '../../src/metrics';

describe('Metrics, Sharpe Edge Cases & Strategy Benchmarks', () => {
  test('computeSharpeRatio handles insufficient samples and zero volatility cleanly', () => {
    const fewPoints: EquityPoint[] = Array.from({ length: 10 }, (_, i) => ({
      step: i,
      timestamp: asTimestampMs(1000 + i * 250),
      midPriceTicks: 10_000,
      inventoryLots: asSignedLots(0),
      realizedPnlLedgerUnits: asLedgerUnits(0),
      unrealizedPnlLedgerUnits: asLedgerUnits(0),
      feesLedgerUnits: asLedgerUnits(0),
      netPnlLedgerUnits: asLedgerUnits(i * 100),
      equityLedgerUnits: asLedgerUnits(i * 100),
    }));
    expect(computeSharpeRatio(fewPoints, { minSamples: 20 }).sharpeRatio).toBeNull();

    const flatPoints: EquityPoint[] = Array.from({ length: 30 }, (_, i) => ({
      step: i,
      timestamp: asTimestampMs(1000 + i * 250),
      midPriceTicks: 10_000,
      inventoryLots: asSignedLots(0),
      realizedPnlLedgerUnits: asLedgerUnits(0),
      unrealizedPnlLedgerUnits: asLedgerUnits(0),
      feesLedgerUnits: asLedgerUnits(0),
      netPnlLedgerUnits: asLedgerUnits(500),
      equityLedgerUnits: asLedgerUnits(500),
    }));
    const flatRes = computeSharpeRatio(flatPoints, { minSamples: 20 });
    expect(flatRes.sharpeRatio).toBeNull();
    expect(flatRes.stdDevStepReturnLedgerUnits).toBe(0);
  });

  test('runStrategyBenchmark compares all 4 strategies with verified accounting and real latency stats', () => {
    const report = runStrategyBenchmark({
      scenario: 'INFORMED_FLOW',
      seeds: [101, 202, 303],
      stepsPerRun: 120,
      sampleSplit: 'OUT_OF_SAMPLE',
      warmupRuns: 1,
    });

    expect(report.strategies).toHaveLength(4);
    for (const s of report.strategies) {
      expect(s.sampleSize).toBe(3);
      expect(s.allAccountingVerified).toBe(true);
      expect(Number.isFinite(s.meanNetPnlTickLots)).toBe(true);
      expect(s.meanDecisionsPerSec).toBeGreaterThan(0);
      expect(s.meanP95LatencyMs).toBeGreaterThan(0);
    }
  });
});

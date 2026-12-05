import { runDeterministicSimulation } from '../simulation/simulator';
import type { ScenarioType, StrategyKind } from '../simulation/scenarios';
import { createScenarioPreset } from '../simulation/scenarios';

export interface StrategyBenchmarkStats {
  readonly strategy: StrategyKind;
  readonly sampleSize: number;
  readonly meanNetPnlTickLots: number;
  readonly stdDevNetPnlTickLots: number;
  readonly worstCaseNetPnlTickLots: number;
  readonly meanMaxDrawdownTickLots: number;
  readonly meanFillRate: number;
  readonly meanAdverseSelectionCostTickLots: number;
  readonly meanDecisionsPerSec: number;
  readonly meanP95LatencyMs: number;
  readonly allAccountingVerified: boolean;
}

export interface BenchmarkComparisonReport {
  readonly scenario: ScenarioType;
  readonly sampleSplit: 'IN_SAMPLE' | 'OUT_OF_SAMPLE';
  readonly seeds: readonly number[];
  readonly stepsPerRun: number;
  readonly warmupRuns: number;
  readonly strategies: readonly StrategyBenchmarkStats[];
}

const ALL_STRATEGIES: readonly StrategyKind[] = [
  'baseline-fixed-spread',
  'baseline-vol-adaptive',
  'baseline-inventory-aware',
  'sentinel-mm-v1',
];

function mean(vals: readonly number[]): number {
  return vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
}

function stdDev(vals: readonly number[]): number {
  if (vals.length < 2) {
    return 0;
  }
  const m = mean(vals);
  const v = vals.reduce((acc, x) => acc + (x - m) ** 2, 0) / (vals.length - 1);
  return Math.sqrt(v);
}

/**
 * Benchmarks all 3 baselines and SentinelMM across identical seeds and scenarios.
 * Performs an explicit warm-up pass before collecting latency and PnL statistics.
 */
export function runStrategyBenchmark(params: {
  scenario?: ScenarioType;
  seeds?: readonly number[];
  stepsPerRun?: number;
  sampleSplit?: 'IN_SAMPLE' | 'OUT_OF_SAMPLE';
  warmupRuns?: number;
} = {}): BenchmarkComparisonReport {
  const scenario = params.scenario ?? 'INFORMED_FLOW';
  const seeds = params.seeds ?? [101, 202, 303, 404, 505];
  const stepsPerRun = params.stepsPerRun ?? 300;
  const sampleSplit = params.sampleSplit ?? 'OUT_OF_SAMPLE';
  const warmupRuns = params.warmupRuns ?? 1;

  // Warm-up JIT pass (discarded)
  for (let w = 0; w < warmupRuns; w += 1) {
    runDeterministicSimulation({
      simulationConfig: createScenarioPreset(scenario, {
        strategy: 'sentinel-mm-v1',
        seed: 9999 + w,
        steps: Math.min(100, stepsPerRun),
        recordReplay: false,
      }),
    });
  }

  const strategies: StrategyBenchmarkStats[] = [];

  for (const strategy of ALL_STRATEGIES) {
    const netPnls: number[] = [];
    const drawdowns: number[] = [];
    const fillRates: number[] = [];
    const advCosts: number[] = [];
    const decPerSec: number[] = [];
    const p95Lats: number[] = [];
    let allVerified = true;

    for (const seed of seeds) {
      const res = runDeterministicSimulation({
        simulationConfig: createScenarioPreset(scenario, {
          strategy,
          seed,
          steps: stepsPerRun,
          recordReplay: false,
        }),
      });
      netPnls.push(res.pnl.netPnlTickLots);
      drawdowns.push(res.drawdown.maxDrawdownLedgerUnits / 10_000);
      fillRates.push(res.fillMetrics.fillRateOrders);
      advCosts.push(res.markout.adverseSelectionCostTicksLots);
      decPerSec.push(res.latency.decisionsPerSecond);
      p95Lats.push(res.latency.p95Ms);
      if (!res.accountingVerified) {
        allVerified = false;
      }
    }

    strategies.push({
      strategy,
      sampleSize: seeds.length,
      meanNetPnlTickLots: mean(netPnls),
      stdDevNetPnlTickLots: stdDev(netPnls),
      worstCaseNetPnlTickLots: netPnls.length > 0 ? Math.min(...netPnls) : 0,
      meanMaxDrawdownTickLots: mean(drawdowns),
      meanFillRate: mean(fillRates),
      meanAdverseSelectionCostTickLots: mean(advCosts),
      meanDecisionsPerSec: mean(decPerSec),
      meanP95LatencyMs: mean(p95Lats),
      allAccountingVerified: allVerified,
    });
  }

  return {
    scenario,
    sampleSplit,
    seeds,
    stepsPerRun,
    warmupRuns,
    strategies,
  };
}

import { runStrategyBenchmark } from './metrics/benchmark';
import { AuditLog } from './security/monitoring/audit-log';
import { runSecurityAndRiskFailureLab } from './simulation/failure-lab';
import type { ScenarioType } from './simulation/scenarios';

function main(): void {
  const historicalSeeds = [101, 202, 303, 404, 505];
  const freshValidationSeeds = [701, 702, 703, 704, 705];

  const historicalScenarios: readonly ScenarioType[] = [
    'NORMAL_LIQUIDITY',
    'INFORMED_FLOW',
    'EXTREME_VOLATILITY',
  ];

  const validationScenarios: readonly ScenarioType[] = [
    'NORMAL_LIQUIDITY',
    'INFORMED_FLOW',
    'EXTREME_VOLATILITY',
    'SUDDEN_LIQUIDITY_WITHDRAWAL',
    'MOMENTUM_PRESSURE',
    'LARGE_DIRECTIONAL_PRESSURE',
    'SPOOFING_PRESSURE',
  ];

  const historicalRepro = historicalScenarios.map((scenario) =>
    runStrategyBenchmark({
      scenario,
      seeds: historicalSeeds,
      stepsPerRun: 300,
      sampleSplit: 'OUT_OF_SAMPLE',
      warmupRuns: 1,
    }),
  );

  const freshValidation = validationScenarios.map((scenario) =>
    runStrategyBenchmark({
      scenario,
      seeds: freshValidationSeeds,
      stepsPerRun: 300,
      sampleSplit: 'OUT_OF_SAMPLE',
      warmupRuns: 1,
    }),
  );

  const auditLog = new AuditLog('cli-benchmark-ephemeral-audit-key-0123456789');
  const labReport = runSecurityAndRiskFailureLab(auditLog, 'cli-benchmark');

  const memMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
  process.stdout.write(
    `${JSON.stringify(
      {
        rssMb: Number(memMb),
        historicalSeedsPostImprovement: historicalRepro,
        freshValidationSeeds: freshValidation,
        failureLabSummary: {
          totalCases: labReport.totalCases,
          passedCases: labReport.passedCases,
          failedCases: labReport.failedCases,
          auditChainValid: labReport.auditChainValid,
        },
      },
      null,
      2,
    )}\n`,
  );
}

main();

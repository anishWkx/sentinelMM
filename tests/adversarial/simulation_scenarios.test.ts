import { ValidationError, createDefaultRiskConfig } from '../../src/core';
import {
  createScenarioPreset,
  fingerprintSimulationResult,
  runDeterministicSimulation,
  verifyAndReplaySimulation,
  type ScenarioType,
} from '../../src/simulation';

describe('Adversarial Simulation Scenarios & Deterministic Replay', () => {
  const hmacKey = 'test-replay-hmac-key-0123456789abcdef0123456789abcdef';

  test('produces bit-identical deterministic runs and detects replay tampering', () => {
    const cfg = createScenarioPreset('INFORMED_FLOW', {
      strategy: 'sentinel-mm-v1',
      seed: 1337,
      steps: 120,
      recordReplay: true,
    });

    const run1 = runDeterministicSimulation({ simulationConfig: cfg, hmacKey });
    const run2 = runDeterministicSimulation({ simulationConfig: cfg, hmacKey });

    expect(fingerprintSimulationResult(run1)).toBe(fingerprintSimulationResult(run2));
    expect(run1.accountingVerified).toBe(true);
    expect(run1.signedReplay).toBeDefined();

    const replayReport = verifyAndReplaySimulation(run1.signedReplay!, hmacKey);
    expect(replayReport.signatureValid).toBe(true);
    expect(replayReport.bitIdentical).toBe(true);

    // Tamper with replay payload -> must reject
    const tampered = {
      ...run1.signedReplay!,
      payload: {
        ...run1.signedReplay!.payload,
        simulationId: 'tampered-id',
      },
    };
    expect(() => verifyAndReplaySimulation(tampered, hmacKey)).toThrow(ValidationError);
  });

  const allScenarios: readonly ScenarioType[] = [
    'NORMAL_LIQUIDITY',
    'MOMENTUM_PRESSURE',
    'SUDDEN_LIQUIDITY_WITHDRAWAL',
    'INFORMED_FLOW',
    'LARGE_DIRECTIONAL_PRESSURE',
    'EXTREME_VOLATILITY',
    'SPOOFING_PRESSURE',
    'FEED_INTERRUPTION',
    'OUT_OF_ORDER_DUPLICATE_EVENTS',
  ];

  test.each(allScenarios)('scenario %s maintains accounting, inventory, and integrity invariants', (scenario) => {
    const riskConfig = createDefaultRiskConfig();
    const res = runDeterministicSimulation({
      simulationConfig: createScenarioPreset(scenario, {
        strategy: 'sentinel-mm-v1',
        seed: 4242,
        steps: 140,
        recordReplay: false,
      }),
      riskConfig,
      hmacKey,
    });

    expect(res.accountingVerified).toBe(true);
    for (const pt of res.equityCurve) {
      expect(Math.abs(pt.inventoryLots)).toBeLessThanOrEqual(riskConfig.maxInventoryLots);
    }

    if (scenario === 'OUT_OF_ORDER_DUPLICATE_EVENTS') {
      expect(res.integrityEventsRejected).toBeGreaterThan(0);
    }
    if (scenario === 'FEED_INTERRUPTION') {
      const hadSuppressedDuringStale = res.recentDecisions.some(
        (d) => d.suppressed && d.reason.includes('STALE'),
      );
      expect(hadSuppressedDuringStale).toBe(true);
    }
  });
});

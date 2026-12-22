import {
  StructuredLogger,
  asLedgerUnits,
  asPriceTicks,
  asQtyLots,
  asSequenceNumber,
  asSignedLots,
  asTimestampMs,
  createDefaultInstrument,
  createDefaultRiskConfig,
  createDefaultStrategyConfig,
  parseAppConfig,
} from '../../src/core';
import type { DecisionTrace, OrderRecord } from '../../src/core/types';
import {
  serializePublicBenchmarkReport,
  serializePublicDecisionsPayload,
  serializePublicOrdersPayload,
  serializePublicOverviewPayload,
} from '../../src/api/public-serializers';
import { EngineRuntime, type EngineStatePayload } from '../../src/api/engine-runtime';
import { AuditLog, AuthService } from '../../src/security';
import { createScenarioPreset, runDeterministicSimulation } from '../../src/simulation';
import type { BenchmarkComparisonReport } from '../../src/metrics/benchmark';

describe('Public Demo Explicit Allowlist Serializers', () => {
  const instrument = createDefaultInstrument();
  const strategyConfig = createDefaultStrategyConfig();
  const riskConfig = createDefaultRiskConfig();

  test('serializePublicOrdersPayload strips ownership, client IDs, timestamps, sequences, and internal order/decision IDs', () => {
    const rawOrders: OrderRecord[] = [
      {
        orderId: 'INTERNAL-OWNER-SECRET-ord-42',
        clientOrderId: 'SECRET-CLIENT-ORDER-ID',
        ownerId: 'SECRET-OWNER-ID',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        submittedQty: asQtyLots(5, instrument),
        filledQty: asQtyLots(2, instrument),
        remainingQty: asQtyLots(3, instrument),
        status: 'PARTIAL',
        createdAt: asTimestampMs(1_700_000_000_123),
        updatedAt: asTimestampMs(1_700_000_000_456),
        sequence: asSequenceNumber(99),
        decisionId: 'SECRET-DECISION-ID',
      },
    ];

    const serialized = serializePublicOrdersPayload(rawOrders, {
      totalSubmittedOrders: 1,
      filledOrders: 0,
      partialOrders: 1,
      cancelledOrders: 0,
      rejectedOrders: 0,
      fillRateOrders: 1,
      cancellationRate: 0,
      rejectionRate: 0,
      submittedQtyLots: 5,
      filledQtyLots: 2,
      fillRateQty: 0.4,
    });

    expect(serialized.orders).toHaveLength(1);
    const pub = serialized.orders[0]!;
    expect(Object.keys(pub).sort()).toEqual([
      'filledQty',
      'orderId',
      'orderType',
      'priceTicks',
      'remainingQty',
      'side',
      'status',
      'submittedQty',
      'timeInForce',
    ]);
    expect(pub.orderId).toBe('ORD-0001');

    const json = JSON.stringify(serialized);
    for (const secret of [
      'INTERNAL-OWNER-SECRET',
      'SECRET-CLIENT-ORDER-ID',
      'SECRET-OWNER-ID',
      'SECRET-DECISION-ID',
      '1700000000123',
      '1700000000456',
      'clientOrderId',
      'ownerId',
      'sequence',
      'decisionId',
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  test('serializePublicDecisionsPayload sanitizes raw reasons, riskOutcomes, reservation IDs, and internal metadata', () => {
    const base: DecisionTrace = {
      decisionId: 'SECRET-INTERNAL-DEC-77',
      timestamp: asTimestampMs(1_700_000_000_789),
      sequence: asSequenceNumber(77),
      strategyId: strategyConfig.strategyId,
      bookHealth: 'VALID',
      midPriceTicks: 10000,
      micropriceTicks: 10000.5,
      fairValueTicks: 10000.2,
      reservationPriceTicks: 9999.8,
      targetSpreadTicks: 6,
      inventoryLots: asSignedLots(3),
      inventorySkewTicks: -0.2,
      imbalance: 0.12,
      volatilityTicks: 1.4,
      toxicityState: 'NORMAL',
      regime: 'NORMAL',
      proposedBidTicks: asPriceTicks(9997, instrument),
      proposedBidQty: asQtyLots(5, instrument),
      proposedAskTicks: asPriceTicks(10003, instrument),
      proposedAskQty: asQtyLots(5, instrument),
      suppressed: false,
      action: 'QUOTE_TWO_SIDED',
      reason: 'LEAKED_RAW_REASON_TOKEN',
      riskOutcomes: [
        {
          approved: false,
          reasons: ['LEAKED_REJECTION_DETAIL_MAX_NOTIONAL'],
          reservationId: 'SECRET-RESV-999',
          checkedAt: asTimestampMs(1_700_000_000_790),
        },
      ],
    };

    const decisions: DecisionTrace[] = [
      base,
      { ...base, action: 'QUOTE_BID_ONLY', proposedAskTicks: null, proposedAskQty: null },
      { ...base, action: 'QUOTE_ASK_ONLY', proposedBidTicks: null, proposedBidQty: null },
      { ...base, action: 'SUPPRESS', suppressed: true },
      { ...base, action: 'CANCEL_ALL', suppressed: true, bookHealth: 'STALE' },
      { ...base, action: 'CANCEL_ALL', suppressed: true, regime: 'ABNORMAL' },
      { ...base, action: 'CANCEL_ALL', suppressed: true, toxicityState: 'DEFENSIVE' },
      { ...base, action: 'CANCEL_ALL', suppressed: true, bookHealth: 'VALID', regime: 'NORMAL', toxicityState: 'NORMAL' },
    ];

    const serialized = serializePublicDecisionsPayload(decisions);
    expect(serialized.decisions).toHaveLength(8);
    expect(serialized.decisions[0]!.decisionId).toBe('DEC-0001');
    expect(serialized.decisions[0]!.riskOutcomes).toEqual([{ approved: false }]);
    expect(serialized.decisions[0]!.reason).toBe('Two-sided quote (spread 6t, tox NORMAL)');
    expect(serialized.decisions[1]!.reason).toBe('One-sided bid quote (tox NORMAL)');
    expect(serialized.decisions[2]!.reason).toBe('One-sided ask quote (tox NORMAL)');
    expect(serialized.decisions[3]!.reason).toBe(
      'Both quote sides suppressed by inventory/toxicity guards',
    );
    expect(serialized.decisions[4]!.reason).toBe('Quotes withdrawn: unhealthy or stale book');
    expect(serialized.decisions[5]!.reason).toBe('Quotes withdrawn: abnormal market regime');
    expect(serialized.decisions[6]!.reason).toBe('Quotes withdrawn: defensive toxicity guard');
    expect(serialized.decisions[7]!.reason).toBe('Quotes withdrawn by safety guard');

    const json = JSON.stringify(serialized);
    for (const secret of [
      'SECRET-INTERNAL-DEC-77',
      'LEAKED_RAW_REASON_TOKEN',
      'LEAKED_REJECTION_DETAIL_MAX_NOTIONAL',
      'SECRET-RESV-999',
      'reservationId',
      'checkedAt',
      'timestamp',
      'sequence',
      'strategyId',
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  test('serializePublicOverviewPayload excludes config objects, risk limits, rejection details, kill-switch metadata, and raw nested objects', () => {
    const simResult = runDeterministicSimulation({
      simulationConfig: createScenarioPreset('INFORMED_FLOW', {
        strategy: 'sentinel-mm-v1',
        seed: 424242,
        steps: 40,
        recordReplay: true,
      }),
      strategyConfig,
      riskConfig,
      instrument,
    });

    const fullPayload: EngineStatePayload = {
      mode: 'SIMULATION',
      runStatus: 'STOPPED',
      activeSimulationsCount: 1,
      instrument,
      strategyConfig,
      riskConfig,
      killSwitch: {
        active: true,
        reason: 'PRIVATE_KILL_SWITCH_INCIDENT_TICKET',
        activatedAt: asTimestampMs(1_700_000_999_000),
        activatedBy: 'SECRET_OPERATOR_UUID',
        resetAt: asTimestampMs(1_700_001_000_000),
        resetBy: 'SECRET_ADMIN_UUID',
        activationCount: 7,
      },
      result: {
        ...simResult,
        riskStatus: {
          ...simResult.riskStatus,
          killSwitch: {
            active: true,
            reason: 'PRIVATE_KILL_SWITCH_INCIDENT_TICKET',
            activatedAt: asTimestampMs(1_700_000_999_000),
            activatedBy: 'SECRET_OPERATOR_UUID',
            resetAt: asTimestampMs(1_700_001_000_000),
            resetBy: 'SECRET_ADMIN_UUID',
            activationCount: 7,
          },
          peakEquityLedgerUnits: asLedgerUnits(123456),
          recentRejections: [
            {
              timestamp: asTimestampMs(1_700_000_555_000),
              reasons: ['PRIVATE_RISK_REJECTION_REASON'],
            },
          ],
        },
      },
      liveStepCursor: 40,
    };

    const pub = serializePublicOverviewPayload(fullPayload);
    expect(pub.visibility).toBe('PUBLIC');
    expect(Object.keys(pub).sort()).toEqual([
      'instrument',
      'killSwitch',
      'mode',
      'result',
      'runStatus',
      'strategySummary',
      'visibility',
    ]);
    expect(Object.keys(pub.instrument).sort()).toEqual(['symbol', 'tickSize']);
    expect(Object.keys(pub.killSwitch).sort()).toEqual(['active', 'reason']);
    expect(pub.killSwitch).toEqual({ active: true, reason: 'Emergency halt active' });
    expect(Object.keys(pub.result.config).sort()).toEqual(['scenario', 'steps', 'strategy']);
    expect(pub.result.simulationId).toBe('sim-INFORMED_FLOW-sentinel-mm-v1');
    expect(Object.keys(pub.result.riskStatus).sort()).toEqual([
      'executionConsistent',
      'healthy',
      'killSwitch',
      'rejectionCount',
      'reservedAskLots',
      'reservedBidLots',
      'totalApproved',
      'totalRejected',
    ]);
    expect(pub.result.riskStatus.rejectionCount).toBe(1);

    const json = JSON.stringify(pub);
    for (const secret of [
      'strategyConfig',
      'riskConfig',
      'protectedConfig',
      'baseHalfSpreadTicks',
      'riskAversionGamma',
      'toxicityDefensiveThreshold',
      'maxInventoryLots',
      'maxOrderNotionalTickLots',
      'maxSessionLossLedgerUnits',
      'makerFeeBps',
      'takerFeeBps',
      'PRIVATE_KILL_SWITCH_INCIDENT_TICKET',
      'SECRET_OPERATOR_UUID',
      'SECRET_ADMIN_UUID',
      'activatedAt',
      'activatedBy',
      'resetAt',
      'resetBy',
      'activationCount',
      'PRIVATE_RISK_REJECTION_REASON',
      'recentRejections',
      'activeReservationsCount',
      'uncertainReservationsCount',
      '123456',
      'signedReplay',
      'hmacSha256',
      '424242',
      'mm-1',
      'clientOrderId',
      'ownerId',
      'reservationId',
      'totalWallTimeMs',
      'liveStepCursor',
      'activeSimulationsCount',
      'lastTrade',
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  test('serializePublicBenchmarkReport strips seeds, warmupRuns, and host latency/throughput stats', () => {
    expect(serializePublicBenchmarkReport(null)).toBeNull();

    const raw: BenchmarkComparisonReport = {
      scenario: 'INFORMED_FLOW',
      sampleSplit: 'OUT_OF_SAMPLE',
      seeds: [101, 202, 303],
      stepsPerRun: 200,
      warmupRuns: 2,
      strategies: [
        {
          strategy: 'sentinel-mm-v1',
          sampleSize: 3,
          meanNetPnlTickLots: 12.5,
          stdDevNetPnlTickLots: 3.1,
          worstCaseNetPnlTickLots: 9.0,
          meanMaxDrawdownTickLots: 4.2,
          meanFillRate: 0.45,
          meanAdverseSelectionCostTickLots: 1.8,
          meanDecisionsPerSec: 12345,
          meanP95LatencyMs: 0.42,
          allAccountingVerified: true,
        },
      ],
    };

    const pub = serializePublicBenchmarkReport(raw)!;
    expect(pub.visibility).toBe('PUBLIC');
    expect(Object.keys(pub).sort()).toEqual([
      'sampleSplit',
      'scenario',
      'strategies',
      'visibility',
    ]);
    expect(Object.keys(pub.strategies[0]!).sort()).toEqual([
      'allAccountingVerified',
      'meanAdverseSelectionCostTickLots',
      'meanFillRate',
      'meanMaxDrawdownTickLots',
      'meanNetPnlTickLots',
      'sampleSize',
      'stdDevNetPnlTickLots',
      'strategy',
      'worstCaseNetPnlTickLots',
    ]);
    const json = JSON.stringify(pub);
    for (const secret of [
      'seeds',
      'stepsPerRun',
      'warmupRuns',
      'meanDecisionsPerSec',
      'meanP95LatencyMs',
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  test('EngineRuntime preserves signedReplay on authenticated getOverviewPayload() while excluding it from getPublicOverviewPayload()', () => {
    const config = parseAppConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
    });
    const logger = new StructuredLogger('test-runtime', 'silent');
    const auditLog = new AuditLog(config.auditHmacKey);
    const authService = new AuthService(config, auditLog);
    const runtime = new EngineRuntime(config, logger, auditLog, authService);

    try {
      const authOverview = runtime.getOverviewPayload();
      expect(authOverview.result.signedReplay).toBeDefined();
      expect(authOverview.result.signedReplay?.hmacSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(authOverview.result.signedReplay?.payload.frames.length).toBeGreaterThan(0);

      const publicOverview = runtime.getPublicOverviewPayload();
      expect('signedReplay' in publicOverview.result).toBe(false);
      const publicJson = JSON.stringify(publicOverview);
      expect(publicJson).not.toContain('signedReplay');
      expect(publicJson).not.toContain('hmacSha256');
    } finally {
      runtime.shutdown();
    }
  });
});

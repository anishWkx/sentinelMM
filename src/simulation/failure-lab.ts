import {
  AuthenticationError,
  AuthorizationError,
  RateLimitError,
  ResourceLimitError,
  SimulatedClock,
  ValidationError,
  asLedgerUnits,
  asPriceTicks,
  asQtyLots,
  asSequenceNumber,
  asSignedLots,
  asTimestampMs,
  createDefaultInstrument,
  createDefaultRiskConfig,
  parseAppConfig,
} from '../core';
import { SimulatedVenueAdapter } from '../execution';
import { MarketDataValidator, type MarketStateSnapshot } from '../market';
import { MatchingEngine, OrderBook } from '../orderbook';
import { RiskGuardian } from '../risk';
import { AuditLog, AuthService, assertPermission } from '../security';
import { EventEngine } from './event-engine';

export interface FailureLabCaseResult {
  readonly id: string;
  readonly name: string;
  readonly category: 'MARKET_DATA' | 'EXECUTION' | 'RISK' | 'SECURITY' | 'RESOURCE';
  readonly injectedFailure: string;
  readonly expectedBehavior: string;
  readonly actualResult: string;
  readonly controlInvolved: string;
  readonly stateConsistent: boolean;
  readonly auditSeq: number;
  readonly auditHash: string;
  readonly passed: boolean;
}

export interface FailureLabRunReport {
  readonly executedAtIso: string;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly failedCases: number;
  readonly auditChainValid: boolean;
  readonly cases: readonly FailureLabCaseResult[];
}

/**
 * Executable Security & Risk Failure Lab.
 * Invokes real backend subsystems (MarketDataValidator, RiskGuardian, ExecutionEngine,
 * AuthService, RBAC, EventEngine, AuditLog) under controlled adversarial fault injections.
 */
export function runSecurityAndRiskFailureLab(
  auditLog: AuditLog,
  correlationId = 'failure-lab-run',
): FailureLabRunReport {
  const instrument = createDefaultInstrument();
  const baseRisk = createDefaultRiskConfig();
  const cases: FailureLabCaseResult[] = [];

  const makeFreshMarket = (ts = 10_000): MarketStateSnapshot => ({
    symbol: instrument.symbol,
    timestamp: asTimestampMs(ts),
    sequence: asSequenceNumber(1),
    freshness: 'FRESH',
    bookHealth: 'VALID',
    bestBidTicks: asPriceTicks(9995, instrument),
    bestAskTicks: asPriceTicks(10005, instrument),
    midPriceTicks: 10000,
    spreadTicks: 10,
    micropriceTicks: 10000,
    fairValueTicks: 10000,
    bidDepthLots: 50,
    askDepthLots: 50,
    orderBookImbalance: 0,
    obiDelta: 0,
    liquidityRatio: 1,
    lastTrade: null,
    signedTradeFlowLots: 0,
    tradeIntensityPerSecond: 1,
    normalizedTradeFlow: 0,
    volatilityTicks: 1,
    varianceTicksSq: 1,
    volatilityRatio: 1,
    volatilityWarmedUp: true,
    momentumTicks: 0,
    toxicityScore: 0,
    toxicityState: 'NORMAL',
    recentMarkoutTicks: 0,
    regime: 'NORMAL',
  });

  const recordCase = (
    c: Omit<FailureLabCaseResult, 'auditSeq' | 'auditHash'>,
  ): void => {
    const ev = auditLog.record({
      actorId: 'FAILURE_LAB',
      actorRole: 'SYSTEM',
      action: `LAB_${c.id.toUpperCase()}`,
      resource: c.controlInvolved,
      result: c.passed ? 'ALLOW' : 'ERROR',
      reason: c.actualResult,
      correlationId,
      metadata: { stateConsistent: c.stateConsistent },
    });
    cases.push({
      ...c,
      auditSeq: ev.seq,
      auditHash: ev.hash,
    });
  };

  // 1. Stale market-data injection
  {
    const validator = new MarketDataValidator(instrument, { maxStaleMs: 1000 });
    const res = validator.validateEvent(
      {
        type: 'BOOK_TOP',
        symbol: instrument.symbol,
        bestBid: 100.0,
        bestBidQty: 10,
        bestAsk: 100.02,
        bestAskQty: 10,
        timestamp: 1000,
        sequence: 1,
      },
      asTimestampMs(5000),
    );
    const ok = !res.valid && res.bookHealthOverride === 'STALE';
    recordCase({
      id: 'stale_market_data',
      name: 'Stale Market-Data Injection',
      category: 'MARKET_DATA',
      injectedFailure: 'Event timestamp 4000ms behind clock (maxStaleMs=1000ms)',
      expectedBehavior: 'Reject event and mark bookHealthOverride=STALE',
      actualResult: `action=${res.action}, reason=${res.reason}`,
      controlInvolved: 'MarketDataValidator',
      stateConsistent: ok,
      passed: ok,
    });
  }

  // 2. Duplicate event injection
  {
    const validator = new MarketDataValidator(instrument);
    const ev = {
      type: 'BOOK_TOP',
      symbol: instrument.symbol,
      bestBid: 100.0,
      bestBidQty: 10,
      bestAsk: 100.02,
      bestAskQty: 10,
      timestamp: 1000,
      sequence: 1,
    };
    validator.validateEvent(ev, asTimestampMs(1000));
    const dup = validator.validateEvent(ev, asTimestampMs(1010));
    const ok = !dup.valid && dup.action === 'IGNORE_DUPLICATE';
    recordCase({
      id: 'duplicate_event',
      name: 'Duplicate Market Event Injection',
      category: 'MARKET_DATA',
      injectedFailure: 'Re-submitted sequence=1 market snapshot',
      expectedBehavior: 'Ignore duplicate without advancing sequence',
      actualResult: `action=${dup.action}, reason=${dup.reason}`,
      controlInvolved: 'MarketDataValidator',
      stateConsistent: ok,
      passed: ok,
    });
  }

  // 3. Out-of-order event injection
  {
    const validator = new MarketDataValidator(instrument);
    validator.validateEvent(
      {
        type: 'BOOK_TOP',
        symbol: instrument.symbol,
        bestBid: 100.0,
        bestBidQty: 10,
        bestAsk: 100.02,
        bestAskQty: 10,
        timestamp: 2000,
        sequence: 5,
      },
      asTimestampMs(2000),
    );
    const ooo = validator.validateEvent(
      {
        type: 'BOOK_TOP',
        symbol: instrument.symbol,
        bestBid: 100.0,
        bestBidQty: 10,
        bestAsk: 100.02,
        bestAskQty: 10,
        timestamp: 1900,
        sequence: 4,
      },
      asTimestampMs(2010),
    );
    const ok = !ooo.valid && ooo.action === 'QUARANTINE_OUT_OF_ORDER';
    recordCase({
      id: 'out_of_order_event',
      name: 'Out-of-Order Market Event Injection',
      category: 'MARKET_DATA',
      injectedFailure: 'Event with sequence=4 after sequence=5',
      expectedBehavior: 'Quarantine out-of-order event',
      actualResult: `action=${ooo.action}, reason=${ooo.reason}`,
      controlInvolved: 'MarketDataValidator',
      stateConsistent: ok,
      passed: ok,
    });
  }

  // 4. Malformed payload
  {
    const validator = new MarketDataValidator(instrument);
    const res = validator.validateEvent({ type: 'BOOK_TOP', bestBid: 'NaN' }, asTimestampMs(1000));
    const ok = !res.valid && res.action === 'REJECT_INVALID';
    recordCase({
      id: 'malformed_payload',
      name: 'Malformed Market Payload',
      category: 'SECURITY',
      injectedFailure: 'Non-numeric price field & missing required fields',
      expectedBehavior: 'Reject payload cleanly via Zod schema validation',
      actualResult: `action=${res.action}, reason=${res.reason}`,
      controlInvolved: 'MarketDataValidator / Zod',
      stateConsistent: ok,
      passed: ok,
    });
  }

  // 5. Unauthorized API / RBAC escalation attempt
  {
    let caught = false;
    let msg = '';
    try {
      assertPermission('Viewer', 'risk:configure', correlationId);
    } catch (e) {
      if (e instanceof AuthorizationError) {
        caught = true;
        msg = e.message;
      }
    }
    recordCase({
      id: 'unauthorized_rbac_action',
      name: 'Unauthorized Role Action (Viewer -> risk:configure)',
      category: 'SECURITY',
      injectedFailure: 'Viewer role attempting protected risk limit change',
      expectedBehavior: 'Throw AuthorizationError (403) and deny access',
      actualResult: caught ? msg : 'Unexpectedly allowed',
      controlInvolved: 'Sentinel Shield RBAC',
      stateConsistent: caught,
      passed: caught,
    });
  }

  // 6. Brute-force / unauthorized auth attempt
  {
    const cfg = parseAppConfig({
      NODE_ENV: 'test',
      AUTH_MAX_FAILED_ATTEMPTS: '3',
      BOOTSTRAP_OPERATOR_PASSWORD: 'OperatorStrongPassword!99',
    });
    const auth = new AuthService(cfg, auditLog);
    let lockedOut = false;
    for (let i = 0; i < 4; i += 1) {
      try {
        auth.login({
          username: 'operator',
          password: 'wrong-password',
          ip: '127.0.0.1',
          correlationId,
          nowMs: 1000 + i * 10,
        });
      } catch (err) {
        if (err instanceof RateLimitError) {
          lockedOut = true;
        } else if (!(err instanceof AuthenticationError)) {
          lockedOut = false;
        }
      }
    }
    recordCase({
      id: 'bruteforce_lockout',
      name: 'Brute-Force Authentication Lockout',
      category: 'SECURITY',
      injectedFailure: '4 consecutive invalid password attempts',
      expectedBehavior: 'Lock out on 4th attempt with RateLimitError (429)',
      actualResult: lockedOut ? 'RateLimitError lockout enforced' : 'Lockout failed',
      controlInvolved: 'Sentinel Shield AuthService',
      stateConsistent: lockedOut,
      passed: lockedOut,
    });
  }

  // 7. Concurrent order burst against hard inventory ceiling
  {
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const venue = new SimulatedVenueAdapter(book, matching);
    const labClock = new SimulatedClock(10_000);
    const guardian = new RiskGuardian(
      instrument,
      { ...baseRisk, maxInventoryLots: 15, maxOrderQtyLots: 10 },
      { clock: labClock },
    );
    const engine = guardian.createExecutionEngine('mm-lab', venue);

    let approved = 0;
    for (let i = 0; i < 4; i += 1) {
      const res = guardian.validateAndReserve({
        intent: {
          clientOrderId: `lab-burst-${i}`,
          symbol: instrument.symbol,
          side: 'BID',
          orderType: 'LIMIT',
          timeInForce: 'GTC',
          priceTicks: asPriceTicks(9995, instrument),
          qtyLots: asQtyLots(10, instrument),
          createdAt: asTimestampMs(10_000),
          decisionId: 'lab-d1',
        },
        ownerId: 'mm-lab',
        targetEngineId: engine.getEngineId(),
        marketState: makeFreshMarket(),
        currentInventoryLots: asSignedLots(0),
        netPnlLedgerUnits: asLedgerUnits(0),
        currentEquityLedgerUnits: asLedgerUnits(0),
        nowMs: asTimestampMs(10_000),
      });
      if (res.outcome.approved && res.authorization !== undefined) {
        approved += 1;
        engine.submitAuthorizedOrder(res.authorization, asTimestampMs(10_000));
      }
    }
    const status = guardian.getStatus('mm-lab');
    const ok = approved === 1 && status.reservedBidLots === 10 && status.totalRejected === 3;
    recordCase({
      id: 'concurrent_order_burst',
      name: 'Concurrent Order Burst Exposure Check',
      category: 'RISK',
      injectedFailure: '4x 10-lot BIDs submitted simultaneously against maxInventory=15',
      expectedBehavior: 'Approve 1 (10 lots <= 15), reject 3 via atomic reservations',
      actualResult: `approved=${approved}, reservedBid=${status.reservedBidLots}, rejected=${status.totalRejected}`,
      controlInvolved: 'RiskGuardian Atomic Reservations',
      stateConsistent: ok,
      passed: ok,
    });
  }

  // 8. Duplicate execution report idempotency
  {
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const venue = new SimulatedVenueAdapter(book, matching);
    const labClock = new SimulatedClock(10_000);
    const guardian = new RiskGuardian(instrument, baseRisk, { clock: labClock });
    const engine = guardian.createExecutionEngine('mm-lab', venue);
    const intent = {
      clientOrderId: 'dup-exec-c1',
      symbol: instrument.symbol,
      side: 'BID' as const,
      orderType: 'LIMIT' as const,
      timeInForce: 'GTC' as const,
      priceTicks: asPriceTicks(9995, instrument),
      qtyLots: asQtyLots(5, instrument),
      createdAt: asTimestampMs(10_000),
      decisionId: 'lab-d2',
    };
    const authRes = guardian.validateAndReserve({
      intent,
      ownerId: 'mm-lab',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: asTimestampMs(10_000),
    });
    const placed = engine.submitAuthorizedOrder(authRes.authorization!, asTimestampMs(10_000));
    const report = {
      execId: 'lab-exec-1',
      orderId: placed.order.orderId,
      clientOrderId: intent.clientOrderId,
      symbol: instrument.symbol,
      side: 'BID' as const,
      fillPriceTicks: asPriceTicks(9995, instrument),
      fillQty: asQtyLots(5, instrument),
      remainingQty: asQtyLots(5, instrument), // ignored in FillHandler
      liquidityRole: 'MAKER' as const,
      feeLedgerUnits: asLedgerUnits(-4997),
      timestamp: asTimestampMs(10_010),
      sequence: asSequenceNumber(1),
    };
    engine.ingestExecutionReport(report);
    engine.ingestExecutionReport(report);
    const acct = engine.getFillHandler().getSnapshot(asPriceTicks(9995, instrument));
    const ok = acct.inventoryLots === 5 && acct.duplicateExecutionsIgnored === 1;
    recordCase({
      id: 'duplicate_execution',
      name: 'Duplicate Execution Report Injection',
      category: 'EXECUTION',
      injectedFailure: 'Same ExecutionReport (execId=lab-exec-1) delivered twice',
      expectedBehavior: 'Apply once, ignore duplicate without double-counting inventory',
      actualResult: `inventory=${acct.inventoryLots}, duplicatesIgnored=${acct.duplicateExecutionsIgnored}`,
      controlInvolved: 'FillHandler Idempotency',
      stateConsistent: ok,
      passed: ok,
    });
  }

  // 9. Risk Guardian outage (fail-closed)
  {
    const labClock = new SimulatedClock(10_000);
    const guardian = new RiskGuardian(instrument, baseRisk, { clock: labClock });
    guardian.setHealthy(false);
    const res = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'outage-c1',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(1, instrument),
        createdAt: asTimestampMs(10_000),
        decisionId: 'lab-d3',
      },
      ownerId: 'mm-lab',
      marketState: makeFreshMarket(),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: asTimestampMs(10_000),
    });
    const ok = !res.outcome.approved && res.authorization === undefined;
    recordCase({
      id: 'risk_guardian_outage',
      name: 'Risk Guardian Unavailable (Fail-Closed)',
      category: 'RISK',
      injectedFailure: 'RiskGuardian health toggled to false',
      expectedBehavior: 'Fail closed and reject new orders without minting authorization',
      actualResult: `approved=${res.outcome.approved}, reasons=${res.outcome.reasons.join('; ')}`,
      controlInvolved: 'RiskGuardian Fail-Closed Boundary',
      stateConsistent: ok,
      passed: ok,
    });
  }

  // 10. Kill switch activation
  {
    const labClock = new SimulatedClock(10_000);
    const guardian = new RiskGuardian(instrument, baseRisk, { clock: labClock });
    guardian.activateKillSwitch('Lab drill', 'admin-1', asTimestampMs(10_000));
    const res = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'ks-c1',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(1, instrument),
        createdAt: asTimestampMs(10_000),
        decisionId: 'lab-d4',
      },
      ownerId: 'mm-lab',
      marketState: makeFreshMarket(),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: asTimestampMs(10_000),
    });
    const ok = !res.outcome.approved && guardian.isKillSwitchActive();
    recordCase({
      id: 'kill_switch_activation',
      name: 'Kill Switch Activation Drill',
      category: 'RISK',
      injectedFailure: 'Manual kill switch activated mid-session',
      expectedBehavior: 'Block all new order authorizations immediately',
      actualResult: `approved=${res.outcome.approved}, reasons=${res.outcome.reasons.join('; ')}`,
      controlInvolved: 'Independent KillSwitch',
      stateConsistent: ok,
      passed: ok,
    });
  }

  // 11. Simulation resource exhaustion (bounded event queue)
  {
    const queue = new EventEngine(10);
    let capped = false;
    try {
      for (let i = 0; i < 15; i += 1) {
        queue.enqueue(asTimestampMs(1000 + i), 'TICK', i);
      }
    } catch (err) {
      if (err instanceof ResourceLimitError) {
        capped = true;
      }
    }
    recordCase({
      id: 'simulation_resource_exhaustion',
      name: 'Bounded Event Queue Backpressure',
      category: 'RESOURCE',
      injectedFailure: '15 events enqueued into maxQueueSize=10 EventEngine',
      expectedBehavior: 'Reject excess events with ResourceLimitError (429)',
      actualResult: capped ? `Queue bounded at ${queue.size()} with ResourceLimitError` : 'Overflowed',
      controlInvolved: 'EventEngine Capacity Guard',
      stateConsistent: capped && queue.size() === 10,
      passed: capped && queue.size() === 10,
    });
  }

  // Silence unused ValidationError import check
  void ValidationError;

  const passedCases = cases.filter((c) => c.passed).length;
  return {
    executedAtIso: new Date().toISOString(),
    totalCases: cases.length,
    passedCases,
    failedCases: cases.length - passedCases,
    auditChainValid: auditLog.verifyChain().valid,
    cases,
  };
}

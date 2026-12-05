import {
  AuthorizationError,
  ConfigurationError,
  ExecutionError,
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
  type Clock,
} from '../../src/core';
import * as ExecutionModule from '../../src/execution';
import {
  SimulatedVenueAdapter,
  type ExecutionAuthorization,
  type VenueAdapter,
  type VenueOrderReconciliation,
} from '../../src/execution';
import type { MarketStateSnapshot } from '../../src/market';
import { MatchingEngine, OrderBook } from '../../src/orderbook';
import { RiskGuardian } from '../../src/risk';
import { createScenarioPreset, runDeterministicSimulation } from '../../src/simulation';

describe('Authorization, Construction Boundary, Trusted Clock & Reconciliation Security', () => {
  const instrument = createDefaultInstrument();

  function makeFreshMarket(ts = 1000): MarketStateSnapshot {
    return {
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
      toxicityScore: 0.1,
      toxicityState: 'NORMAL',
      recentMarkoutTicks: 0,
      regime: 'NORMAL',
    };
  }

  test('construction boundary: RiskGuardian owns engine instantiation and blocks fabricated gates, direct constructor invocation, and cross-guardian tokens', () => {
    // 1. Missing clock fails at RiskGuardian construction
    expect(() =>
      new (RiskGuardian as unknown as new (...args: unknown[]) => unknown)(
        instrument,
        createDefaultRiskConfig(),
      ),
    ).toThrow(ConfigurationError);

    // 2. Public execution exports expose NO engine constructor or gate interfaces at runtime
    expect('ExecutionEngine' in ExecutionModule).toBe(false);
    expect('ExecutionAuthorizationGate' in ExecutionModule).toBe(false);
    expect('ExecutionReservationLifecycleGate' in ExecutionModule).toBe(false);
    expect('VerifiedExecutionGrant' in ExecutionModule).toBe(false);

    const clock1 = new SimulatedClock(1000);
    const clock2 = new SimulatedClock(1000);
    const book1 = new OrderBook(instrument);
    const venue1 = new SimulatedVenueAdapter(book1, new MatchingEngine(book1));
    const book2 = new OrderBook(instrument);
    const venue2 = new SimulatedVenueAdapter(book2, new MatchingEngine(book2));

    const guardian1 = new RiskGuardian(instrument, createDefaultRiskConfig(), { clock: clock1 });
    const guardian2 = new RiskGuardian(instrument, createDefaultRiskConfig(), { clock: clock2 });
    const engine1 = guardian1.createExecutionEngine('mm-sec', venue1);
    const engine1Alt = guardian1.createExecutionEngine('mm-sec', venue1);
    const engine2 = guardian2.createExecutionEngine('mm-sec', venue2);

    // 3. No unrestricted release, sync, mint, or gate creation on RiskGuardian or engine
    const guardianProps = new Set([
      ...Object.getOwnPropertyNames(guardian1),
      ...Object.getOwnPropertyNames(Object.getPrototypeOf(guardian1)),
    ]);
    expect(guardianProps.has('releaseReservation')).toBe(false);
    expect(guardianProps.has('syncOrderState')).toBe(false);
    expect(guardianProps.has('issueAuthorization')).toBe(false);
    expect(guardianProps.has('createAuthorizationGate')).toBe(false);
    expect(guardianProps.has('reservationsById')).toBe(false);

    const engineProps = new Set([
      ...Object.getOwnPropertyNames(engine1),
      ...Object.getOwnPropertyNames(Object.getPrototypeOf(engine1)),
    ]);
    expect(engineProps.has('authorizationGate')).toBe(false);
    expect(engineProps.has('lifecycleGate')).toBe(false);
    expect(engineProps.has('caps')).toBe(false);

    // 4. Attempting to forge via `new engine.constructor(...)` with custom fabricated gate fails with UNAUTHORIZED_CONSTRUCTION
    const leakedCtor = (engine1 as unknown as { constructor: new (...args: unknown[]) => unknown }).constructor;
    const fabricatedCaps = {
      consumeAuthorization: () => ({ ok: true, grant: {}, trustedNowMs: 1000 }),
      readTrustedTime: () => ({ ok: true, nowMs: 1000 }),
      markSubmitted: () => undefined,
      reportFailedBeforeSubmission: () => undefined,
      reportDefiniteRejection: () => undefined,
      completeVenueSync: () => undefined,
      markSubmissionUncertain: () => undefined,
      syncActiveOrder: () => undefined,
      reconcileReservation: () => undefined,
    };
    expect(() =>
      new leakedCtor(
        Symbol('forged-cap'),
        'mm-sec',
        engine1.getEngineId(),
        venue1,
        fabricatedCaps,
        {},
      ),
    ).toThrow(ExecutionError);

    // 5. Cross-guardian attempt fails with zero mutation on guardian2/venue2 and preserves guardian1 exposure
    const issued = guardian1.validateAndReserve({
      intent: {
        clientOrderId: 'cross-g-1',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(5, instrument),
        createdAt: clock1.now(),
        decisionId: 'dg-1',
      },
      ownerId: 'mm-sec',
      targetEngineId: engine1.getEngineId(),
      marketState: makeFreshMarket(clock1.now()),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock1.now(),
    });
    expect(issued.outcome.approved).toBe(true);

    expect(() => engine2.submitAuthorizedOrder(issued.authorization!)).toThrow(ExecutionError);
    expect(engine2.getOrderManager().getAllOrders()).toHaveLength(0);
    expect(book2.getHealthStatus()).toBe('EMPTY');
    expect(guardian2.getStatus('mm-sec').activeReservationsCount).toBe(0);
    // Genuine guardian1 reservation stays HELD (not released by guardian2 failure)
    expect(guardian1.getStatus('mm-sec').activeReservationsCount).toBe(1);
    expect(guardian1.getStatus('mm-sec').reservedBidLots).toBe(5);

    // 6. Cross-engine within guardian1 fails and releases unsubmitted ISSUED reservation cleanly
    expect(() => engine1Alt.submitAuthorizedOrder(issued.authorization!)).toThrow(ExecutionError);
    expect(engine1Alt.getOrderManager().getAllOrders()).toHaveLength(0);
    expect(book1.getHealthStatus()).toBe('EMPTY');
    expect(guardian1.getStatus('mm-sec').activeReservationsCount).toBe(0);
    expect(guardian1.getStatus('mm-sec').reservedBidLots).toBe(0);
    expect(guardian1.getAuthorizationLifecycleState(issued.outcome.reservationId!)).toBe(
      'FAILED_BEFORE_SUBMISSION',
    );
  });

  test('trusted clock security: blocks future/backdated issuance, omitted-timestamp bypass, forged execution clocks, clock failures, and clock rollback', () => {
    let mutableTime = 1000;
    let shouldThrow = false;
    let forceInvalid = false;
    const controllableClock: Clock = {
      now: () => {
        if (shouldThrow) {
          throw new Error('Clock hardware offline');
        }
        if (forceInvalid) {
          return Number.NaN as ReturnType<typeof asTimestampMs>;
        }
        return asTimestampMs(mutableTime);
      },
    };

    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const venue = new SimulatedVenueAdapter(book, matching);
    const guardian = new RiskGuardian(instrument, createDefaultRiskConfig(), {
      authorizationTtlMs: 500,
      clock: controllableClock,
    });
    const engine = guardian.createExecutionEngine('mm-clock', venue);

    const makeIntent = (cid: string, createdAt = mutableTime) => ({
      clientOrderId: cid,
      symbol: instrument.symbol,
      side: 'BID' as const,
      orderType: 'LIMIT' as const,
      timeInForce: 'GTC' as const,
      priceTicks: asPriceTicks(9995, instrument),
      qtyLots: asQtyLots(5, instrument),
      createdAt: asTimestampMs(createdAt),
      decisionId: `dec-${cid}`,
    });

    // 1. Caller attempting to backdate issuance (nowMs < trustedClock) is rejected
    const backdatedIssue = guardian.validateAndReserve({
      intent: makeIntent('back-issue', 500),
      ownerId: 'mm-clock',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(1000),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: asTimestampMs(500),
    });
    expect(backdatedIssue.outcome.approved).toBe(false);
    expect(backdatedIssue.authorization).toBeUndefined();
    expect(guardian.getStatus('mm-clock').activeReservationsCount).toBe(0);

    // 2. Caller attempting to future-date issuance (nowMs > trustedClock or future intent.createdAt) is rejected
    const futureIssue = guardian.validateAndReserve({
      intent: makeIntent('future-issue', 1000),
      ownerId: 'mm-clock',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(1000),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: asTimestampMs(99_999),
    });
    expect(futureIssue.outcome.approved).toBe(false);

    const futureIntentIssue = guardian.validateAndReserve({
      intent: makeIntent('future-intent', 2000),
      ownerId: 'mm-clock',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(1000),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
    });
    expect(futureIntentIssue.outcome.approved).toBe(false);
    expect(guardian.getStatus('mm-clock').activeReservationsCount).toBe(0);

    // 3. Issue valid token at t=1000 (expiresAt=1500). Advancing clock to 1500 succeeds (exact boundary!) even with timestamp omitted
    const validBoundary = guardian.validateAndReserve({
      intent: makeIntent('exact-boundary', 1000),
      ownerId: 'mm-clock',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(1000),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
    });
    expect(validBoundary.outcome.approved).toBe(true);
    mutableTime = 1500;
    const boundaryRes = engine.submitAuthorizedOrder(validBoundary.authorization!);
    expect(boundaryRes.accepted).toBe(true);
    expect(boundaryRes.order.updatedAt).toBe(1500); // Used trusted clock 1500, NOT auth.issuedAt (1000)

    // 4. Omitting timestamp after expiry (t=2001 > expiresAt=2000) MUST NOT fall back to auth.issuedAt!
    const expOmitted = guardian.validateAndReserve({
      intent: makeIntent('exp-omitted', 1500),
      ownerId: 'mm-clock',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(1500),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
    });
    expect(expOmitted.outcome.approved).toBe(true);
    mutableTime = 2001;
    expect(() => engine.submitAuthorizedOrder(expOmitted.authorization!)).toThrow(ExecutionError);
    expect(guardian.getAuthorizationLifecycleState(expOmitted.outcome.reservationId!)).toBe('EXPIRED');
    expect(engine.getOrderManager().getOrderByClientId('exp-omitted')).toBeUndefined();
    expect(guardian.getStatus('mm-clock').activeReservationsCount).toBe(1); // Only exact-boundary rests

    // 5. Expired token CANNOT execute even when caller passes forged old timestamp (= issuedAt)
    const expForgedOld = guardian.validateAndReserve({
      intent: makeIntent('exp-forged-old', 2001),
      ownerId: 'mm-clock',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(2001),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
    });
    mutableTime = 2600; // expired at 2501
    expect(() =>
      engine.submitAuthorizedOrder(expForgedOld.authorization!, asTimestampMs(2001)),
    ).toThrow(ExecutionError);
    expect(guardian.getAuthorizationLifecycleState(expForgedOld.outcome.reservationId!)).toBe('EXPIRED');
    expect(engine.getOrderManager().getOrderByClientId('exp-forged-old')).toBeUndefined();

    // 6. Unexpired token CANNOT execute with forged old or forged future callerTimestamp
    const forgedHint = guardian.validateAndReserve({
      intent: makeIntent('forged-hint', 2600),
      ownerId: 'mm-clock',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(2600),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
    });
    mutableTime = 2700;
    expect(() =>
      engine.submitAuthorizedOrder(forgedHint.authorization!, asTimestampMs(99_999)),
    ).toThrow(ExecutionError);
    expect(guardian.getAuthorizationLifecycleState(forgedHint.outcome.reservationId!)).toBe(
      'FAILED_BEFORE_SUBMISSION',
    );
    expect(guardian.getStatus('mm-clock').activeReservationsCount).toBe(1);

    // 7. Clock failure throws -> issuance fails closed & submission fails closed releasing unsubmitted grant
    const beforeClockFail = guardian.validateAndReserve({
      intent: makeIntent('clock-fail', 2700),
      ownerId: 'mm-clock',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(2700),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
    });
    expect(beforeClockFail.outcome.approved).toBe(true);

    shouldThrow = true;
    expect(
      guardian.validateAndReserve({
        intent: makeIntent('clock-fail-issue', 2700),
        ownerId: 'mm-clock',
        targetEngineId: engine.getEngineId(),
        marketState: makeFreshMarket(2700),
        currentInventoryLots: asSignedLots(0),
        netPnlLedgerUnits: asLedgerUnits(0),
        currentEquityLedgerUnits: asLedgerUnits(0),
      }).outcome.approved,
    ).toBe(false);
    expect(() => engine.submitAuthorizedOrder(beforeClockFail.authorization!)).toThrow(ExecutionError);
    expect(guardian.getAuthorizationLifecycleState(beforeClockFail.outcome.reservationId!)).toBe(
      'FAILED_BEFORE_SUBMISSION',
    );
    shouldThrow = false;

    // Invalid NaN clock also fails closed
    forceInvalid = true;
    expect(
      guardian.validateAndReserve({
        intent: makeIntent('clock-nan', 2700),
        ownerId: 'mm-clock',
        targetEngineId: engine.getEngineId(),
        marketState: makeFreshMarket(2700),
        currentInventoryLots: asSignedLots(0),
        netPnlLedgerUnits: asLedgerUnits(0),
        currentEquityLedgerUnits: asLedgerUnits(0),
      }).outcome.approved,
    ).toBe(false);
    forceInvalid = false;

    // 8. Clock rollback (2700 -> 2400) fails closed on both validateAndReserve and submitAuthorizedOrder
    const beforeRollback = guardian.validateAndReserve({
      intent: makeIntent('clock-rollback', 2700),
      ownerId: 'mm-clock',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(2700),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
    });
    expect(beforeRollback.outcome.approved).toBe(true);

    mutableTime = 2400; // rollback < 2700!
    expect(
      guardian.validateAndReserve({
        intent: makeIntent('clock-rb-issue', 2400),
        ownerId: 'mm-clock',
        targetEngineId: engine.getEngineId(),
        marketState: makeFreshMarket(2400),
        currentInventoryLots: asSignedLots(0),
        netPnlLedgerUnits: asLedgerUnits(0),
        currentEquityLedgerUnits: asLedgerUnits(0),
      }).outcome.approved,
    ).toBe(false);
    expect(() => engine.submitAuthorizedOrder(beforeRollback.authorization!)).toThrow(ExecutionError);
    expect(guardian.getAuthorizationLifecycleState(beforeRollback.outcome.reservationId!)).toBe(
      'FAILED_BEFORE_SUBMISSION',
    );
    expect(() => guardian.pruneExpiredAuthorizations()).toThrow(AuthorizationError);
    expect(() => guardian.pruneExpiredAuthorizations(asTimestampMs(2400), 0)).toThrow(ValidationError);

    // 9. Exact exposure check: only exact-boundary resting order (5 BID lots) remains active!
    expect(guardian.getStatus('mm-clock').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-clock').reservedBidLots).toBe(5);
    expect(guardian.getStatus('mm-clock').reservedAskLots).toBe(0);
  });

  test('forged tokens copying a live reservationId cannot release or tamper with active exposure', () => {
    const clock = new SimulatedClock(1000);
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const venue = new SimulatedVenueAdapter(book, matching);
    const guardian = new RiskGuardian(instrument, createDefaultRiskConfig(), { clock });
    const engine1 = guardian.createExecutionEngine('mm-sec', venue);
    const engine2 = guardian.createExecutionEngine('mm-sec', venue);

    const liveIntent = {
      clientOrderId: 'target-live-1',
      symbol: instrument.symbol,
      side: 'BID' as const,
      orderType: 'LIMIT' as const,
      timeInForce: 'GTC' as const,
      priceTicks: asPriceTicks(9995, instrument),
      qtyLots: asQtyLots(9, instrument),
      createdAt: asTimestampMs(1000),
      decisionId: 'd-target',
    };
    const issued = guardian.validateAndReserve({
      intent: liveIntent,
      ownerId: 'mm-sec',
      targetEngineId: engine1.getEngineId(),
      marketState: makeFreshMarket(1000),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    const realAuth = issued.authorization!;

    const forgedExpired = {
      ...realAuth,
      expiresAt: asTimestampMs(500),
    } as unknown as ExecutionAuthorization;
    const forgedWrongEngine = {
      ...realAuth,
      engineId: engine2.getEngineId(),
    } as unknown as ExecutionAuthorization;

    expect(() => engine1.submitAuthorizedOrder(forgedExpired)).toThrow(ExecutionError);
    expect(() => engine2.submitAuthorizedOrder(forgedWrongEngine)).toThrow(ExecutionError);

    expect(guardian.getStatus('mm-sec').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-sec').reservedBidLots).toBe(9);
    expect(guardian.getAuthorizationLifecycleState(realAuth.reservationId)).toBe('ISSUED');

    clock.advanceTo(1001);
    const res = engine1.submitAuthorizedOrder(realAuth);
    expect(res.accepted).toBe(true);
    expect(guardian.getAuthorizationLifecycleState(realAuth.reservationId)).toBe('ACCEPTED');
    expect(guardian.getStatus('mm-sec').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-sec').reservedBidLots).toBe(9);

    clock.advanceTo(1002);
    expect(() => engine1.submitAuthorizedOrder(forgedWrongEngine)).toThrow(ExecutionError);
    expect(() => engine2.submitAuthorizedOrder(realAuth)).toThrow(ExecutionError);
    expect(guardian.getStatus('mm-sec').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-sec').reservedBidLots).toBe(9);
  });

  test('eventually consistent reconciliation distinguishes UNKNOWN from AUTHORITATIVELY_NOT_FOUND and preserves determinism', () => {
    const clock = new SimulatedClock(1000);
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const simVenue = new SimulatedVenueAdapter(book, matching);

    let lookupBehavior: 'UNKNOWN_LAG' | 'LIVE' | 'THROW_LOOKUP' = 'UNKNOWN_LAG';
    const eventualVenue: VenueAdapter = {
      venueId: 'eventual-sim-venue',
      isSimulated: true,
      submitOrder: (sub) => {
        simVenue.submitOrder(sub);
        throw new Error('Gateway response lost after dispatch');
      },
      cancelOrder: (orderId) => simVenue.cancelOrder(orderId),
      getBookSnapshot: (depth) => simVenue.getBookSnapshot(depth),
      reconcileOrder: (clientOrderId): VenueOrderReconciliation => {
        if (lookupBehavior === 'THROW_LOOKUP') {
          throw new Error('Reconciliation endpoint unavailable');
        }
        if (lookupBehavior === 'UNKNOWN_LAG') {
          return {
            lookupStatus: 'UNKNOWN',
            clientOrderId,
            diagnosticReason: 'Order replica lag; cannot guarantee absence',
          };
        }
        return simVenue.reconcileOrder(clientOrderId);
      },
    };

    const guardian = new RiskGuardian(instrument, createDefaultRiskConfig(), { clock });
    const engine = guardian.createExecutionEngine('mm-ec', eventualVenue);

    const auth = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'ec-1',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(6, instrument),
        createdAt: asTimestampMs(1000),
        decisionId: 'ec-d1',
      },
      ownerId: 'mm-ec',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(1000),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
    });

    expect(() => engine.submitAuthorizedOrder(auth.authorization!)).toThrow(ExecutionError);
    expect(guardian.getStatus('mm-ec').executionConsistent).toBe(false);
    expect(guardian.getStatus('mm-ec').reservedBidLots).toBe(6);

    // Both UNKNOWN and lookup exceptions keep UNCERTAIN exposure and fail-closed health
    clock.advanceTo(1010);
    const rUnknown = engine.reconcileOrder('ec-1');
    expect(rUnknown.reconciled).toBe(false);
    expect(rUnknown.lookupStatus).toBe('UNKNOWN');
    expect(guardian.getStatus('mm-ec').executionConsistent).toBe(false);
    expect(guardian.getStatus('mm-ec').reservedBidLots).toBe(6);

    lookupBehavior = 'THROW_LOOKUP';
    const rThrow = engine.reconcileUncertainOrders();
    expect(rThrow).toHaveLength(1);
    expect(rThrow[0]!.reconciled).toBe(false);
    expect(rThrow[0]!.lookupStatus).toBe('UNKNOWN');
    expect(guardian.getStatus('mm-ec').executionConsistent).toBe(false);
    expect(guardian.getStatus('mm-ec').reservedBidLots).toBe(6);

    // Once venue replica catches up -> FOUND recovers live OPEN exposure cleanly & idempotently
    lookupBehavior = 'LIVE';
    clock.advanceTo(1020);
    const rFound = engine.reconcileUncertainOrders();
    expect(rFound[0]!.reconciled).toBe(true);
    expect(rFound[0]!.lookupStatus).toBe('FOUND');
    expect(rFound[0]!.order?.status).toBe('OPEN');
    expect(guardian.getStatus('mm-ec').executionConsistent).toBe(true);
    expect(guardian.getStatus('mm-ec').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-ec').reservedBidLots).toBe(6);

    // Deterministic simulation check under injected SimulatedClock
    const cfg = createScenarioPreset('INFORMED_FLOW', { seed: 2026, steps: 80, strategy: 'sentinel-mm-v1' });
    const runA = runDeterministicSimulation({ simulationConfig: cfg });
    const runB = runDeterministicSimulation({ simulationConfig: cfg });
    expect(runA.pnl.netPnlTickLots).toBe(runB.pnl.netPnlTickLots);
    expect(runA.riskStatus.reservedBidLots).toBe(runB.riskStatus.reservedBidLots);
    expect(runA.riskStatus.reservedAskLots).toBe(runB.riskStatus.reservedAskLots);
  });
});

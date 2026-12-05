import {
  ExecutionError,
  SimulatedClock,
  asLedgerUnits,
  asNonNegativeLots,
  asPriceTicks,
  asQtyLots,
  asSequenceNumber,
  asSignedLots,
  asTimestampMs,
  createDefaultInstrument,
  createDefaultRiskConfig,
} from '../../src/core';
import * as ExecutionModule from '../../src/execution';
import {
  ExternalVenueParticipant,
  OrderManager,
  SimulatedVenueAdapter,
  VenueDefiniteRejectionError,
  type ExecutionAuthorization,
  type VenueAdapter,
} from '../../src/execution';
import type { MarketStateSnapshot } from '../../src/market';
import { MatchingEngine, OrderBook } from '../../src/orderbook';
import { RiskGuardian } from '../../src/risk';

describe('ExecutionEngine, OrderManager & Capability Security Boundary', () => {
  const instrument = createDefaultInstrument();

  function makeFreshMarket(ts = 100): MarketStateSnapshot {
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
      toxicityScore: 0,
      toxicityState: 'NORMAL',
      recentMarkoutTicks: 0,
      regime: 'NORMAL',
    };
  }

  function setup(ttlMs = 5000, initialMs = 100) {
    const clock = new SimulatedClock(initialMs);
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const venue = new SimulatedVenueAdapter(book, matching);
    const guardian = new RiskGuardian(instrument, createDefaultRiskConfig(), {
      authorizationTtlMs: ttlMs,
      clock,
    });
    const mmExec = guardian.createExecutionEngine('mm-1', venue);
    const mmExecSecond = guardian.createExecutionEngine('mm-1', venue);
    const extParticipant = new ExternalVenueParticipant('ext-1', venue);
    return { clock, book, matching, venue, guardian, mmExec, mmExecSecond, extParticipant };
  }

  test('Stage 2B security: no public construction/minting/gate API exists and forged, reused, expired, tampered, or mismatched tokens are rejected with zero state mutation', () => {
    const { clock, book, guardian, mmExec, mmExecSecond } = setup(1000, 100);

    // 1. Module & guardian expose zero public constructor, minting, gate, or release surface
    expect('ExecutionAuthority' in ExecutionModule).toBe(false);
    expect('ExecutionEngine' in ExecutionModule).toBe(false);
    expect('issueAuthorization' in guardian).toBe(false);
    expect('releaseReservation' in guardian).toBe(false);
    expect('syncOrderState' in guardian).toBe(false);
    expect('createAuthorizationGate' in guardian).toBe(false);

    const intent = {
      clientOrderId: 'c1',
      symbol: instrument.symbol,
      side: 'BID' as const,
      orderType: 'LIMIT' as const,
      timeInForce: 'GTC' as const,
      priceTicks: asPriceTicks(9995, instrument),
      qtyLots: asQtyLots(5, instrument),
      createdAt: asTimestampMs(100),
      decisionId: 'dec-1',
    };

    // 2. Forged literal object rejected without mutating book/orders/ledger
    const forged = {
      reservationId: 'fake',
      ownerId: 'mm-1',
      engineId: mmExec.getEngineId(),
      intent,
      issuedAt: asTimestampMs(100),
      expiresAt: asTimestampMs(5100),
    } as unknown as ExecutionAuthorization;

    expect(() => mmExec.submitAuthorizedOrder(forged, clock.now())).toThrow(ExecutionError);
    expect(mmExec.getOrderManager().getAllOrders()).toHaveLength(0);
    expect(book.getHealthStatus()).toBe('EMPTY');

    // 3. Cross-engine binding: token issued for mmExec CANNOT execute on mmExecSecond
    // and failed consumption cleanly releases its never-submitted reservation
    const authForFirst = guardian.validateAndReserve({
      intent,
      ownerId: 'mm-1',
      targetEngineId: mmExec.getEngineId(),
      marketState: makeFreshMarket(100),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    expect(authForFirst.outcome.approved).toBe(true);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(5);
    expect(() =>
      mmExecSecond.submitAuthorizedOrder(authForFirst.authorization!, clock.now()),
    ).toThrow(ExecutionError);
    expect(mmExecSecond.getOrderManager().getAllOrders()).toHaveLength(0);
    expect(book.getHealthStatus()).toBe('EMPTY');
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(0);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(0);
    expect(guardian.getAuthorizationLifecycleState(authForFirst.outcome.reservationId!)).toBe(
      'FAILED_BEFORE_SUBMISSION',
    );

    // 4. Expired token rejected when trusted clock advances past expiresAt (issued at 100, ttl=1000 => expires at 1100)
    const authExpiring = guardian.validateAndReserve({
      intent: { ...intent, clientOrderId: 'c2' },
      ownerId: 'mm-1',
      targetEngineId: mmExec.getEngineId(),
      marketState: makeFreshMarket(100),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    clock.advanceTo(1101);
    expect(() =>
      mmExec.submitAuthorizedOrder(authExpiring.authorization!),
    ).toThrow(ExecutionError);
    expect(mmExec.getOrderManager().getAllOrders()).toHaveLength(0);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(0);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(0);
    expect(guardian.getAuthorizationLifecycleState(authExpiring.outcome.reservationId!)).toBe(
      'EXPIRED',
    );

    // 5. Tampered intent token (forged clone) rejected AND does NOT release the genuine active reservation
    const authTamper = guardian.validateAndReserve({
      intent: { ...intent, clientOrderId: 'c3', createdAt: clock.now() },
      ownerId: 'mm-1',
      targetEngineId: mmExec.getEngineId(),
      marketState: makeFreshMarket(clock.now()),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    const tamperedClone = {
      ...authTamper.authorization!,
      intent: { ...intent, clientOrderId: 'c3', createdAt: clock.now(), qtyLots: asQtyLots(50, instrument) },
    } as unknown as ExecutionAuthorization;
    expect(() => mmExec.submitAuthorizedOrder(tamperedClone, clock.now())).toThrow(ExecutionError);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(5);
    clock.advanceBy(1001);
    expect(guardian.pruneExpiredAuthorizations()).toBe(1);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(0);

    // 6. Valid single-use token succeeds once (exact timestamp or omitted timestamp using trusted clock),
    // then reuse (same or cross-engine) is rejected without corrupting live exposure
    const t6 = clock.now();
    const authValid = guardian.validateAndReserve({
      intent: { ...intent, clientOrderId: 'c4', createdAt: t6 },
      ownerId: 'mm-1',
      targetEngineId: mmExec.getEngineId(),
      marketState: makeFreshMarket(t6),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: t6,
    });
    clock.advanceBy(50);
    const res = mmExec.submitAuthorizedOrder(authValid.authorization!);
    expect(res.accepted).toBe(true);
    expect(res.order.status).toBe('OPEN');
    expect(guardian.getAuthorizationLifecycleState(authValid.outcome.reservationId!)).toBe('ACCEPTED');
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(5);

    expect(() =>
      mmExec.submitAuthorizedOrder(authValid.authorization!),
    ).toThrow(ExecutionError);
    expect(() =>
      mmExecSecond.submitAuthorizedOrder(authValid.authorization!),
    ).toThrow(ExecutionError);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(5);
  });

  test('enforces terminal state immutability and duplicate execution idempotency', () => {
    const { guardian, mmExec, extParticipant } = setup();

    const bidIntent = {
      clientOrderId: 'mm-b1',
      symbol: instrument.symbol,
      side: 'BID' as const,
      orderType: 'LIMIT' as const,
      timeInForce: 'GTC' as const,
      priceTicks: asPriceTicks(10000, instrument),
      qtyLots: asQtyLots(10, instrument),
      createdAt: asTimestampMs(100),
      decisionId: 'dec-1',
    };
    const auth = guardian.validateAndReserve({
      intent: bidIntent,
      ownerId: 'mm-1',
      targetEngineId: mmExec.getEngineId(),
      marketState: makeFreshMarket(100),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: asTimestampMs(100),
    });
    const placed = mmExec.submitAuthorizedOrder(auth.authorization!, asTimestampMs(100));

    // External unprivileged participant submits marketable ask via VenueAdapter
    const extOutcome = extParticipant.submitOrder({
      clientOrderId: 'ext-ca1',
      symbol: instrument.symbol,
      side: 'ASK',
      orderType: 'MARKETABLE_LIMIT',
      timeInForce: 'IOC',
      priceTicks: asPriceTicks(10000, instrument),
      qtyLots: asQtyLots(4, instrument),
      createdAt: asTimestampMs(200),
      decisionId: 'ext-dec-1',
    });
    expect(extOutcome.ownFills).toHaveLength(1);

    // Route maker fill via venue outcome
    const applied1 = mmExec.ingestExternalMatchOutcome([
      {
        execId: 'exec-1',
        orderId: placed.order.orderId,
        clientOrderId: placed.order.clientOrderId,
        symbol: instrument.symbol,
        side: 'BID',
        fillPriceTicks: asPriceTicks(10000, instrument),
        fillQty: asQtyLots(4, instrument),
        remainingQty: asQtyLots(6, instrument),
        liquidityRole: 'MAKER',
        feeLedgerUnits: asLedgerUnits(-4000),
        timestamp: asTimestampMs(200),
        sequence: asSequenceNumber(1),
      },
    ]);
    expect(applied1).toHaveLength(1);
    expect(mmExec.getOrderManager().getOrder(placed.order.orderId)?.status).toBe('PARTIAL');

    // Re-ingesting exact same fill report must be ignored idempotently
    const applied2 = mmExec.ingestExternalMatchOutcome(applied1);
    expect(applied2).toHaveLength(0);

    const snap = mmExec.getFillHandler().getSnapshot(asPriceTicks(10000, instrument));
    expect(snap.inventoryLots).toBe(4);
    expect(snap.duplicateExecutionsIgnored).toBe(1);
    expect(mmExec.getFillHandler().verifyAccountingIdentity(asPriceTicks(10000, instrument))).toBe(true);

    // Cancel remaining 6 lots -> CANCELLED; further fills or cancels rejected
    expect(mmExec.cancelOrder(placed.order.orderId, asTimestampMs(300))).toBe(true);
    expect(mmExec.cancelOrder(placed.order.orderId, asTimestampMs(301))).toBe(false);
    expect(() =>
      mmExec.getOrderManager().applyFill(placed.order.orderId, asQtyLots(1, instrument), asTimestampMs(302)),
    ).toThrow(ExecutionError);
  });

  test('OrderManager rejects invalid lifecycle transitions', () => {
    const om = new OrderManager();
    om.registerPending(
      {
        clientOrderId: 'c1',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(10000, instrument),
        qtyLots: asQtyLots(5, instrument),
        createdAt: asTimestampMs(1),
        decisionId: 'd1',
      },
      'mm-1',
      'o1',
    );
    om.transitionStatus('o1', 'REJECTED', asTimestampMs(2));
    expect(() => om.transitionStatus('o1', 'OPEN', asTimestampMs(3))).toThrow(ExecutionError);
  });

  test('pre-submission failures (before registration, duplicate clientOrderId, and pre-venue error) release only failed reservations', () => {
    const clock = new SimulatedClock(100);
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const venue = new SimulatedVenueAdapter(book, matching);
    const guardian = new RiskGuardian(instrument, createDefaultRiskConfig(), { clock });

    // Live baseline order
    const engine = guardian.createExecutionEngine('mm-1', venue);
    const liveAuth = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'dup-id-1',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(6, instrument),
        createdAt: asTimestampMs(100),
        decisionId: 'd-live',
      },
      ownerId: 'mm-1',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(100),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    engine.submitAuthorizedOrder(liveAuth.authorization!, clock.now());
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(6);

    // D2: Duplicate clientOrderId fails inside OrderManager without releasing liveAuth
    clock.advanceTo(110);
    const dupAuth = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'dup-id-1',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(4, instrument),
        createdAt: asTimestampMs(110),
        decisionId: 'd-dup',
      },
      ownerId: 'mm-1',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(110),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(10);
    expect(() => engine.submitAuthorizedOrder(dupAuth.authorization!, clock.now())).toThrow(
      ExecutionError,
    );
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(6);
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(true);
    expect(guardian.getAuthorizationLifecycleState(dupAuth.outcome.reservationId!)).toBe(
      'FAILED_BEFORE_SUBMISSION',
    );

    // D1: Failure before order registration releases ASK reservation cleanly
    clock.advanceTo(120);
    let throwBeforeReg = true;
    const engineWithHooks = guardian.createExecutionEngine('mm-1', venue, {
      onBeforeOrderRegistration: () => {
        if (throwBeforeReg) {
          throw new Error('D1 pre-registration fault');
        }
      },
    });
    const d1Auth = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'ask-d1',
        symbol: instrument.symbol,
        side: 'ASK',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(10010, instrument),
        qtyLots: asQtyLots(5, instrument),
        createdAt: asTimestampMs(120),
        decisionId: 'd1',
      },
      ownerId: 'mm-1',
      targetEngineId: engineWithHooks.getEngineId(),
      marketState: makeFreshMarket(120),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    expect(() => engineWithHooks.submitAuthorizedOrder(d1Auth.authorization!, clock.now())).toThrow(
      'D1 pre-registration fault',
    );
    expect(guardian.getStatus('mm-1').reservedAskLots).toBe(0);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(1);
    expect(guardian.getAuthorizationLifecycleState(d1Auth.outcome.reservationId!)).toBe(
      'FAILED_BEFORE_SUBMISSION',
    );

    // D3: Failure after registerPending, before venue invocation, marks local order REJECTED & releases reservation
    clock.advanceTo(130);
    throwBeforeReg = false;
    const engineD3 = guardian.createExecutionEngine('mm-1', venue, {
      onBeforeVenueSubmit: () => {
        throw new Error('D3 pre-venue serialization fault');
      },
    });
    const d3Auth = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'ask-d3',
        symbol: instrument.symbol,
        side: 'ASK',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(10010, instrument),
        qtyLots: asQtyLots(3, instrument),
        createdAt: asTimestampMs(130),
        decisionId: 'd3',
      },
      ownerId: 'mm-1',
      targetEngineId: engineD3.getEngineId(),
      marketState: makeFreshMarket(130),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    expect(() => engineD3.submitAuthorizedOrder(d3Auth.authorization!, clock.now())).toThrow(
      'D3 pre-venue serialization fault',
    );
    expect(engineD3.getOrderManager().getOrderByClientId('ask-d3')?.status).toBe('REJECTED');
    expect(guardian.getStatus('mm-1').reservedAskLots).toBe(0);
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(true);
    expect(guardian.getAuthorizationLifecycleState(d3Auth.outcome.reservationId!)).toBe(
      'FAILED_BEFORE_SUBMISSION',
    );
  });

  test('definite venue rejection reconciles exposure while ambiguous failure, UNKNOWN lookup, and post-accept sync failure retain exposure until idempotent reconciliation', () => {
    const clock = new SimulatedClock(100);
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const simVenue = new SimulatedVenueAdapter(book, matching);

    let venueMode:
      | 'NORMAL'
      | 'DEFINITE_REJECT_OUTCOME'
      | 'DEFINITE_REJECT_THROW'
      | 'TIMEOUT_AFTER_ACCEPT'
      | 'TIMEOUT_NEVER_SENT' = 'NORMAL';
    let reconcileMode: 'LIVE_ADAPTER' | 'EVENTUAL_UNKNOWN' = 'LIVE_ADAPTER';

    const instrumentedVenue: VenueAdapter = {
      venueId: simVenue.venueId,
      isSimulated: true,
      submitOrder: (sub) => {
        if (venueMode === 'DEFINITE_REJECT_OUTCOME') {
          return {
            accepted: false,
            order: {
              orderId: sub.orderId,
              clientOrderId: sub.clientOrderId,
              ownerId: sub.ownerId,
              symbol: sub.symbol,
              side: sub.side,
              orderType: sub.orderType,
              timeInForce: sub.timeInForce,
              priceTicks: sub.priceTicks,
              submittedQty: sub.qtyLots,
              filledQty: asNonNegativeLots(0),
              remainingQty: asNonNegativeLots(0),
              status: 'REJECTED',
              createdAt: sub.timestamp,
              updatedAt: sub.timestamp,
              sequence: asSequenceNumber(1),
            },
            takerFills: [],
            makerFills: [],
            cancelledRestingOrderIds: [],
            rejectionReason: 'Tick band rejected',
          };
        }
        if (venueMode === 'DEFINITE_REJECT_THROW') {
          throw new VenueDefiniteRejectionError('Pre-book self-trade rejection');
        }
        if (venueMode === 'TIMEOUT_AFTER_ACCEPT') {
          simVenue.submitOrder(sub);
          throw new Error('ETIMEDOUT waiting for venue ACK');
        }
        if (venueMode === 'TIMEOUT_NEVER_SENT') {
          throw new Error('ECONNRESET before matching');
        }
        return simVenue.submitOrder(sub);
      },
      cancelOrder: (orderId) => simVenue.cancelOrder(orderId),
      getBookSnapshot: (depth) => simVenue.getBookSnapshot(depth),
      reconcileOrder: (clientOrderId) => {
        if (reconcileMode === 'EVENTUAL_UNKNOWN') {
          return {
            lookupStatus: 'UNKNOWN',
            clientOrderId,
            diagnosticReason: 'Eventually consistent order index lag',
          };
        }
        return simVenue.reconcileOrder(clientOrderId);
      },
    };

    const guardian = new RiskGuardian(instrument, createDefaultRiskConfig(), {
      authorizationTtlMs: 1000,
      clock,
    });
    const engine = guardian.createExecutionEngine('mm-1', instrumentedVenue);

    // D4a: Definite reject via MatchOutcome releases exposure
    venueMode = 'DEFINITE_REJECT_OUTCOME';
    const r1 = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'd4-outcome',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(5, instrument),
        createdAt: asTimestampMs(100),
        decisionId: 'd4a',
      },
      ownerId: 'mm-1',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(100),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    const out1 = engine.submitAuthorizedOrder(r1.authorization!, clock.now());
    expect(out1.accepted).toBe(false);
    expect(out1.order.status).toBe('REJECTED');
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(0);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(0);
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(true);
    expect(guardian.getAuthorizationLifecycleState(r1.outcome.reservationId!)).toBe('REJECTED');

    // D4b: Definite reject via VenueDefiniteRejectionError releases exposure
    clock.advanceTo(110);
    venueMode = 'DEFINITE_REJECT_THROW';
    const r2 = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'd4-throw',
        symbol: instrument.symbol,
        side: 'ASK',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(10005, instrument),
        qtyLots: asQtyLots(4, instrument),
        createdAt: asTimestampMs(110),
        decisionId: 'd4b',
      },
      ownerId: 'mm-1',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(110),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    expect(() => engine.submitAuthorizedOrder(r2.authorization!, clock.now())).toThrow(
      VenueDefiniteRejectionError,
    );
    expect(guardian.getStatus('mm-1').reservedAskLots).toBe(0);
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(true);
    expect(guardian.getAuthorizationLifecycleState(r2.outcome.reservationId!)).toBe('REJECTED');

    // D5a: Ambiguous timeout when venue actually DID NOT receive order -> fails closed & retains exposure
    clock.advanceTo(120);
    venueMode = 'TIMEOUT_NEVER_SENT';
    const r3 = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'd5-missing',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(7, instrument),
        createdAt: asTimestampMs(120),
        decisionId: 'd5a',
      },
      ownerId: 'mm-1',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(120),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    expect(() => engine.submitAuthorizedOrder(r3.authorization!, clock.now())).toThrow(
      ExecutionError,
    );
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(false);
    expect(guardian.getStatus('mm-1').uncertainReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(7);
    expect(guardian.getAuthorizationLifecycleState(r3.outcome.reservationId!)).toBe('UNCERTAIN');

    // Subsequent validateAndReserve MUST fail closed while executionConsistent is false
    clock.advanceTo(130);
    const blocked = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'blocked-while-uncertain',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(1, instrument),
        createdAt: asTimestampMs(130),
        decisionId: 'd-blocked',
      },
      ownerId: 'mm-1',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(130),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    expect(blocked.outcome.approved).toBe(false);

    // Eventually consistent lookup returning UNKNOWN MUST preserve UNCERTAIN & exposure!
    reconcileMode = 'EVENTUAL_UNKNOWN';
    const recUnknown = engine.reconcileOrder('d5-missing', clock.now());
    expect(recUnknown.reconciled).toBe(false);
    expect(recUnknown.lookupStatus).toBe('UNKNOWN');
    expect(guardian.getAuthorizationLifecycleState(r3.outcome.reservationId!)).toBe('UNCERTAIN');
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(false);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(7);

    // Expiry cleanup MUST NOT release an UNCERTAIN reservation even past TTL!
    clock.advanceTo(5000);
    expect(guardian.pruneExpiredAuthorizations()).toBe(0);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(7);

    // Authoritative AUTHORITATIVELY_NOT_FOUND releases exposure & recovers consistency cleanly
    reconcileMode = 'LIVE_ADAPTER';
    const rec1 = engine.reconcileOrder('d5-missing', clock.now());
    expect(rec1.reconciled).toBe(true);
    expect(rec1.lookupStatus).toBe('AUTHORITATIVELY_NOT_FOUND');
    expect(rec1.order?.status).toBe('REJECTED');
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(0);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(0);
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(true);

    const recRetry = engine.reconcileOrder('d5-missing', clock.now());
    expect(recRetry.reconciled).toBe(true);
    expect(recRetry.lookupStatus).toBe('AUTHORITATIVELY_NOT_FOUND');
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(0);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(0);

    // D5b: Ambiguous timeout when venue ACTUALLY accepted & rested the order -> reconcile recovers live OPEN state
    clock.advanceTo(5100);
    venueMode = 'TIMEOUT_AFTER_ACCEPT';
    const r4 = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'd5-accepted',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(5, instrument),
        createdAt: asTimestampMs(5100),
        decisionId: 'd5b',
      },
      ownerId: 'mm-1',
      targetEngineId: engine.getEngineId(),
      marketState: makeFreshMarket(5100),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    expect(() => engine.submitAuthorizedOrder(r4.authorization!, clock.now())).toThrow(
      ExecutionError,
    );
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(false);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(5);

    // UNKNOWN keeps exposure held even when order actually exists at venue
    reconcileMode = 'EVENTUAL_UNKNOWN';
    const recAccUnknown = engine.reconcileOrder('d5-accepted');
    expect(recAccUnknown.reconciled).toBe(false);
    expect(recAccUnknown.lookupStatus).toBe('UNKNOWN');
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(false);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(5);

    // Authoritative FOUND recovers ACCEPTED while preserving exact resting 5 lots!
    reconcileMode = 'LIVE_ADAPTER';
    venueMode = 'NORMAL';
    clock.advanceTo(5110);
    const recAccepted1 = engine.reconcileOrder('d5-accepted');
    expect(recAccepted1.reconciled).toBe(true);
    expect(recAccepted1.lookupStatus).toBe('FOUND');
    expect(recAccepted1.order?.status).toBe('OPEN');
    expect(guardian.getAuthorizationLifecycleState(r4.outcome.reservationId!)).toBe('ACCEPTED');
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(true);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(1);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(5);

    // Retried reconciliation on ACCEPTED order is idempotent
    clock.advanceTo(5115);
    const recAccepted2 = engine.reconcileOrder('d5-accepted');
    expect(recAccepted2.reconciled).toBe(true);
    expect(recAccepted2.lookupStatus).toBe('FOUND');
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(5);

    // D6: Failure AFTER venue acceptance/partial fill during local sync (e.g. onFill throws)
    const ext = new ExternalVenueParticipant('ext-maker', instrumentedVenue);
    ext.submitOrder({
      clientOrderId: 'ext-ask-1',
      symbol: instrument.symbol,
      side: 'ASK',
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      priceTicks: asPriceTicks(10000, instrument),
      qtyLots: asQtyLots(3, instrument),
      createdAt: asTimestampMs(5200),
      decisionId: 'ext-d',
    });

    clock.advanceTo(5210);
    let failOnFill = true;
    const engineD6 = guardian.createExecutionEngine('mm-1', instrumentedVenue, {
      onFill: () => {
        if (failOnFill) {
          throw new Error('D6 ledger persistence fault');
        }
      },
    });
    const r5 = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'd6-partial',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(10000, instrument),
        qtyLots: asQtyLots(8, instrument),
        createdAt: asTimestampMs(5210),
        decisionId: 'd6',
      },
      ownerId: 'mm-1',
      targetEngineId: engineD6.getEngineId(),
      marketState: makeFreshMarket(5210),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });

    expect(() => engineD6.submitAuthorizedOrder(r5.authorization!)).toThrow(ExecutionError);
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(false);
    // Conservative full 8 lots + earlier 5 lots = 13 BID lots retained while uncertain
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(13);

    failOnFill = false;
    clock.advanceTo(5220);
    const recD6First = engineD6.reconcileOrder('d6-partial');
    expect(recD6First.reconciled).toBe(true);
    expect(recD6First.lookupStatus).toBe('FOUND');
    expect(recD6First.order?.status).toBe('PARTIAL');
    expect(recD6First.order?.remainingQty).toBe(5);
    expect(engineD6.getFillHandler().getInventoryLots()).toBe(3);
    expect(guardian.getStatus('mm-1').executionConsistent).toBe(true);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(10);

    // Retry reconciliation 3x -> completely idempotent (inventory=3, duplicateExecutionsIgnored=0, reservedBidLots=10)
    engineD6.reconcileOrder('d6-partial');
    engineD6.reconcileOrder('d6-partial');
    expect(engineD6.getFillHandler().getInventoryLots()).toBe(3);
    expect(
      engineD6.getFillHandler().getSnapshot(asPriceTicks(10000, instrument)).duplicateExecutionsIgnored,
    ).toBe(0);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(10);
  });

  test('SimulatedVenueAdapter enforces idempotent clientOrderId submission and FOUND/AUTHORITATIVELY_NOT_FOUND reconciliation', () => {
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const venue = new SimulatedVenueAdapter(book, matching);

    const sub = {
      orderId: 'v-ord-1',
      clientOrderId: 'cid-idem-1',
      ownerId: 'mm-1',
      symbol: instrument.symbol,
      side: 'BID' as const,
      orderType: 'LIMIT' as const,
      timeInForce: 'GTC' as const,
      priceTicks: asPriceTicks(10000, instrument),
      qtyLots: asQtyLots(5, instrument),
      timestamp: asTimestampMs(100),
      decisionId: 'd-1',
    };
    const first = venue.submitOrder(sub);
    const retrySame = venue.submitOrder(sub);
    expect(retrySame).toBe(first);
    expect(book.getOrder('v-ord-1')?.remainingQty).toBe(5);

    // Conflicting parameters for same clientOrderId fail with definite rejection
    expect(() =>
      venue.submitOrder({ ...sub, qtyLots: asQtyLots(9, instrument) }),
    ).toThrow(VenueDefiniteRejectionError);

    // Partial maker fill updates live reconciliation view
    venue.submitOrder({
      orderId: 'ext-1',
      clientOrderId: 'ext-cid-1',
      ownerId: 'ext',
      symbol: instrument.symbol,
      side: 'ASK',
      orderType: 'MARKETABLE_LIMIT',
      timeInForce: 'IOC',
      priceTicks: asPriceTicks(10000, instrument),
      qtyLots: asQtyLots(2, instrument),
      timestamp: asTimestampMs(200),
    });
    const rec = venue.reconcileOrder('cid-idem-1');
    expect(rec.lookupStatus).toBe('FOUND');
    expect(rec.status).toBe('PARTIAL');
    expect(rec.remainingQty).toBe(3);
    expect(rec.makerFills).toHaveLength(1);
    expect(venue.reconcileOrder('never-sent').lookupStatus).toBe('AUTHORITATIVELY_NOT_FOUND');
  });
});

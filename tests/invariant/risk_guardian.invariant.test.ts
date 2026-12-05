import {
  AuthorizationError,
  SimulatedClock,
  asLedgerUnits,
  asPriceTicks,
  asQtyLots,
  asSequenceNumber,
  asSignedLots,
  asTimestampMs,
  createDefaultInstrument,
  createDefaultRiskConfig,
} from '../../src/core';
import {
  SimulatedVenueAdapter,
} from '../../src/execution';
import type { MarketStateSnapshot } from '../../src/market';
import { MatchingEngine, OrderBook } from '../../src/orderbook';
import { KILL_SWITCH_RESET_CONFIRMATION, RiskGuardian } from '../../src/risk';

describe('Independent Risk Guardian Invariants', () => {
  const instrument = createDefaultInstrument();

  function makeFreshMarket(overrides: Partial<MarketStateSnapshot> = {}): MarketStateSnapshot {
    return {
      symbol: instrument.symbol,
      timestamp: asTimestampMs(1000),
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
      ...overrides,
    };
  }

  function setup(riskOverrides: Partial<ReturnType<typeof createDefaultRiskConfig>> = {}, initialMs = 1000) {
    const clock = new SimulatedClock(initialMs);
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const venue = new SimulatedVenueAdapter(book, matching);
    const riskConfig = { ...createDefaultRiskConfig(), ...riskOverrides };
    const guardian = new RiskGuardian(instrument, riskConfig, { clock });
    const engine = guardian.createExecutionEngine('mm-1', venue);
    return { clock, book, matching, venue, guardian, engine };
  }

  test('Invariant: concurrent order burst cannot bypass hard inventory or outstanding-order limits via atomic reservations', async () => {
    const { guardian, engine } = setup({
      maxInventoryLots: 25,
      maxOrderQtyLots: 10,
      maxOutstandingOrders: 10,
      maxOrdersPerWindow: 100,
    });
    const market = makeFreshMarket();

    // Launch 6 concurrent BID requests of 10 lots each -> only 2 (=20 lots) can pass <= 25
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        Promise.resolve().then(() => {
          const intent = {
            clientOrderId: `burst-${i}`,
            symbol: instrument.symbol,
            side: 'BID' as const,
            orderType: 'LIMIT' as const,
            timeInForce: 'GTC' as const,
            priceTicks: asPriceTicks(9995, instrument),
            qtyLots: asQtyLots(10, instrument),
            createdAt: asTimestampMs(1000),
            decisionId: `d-${i}`,
          };
          const auth = guardian.validateAndReserve({
            intent,
            ownerId: 'mm-1',
            targetEngineId: engine.getEngineId(),
            marketState: market,
            currentInventoryLots: engine.getFillHandler().getInventoryLots(),
            netPnlLedgerUnits: asLedgerUnits(0),
            currentEquityLedgerUnits: asLedgerUnits(0),
            nowMs: asTimestampMs(1000),
          });
          if (auth.outcome.approved && auth.authorization !== undefined) {
            engine.submitAuthorizedOrder(auth.authorization, asTimestampMs(1000));
          }
          return auth.outcome.approved;
        }),
      ),
    );

    const approvedCount = results.filter(Boolean).length;
    expect(approvedCount).toBe(2);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(2);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(20);
    expect(guardian.getStatus('mm-1').reservedAskLots).toBe(0);
    expect(guardian.getStatus('mm-1').reservedBidLots).toBeLessThanOrEqual(25);
  });

  test('Invariant: inventory limit blocks exposure-increasing orders while permitting exposure-reducing orders', () => {
    const { guardian } = setup({ maxInventoryLots: 20, maxOrderQtyLots: 10 });
    const market = makeFreshMarket();

    const buyMore = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'inc-1',
        symbol: instrument.symbol,
        side: 'BID',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(9995, instrument),
        qtyLots: asQtyLots(5, instrument),
        createdAt: asTimestampMs(1000),
        decisionId: 'd1',
      },
      ownerId: 'mm-1',
      marketState: market,
      currentInventoryLots: asSignedLots(20),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: asTimestampMs(1000),
    });
    expect(buyMore.outcome.approved).toBe(false);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(0);

    const sellReduce = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'dec-1',
        symbol: instrument.symbol,
        side: 'ASK',
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(10005, instrument),
        qtyLots: asQtyLots(5, instrument),
        createdAt: asTimestampMs(1000),
        decisionId: 'd2',
      },
      ownerId: 'mm-1',
      marketState: market,
      currentInventoryLots: asSignedLots(20),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: asTimestampMs(1000),
    });
    expect(sellReduce.outcome.approved).toBe(true);
  });

  test('Invariant: fail-closed on guardian outage, stale data, loss limit auto-kill-switch, and RBAC on risk config', () => {
    const { clock, guardian } = setup({ maxSessionLossLedgerUnits: 1_000_000 }, 1000);
    const intent = {
      clientOrderId: 'o1',
      symbol: instrument.symbol,
      side: 'BID' as const,
      orderType: 'LIMIT' as const,
      timeInForce: 'GTC' as const,
      priceTicks: asPriceTicks(9995, instrument),
      qtyLots: asQtyLots(1, instrument),
      createdAt: asTimestampMs(1000),
      decisionId: 'd1',
    };

    // Unhealthy guardian fails closed
    guardian.setHealthy(false);
    expect(
      guardian.validateAndReserve({
        intent,
        ownerId: 'mm-1',
        marketState: makeFreshMarket(),
        currentInventoryLots: asSignedLots(0),
        netPnlLedgerUnits: asLedgerUnits(0),
        currentEquityLedgerUnits: asLedgerUnits(0),
        nowMs: clock.now(),
      }).outcome.approved,
    ).toBe(false);
    guardian.setHealthy(true);

    // Stale market data rejected when clock advances to 10_000
    clock.advanceTo(10_000);
    expect(
      guardian.validateAndReserve({
        intent,
        ownerId: 'mm-1',
        marketState: makeFreshMarket({ timestamp: asTimestampMs(100) }),
        currentInventoryLots: asSignedLots(0),
        netPnlLedgerUnits: asLedgerUnits(0),
        currentEquityLedgerUnits: asLedgerUnits(0),
        nowMs: clock.now(),
      }).outcome.approved,
    ).toBe(false);

    // Session loss limit trips kill switch automatically
    const lossRes = guardian.validateAndReserve({
      intent,
      ownerId: 'mm-1',
      marketState: makeFreshMarket({ timestamp: clock.now() }),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(-1_500_000),
      currentEquityLedgerUnits: asLedgerUnits(-1_500_000),
      nowMs: clock.now(),
    });
    expect(lossRes.outcome.approved).toBe(false);
    expect(guardian.isKillSwitchActive()).toBe(true);

    // Non-admin cannot reset kill switch or update risk limits
    expect(() =>
      guardian.resetKillSwitch('op-1', 'Operator', KILL_SWITCH_RESET_CONFIRMATION, asTimestampMs(10_100)),
    ).toThrow(AuthorizationError);
    expect(() =>
      guardian.updateProtectedConfig({ ...guardian.getProtectedConfig(), maxInventoryLots: 999 }, 'Operator'),
    ).toThrow(AuthorizationError);

    // Admin with valid confirmation resets kill switch
    guardian.resetKillSwitch('admin-1', 'Administrator', KILL_SWITCH_RESET_CONFIRMATION, asTimestampMs(10_200));
    expect(guardian.isKillSwitchActive()).toBe(false);
  });

  test('Invariant: bounded abandoned expiry cleanup preserves live/uncertain exposure and cannot corrupt reservation accounting under repeated sweeps or clock edge cases', () => {
    const clock = new SimulatedClock(100);
    const book = new OrderBook(instrument);
    const matching = new MatchingEngine(book);
    const venue = new SimulatedVenueAdapter(book, matching);
    const guardian = new RiskGuardian(
      instrument,
      { ...createDefaultRiskConfig(), maxInventoryLots: 100, maxOutstandingOrders: 20 },
      { authorizationTtlMs: 500, clock },
    );
    const engine = guardian.createExecutionEngine('mm-1', venue);

    // 1. Live accepted BID order (6 lots) that MUST NOT expire during cleanup past TTL
    const acceptedAuth = guardian.validateAndReserve({
      intent: {
        clientOrderId: 'live-bid-1',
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
      marketState: makeFreshMarket({ timestamp: asTimestampMs(100) }),
      currentInventoryLots: asSignedLots(0),
      netPnlLedgerUnits: asLedgerUnits(0),
      currentEquityLedgerUnits: asLedgerUnits(0),
      nowMs: clock.now(),
    });
    engine.submitAuthorizedOrder(acceptedAuth.authorization!, clock.now());

    // 2. Five abandoned ISSUED grants: 3 BID (3, 4, 5 = 12 lots) + 2 ASK (2, 7 = 9 lots) at t=200 (expiresAt=700)
    clock.advanceTo(200);
    const abandonedIds: string[] = [];
    const abandonedSpecs: Array<{ cid: string; side: 'BID' | 'ASK'; qty: number }> = [
      { cid: 'ab-1', side: 'BID', qty: 3 },
      { cid: 'ab-2', side: 'ASK', qty: 2 },
      { cid: 'ab-3', side: 'BID', qty: 4 },
      { cid: 'ab-4', side: 'ASK', qty: 7 },
      { cid: 'ab-5', side: 'BID', qty: 5 },
    ];
    for (let i = 0; i < abandonedSpecs.length; i += 1) {
      const spec = abandonedSpecs[i]!;
      const res = guardian.validateAndReserve({
        intent: {
          clientOrderId: spec.cid,
          symbol: instrument.symbol,
          side: spec.side,
          orderType: 'LIMIT',
          timeInForce: 'GTC',
          priceTicks: asPriceTicks(spec.side === 'BID' ? 9995 : 10005, instrument),
          qtyLots: asQtyLots(spec.qty, instrument),
          createdAt: asTimestampMs(200),
          decisionId: `ab-${i}`,
        },
        ownerId: 'mm-1',
        targetEngineId: engine.getEngineId(),
        marketState: makeFreshMarket({ timestamp: asTimestampMs(200) }),
        currentInventoryLots: asSignedLots(0),
        netPnlLedgerUnits: asLedgerUnits(0),
        currentEquityLedgerUnits: asLedgerUnits(0),
        nowMs: clock.now(),
      });
      abandonedIds.push(res.outcome.reservationId!);
    }

    let status = guardian.getStatus('mm-1');
    expect(status.activeReservationsCount).toBe(6);
    expect(status.reservedBidLots).toBe(18); // 6 + 3 + 4 + 5
    expect(status.reservedAskLots).toBe(9);  // 2 + 7

    // Boundary check: exact expiresAt (700) MUST NOT expire any ISSUED grant!
    clock.advanceTo(700);
    expect(guardian.pruneExpiredAuthorizations(clock.now(), 10)).toBe(0);
    expect(guardian.getStatus('mm-1').activeReservationsCount).toBe(6);

    // Mismatched older caller timestamp rejected against trusted clock without corrupting accounting!
    expect(() => guardian.pruneExpiredAuthorizations(asTimestampMs(50), 10)).toThrow(
      AuthorizationError,
    );
    expect(guardian.getStatus('mm-1').reservedBidLots).toBe(18);

    // Bounded cleanup sweep: cap maxItems=2 at t=701 cleans exactly 2 earliest abandoned grants
    clock.advanceTo(701);
    expect(guardian.pruneExpiredAuthorizations(undefined, 2)).toBe(2);
    status = guardian.getStatus('mm-1');
    expect(status.activeReservationsCount).toBe(4);
    expect(status.reservedBidLots).toBe(15); // ab-1 (BID 3) cleaned -> 18 - 3 = 15
    expect(status.reservedAskLots).toBe(7);  // ab-2 (ASK 2) cleaned -> 9 - 2 = 7

    // Next bounded sweep cleans 2 more
    expect(guardian.pruneExpiredAuthorizations(undefined, 2)).toBe(2);
    status = guardian.getStatus('mm-1');
    expect(status.activeReservationsCount).toBe(2);
    expect(status.reservedBidLots).toBe(11); // ab-3 (BID 4) cleaned -> 15 - 4 = 11
    expect(status.reservedAskLots).toBe(0);  // ab-4 (ASK 7) cleaned -> 7 - 7 = 0

    // Final sweep cleans remaining 1 abandoned grant (ab-5 BID 5) while preserving live accepted BID (6)
    expect(guardian.pruneExpiredAuthorizations(undefined, 10)).toBe(1);
    status = guardian.getStatus('mm-1');
    expect(status.activeReservationsCount).toBe(1);
    expect(status.reservedBidLots).toBe(6);
    expect(status.reservedAskLots).toBe(0);

    for (const id of abandonedIds) {
      expect(guardian.getAuthorizationLifecycleState(id)).toBe('EXPIRED');
    }
    expect(guardian.getAuthorizationLifecycleState(acceptedAuth.outcome.reservationId!)).toBe('ACCEPTED');

    // Repeated cleanup across varying advanced timestamps CANNOT corrupt accounting or double-decrement
    expect(guardian.pruneExpiredAuthorizations(undefined, 10)).toBe(0);
    clock.advanceTo(9999);
    expect(guardian.pruneExpiredAuthorizations(clock.now(), 10)).toBe(0);
    status = guardian.getStatus('mm-1');
    expect(status.activeReservationsCount).toBe(1);
    expect(status.reservedBidLots).toBe(6);
    expect(status.reservedAskLots).toBe(0);
  });
});

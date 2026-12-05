import {
  asPriceTicks,
  asQtyLots,
  asTimestampMs,
  createDefaultInstrument,
} from '../../src/core';
import {
  MatchingEngine,
  OrderBook,
  type MatchSubmission,
} from '../../src/orderbook';

describe('OrderBook & MatchingEngine', () => {
  const instrument = createDefaultInstrument();

  function makeSubmission(overrides: Partial<MatchSubmission> & { orderId: string }): MatchSubmission {
    return {
      clientOrderId: `cli-${overrides.orderId}`,
      ownerId: 'ext-1',
      symbol: instrument.symbol,
      side: 'BID',
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      priceTicks: asPriceTicks(10000, instrument),
      qtyLots: asQtyLots(10, instrument),
      timestamp: asTimestampMs(1000),
      ...overrides,
      orderId: overrides.orderId,
    };
  }

  test('detects empty, one-sided, locked, crossed, and valid book states', () => {
    const book = new OrderBook(instrument);
    expect(book.getHealthStatus()).toBe('EMPTY');

    book.addRestingOrder({
      orderId: 'b1',
      clientOrderId: 'cb1',
      ownerId: 'u1',
      symbol: instrument.symbol,
      side: 'BID',
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      priceTicks: asPriceTicks(10000, instrument),
      submittedQty: asQtyLots(5, instrument),
      filledQty: asQtyLots(5, instrument), // unused in raw resting test
      remainingQty: asQtyLots(5, instrument),
      status: 'OPEN',
      createdAt: asTimestampMs(1),
      updatedAt: asTimestampMs(1),
      sequence: 1 as never,
    });
    expect(book.getHealthStatus()).toBe('ONE_SIDED');

    book.addRestingOrder({
      orderId: 'a1',
      clientOrderId: 'ca1',
      ownerId: 'u2',
      symbol: instrument.symbol,
      side: 'ASK',
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      priceTicks: asPriceTicks(10000, instrument),
      submittedQty: asQtyLots(5, instrument),
      filledQty: asQtyLots(5, instrument),
      remainingQty: asQtyLots(5, instrument),
      status: 'OPEN',
      createdAt: asTimestampMs(2),
      updatedAt: asTimestampMs(2),
      sequence: 2 as never,
    });
    expect(book.getHealthStatus()).toBe('LOCKED');

    book.addRestingOrder({
      orderId: 'a2',
      clientOrderId: 'ca2',
      ownerId: 'u3',
      symbol: instrument.symbol,
      side: 'ASK',
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      priceTicks: asPriceTicks(9999, instrument),
      submittedQty: asQtyLots(5, instrument),
      filledQty: asQtyLots(5, instrument),
      remainingQty: asQtyLots(5, instrument),
      status: 'OPEN',
      createdAt: asTimestampMs(3),
      updatedAt: asTimestampMs(3),
      sequence: 3 as never,
    });
    expect(book.getHealthStatus()).toBe('CROSSED');

    book.cancelOrder('a1');
    book.cancelOrder('a2');
    book.addRestingOrder({
      orderId: 'a3',
      clientOrderId: 'ca3',
      ownerId: 'u4',
      symbol: instrument.symbol,
      side: 'ASK',
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      priceTicks: asPriceTicks(10002, instrument),
      submittedQty: asQtyLots(5, instrument),
      filledQty: asQtyLots(5, instrument),
      remainingQty: asQtyLots(5, instrument),
      status: 'OPEN',
      createdAt: asTimestampMs(4),
      updatedAt: asTimestampMs(4),
      sequence: 4 as never,
    });
    expect(book.getHealthStatus()).toBe('VALID');
    expect(book.getSnapshot(5).spreadTicks).toBe(2);
  });

  test('enforces strict price-time priority, queue position, and maker-price execution', () => {
    const book = new OrderBook(instrument);
    const engine = new MatchingEngine(book);

    engine.submitOrder(
      makeSubmission({
        orderId: 'ask-high',
        ownerId: 'lp-1',
        side: 'ASK',
        priceTicks: asPriceTicks(10005, instrument),
        qtyLots: asQtyLots(5, instrument),
      }),
    );
    engine.submitOrder(
      makeSubmission({
        orderId: 'ask-best-1',
        ownerId: 'lp-2',
        side: 'ASK',
        priceTicks: asPriceTicks(10002, instrument),
        qtyLots: asQtyLots(4, instrument),
      }),
    );
    engine.submitOrder(
      makeSubmission({
        orderId: 'ask-best-2',
        ownerId: 'lp-3',
        side: 'ASK',
        priceTicks: asPriceTicks(10002, instrument),
        qtyLots: asQtyLots(6, instrument),
      }),
    );

    const qPos = book.getQueuePosition('ask-best-2');
    expect(qPos?.aheadQtyLots).toBe(4);
    expect(qPos?.queueIndex).toBe(1);

    // Aggressive bid sweeps 4 from ask-best-1 and 2 from ask-best-2 at 10002 (maker price)
    const match = engine.submitOrder(
      makeSubmission({
        orderId: 'bid-agg',
        ownerId: 'taker-1',
        side: 'BID',
        priceTicks: asPriceTicks(10004, instrument),
        qtyLots: asQtyLots(6, instrument),
      }),
    );

    expect(match.order.status).toBe('FILLED');
    expect(match.makerFills).toHaveLength(2);
    expect(match.makerFills[0]!.orderId).toBe('ask-best-1');
    expect(match.makerFills[0]!.fillQty).toBe(4);
    expect(match.makerFills[0]!.fillPriceTicks).toBe(10002);
    expect(match.makerFills[1]!.orderId).toBe('ask-best-2');
    expect(match.makerFills[1]!.fillQty).toBe(2);
    expect(book.hasOrder('ask-best-1')).toBe(false);
    expect(book.getQueuePosition('ask-best-2')?.aheadQtyLots).toBe(0);
    expect(book.getOrder('ask-best-2')?.remainingQty).toBe(4);
  });

  test('IOC orders never rest remainder and self-trade prevention prevents wash fills', () => {
    const book = new OrderBook(instrument);
    const engine = new MatchingEngine(book, 'CANCEL_RESTING');

    engine.submitOrder(
      makeSubmission({
        orderId: 'mm-ask',
        ownerId: 'mm-1',
        side: 'ASK',
        priceTicks: asPriceTicks(10001, instrument),
        qtyLots: asQtyLots(5, instrument),
      }),
    );

    // Same owner crosses own ask -> resting ask cancelled, remainder IOC cancelled
    const selfRes = engine.submitOrder(
      makeSubmission({
        orderId: 'mm-bid',
        ownerId: 'mm-1',
        side: 'BID',
        timeInForce: 'IOC',
        priceTicks: asPriceTicks(10002, instrument),
        qtyLots: asQtyLots(5, instrument),
      }),
    );
    expect(selfRes.takerFills).toHaveLength(0);
    expect(selfRes.cancelledRestingOrderIds).toEqual(['mm-ask']);
    expect(selfRes.order.status).toBe('CANCELLED');
    expect(book.getHealthStatus()).toBe('EMPTY');
  });
});

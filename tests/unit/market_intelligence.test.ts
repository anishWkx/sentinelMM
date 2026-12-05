import {
  asNonNegativeLots,
  asPriceTicks,
  asQtyLots,
  asSequenceNumber,
  asTimestampMs,
  createDefaultInstrument,
} from '../../src/core';
import {
  ImbalanceDetector,
  MomentumDetector,
  ToxicityDetector,
  classifyMarketRegime,
} from '../../src/intelligence';
import {
  MarketDataValidator,
  OrderFlowTracker,
  VolatilityEstimator,
  computeFairValue,
  computeOrderBookImbalance,
} from '../../src/market';
import type { OrderBookSnapshot } from '../../src/orderbook';

describe('Market Intelligence, Integrity & Toxicity', () => {
  const instrument = createDefaultInstrument();

  test('OBI handles zero denominator safely and microprice reflects opposite-side liquidity', () => {
    expect(computeOrderBookImbalance(0, 0)).toBe(0);
    expect(computeOrderBookImbalance(30, 10)).toBeCloseTo(0.5, 6);

    const book: OrderBookSnapshot = {
      symbol: instrument.symbol,
      bids: [{ priceTicks: asPriceTicks(10000, instrument), totalQtyLots: asQtyLots(30, instrument), orderCount: 1 }],
      asks: [{ priceTicks: asPriceTicks(10002, instrument), totalQtyLots: asQtyLots(10, instrument), orderCount: 1 }],
      bestBidTicks: asPriceTicks(10000, instrument),
      bestAskTicks: asPriceTicks(10002, instrument),
      midPriceTicks: 10001,
      spreadTicks: 2,
      health: 'VALID',
    };

    const flow = new OrderFlowTracker(5000).getMetrics(asTimestampMs(1000));
    const fv = computeFairValue(book, flow);
    // Microprice = (10000*10 + 10002*30) / 40 = 10001.5 (tilted toward ask due to heavy bid size)
    expect(fv.micropriceTicks).toBeCloseTo(10001.5, 6);
    expect(fv.fairValueTicks!).toBeGreaterThan(10001);
  });

  test('MarketDataValidator rejects stale, duplicate, out-of-order, off-tick, and crossed books', () => {
    const validator = new MarketDataValidator(instrument, { maxStaleMs: 1000, maxJumpBps: 500 });

    expect(
      validator.validateEvent(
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
        asTimestampMs(1100),
      ).action,
    ).toBe('ACCEPT');

    // Duplicate sequence
    expect(
      validator.validateEvent(
        {
          type: 'BOOK_TOP',
          symbol: instrument.symbol,
          bestBid: 100.0,
          bestBidQty: 10,
          bestAsk: 100.02,
          bestAskQty: 10,
          timestamp: 1050,
          sequence: 1,
        },
        asTimestampMs(1100),
      ).action,
    ).toBe('IGNORE_DUPLICATE');

    // Out of order
    expect(
      validator.validateEvent(
        {
          type: 'BOOK_TOP',
          symbol: instrument.symbol,
          bestBid: 100.0,
          bestBidQty: 10,
          bestAsk: 100.02,
          bestAskQty: 10,
          timestamp: 1050,
          sequence: 0,
        },
        asTimestampMs(1100),
      ).action,
    ).toBe('QUARANTINE_OUT_OF_ORDER');

    // Crossed book
    const crossed = validator.validateEvent(
      {
        type: 'BOOK_TOP',
        symbol: instrument.symbol,
        bestBid: 100.05,
        bestBidQty: 10,
        bestAsk: 100.02,
        bestAskQty: 10,
        timestamp: 1200,
        sequence: 2,
      },
      asTimestampMs(1200),
    );
    expect(crossed.valid).toBe(false);
    expect(crossed.bookHealthOverride).toBe('CROSSED');

    // Stale event
    const stale = validator.validateEvent(
      {
        type: 'TRADE',
        symbol: instrument.symbol,
        tradeId: 't-stale',
        aggressorSide: 'BID',
        price: 100.01,
        qty: 2,
        timestamp: 100,
        sequence: 3,
      },
      asTimestampMs(5000),
    );
    expect(stale.valid).toBe(false);
    expect(stale.bookHealthOverride).toBe('STALE');
  });

  test('ToxicityDetector uses hysteresis, dwell steps, and strictly causal markouts', () => {
    const detector = new ToxicityDetector({
      cautionThreshold: 1.4,
      defensiveThreshold: 2.3,
      hysteresisExitRatio: 0.7,
      minDwellSteps: 3,
      markoutHorizons: [2],
    });

    // Record a fill at step 0: bought at 10002, then mid drops to 9998 -> -4 ticks adverse markout
    detector.recordOwnFill({
      execId: 'ex-1',
      orderId: 'o1',
      clientOrderId: 'c1',
      symbol: instrument.symbol,
      side: 'BID',
      fillPriceTicks: asPriceTicks(10002, instrument),
      fillQty: asQtyLots(5, instrument),
      remainingQty: asNonNegativeLots(0),
      liquidityRole: 'MAKER',
      feeLedgerUnits: 0 as never,
      timestamp: asTimestampMs(10),
      sequence: asSequenceNumber(1),
    });

    // Before horizon=2 steps elapses, no markout exists (no lookahead)
    const step1 = detector.evaluateStep(
      {
        normalizedTradeFlow: 0.9,
        obiDelta: 0.8,
        tradeIntensityPerSecond: 10,
        normalizedMomentum: 2.0,
        volatilityRatio: 2.5,
        liquidityRatio: 0.3,
      },
      10001,
      asTimestampMs(20),
    );
    expect(step1.recentMarkoutTicks).toBeNull();
    expect(step1.state).toBe('DEFENSIVE');

    // At step 2, markout matures with adverse selection (-4 ticks)
    const step2 = detector.evaluateStep(
      {
        normalizedTradeFlow: 0.1,
        obiDelta: 0,
        tradeIntensityPerSecond: 1,
        normalizedMomentum: 0,
        volatilityRatio: 1,
        liquidityRatio: 1,
      },
      9998,
      asTimestampMs(30),
    );
    expect(step2.recentMarkoutTicks).toBe(-4);
    // Even with calm flow on step 2, dwell steps prevent instant flapping back to NORMAL
    expect(step2.state).toBe('DEFENSIVE');

    // After sufficient calm steps past minDwellSteps, state de-escalates cleanly
    let latest = step2;
    for (let i = 0; i < 12; i += 1) {
      latest = detector.evaluateStep(
        {
          normalizedTradeFlow: 0,
          obiDelta: 0,
          tradeIntensityPerSecond: 0.5,
          normalizedMomentum: 0,
          volatilityRatio: 1,
          liquidityRatio: 1,
        },
        9998,
        asTimestampMs(40 + i * 10),
      );
    }
    expect(latest.state).toBe('NORMAL');
  });

  test('Volatility, Momentum, Imbalance, and Regime classification respond coherently', () => {
    const vol = new VolatilityEstimator({ warmupSamples: 3, floorVolatilityTicks: 0.5 });
    expect(vol.update(10000).isWarmedUp).toBe(false);
    vol.update(10001);
    vol.update(10003);
    const volRes = vol.update(10006);
    expect(volRes.isWarmedUp).toBe(true);
    expect(volRes.volatilityTicks).toBeGreaterThan(0.5);

    const mom = new MomentumDetector({ warmupSamples: 3 });
    mom.update(10000, 1);
    mom.update(10005, 1);
    const momRes = mom.update(10012, 1);
    expect(momRes.momentumTicks).toBeGreaterThan(0);

    const imb = new ImbalanceDetector();
    imb.update({
      symbol: instrument.symbol,
      bids: [{ priceTicks: asPriceTicks(10000, instrument), totalQtyLots: asQtyLots(50, instrument), orderCount: 1 }],
      asks: [{ priceTicks: asPriceTicks(10002, instrument), totalQtyLots: asQtyLots(50, instrument), orderCount: 1 }],
      bestBidTicks: asPriceTicks(10000, instrument),
      bestAskTicks: asPriceTicks(10002, instrument),
      midPriceTicks: 10001,
      spreadTicks: 2,
      health: 'VALID',
    });
    const withdraw = imb.update({
      symbol: instrument.symbol,
      bids: [{ priceTicks: asPriceTicks(10000, instrument), totalQtyLots: asQtyLots(10, instrument), orderCount: 1 }],
      asks: [{ priceTicks: asPriceTicks(10002, instrument), totalQtyLots: asQtyLots(10, instrument), orderCount: 1 }],
      bestBidTicks: asPriceTicks(10000, instrument),
      bestAskTicks: asPriceTicks(10002, instrument),
      midPriceTicks: 10001,
      spreadTicks: 2,
      health: 'VALID',
    });
    expect(withdraw.liquidityWithdrawal).toBe(true);

    expect(
      classifyMarketRegime({
        bookHealth: 'VALID',
        freshness: 'STALE',
        volatilityRatio: 1,
        liquidityRatio: 1,
        normalizedMomentum: 0,
      }),
    ).toBe('ABNORMAL');
  });

  test('Stage 2A regression: OrderFlowTracker dampens tiny isolated trades while preserving large toxic flow signals', () => {
    const tracker = new OrderFlowTracker(5000);
    // Single 1-lot trade should NOT saturate normalizedFlow to 1.0
    tracker.recordTrade('BID', asQtyLots(1, instrument), asTimestampMs(1000));
    const tinyMetrics = tracker.getMetrics(asTimestampMs(1000));
    expect(tinyMetrics.signedTradeFlowLots).toBe(1);
    expect(Math.abs(tinyMetrics.normalizedFlow)).toBeLessThan(0.2);

    // Sustained 36-lot one-sided sweep must still register high directional flow
    tracker.recordTrade('BID', asQtyLots(35, instrument), asTimestampMs(1200));
    const heavyMetrics = tracker.getMetrics(asTimestampMs(1200));
    expect(heavyMetrics.normalizedFlow).toBeGreaterThanOrEqual(0.7);
  });

  test('Stage 2A regression: ToxicityDetector stays NORMAL during calm LP churn', () => {
    const detector = new ToxicityDetector();
    let latestState = 'NORMAL';
    for (let i = 0; i < 20; i += 1) {
      const res = detector.evaluateStep(
        {
          normalizedTradeFlow: (i % 2 === 0 ? 1 : -1) * 0.2,
          obiDelta: (i % 2 === 0 ? 1 : -1) * 0.12,
          tradeIntensityPerSecond: 1.5,
          normalizedMomentum: 0.45,
          volatilityRatio: 1.15,
          liquidityRatio: 0.85,
        },
        10_000,
        asTimestampMs(1000 + i * 250),
      );
      latestState = res.state;
    }
    expect(latestState).toBe('NORMAL');
  });
});

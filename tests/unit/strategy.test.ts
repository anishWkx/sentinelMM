import {
  asPriceTicks,
  asQtyLots,
  asSequenceNumber,
  asSignedLots,
  asTimestampMs,
  createDefaultInstrument,
  createDefaultStrategyConfig,
} from '../../src/core';
import type { MarketStateSnapshot } from '../../src/market';
import {
  FixedSpreadBaselineStrategy,
  InventoryAwareBaselineStrategy,
  SentinelMMStrategy,
  VolatilityAdaptiveBaselineStrategy,
} from '../../src/strategy';

describe('Market-Making Strategies & Explainable Decision Trace', () => {
  const instrument = createDefaultInstrument();
  const config = createDefaultStrategyConfig();

  function makeState(overrides: Partial<MarketStateSnapshot> = {}): MarketStateSnapshot {
    return {
      symbol: instrument.symbol,
      timestamp: asTimestampMs(1000),
      sequence: asSequenceNumber(1),
      freshness: 'FRESH',
      bookHealth: 'VALID',
      bestBidTicks: asPriceTicks(9998, instrument),
      bestAskTicks: asPriceTicks(10002, instrument),
      midPriceTicks: 10000,
      spreadTicks: 4,
      micropriceTicks: 10000,
      fairValueTicks: 10000,
      bidDepthLots: 40,
      askDepthLots: 40,
      orderBookImbalance: 0,
      obiDelta: 0,
      liquidityRatio: 1,
      lastTrade: null,
      signedTradeFlowLots: 0,
      tradeIntensityPerSecond: 1,
      normalizedTradeFlow: 0,
      volatilityTicks: 1.0,
      varianceTicksSq: 1.0,
      volatilityRatio: 1.0,
      volatilityWarmedUp: true,
      momentumTicks: 0,
      toxicityScore: 0.2,
      toxicityState: 'NORMAL',
      recentMarkoutTicks: 0.5,
      regime: 'NORMAL',
      ...overrides,
    };
  }

  const context = {
    instrument,
    config,
    softMaxInventoryLots: 20,
    clientOrderIdPrefix: 'mm',
  };

  test('SentinelMMStrategy skews quotes downward when long and upward when short', () => {
    const mm = new SentinelMMStrategy();
    const neutral = mm.evaluate(makeState(), asSignedLots(0), context);
    const longInv = mm.evaluate(makeState(), asSignedLots(10), context);
    const shortInv = mm.evaluate(makeState(), asSignedLots(-10), context);

    expect(neutral.trace.action).toBe('QUOTE_TWO_SIDED');
    expect(longInv.trace.reservationPriceTicks!).toBeLessThan(neutral.trace.reservationPriceTicks!);
    expect(shortInv.trace.reservationPriceTicks!).toBeGreaterThan(neutral.trace.reservationPriceTicks!);
    expect(longInv.trace.proposedBidTicks!).toBeLessThanOrEqual(neutral.trace.proposedBidTicks!);
    expect(longInv.trace.proposedAskTicks!).toBeLessThanOrEqual(neutral.trace.proposedAskTicks!);
  });

  test('SentinelMMStrategy widens spread in CAUTION/DEFENSIVE toxicity and suppresses on stale/extreme toxicity', () => {
    const mm = new SentinelMMStrategy();
    const normal = mm.evaluate(makeState(), asSignedLots(0), context);
    const caution = mm.evaluate(
      makeState({ toxicityState: 'CAUTION', toxicityScore: 1.8 }),
      asSignedLots(0),
      context,
    );
    const defensive = mm.evaluate(
      makeState({ toxicityState: 'DEFENSIVE', toxicityScore: 2.8, normalizedTradeFlow: 0.8 }),
      asSignedLots(0),
      context,
    );
    const extreme = mm.evaluate(
      makeState({ toxicityState: 'DEFENSIVE', toxicityScore: 4.5 }),
      asSignedLots(0),
      context,
    );
    const stale = mm.evaluate(
      makeState({ freshness: 'STALE', bookHealth: 'STALE', fairValueTicks: null }),
      asSignedLots(0),
      context,
    );

    expect(caution.trace.targetSpreadTicks!).toBeGreaterThan(normal.trace.targetSpreadTicks!);
    expect(caution.trace.proposedBidQty!).toBeLessThan(normal.trace.proposedBidQty!);
    // Strong positive toxic flow suppresses ask side
    expect(defensive.trace.action).toBe('QUOTE_BID_ONLY');
    expect(extreme.trace.suppressed).toBe(true);
    expect(extreme.cancelAll).toBe(true);
    expect(stale.trace.suppressed).toBe(true);
    expect(stale.intents).toHaveLength(0);
  });

  test('One-sided quoting triggers at soft inventory limit', () => {
    const mm = new SentinelMMStrategy();
    const maxLong = mm.evaluate(makeState(), asSignedLots(20), context);
    expect(maxLong.trace.action).toBe('QUOTE_ASK_ONLY');
    expect(maxLong.intents.every((i) => i.side === 'ASK')).toBe(true);

    const maxShort = mm.evaluate(makeState(), asSignedLots(-20), context);
    expect(maxShort.trace.action).toBe('QUOTE_BID_ONLY');
    expect(maxShort.intents.every((i) => i.side === 'BID')).toBe(true);
  });

  test('Baseline strategies produce valid non-crossing passive quotes for comparison', () => {
    const state = makeState({ volatilityTicks: 3.0, varianceTicksSq: 9.0 });
    const strategies = [
      new FixedSpreadBaselineStrategy(),
      new VolatilityAdaptiveBaselineStrategy(),
      new InventoryAwareBaselineStrategy(),
    ];

    for (const strat of strategies) {
      const dec = strat.evaluate(state, asSignedLots(5), context);
      expect(dec.intents.length).toBeGreaterThanOrEqual(1);
      expect(dec.trace.proposedBidTicks!).toBeLessThan(dec.trace.proposedAskTicks!);
      expect(dec.trace.strategyId).toBe(strat.strategyId);
    }

    // Silence unused import lint check by referencing asQtyLots cleanly
    expect(asQtyLots(1, instrument)).toBe(1);
  });

  test('Stage 2A regression: spread controller avoids overlapping multiplicative inflation and enforces cost-aware floor', () => {
    const mm = new SentinelMMStrategy();
    const volBaseline = new VolatilityAdaptiveBaselineStrategy();

    const lowVol = mm.evaluate(
      makeState({ volatilityTicks: 0.5, varianceTicksSq: 0.25 }),
      asSignedLots(0),
      context,
    );
    const highVolCalm = mm.evaluate(
      makeState({ volatilityTicks: 3.5, varianceTicksSq: 12.25 }),
      asSignedLots(0),
      context,
    );
    expect(highVolCalm.trace.targetSpreadTicks!).toBeGreaterThan(lowVol.trace.targetSpreadTicks!);

    // Under simultaneous DEFENSIVE + HIGH_VOLATILITY + low liquidity, spread widens
    // over vol-only baseline, but stays bounded <= 2.25x (no 4.87x compounding)
    const extremeState = makeState({
      volatilityTicks: 3.5,
      varianceTicksSq: 12.25,
      toxicityState: 'DEFENSIVE',
      toxicityScore: 2.9,
      regime: 'HIGH_VOLATILITY',
      liquidityRatio: 0.4,
    });
    const volOnlyDec = volBaseline.evaluate(extremeState, asSignedLots(0), context);
    const sentinelExtreme = mm.evaluate(extremeState, asSignedLots(0), context);
    expect(sentinelExtreme.trace.targetSpreadTicks!).toBeGreaterThan(volOnlyDec.trace.targetSpreadTicks!);
    expect(sentinelExtreme.trace.targetSpreadTicks!).toBeLessThanOrEqual(
      Math.ceil(volOnlyDec.trace.targetSpreadTicks! * 2.25),
    );

    // Positive makerFeeBps enforces round-trip cost floor
    const costlyInstrument = { ...instrument, makerFeeBps: 10 };
    const costlyDec = mm.evaluate(makeState(), asSignedLots(0), {
      ...context,
      instrument: costlyInstrument,
    });
    // Round-trip cost at 10,000 ticks * 2 * 10 bps = 20 ticks
    expect(costlyDec.trace.targetSpreadTicks!).toBeGreaterThanOrEqual(20);
  });
});

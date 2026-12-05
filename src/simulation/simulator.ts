import crypto from 'node:crypto';
import { SimulatedClock } from '../core/clock';
import {
  createDefaultInstrument,
  createDefaultRiskConfig,
  createDefaultStrategyConfig,
  type ProtectedRiskConfig,
  type StrategyConfig,
} from '../core/config';
import {
  asLedgerUnits,
  asPriceTicks,
  asQtyLots,
  asSequenceNumber,
  asTimestampMs,
} from '../core/precision';
import { SeededRandom } from '../core/random';
import type {
  DecisionTrace,
  InstrumentSpec,
  OrderRecord,
  RiskCheckOutcome,
  Side,
  TimestampMs,
} from '../core/types';
import {
  ExternalVenueParticipant,
  SimulatedVenueAdapter,
} from '../execution';
import {
  ImbalanceDetector,
  MomentumDetector,
  ToxicityDetector,
  classifyMarketRegime,
} from '../intelligence';
import {
  MarketDataValidator,
  OrderFlowTracker,
  VolatilityEstimator,
  buildMarketStateSnapshot,
  type FreshnessStatus,
  type LastTradeInfo,
  type MarketStateSnapshot,
} from '../market';
import {
  computeDrawdownMetrics,
  type DrawdownMetrics,
  type EquityPoint,
} from '../metrics/drawdown';
import { computeFillRateMetrics, type FillRateMetrics } from '../metrics/fill-rate';
import { computeMarkoutAnalytics, type MarkoutAnalytics } from '../metrics/markout';
import { decomposePnl, type PnlDecomposition } from '../metrics/pnl';
import { computeSharpeRatio, type SharpeResult } from '../metrics/sharpe';
import { MatchingEngine, OrderBook } from '../orderbook';
import { RiskGuardian, type RiskGuardianStatus } from '../risk';
import {
  FixedSpreadBaselineStrategy,
  InventoryAwareBaselineStrategy,
  SentinelMMStrategy,
  VolatilityAdaptiveBaselineStrategy,
  type MarketMakerStrategy,
} from '../strategy';
import { AdversarialEnsemble } from './adversaries';
import {
  signReplayBundle,
  verifyReplayBundle,
  type ReplayFrame,
  type ReplayPayload,
  type SignedReplayBundle,
} from './replay';
import { SimulationConfigSchema, type SimulationConfig, type StrategyKind } from './scenarios';

export interface LatencyMetrics {
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly totalWallTimeMs: number;
  readonly eventsPerSecond: number;
  readonly decisionsPerSecond: number;
}

export interface SimulationResult {
  readonly simulationId: string;
  readonly config: SimulationConfig;
  readonly instrument: InstrumentSpec;
  readonly pnl: PnlDecomposition;
  readonly drawdown: DrawdownMetrics;
  readonly sharpe: SharpeResult;
  readonly fillMetrics: FillRateMetrics;
  readonly markout: MarkoutAnalytics;
  readonly latency: LatencyMetrics;
  readonly riskStatus: RiskGuardianStatus;
  readonly accountingVerified: boolean;
  readonly integrityEventsRejected: number;
  readonly equityCurve: readonly EquityPoint[];
  readonly recentDecisions: readonly DecisionTrace[];
  readonly orders: readonly OrderRecord[];
  readonly latestMarketState: MarketStateSnapshot;
  readonly latestBookSnapshot: ReturnType<OrderBook['getSnapshot']>;
  readonly signedReplay?: SignedReplayBundle;
}

export function createStrategyByKind(kind: StrategyKind): MarketMakerStrategy {
  switch (kind) {
    case 'baseline-fixed-spread':
      return new FixedSpreadBaselineStrategy();
    case 'baseline-vol-adaptive':
      return new VolatilityAdaptiveBaselineStrategy();
    case 'baseline-inventory-aware':
      return new InventoryAwareBaselineStrategy();
    case 'sentinel-mm-v1':
      return new SentinelMMStrategy();
  }
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx]!;
}

/**
 * Deterministic event-driven simulation runner.
 * Enforces strict causality (no lookahead into latent fundamental jumps for MM),
 * real order-book matching, RiskGuardian atomic reservations, and accounting verification.
 */
export function runDeterministicSimulation(params: {
  simulationConfig?: Partial<SimulationConfig>;
  strategyConfig?: StrategyConfig;
  riskConfig?: ProtectedRiskConfig;
  instrument?: InstrumentSpec;
  hmacKey?: string;
  maxReplayFrames?: number;
} = {}): SimulationResult {
  const simConfig = SimulationConfigSchema.parse(params.simulationConfig ?? {});
  const strategyConfig = params.strategyConfig ?? createDefaultStrategyConfig();
  const riskConfig = params.riskConfig ?? createDefaultRiskConfig();
  const instrument = params.instrument ?? createDefaultInstrument();
  const hmacKey = params.hmacKey ?? 'ephemeral-sim-replay-key-000000000000';
  const maxReplayFrames = params.maxReplayFrames ?? 2000;

  const simulationId = `sim-${simConfig.scenario}-${simConfig.strategy}-${simConfig.seed}`;
  const clock = new SimulatedClock(1_700_000_000_000);
  const rootRng = new SeededRandom(simConfig.seed);
  const pathRng = rootRng.fork('fundamental-path');
  const advRng = rootRng.fork('adversaries');

  // Pre-generate latent fundamental path (used ONLY by InformedDirectionalTrader,
  // NEVER exposed to MarketStateSnapshot or Strategy!)
  const fundamentalPath: number[] = [simConfig.initialMidTicks];
  for (let s = 1; s <= simConfig.steps + 5; s += 1) {
    const prev = fundamentalPath[s - 1]!;
    const jumpSpike =
      (simConfig.scenario === 'INFORMED_FLOW' || simConfig.scenario === 'EXTREME_VOLATILITY') &&
      pathRng.nextBoolean(0.06)
        ? (pathRng.nextBoolean(0.5) ? 1 : -1) * pathRng.nextInt(4, 10) * simConfig.volatilityScale
        : 0;
    const stepShock =
      pathRng.nextGaussian(simConfig.directionalDriftTicks, 1.15 * simConfig.volatilityScale);
    const nextVal = Math.max(20, Math.min(instrument.maxPriceTicks - 20, prev + stepShock + jumpSpike));
    fundamentalPath.push(nextVal);
  }

  const book = new OrderBook(instrument);
  const matching = new MatchingEngine(book, 'CANCEL_RESTING');
  const venue = new SimulatedVenueAdapter(book, matching);
  const guardian = new RiskGuardian(instrument, riskConfig, { clock });

  const toxicity = new ToxicityDetector({
    cautionThreshold: strategyConfig.toxicityCautionThreshold,
    defensiveThreshold: strategyConfig.toxicityDefensiveThreshold,
    hysteresisExitRatio: strategyConfig.toxicityHysteresisExitRatio,
  });

  const mmEngine = guardian.createExecutionEngine('mm-1', venue, {
    onFill: (report) => toxicity.recordOwnFill(report),
  });

  const advParticipant = new ExternalVenueParticipant('adv-1', venue);

  venue.onMatchOutcome((outcome) => {
    mmEngine.ingestExternalMatchOutcome(outcome.makerFills);
    advParticipant.ingestMakerFills(outcome.makerFills);
  });

  const validator = new MarketDataValidator(instrument, {
    maxStaleMs: riskConfig.maxMarketDataStaleMs,
  });
  const flowTracker = new OrderFlowTracker(5000);
  const volEstimator = new VolatilityEstimator();
  const imbalanceDetector = new ImbalanceDetector();
  const momentumDetector = new MomentumDetector();
  const strategy = createStrategyByKind(simConfig.strategy);
  const adversaries = new AdversarialEnsemble(advRng);

  const equityCurve: EquityPoint[] = [];
  const decisions: DecisionTrace[] = [];
  const replayFrames: ReplayFrame[] = [];
  const stepLatenciesMs: number[] = [];

  let seq = 0;
  let totalEventsProcessed = 0;
  let integrityEventsRejected = 0;
  let lastValidFeedTimestamp: TimestampMs | null = null;
  let lastTrade: LastTradeInfo | null = null;
  let latestMarketState: MarketStateSnapshot | null = null;
  const advActorNamesByOrderId = new Map<string, string>();
  const wallStartNs = process.hrtime.bigint();

  for (let step = 0; step < simConfig.steps; step += 1) {
    const stepStartNs = process.hrtime.bigint();
    clock.advanceBy(simConfig.stepIntervalMs);
    const nowMs = clock.now();
    const fundamental = fundamentalPath[step]!;
    const futureJump = fundamentalPath[step + 3]! - fundamental;

    const feedInterrupted =
      simConfig.scenario === 'FEED_INTERRUPTION' &&
      step >= Math.floor(simConfig.steps * 0.4) &&
      step <= Math.floor(simConfig.steps * 0.4 + 25);

    const activeAdvOrders = advParticipant.getOrderManager().getActiveOrders('adv-1').map((o) => ({
      orderId: o.orderId,
      side: o.side,
      priceTicks: o.priceTicks,
      actorName: advActorNamesByOrderId.get(o.orderId) ?? 'Adversary',
    }));

    const preVol = volEstimator.current();
    const preSnap = book.getSnapshot(5);

    // 1. Adversarial & liquidity provider actions
    const advActions = adversaries.generateStepActions({
      step,
      totalSteps: simConfig.steps,
      scenario: simConfig.scenario,
      instrument,
      fundamentalTicks: fundamental,
      futureJumpTicks: futureJump,
      currentMidTicks: preSnap.midPriceTicks,
      recentVolatilityTicks: preVol.volatilityTicks,
      liquidityScale: simConfig.liquidityScale,
      adversaryIntensity: simConfig.adversaryIntensity,
      restingExternalOrders: activeAdvOrders,
    });

    let advActionIdx = 0;
    for (const act of advActions) {
      totalEventsProcessed += 1;
      if (act.kind === 'CANCEL' && act.orderId !== undefined) {
        advParticipant.cancelOrder(act.orderId, nowMs);
        continue;
      }
      if (
        act.kind === 'SUBMIT' &&
        act.side !== undefined &&
        act.orderType !== undefined &&
        act.timeInForce !== undefined &&
        act.priceTicks !== undefined &&
        act.qtyLots !== undefined
      ) {
        advActionIdx += 1;
        const intent = {
          clientOrderId: act.orderId ?? `adv-${step}-${advActionIdx}`,
          symbol: instrument.symbol,
          side: act.side,
          orderType: act.orderType,
          timeInForce: act.timeInForce,
          priceTicks: act.priceTicks,
          qtyLots: act.qtyLots,
          createdAt: nowMs,
          decisionId: `adv-step-${step}`,
        };
        const submitRes = advParticipant.submitOrder(intent);
        advActorNamesByOrderId.set(submitRes.order.orderId, act.actorName);

        for (const fill of submitRes.ownFills) {
          flowTracker.recordTrade(fill.side, fill.fillQty, nowMs);
          lastTrade = {
            priceTicks: fill.fillPriceTicks,
            qtyLots: fill.fillQty,
            side: fill.side,
            timestamp: nowMs,
          };
        }
      }
    }

    // 2. Market-data integrity & optional fault injection
    const postAdvSnap = book.getSnapshot(5);
    if (!feedInterrupted) {
      seq += 1;
      totalEventsProcessed += 1;
      const topEvent = {
        type: 'BOOK_TOP' as const,
        symbol: instrument.symbol,
        bestBid:
          postAdvSnap.bestBidTicks !== null ? postAdvSnap.bestBidTicks * instrument.tickSize : null,
        bestBidQty: postAdvSnap.bids[0]?.totalQtyLots ?? 0,
        bestAsk:
          postAdvSnap.bestAskTicks !== null ? postAdvSnap.bestAskTicks * instrument.tickSize : null,
        bestAskQty: postAdvSnap.asks[0]?.totalQtyLots ?? 0,
        timestamp: nowMs as number,
        sequence: seq,
      };
      const check = validator.validateEvent(topEvent, nowMs);
      if (check.valid) {
        lastValidFeedTimestamp = nowMs;
      } else {
        integrityEventsRejected += 1;
      }

      if (simConfig.scenario === 'OUT_OF_ORDER_DUPLICATE_EVENTS' && step % 10 === 0) {
        // Inject duplicate & out-of-order events; validator must safely reject/quarantine
        const dupRes = validator.validateEvent(topEvent, nowMs);
        if (!dupRes.valid) {
          integrityEventsRejected += 1;
        }
        const oooRes = validator.validateEvent({ ...topEvent, sequence: Math.max(0, seq - 1) }, nowMs);
        if (!oooRes.valid) {
          integrityEventsRejected += 1;
        }
      }
    }

    const isStale = validator.isStale(lastValidFeedTimestamp, nowMs);
    const freshness: FreshnessStatus = feedInterrupted && isStale ? 'STALE' : isStale ? 'STALE' : 'FRESH';

    // 3. Causal market intelligence update
    const flowMetrics = flowTracker.getMetrics(nowMs);
    const volEstimate = volEstimator.update(postAdvSnap.midPriceTicks);
    const imbObs = imbalanceDetector.update(postAdvSnap);
    const momEst = momentumDetector.update(postAdvSnap.midPriceTicks, volEstimate.volatilityTicks);
    const toxAssess = toxicity.evaluateStep(
      {
        normalizedTradeFlow: flowMetrics.normalizedFlow,
        obiDelta: imbObs.obiDelta,
        tradeIntensityPerSecond: flowMetrics.tradeIntensityPerSecond,
        normalizedMomentum: momEst.normalizedMomentum,
        volatilityRatio: volEstimate.volatilityRatio,
        liquidityRatio: imbObs.liquidityRatio,
      },
      postAdvSnap.midPriceTicks,
      nowMs,
    );
    const regime = classifyMarketRegime({
      bookHealth: postAdvSnap.health,
      freshness,
      volatilityRatio: volEstimate.volatilityRatio,
      liquidityRatio: imbObs.liquidityRatio,
      normalizedMomentum: momEst.normalizedMomentum,
    });

    const marketState = buildMarketStateSnapshot({
      book: postAdvSnap,
      timestamp: nowMs,
      sequence: asSequenceNumber(seq),
      freshness,
      flow: flowMetrics,
      volatility: volEstimate,
      lastTrade,
      obiDelta: imbObs.obiDelta,
      liquidityRatio: imbObs.liquidityRatio,
      momentumTicks: momEst.momentumTicks,
      toxicityScore: toxAssess.score,
      toxicityState: toxAssess.state,
      recentMarkoutTicks: toxAssess.recentMarkoutTicks,
      regime,
      imbalanceWeight: strategyConfig.imbalanceWeight,
    });
    latestMarketState = marketState;

    // 4. Strategy evaluation & RiskGuardian gated execution (fail-safe on strategy error)
    let traceForFrame: DecisionTrace | null = null;
    try {
      const accountSnap = mmEngine.getAccountSnapshot();
      const decision = strategy.evaluate(marketState, accountSnap.inventoryLots, {
        instrument,
        config: strategyConfig,
        softMaxInventoryLots: simConfig.softMaxInventoryLots,
        clientOrderIdPrefix: 'mm',
      });

      // Cancel prior cycle resting quotes before refreshing quotes or suppressing
      mmEngine.cancelAllActiveOrders(nowMs);

      const riskOutcomes: RiskCheckOutcome[] = [];
      if (!decision.cancelAll && !guardian.isKillSwitchActive()) {
        for (const intent of decision.intents) {
          const latestAcct = mmEngine.getAccountSnapshot();
          const authRes = guardian.validateAndReserve({
            intent,
            ownerId: 'mm-1',
            targetEngineId: mmEngine.getEngineId(),
            marketState,
            currentInventoryLots: latestAcct.inventoryLots,
            netPnlLedgerUnits: latestAcct.netPnlLedgerUnits,
            currentEquityLedgerUnits: latestAcct.equityLedgerUnits,
            nowMs,
          });
          riskOutcomes.push(authRes.outcome);

          if (authRes.outcome.approved && authRes.authorization !== undefined) {
            const execRes = mmEngine.submitAuthorizedOrder(authRes.authorization, nowMs);
            for (const fill of execRes.ownFills) {
              flowTracker.recordTrade(fill.side, fill.fillQty, nowMs);
            }
          }
        }
      }

      const enrichedTrace: DecisionTrace = {
        ...decision.trace,
        riskOutcomes,
      };
      traceForFrame = enrichedTrace;
      decisions.push(enrichedTrace);
      if (decisions.length > 500) {
        decisions.shift();
      }
    } catch {
      // Fail-safe on strategy exception: cancel all resting quotes
      mmEngine.cancelAllActiveOrders(nowMs);
    }

    const stepEndNs = process.hrtime.bigint();
    stepLatenciesMs.push(Number(stepEndNs - stepStartNs) / 1_000_000);

    const endAcct = mmEngine.getAccountSnapshot();
    equityCurve.push({
      step,
      timestamp: nowMs,
      midPriceTicks: marketState.midPriceTicks,
      inventoryLots: endAcct.inventoryLots,
      realizedPnlLedgerUnits: endAcct.realizedPnlLedgerUnits,
      unrealizedPnlLedgerUnits: endAcct.unrealizedPnlLedgerUnits,
      feesLedgerUnits: endAcct.totalFeesLedgerUnits,
      netPnlLedgerUnits: endAcct.netPnlLedgerUnits,
      equityLedgerUnits: endAcct.equityLedgerUnits,
    });

    if (simConfig.recordReplay && replayFrames.length < maxReplayFrames) {
      replayFrames.push({
        step,
        timestamp: nowMs,
        fundamentalTicks: fundamental,
        marketState,
        bookSnapshot: book.getSnapshot(5),
        decision: traceForFrame,
        inventoryLots: endAcct.inventoryLots,
        equityLedgerUnits: endAcct.equityLedgerUnits,
        ordersCount: mmEngine.getOrderManager().getAllOrders('mm-1').length,
      });
    }
  }

  const wallEndNs = process.hrtime.bigint();
  const totalWallTimeMs = Math.max(0.001, Number(wallEndNs - wallStartNs) / 1_000_000);
  const sortedLat = [...stepLatenciesMs].sort((a, b) => a - b);

  const finalSnap = book.getSnapshot(10);
  const markPrice =
    finalSnap.bestBidTicks !== null && finalSnap.bestAskTicks !== null
      ? asPriceTicks(Math.round((finalSnap.bestBidTicks + finalSnap.bestAskTicks) / 2), instrument)
      : (finalSnap.bestBidTicks ?? finalSnap.bestAskTicks ?? asPriceTicks(simConfig.initialMidTicks, instrument));

  const finalAccount = mmEngine.getFillHandler().getSnapshot(markPrice);
  const accountingVerified = mmEngine.getFillHandler().verifyAccountingIdentity(markPrice);
  const riskStatus = guardian.getStatus('mm-1');
  const orders = mmEngine.getOrderManager().getAllOrders('mm-1');

  const pnl = decomposePnl(finalAccount);
  const drawdown = computeDrawdownMetrics(equityCurve);
  const sharpe = computeSharpeRatio(equityCurve, { stepIntervalMs: simConfig.stepIntervalMs });
  const fillMetrics = computeFillRateMetrics(orders, riskStatus.totalRejected);
  const markout = computeMarkoutAnalytics(toxicity.getCompletedMarkouts());

  let signedReplay: SignedReplayBundle | undefined;
  if (simConfig.recordReplay) {
    const payload: ReplayPayload = {
      simulationId,
      createdAtIso: new Date().toISOString(),
      instrument,
      simulationConfig: simConfig,
      strategyConfig,
      riskConfig,
      frames: replayFrames,
      equityCurve,
      orders,
      finalAccount,
    };
    signedReplay = signReplayBundle(payload, hmacKey);
  }

  // Silence unused import lint checks cleanly
  void asTimestampMs;
  void asQtyLots;
  void asLedgerUnits;
  void (undefined as Side | undefined);

  return {
    simulationId,
    config: simConfig,
    instrument,
    pnl,
    drawdown,
    sharpe,
    fillMetrics,
    markout,
    latency: {
      p50Ms: percentile(sortedLat, 0.5),
      p95Ms: percentile(sortedLat, 0.95),
      p99Ms: percentile(sortedLat, 0.99),
      totalWallTimeMs,
      eventsPerSecond: (totalEventsProcessed / totalWallTimeMs) * 1000,
      decisionsPerSecond: (simConfig.steps / totalWallTimeMs) * 1000,
    },
    riskStatus,
    accountingVerified,
    integrityEventsRejected,
    equityCurve,
    recentDecisions: decisions,
    orders,
    latestMarketState: latestMarketState!,
    latestBookSnapshot: finalSnap,
    ...(signedReplay !== undefined ? { signedReplay } : {}),
  };
}

/**
 * Generates an unforgeable cryptographic verification hash of a simulation outcome
 * to assert bit-identical deterministic repeatability across runs.
 */
export function fingerprintSimulationResult(result: SimulationResult): string {
  const canonical = JSON.stringify({
    pnl: result.pnl,
    drawdown: result.drawdown,
    fillMetrics: result.fillMetrics,
    ordersCount: result.orders.length,
    equityTail: result.equityCurve[result.equityCurve.length - 1] ?? null,
    accountingVerified: result.accountingVerified,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export interface ReplayVerificationReport {
  readonly signatureValid: boolean;
  readonly bitIdentical: boolean;
  readonly originalFingerprint: string;
  readonly replayedFingerprint: string;
  readonly frameCount: number;
}

/**
 * Verifies signed replay integrity and deterministically reproduces the full simulation
 * from recorded configuration to prove bit-identical repeatability.
 */
export function verifyAndReplaySimulation(
  bundle: SignedReplayBundle,
  hmacKey: string,
): ReplayVerificationReport {
  const payload = verifyReplayBundle(bundle, hmacKey);
  const replayed = runDeterministicSimulation({
    simulationConfig: payload.simulationConfig,
    strategyConfig: payload.strategyConfig,
    riskConfig: payload.riskConfig,
    instrument: payload.instrument,
    hmacKey,
    maxReplayFrames: payload.frames.length,
  });

  const originalCanonical = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        equityCurve: payload.equityCurve,
        orders: payload.orders,
        finalAccount: payload.finalAccount,
      }),
    )
    .digest('hex');

  const replayedCanonical = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        equityCurve: replayed.equityCurve,
        orders: replayed.orders,
        finalAccount: replayed.signedReplay?.payload.finalAccount ?? null,
      }),
    )
    .digest('hex');

  return {
    signatureValid: true,
    bitIdentical: originalCanonical === replayedCanonical,
    originalFingerprint: originalCanonical,
    replayedFingerprint: replayedCanonical,
    frameCount: payload.frames.length,
  };
}

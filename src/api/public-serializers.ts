import type {
  BookHealthStatus,
  DecisionTrace,
  MarketRegime,
  OrderRecord,
  OrderStatus,
  OrderType,
  Side,
  TimeInForce,
  ToxicityState,
} from '../core/types';
import type { FreshnessStatus } from '../market/market-state';
import type { BenchmarkComparisonReport } from '../metrics/benchmark';
import type { DrawdownMetrics, EquityPoint } from '../metrics/drawdown';
import type { FillRateMetrics } from '../metrics/fill-rate';
import type { MarkoutAnalytics } from '../metrics/markout';
import type { PnlDecomposition } from '../metrics/pnl';
import type { SharpeResult } from '../metrics/sharpe';
import type { OrderBookSnapshot } from '../orderbook/order-book';
import type { KillSwitchSnapshot } from '../risk/kill-switch';
import type { ScenarioType, StrategyKind } from '../simulation/scenarios';
import type { EngineStatePayload, SimulationRunStatus } from './engine-runtime';

export interface PublicInstrumentView {
  readonly symbol: string;
  readonly tickSize: number;
}

export interface PublicStrategySummary {
  readonly strategyId: string;
}

export interface PublicKillSwitchView {
  readonly active: boolean;
  readonly reason: string | null;
}

export interface PublicFillMetricsView {
  readonly totalSubmittedOrders: number;
  readonly filledOrders: number;
  readonly partialOrders: number;
  readonly cancelledOrders: number;
  readonly rejectedOrders: number;
  readonly fillRateOrders: number;
  readonly cancellationRate: number;
  readonly rejectionRate: number;
  readonly submittedQtyLots: number;
  readonly filledQtyLots: number;
  readonly fillRateQty: number;
}

export interface PublicSimulationConfigView {
  readonly scenario: ScenarioType;
  readonly strategy: StrategyKind;
  readonly steps: number;
}

export interface PublicOrderView {
  readonly orderId: string;
  readonly side: Side;
  readonly orderType: OrderType;
  readonly timeInForce: TimeInForce;
  readonly priceTicks: number;
  readonly submittedQty: number;
  readonly filledQty: number;
  readonly remainingQty: number;
  readonly status: OrderStatus;
}

export interface PublicRiskOutcomeView {
  readonly approved: boolean;
}

export interface PublicDecisionView {
  readonly decisionId: string;
  readonly bookHealth: BookHealthStatus;
  readonly midPriceTicks: number | null;
  readonly micropriceTicks: number | null;
  readonly fairValueTicks: number | null;
  readonly reservationPriceTicks: number | null;
  readonly targetSpreadTicks: number | null;
  readonly inventoryLots: number;
  readonly inventorySkewTicks: number;
  readonly imbalance: number;
  readonly volatilityTicks: number;
  readonly toxicityState: ToxicityState;
  readonly regime: MarketRegime;
  readonly proposedBidTicks: number | null;
  readonly proposedBidQty: number | null;
  readonly proposedAskTicks: number | null;
  readonly proposedAskQty: number | null;
  readonly suppressed: boolean;
  readonly action: DecisionTrace['action'];
  readonly reason: string;
  readonly riskOutcomes: readonly PublicRiskOutcomeView[];
}

export interface PublicLatencyView {
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly eventsPerSecond: number;
  readonly decisionsPerSecond: number;
}

export interface PublicRiskStatusView {
  readonly healthy: boolean;
  readonly executionConsistent: boolean;
  readonly killSwitch: PublicKillSwitchView;
  readonly reservedBidLots: number;
  readonly reservedAskLots: number;
  readonly totalApproved: number;
  readonly totalRejected: number;
  readonly rejectionCount: number;
}

export interface PublicEquityPointView {
  readonly step: number;
  readonly midPriceTicks: number | null;
  readonly inventoryLots: number;
  readonly equityLedgerUnits: number;
  readonly netPnlLedgerUnits: number;
}

export interface PublicMarketStateView {
  readonly symbol: string;
  readonly timestamp: number;
  readonly freshness: FreshnessStatus;
  readonly bookHealth: BookHealthStatus;
  readonly bestBidTicks: number | null;
  readonly bestAskTicks: number | null;
  readonly midPriceTicks: number | null;
  readonly spreadTicks: number | null;
  readonly micropriceTicks: number | null;
  readonly fairValueTicks: number | null;
  readonly bidDepthLots: number;
  readonly askDepthLots: number;
  readonly orderBookImbalance: number;
  readonly obiDelta: number;
  readonly liquidityRatio: number;
  readonly signedTradeFlowLots: number;
  readonly tradeIntensityPerSecond: number;
  readonly normalizedTradeFlow: number;
  readonly volatilityTicks: number;
  readonly volatilityRatio: number;
  readonly momentumTicks: number;
  readonly toxicityScore: number;
  readonly toxicityState: ToxicityState;
  readonly recentMarkoutTicks: number | null;
  readonly regime: MarketRegime;
}

export interface PublicBookLevelView {
  readonly priceTicks: number;
  readonly totalQtyLots: number;
  readonly orderCount: number;
}

export interface PublicOrderBookSnapshotView {
  readonly symbol: string;
  readonly bids: readonly PublicBookLevelView[];
  readonly asks: readonly PublicBookLevelView[];
  readonly bestBidTicks: number | null;
  readonly bestAskTicks: number | null;
  readonly midPriceTicks: number | null;
  readonly spreadTicks: number | null;
  readonly health: BookHealthStatus;
}

export interface PublicSimulationResultView {
  readonly simulationId: string;
  readonly config: PublicSimulationConfigView;
  readonly instrument: PublicInstrumentView;
  readonly pnl: PnlDecomposition;
  readonly drawdown: DrawdownMetrics;
  readonly sharpe: SharpeResult;
  readonly fillMetrics: PublicFillMetricsView;
  readonly markout: MarkoutAnalytics;
  readonly latency: PublicLatencyView;
  readonly riskStatus: PublicRiskStatusView;
  readonly accountingVerified: boolean;
  readonly integrityEventsRejected: number;
  readonly equityCurve: readonly PublicEquityPointView[];
  readonly recentDecisions: readonly PublicDecisionView[];
  readonly orders: readonly PublicOrderView[];
  readonly latestMarketState: PublicMarketStateView;
  readonly latestBookSnapshot: PublicOrderBookSnapshotView;
}

export interface PublicEngineStatePayload {
  readonly visibility: 'PUBLIC';
  readonly mode: 'SIMULATION';
  readonly runStatus: SimulationRunStatus;
  readonly instrument: PublicInstrumentView;
  readonly strategySummary: PublicStrategySummary;
  readonly killSwitch: PublicKillSwitchView;
  readonly result: PublicSimulationResultView;
}

export interface PublicStrategyBenchmarkStats {
  readonly strategy: StrategyKind;
  readonly sampleSize: number;
  readonly meanNetPnlTickLots: number;
  readonly stdDevNetPnlTickLots: number;
  readonly worstCaseNetPnlTickLots: number;
  readonly meanMaxDrawdownTickLots: number;
  readonly meanFillRate: number;
  readonly meanAdverseSelectionCostTickLots: number;
  readonly allAccountingVerified: boolean;
}

export interface PublicBenchmarkReport {
  readonly visibility: 'PUBLIC';
  readonly scenario: ScenarioType;
  readonly sampleSplit: 'IN_SAMPLE' | 'OUT_OF_SAMPLE';
  readonly strategies: readonly PublicStrategyBenchmarkStats[];
}

export function sanitizeKillSwitchForPublic(snap: KillSwitchSnapshot): PublicKillSwitchView {
  return Object.freeze({
    active: snap.active,
    reason: snap.active ? 'Emergency halt active' : null,
  });
}

function serializePublicDecisionReason(decision: DecisionTrace): string {
  switch (decision.action) {
    case 'CANCEL_ALL':
      if (decision.bookHealth !== 'VALID') {
        return 'Quotes withdrawn: unhealthy or stale book';
      }
      if (decision.regime === 'ABNORMAL') {
        return 'Quotes withdrawn: abnormal market regime';
      }
      if (decision.toxicityState === 'DEFENSIVE') {
        return 'Quotes withdrawn: defensive toxicity guard';
      }
      return 'Quotes withdrawn by safety guard';
    case 'SUPPRESS':
      return 'Both quote sides suppressed by inventory/toxicity guards';
    case 'QUOTE_TWO_SIDED':
      return decision.targetSpreadTicks !== null
        ? `Two-sided quote (spread ${decision.targetSpreadTicks}t, tox ${decision.toxicityState})`
        : `Two-sided quote (tox ${decision.toxicityState})`;
    case 'QUOTE_BID_ONLY':
      return `One-sided bid quote (tox ${decision.toxicityState})`;
    case 'QUOTE_ASK_ONLY':
      return `One-sided ask quote (tox ${decision.toxicityState})`;
  }
}

export function serializePublicOrder(order: OrderRecord, index: number): PublicOrderView {
  return {
    orderId: `ORD-${String(index + 1).padStart(4, '0')}`,
    side: order.side,
    orderType: order.orderType,
    timeInForce: order.timeInForce,
    priceTicks: order.priceTicks,
    submittedQty: order.submittedQty,
    filledQty: order.filledQty,
    remainingQty: order.remainingQty,
    status: order.status,
  };
}

export function serializePublicOrders(orders: readonly OrderRecord[]): readonly PublicOrderView[] {
  return orders.map((order, idx) => serializePublicOrder(order, idx));
}

export function serializePublicDecision(
  decision: DecisionTrace,
  index: number,
): PublicDecisionView {
  return {
    decisionId: `DEC-${String(index + 1).padStart(4, '0')}`,
    bookHealth: decision.bookHealth,
    midPriceTicks: decision.midPriceTicks,
    micropriceTicks: decision.micropriceTicks,
    fairValueTicks: decision.fairValueTicks,
    reservationPriceTicks: decision.reservationPriceTicks,
    targetSpreadTicks: decision.targetSpreadTicks,
    inventoryLots: decision.inventoryLots,
    inventorySkewTicks: decision.inventorySkewTicks,
    imbalance: decision.imbalance,
    volatilityTicks: decision.volatilityTicks,
    toxicityState: decision.toxicityState,
    regime: decision.regime,
    proposedBidTicks: decision.proposedBidTicks,
    proposedBidQty: decision.proposedBidQty,
    proposedAskTicks: decision.proposedAskTicks,
    proposedAskQty: decision.proposedAskQty,
    suppressed: decision.suppressed,
    action: decision.action,
    reason: serializePublicDecisionReason(decision),
    riskOutcomes: decision.riskOutcomes.map((outcome) => ({
      approved: outcome.approved,
    })),
  };
}

export function serializePublicDecisions(
  decisions: readonly DecisionTrace[],
): readonly PublicDecisionView[] {
  return decisions.map((decision, idx) => serializePublicDecision(decision, idx));
}

function serializePublicFillMetrics(m: FillRateMetrics): PublicFillMetricsView {
  return {
    totalSubmittedOrders: m.totalSubmittedOrders,
    filledOrders: m.filledOrders,
    partialOrders: m.partialOrders,
    cancelledOrders: m.cancelledOrders,
    rejectedOrders: m.rejectedOrders,
    fillRateOrders: m.fillRateOrders,
    cancellationRate: m.cancellationRate,
    rejectionRate: m.rejectionRate,
    submittedQtyLots: m.submittedQtyLots,
    filledQtyLots: m.filledQtyLots,
    fillRateQty: m.fillRateQty,
  };
}

function serializePublicOrderBook(book: OrderBookSnapshot): PublicOrderBookSnapshotView {
  return {
    symbol: book.symbol,
    bids: book.bids.map((lvl) => ({
      priceTicks: lvl.priceTicks,
      totalQtyLots: lvl.totalQtyLots,
      orderCount: lvl.orderCount,
    })),
    asks: book.asks.map((lvl) => ({
      priceTicks: lvl.priceTicks,
      totalQtyLots: lvl.totalQtyLots,
      orderCount: lvl.orderCount,
    })),
    bestBidTicks: book.bestBidTicks,
    bestAskTicks: book.bestAskTicks,
    midPriceTicks: book.midPriceTicks,
    spreadTicks: book.spreadTicks,
    health: book.health,
  };
}

function serializePublicEquityPoint(pt: EquityPoint): PublicEquityPointView {
  return {
    step: pt.step,
    midPriceTicks: pt.midPriceTicks,
    inventoryLots: pt.inventoryLots,
    equityLedgerUnits: pt.equityLedgerUnits,
    netPnlLedgerUnits: pt.netPnlLedgerUnits,
  };
}

export function serializePublicOrdersPayload(
  orders: readonly OrderRecord[],
  fillMetrics: FillRateMetrics,
): {
  readonly orders: readonly PublicOrderView[];
  readonly fillMetrics: PublicFillMetricsView;
} {
  return {
    orders: serializePublicOrders(orders),
    fillMetrics: serializePublicFillMetrics(fillMetrics),
  };
}

export function serializePublicDecisionsPayload(decisions: readonly DecisionTrace[]): {
  readonly decisions: readonly PublicDecisionView[];
} {
  return {
    decisions: serializePublicDecisions(decisions),
  };
}

export function serializePublicBenchmarkReport(
  report: BenchmarkComparisonReport | null,
): PublicBenchmarkReport | null {
  if (report === null) {
    return null;
  }
  return {
    visibility: 'PUBLIC',
    scenario: report.scenario,
    sampleSplit: report.sampleSplit,
    strategies: report.strategies.map((s) => ({
      strategy: s.strategy,
      sampleSize: s.sampleSize,
      meanNetPnlTickLots: s.meanNetPnlTickLots,
      stdDevNetPnlTickLots: s.stdDevNetPnlTickLots,
      worstCaseNetPnlTickLots: s.worstCaseNetPnlTickLots,
      meanMaxDrawdownTickLots: s.meanMaxDrawdownTickLots,
      meanFillRate: s.meanFillRate,
      meanAdverseSelectionCostTickLots: s.meanAdverseSelectionCostTickLots,
      allAccountingVerified: s.allAccountingVerified,
    })),
  };
}

/**
 * Constructs an explicitly allowlisted public read-only overview payload.
 * Never spreads or forwards internal StrategyConfig, ProtectedRiskConfig,
 * OrderRecord, DecisionTrace, KillSwitchSnapshot, or RiskGuardianStatus objects.
 */
export function serializePublicOverviewPayload(
  payload: EngineStatePayload,
): PublicEngineStatePayload {
  const r = payload.result;
  const m = r.latestMarketState;
  const publicInstrument: PublicInstrumentView = {
    symbol: payload.instrument.symbol,
    tickSize: payload.instrument.tickSize,
  };

  return {
    visibility: 'PUBLIC',
    mode: payload.mode,
    runStatus: payload.runStatus,
    instrument: publicInstrument,
    strategySummary: {
      strategyId: payload.strategyConfig.strategyId,
    },
    killSwitch: sanitizeKillSwitchForPublic(payload.killSwitch),
    result: {
      simulationId: `sim-${r.config.scenario}-${r.config.strategy}`,
      config: {
        scenario: r.config.scenario,
        strategy: r.config.strategy,
        steps: r.config.steps,
      },
      instrument: {
        symbol: r.instrument.symbol,
        tickSize: r.instrument.tickSize,
      },
      pnl: {
        realizedPnlTickLots: r.pnl.realizedPnlTickLots,
        unrealizedPnlTickLots: r.pnl.unrealizedPnlTickLots,
        feesAndRebatesTickLots: r.pnl.feesAndRebatesTickLots,
        netPnlTickLots: r.pnl.netPnlTickLots,
        spreadCaptureTickLots: r.pnl.spreadCaptureTickLots,
      },
      drawdown: {
        maxDrawdownLedgerUnits: r.drawdown.maxDrawdownLedgerUnits,
        peakEquityLedgerUnits: r.drawdown.peakEquityLedgerUnits,
        currentDrawdownLedgerUnits: r.drawdown.currentDrawdownLedgerUnits,
      },
      sharpe: {
        sharpeRatio: r.sharpe.sharpeRatio,
        sampleCount: r.sharpe.sampleCount,
        meanStepReturnLedgerUnits: r.sharpe.meanStepReturnLedgerUnits,
        stdDevStepReturnLedgerUnits: r.sharpe.stdDevStepReturnLedgerUnits,
        annualizationFactor: r.sharpe.annualizationFactor,
        note: r.sharpe.note,
      },
      fillMetrics: serializePublicFillMetrics(r.fillMetrics),
      markout: {
        totalEvaluated: r.markout.totalEvaluated,
        overallWeightedMarkoutTicks: r.markout.overallWeightedMarkoutTicks,
        adverseSelectionCostTicksLots: r.markout.adverseSelectionCostTicksLots,
        byHorizon: r.markout.byHorizon.map((h) => ({
          horizonSteps: h.horizonSteps,
          sampleCount: h.sampleCount,
          meanMarkoutTicks: h.meanMarkoutTicks,
          adverseSelectionCount: h.adverseSelectionCount,
        })),
      },
      latency: {
        p50Ms: r.latency.p50Ms,
        p95Ms: r.latency.p95Ms,
        p99Ms: r.latency.p99Ms,
        eventsPerSecond: r.latency.eventsPerSecond,
        decisionsPerSecond: r.latency.decisionsPerSecond,
      },
      riskStatus: {
        healthy: r.riskStatus.healthy,
        executionConsistent: r.riskStatus.executionConsistent,
        killSwitch: sanitizeKillSwitchForPublic(r.riskStatus.killSwitch),
        reservedBidLots: r.riskStatus.reservedBidLots,
        reservedAskLots: r.riskStatus.reservedAskLots,
        totalApproved: r.riskStatus.totalApproved,
        totalRejected: r.riskStatus.totalRejected,
        rejectionCount: r.riskStatus.recentRejections.length,
      },
      accountingVerified: r.accountingVerified,
      integrityEventsRejected: r.integrityEventsRejected,
      equityCurve: r.equityCurve.map(serializePublicEquityPoint),
      recentDecisions: serializePublicDecisions(r.recentDecisions),
      orders: serializePublicOrders(r.orders),
      latestMarketState: {
        symbol: m.symbol,
        timestamp: m.timestamp,
        freshness: m.freshness,
        bookHealth: m.bookHealth,
        bestBidTicks: m.bestBidTicks,
        bestAskTicks: m.bestAskTicks,
        midPriceTicks: m.midPriceTicks,
        spreadTicks: m.spreadTicks,
        micropriceTicks: m.micropriceTicks,
        fairValueTicks: m.fairValueTicks,
        bidDepthLots: m.bidDepthLots,
        askDepthLots: m.askDepthLots,
        orderBookImbalance: m.orderBookImbalance,
        obiDelta: m.obiDelta,
        liquidityRatio: m.liquidityRatio,
        signedTradeFlowLots: m.signedTradeFlowLots,
        tradeIntensityPerSecond: m.tradeIntensityPerSecond,
        normalizedTradeFlow: m.normalizedTradeFlow,
        volatilityTicks: m.volatilityTicks,
        volatilityRatio: m.volatilityRatio,
        momentumTicks: m.momentumTicks,
        toxicityScore: m.toxicityScore,
        toxicityState: m.toxicityState,
        recentMarkoutTicks: m.recentMarkoutTicks,
        regime: m.regime,
      },
      latestBookSnapshot: serializePublicOrderBook(r.latestBookSnapshot),
    },
  };
}

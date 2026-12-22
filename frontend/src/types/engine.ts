export type UserRole = 'Administrator' | 'Operator' | 'Analyst' | 'Viewer';

export interface AuthSessionState {
  user: {
    userId: string;
    username: string;
    role: UserRole;
  };
  permissions: string[];
  csrfToken: string;
  expiresAtMs: number;
}

export interface InstrumentSpec {
  symbol: string;
  tickSize: number;
  lotSize?: number;
  priceDecimals?: number;
  qtyDecimals?: number;
  makerFeeBps?: number;
  takerFeeBps?: number;
  maxPriceTicks?: number;
  maxQtyLots?: number;
}

export interface StrategyConfig {
  strategyId: string;
  baseHalfSpreadTicks: number;
  minSpreadTicks: number;
  maxSpreadTicks: number;
  defaultQuoteSizeLots: number;
  riskAversionGamma: number;
  timeHorizonSteps: number;
  volatilitySpreadMultiplier: number;
  imbalanceWeight: number;
  toxicityCautionThreshold: number;
  toxicityDefensiveThreshold: number;
  toxicityHysteresisExitRatio: number;
}

export interface ProtectedRiskConfig {
  maxInventoryLots: number;
  maxOrderQtyLots: number;
  maxOrderNotionalTickLots: number;
  maxOutstandingOrders: number;
  maxSessionLossLedgerUnits: number;
  maxDrawdownLedgerUnits: number;
  maxOrdersPerWindow: number;
  orderRateWindowMs: number;
  maxMarketDataStaleMs: number;
}

export interface BookLevelView {
  priceTicks: number;
  totalQtyLots: number;
  orderCount: number;
}

export interface OrderBookSnapshot {
  symbol: string;
  bids: BookLevelView[];
  asks: BookLevelView[];
  bestBidTicks: number | null;
  bestAskTicks: number | null;
  midPriceTicks: number | null;
  spreadTicks: number | null;
  health: string;
}

export interface MarketStateSnapshot {
  symbol: string;
  timestamp: number;
  sequence?: number;
  freshness: 'FRESH' | 'STALE' | 'DISCONNECTED' | 'INVALID';
  bookHealth: string;
  bestBidTicks: number | null;
  bestAskTicks: number | null;
  midPriceTicks: number | null;
  spreadTicks: number | null;
  micropriceTicks: number | null;
  fairValueTicks: number | null;
  bidDepthLots: number;
  askDepthLots: number;
  orderBookImbalance: number;
  obiDelta: number;
  liquidityRatio: number;
  signedTradeFlowLots: number;
  tradeIntensityPerSecond: number;
  normalizedTradeFlow: number;
  volatilityTicks: number;
  varianceTicksSq?: number;
  volatilityRatio: number;
  volatilityWarmedUp?: boolean;
  momentumTicks: number;
  toxicityScore: number;
  toxicityState: 'NORMAL' | 'CAUTION' | 'DEFENSIVE';
  recentMarkoutTicks: number | null;
  regime: 'NORMAL' | 'TRENDING' | 'HIGH_VOLATILITY' | 'LOW_LIQUIDITY' | 'ABNORMAL';
}

export interface EquityPoint {
  step: number;
  timestamp?: number;
  midPriceTicks: number | null;
  inventoryLots: number;
  realizedPnlLedgerUnits?: number;
  unrealizedPnlLedgerUnits?: number;
  feesLedgerUnits?: number;
  netPnlLedgerUnits: number;
  equityLedgerUnits: number;
}

export interface DecisionTrace {
  decisionId: string;
  timestamp?: number;
  sequence?: number;
  strategyId?: string;
  bookHealth: string;
  midPriceTicks: number | null;
  micropriceTicks: number | null;
  fairValueTicks: number | null;
  reservationPriceTicks: number | null;
  targetSpreadTicks: number | null;
  inventoryLots: number;
  inventorySkewTicks: number;
  imbalance: number;
  volatilityTicks: number;
  toxicityState: string;
  regime: string;
  proposedBidTicks: number | null;
  proposedBidQty: number | null;
  proposedAskTicks: number | null;
  proposedAskQty: number | null;
  suppressed: boolean;
  action: string;
  reason: string;
  riskOutcomes: Array<{ approved: boolean; reasons?: string[]; reservationId?: string }>;
}

export interface OrderRecord {
  orderId: string;
  clientOrderId?: string;
  ownerId?: string;
  symbol?: string;
  side: 'BID' | 'ASK';
  orderType: string;
  timeInForce: string;
  priceTicks: number;
  submittedQty: number;
  filledQty: number;
  remainingQty: number;
  status: 'PENDING_NEW' | 'OPEN' | 'PARTIAL' | 'FILLED' | 'CANCELLED' | 'REJECTED';
  createdAt?: number;
  updatedAt?: number;
  sequence?: number;
  decisionId?: string;
}

export interface KillSwitchSnapshot {
  active: boolean;
  reason: string | null;
  activatedAt?: number | null;
  activatedBy?: string | null;
  resetAt?: number | null;
  resetBy?: string | null;
  activationCount?: number;
}

export interface SimulationResult {
  simulationId: string;
  config: {
    scenario: string;
    strategy: string;
    seed?: number | string;
    steps: number;
    stepIntervalMs?: number;
    volatilityScale?: number;
    liquidityScale?: number;
    adversaryIntensity?: number;
    directionalDriftTicks?: number;
    softMaxInventoryLots?: number;
  };
  instrument: InstrumentSpec;
  pnl: {
    realizedPnlTickLots: number;
    unrealizedPnlTickLots: number;
    feesAndRebatesTickLots: number;
    netPnlTickLots: number;
    spreadCaptureTickLots: number;
  };
  drawdown: {
    maxDrawdownLedgerUnits: number;
    peakEquityLedgerUnits: number;
    currentDrawdownLedgerUnits: number;
  };
  sharpe: {
    sharpeRatio: number | null;
    sampleCount: number;
    meanStepReturnLedgerUnits: number;
    stdDevStepReturnLedgerUnits: number;
    annualizationFactor: number;
    note: string;
  };
  fillMetrics: {
    totalSubmittedOrders: number;
    filledOrders: number;
    partialOrders: number;
    cancelledOrders: number;
    rejectedOrders: number;
    fillRateOrders: number;
    cancellationRate: number;
    rejectionRate: number;
    submittedQtyLots: number;
    filledQtyLots: number;
    fillRateQty: number;
  };
  markout: {
    totalEvaluated: number;
    overallWeightedMarkoutTicks: number | null;
    adverseSelectionCostTicksLots: number;
    byHorizon: Array<{
      horizonSteps: number;
      sampleCount: number;
      meanMarkoutTicks: number;
      adverseSelectionCount: number;
    }>;
  };
  latency: {
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    totalWallTimeMs?: number;
    eventsPerSecond: number;
    decisionsPerSecond: number;
  };
  riskStatus: {
    healthy: boolean;
    executionConsistent: boolean;
    killSwitch: KillSwitchSnapshot;
    protectedConfig?: ProtectedRiskConfig;
    activeReservationsCount?: number;
    uncertainReservationsCount?: number;
    reservedBidLots: number;
    reservedAskLots: number;
    peakEquityLedgerUnits?: number;
    totalApproved: number;
    totalRejected: number;
    rejectionCount?: number;
    recentRejections?: Array<{ timestamp: number; reasons: string[] }>;
  };
  accountingVerified: boolean;
  integrityEventsRejected: number;
  equityCurve: EquityPoint[];
  recentDecisions: DecisionTrace[];
  orders: OrderRecord[];
  latestMarketState: MarketStateSnapshot;
  latestBookSnapshot: OrderBookSnapshot;
}

export interface EngineStatePayload {
  visibility?: 'PUBLIC' | 'AUTHENTICATED';
  mode: 'SIMULATION';
  runStatus: 'STOPPED' | 'RUNNING' | 'COMPLETED';
  activeSimulationsCount?: number;
  instrument: InstrumentSpec;
  strategySummary?: { strategyId: string };
  strategyConfig?: StrategyConfig;
  riskConfig?: ProtectedRiskConfig;
  killSwitch: KillSwitchSnapshot;
  result: SimulationResult;
  liveStepCursor?: number;
}

export interface BenchmarkComparisonReport {
  visibility?: 'PUBLIC' | 'AUTHENTICATED';
  scenario: string;
  sampleSplit: 'IN_SAMPLE' | 'OUT_OF_SAMPLE';
  seeds?: number[];
  stepsPerRun?: number;
  warmupRuns?: number;
  strategies: Array<{
    strategy: string;
    sampleSize: number;
    meanNetPnlTickLots: number;
    stdDevNetPnlTickLots: number;
    worstCaseNetPnlTickLots: number;
    meanMaxDrawdownTickLots: number;
    meanFillRate: number;
    meanAdverseSelectionCostTickLots: number;
    meanDecisionsPerSec?: number;
    meanP95LatencyMs?: number;
    allAccountingVerified: boolean;
  }>;
}

export interface FailureLabRunReport {
  executedAtIso: string;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  auditChainValid: boolean;
  cases: Array<{
    id: string;
    name: string;
    category: string;
    injectedFailure: string;
    expectedBehavior: string;
    actualResult: string;
    controlInvolved: string;
    stateConsistent: boolean;
    auditSeq: number;
    auditHash: string;
    passed: boolean;
  }>;
}

export interface SecurityStatusPayload {
  authHealth: string;
  failedLoginAttempts: number;
  activeSessions: Array<{
    sessionId: string;
    userId: string;
    username: string;
    role: UserRole;
    createdAtMs: number;
    expiresAtMs: number;
    lastActivityAtMs: number;
    revoked: boolean;
  }>;
  auditChainVerification: { valid: boolean; brokenAtSeq?: number };
  auditCount: number;
  recentAuditEvents: Array<{
    seq: number;
    timestamp: string;
    actorId: string;
    actorRole: string;
    action: string;
    resource: string;
    result: string;
    reason: string;
    correlationId: string;
    hash: string;
  }>;
  killSwitch: KillSwitchSnapshot;
  riskGuardianHealthy: boolean;
  latestFailureLab: FailureLabRunReport | null;
}

export interface ReplayFrame {
  step: number;
  timestamp: number;
  fundamentalTicks: number;
  marketState: MarketStateSnapshot;
  bookSnapshot: OrderBookSnapshot;
  decision: DecisionTrace | null;
  inventoryLots: number;
  equityLedgerUnits: number;
  ordersCount: number;
}

export interface SignedReplayBundle {
  schemaVersion: 1;
  hmacSha256: string;
  payload: {
    simulationId: string;
    createdAtIso: string;
    instrument: InstrumentSpec;
    frames: ReplayFrame[];
    finalAccount: {
      inventoryLots: number;
      netPnlLedgerUnits: number;
      totalFeesLedgerUnits: number;
      fillCount: number;
    };
  };
}

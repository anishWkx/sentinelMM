/**
 * Branded integer financial primitives to prevent unvalidated floats or
 * mismatched units from crossing module boundaries.
 */
declare const BrandSymbol: unique symbol;
export type Branded<T, B extends string> = T & { readonly [BrandSymbol]: B };

/** Integer number of price ticks (strictly positive for valid prices). */
export type PriceTicks = Branded<number, 'PriceTicks'>;

/** Integer number of quantity lots (strictly positive for order quantities, signed for net inventory). */
export type QtyLots = Branded<number, 'QtyLots'>;

/** Signed integer inventory in lots. */
export type SignedLots = Branded<number, 'SignedLots'>;

/**
 * Cash and PnL accounting unit = 1/10,000 of 1 tick-lot.
 * Scaling by FEE_BPS_DENOMINATOR (10,000) keeps basis-point fee/rebate
 * calculations exact in safe integers with zero floating-point drift.
 */
export type LedgerUnits = Branded<number, 'LedgerUnits'>;

/** Monotonic integer millisecond timestamp. */
export type TimestampMs = Branded<number, 'TimestampMs'>;

/** Monotonic sequence number for market events / order priority. */
export type SequenceNumber = Branded<number, 'SequenceNumber'>;

export type Side = 'BID' | 'ASK';

export type OrderType = 'LIMIT' | 'MARKETABLE_LIMIT';

export type TimeInForce = 'GTC' | 'IOC';

export type OrderStatus =
  | 'PENDING_NEW'
  | 'OPEN'
  | 'PARTIAL'
  | 'FILLED'
  | 'CANCELLED'
  | 'REJECTED';

export type BookHealthStatus =
  | 'VALID'
  | 'EMPTY'
  | 'ONE_SIDED'
  | 'LOCKED'
  | 'CROSSED'
  | 'STALE'
  | 'INVALID';

export type MarketRegime =
  | 'NORMAL'
  | 'TRENDING'
  | 'HIGH_VOLATILITY'
  | 'LOW_LIQUIDITY'
  | 'ABNORMAL';

export type ToxicityState = 'NORMAL' | 'CAUTION' | 'DEFENSIVE';

export type UserRole = 'Administrator' | 'Operator' | 'Analyst' | 'Viewer';

export type Permission =
  | 'system:read'
  | 'analytics:read'
  | 'strategy:configure'
  | 'simulation:control'
  | 'risk:configure'
  | 'users:manage'
  | 'killswitch:activate'
  | 'killswitch:reset'
  | 'security:read'
  | 'failurelab:run';

export interface InstrumentSpec {
  readonly symbol: string;
  /** Decimal size of 1 price tick (e.g. 0.01). */
  readonly tickSize: number;
  /** Decimal size of 1 quantity lot (e.g. 1 or 0.01). */
  readonly lotSize: number;
  /** Decimal places for deterministic price formatting. */
  readonly priceDecimals: number;
  /** Decimal places for deterministic quantity formatting. */
  readonly qtyDecimals: number;
  /** Maker fee in integer basis points (negative = rebate). */
  readonly makerFeeBps: number;
  /** Taker fee in integer basis points (must be >= 0). */
  readonly takerFeeBps: number;
  /** Hard ceiling on single price in ticks to prevent numeric overflow. */
  readonly maxPriceTicks: PriceTicks;
  /** Hard ceiling on single order quantity in lots. */
  readonly maxQtyLots: QtyLots;
}

export interface OrderIntent {
  readonly clientOrderId: string;
  readonly symbol: string;
  readonly side: Side;
  readonly orderType: OrderType;
  readonly timeInForce: TimeInForce;
  readonly priceTicks: PriceTicks;
  readonly qtyLots: QtyLots;
  readonly createdAt: TimestampMs;
  readonly decisionId: string;
}

export interface OrderRecord {
  readonly orderId: string;
  readonly clientOrderId: string;
  readonly ownerId: string;
  readonly symbol: string;
  readonly side: Side;
  readonly orderType: OrderType;
  readonly timeInForce: TimeInForce;
  readonly priceTicks: PriceTicks;
  readonly submittedQty: QtyLots;
  readonly filledQty: QtyLots;
  readonly remainingQty: QtyLots;
  readonly status: OrderStatus;
  readonly createdAt: TimestampMs;
  readonly updatedAt: TimestampMs;
  readonly sequence: SequenceNumber;
  readonly decisionId?: string;
}

export interface ExecutionReport {
  readonly execId: string;
  readonly orderId: string;
  readonly clientOrderId: string;
  readonly symbol: string;
  readonly side: Side;
  readonly fillPriceTicks: PriceTicks;
  readonly fillQty: QtyLots;
  readonly remainingQty: QtyLots;
  readonly liquidityRole: 'MAKER' | 'TAKER';
  /** Fee in LedgerUnits (positive = cost, negative = rebate). */
  readonly feeLedgerUnits: LedgerUnits;
  readonly timestamp: TimestampMs;
  readonly sequence: SequenceNumber;
}

export interface RiskCheckOutcome {
  readonly approved: boolean;
  readonly reasons: readonly string[];
  readonly reservationId?: string;
  readonly checkedAt: TimestampMs;
}

export interface DecisionTrace {
  readonly decisionId: string;
  readonly timestamp: TimestampMs;
  readonly sequence: SequenceNumber;
  readonly strategyId: string;
  readonly bookHealth: BookHealthStatus;
  readonly midPriceTicks: number | null;
  readonly micropriceTicks: number | null;
  readonly fairValueTicks: number | null;
  readonly reservationPriceTicks: number | null;
  readonly targetSpreadTicks: number | null;
  readonly inventoryLots: SignedLots;
  readonly inventorySkewTicks: number;
  readonly imbalance: number;
  readonly volatilityTicks: number;
  readonly toxicityState: ToxicityState;
  readonly regime: MarketRegime;
  readonly proposedBidTicks: PriceTicks | null;
  readonly proposedBidQty: QtyLots | null;
  readonly proposedAskTicks: PriceTicks | null;
  readonly proposedAskQty: QtyLots | null;
  readonly suppressed: boolean;
  readonly action: 'QUOTE_TWO_SIDED' | 'QUOTE_BID_ONLY' | 'QUOTE_ASK_ONLY' | 'SUPPRESS' | 'CANCEL_ALL';
  readonly reason: string;
  readonly riskOutcomes: readonly RiskCheckOutcome[];
}

export interface AuditEvent {
  readonly seq: number;
  readonly timestamp: string;
  readonly actorId: string;
  readonly actorRole: UserRole | 'SYSTEM';
  readonly action: string;
  readonly resource: string;
  readonly result: 'ALLOW' | 'DENY' | 'INFO' | 'ERROR';
  readonly reason: string;
  readonly correlationId: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly prevHash: string;
  readonly hash: string;
}

import type {
  ExecutionReport,
  OrderIntent,
  OrderRecord,
  Side,
  TimestampMs,
} from '../core/types';
import type { CancellationSummary } from './cancellation';
import type { AccountSnapshot } from './fill-handler';
import type { FillHandler } from './fill-handler';
import type { OrderManager } from './order-manager';
import type { VenueReconciliationStatus } from './venue-adapter';

declare const AuthTokenOpaqueBrand: unique symbol;

export type AuthorizationLifecycleState =
  | 'ISSUED'
  | 'CLAIMED'
  | 'SUBMITTED'
  | 'ACCEPTED'
  | 'REJECTED'
  | 'TERMINAL'
  | 'EXPIRED'
  | 'FAILED_BEFORE_SUBMISSION'
  | 'UNCERTAIN';

/**
 * Opaque single-use authorization handle issued solely by the trusted RiskGuardian
 * capability boundary. Properties are read-only metadata; trusted truth lives inside
 * RiskGuardian's private WeakMap grant store.
 */
export interface ExecutionAuthorization {
  readonly [AuthTokenOpaqueBrand]: true;
  readonly reservationId: string;
  readonly ownerId: string;
  readonly engineId: string;
  readonly intent: OrderIntent;
  readonly issuedAt: TimestampMs;
  readonly expiresAt: TimestampMs;
}

export interface ExecutionHooks {
  onOrderTerminalOrPartial?: (order: OrderRecord, reservationId?: string) => void;
  onFill?: (report: ExecutionReport) => void;
  onBeforeOrderRegistration?: (intent: OrderIntent, reservationId: string) => void;
  onBeforeVenueSubmit?: (order: OrderRecord, reservationId: string) => void;
}

export interface SubmitOrderResult {
  readonly accepted: boolean;
  readonly order: OrderRecord;
  readonly ownFills: readonly ExecutionReport[];
  readonly rejectionReason?: string;
}

export interface ReconcileOrderResult {
  readonly reconciled: boolean;
  readonly lookupStatus: VenueReconciliationStatus;
  readonly order?: OrderRecord;
  readonly stateChanged: boolean;
  readonly reason?: string;
}

/**
 * Public behavioral contract for a RiskGuardian-bound execution engine.
 * Intentionally exposes NO concrete class constructor and NO gate-injection
 * interfaces; executable instances may only be created by RiskGuardian.
 */
export interface ExecutionEngine {
  getEngineId(): string;
  getUncertainClientOrderIds(): readonly string[];
  submitAuthorizedOrder(
    auth: ExecutionAuthorization,
    callerTimestamp?: TimestampMs,
  ): SubmitOrderResult;
  reconcileOrder(clientOrderId: string, callerTimestamp?: TimestampMs): ReconcileOrderResult;
  reconcileUncertainOrders(callerTimestamp?: TimestampMs): readonly ReconcileOrderResult[];
  ingestExternalMatchOutcome(makerFills: readonly ExecutionReport[]): readonly ExecutionReport[];
  ingestExecutionReport(report: ExecutionReport): boolean;
  cancelOrder(orderId: string, timestamp: TimestampMs): boolean;
  cancelAllActiveOrders(timestamp: TimestampMs, side?: Side): CancellationSummary;
  getAccountSnapshot(): AccountSnapshot;
  getOrderManager(): OrderManager;
  getFillHandler(): FillHandler;
}

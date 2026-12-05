import type { Clock } from '../core/clock';
import {
  ProtectedRiskConfigSchema,
  type ProtectedRiskConfig,
} from '../core/config';
import { AuthorizationError, ConfigurationError, ExecutionError, ValidationError } from '../core/errors';
import { asLedgerUnits, asTimestampMs } from '../core/precision';
import type {
  ExecutionReport,
  InstrumentSpec,
  LedgerUnits,
  OrderIntent,
  OrderRecord,
  PriceTicks,
  RiskCheckOutcome,
  Side,
  SignedLots,
  TimestampMs,
  UserRole,
} from '../core/types';
import { cancelAllOwnerOrders, cancelOrderThroughVenue, type CancellationSummary } from '../execution/cancellation';
import type {
  AuthorizationLifecycleState,
  ExecutionAuthorization,
  ExecutionEngine,
  ExecutionHooks,
  ReconcileOrderResult,
  SubmitOrderResult,
} from '../execution/execution-engine';
import { FillHandler, type AccountSnapshot } from '../execution/fill-handler';
import { OrderManager, isTerminalOrderStatus, isValidOrderTransition } from '../execution/order-manager';
import type { MatchOutcome, MatchSubmission } from '../orderbook/matching-engine';
import type { VenueAdapter, VenueOrderReconciliation } from '../execution/venue-adapter';
import type { MarketStateSnapshot } from '../market/market-state';
import { KillSwitch, type KillSwitchSnapshot } from './kill-switch';
import { runPreTradeChecks } from './pre-trade-check';

const DEFAULT_EXPIRY_CLEANUP_BATCH = 64;
const MAX_LIFECYCLE_HISTORY = 5000;

/**
 * Unexported module-private capability secret certifying that a runtime
 * `ExecutionEngine` was constructed exclusively by a trusted `RiskGuardian`.
 */
const GUARDIAN_CONSTRUCT_CAP = Symbol('GuardianExecutionEngineCapability');

interface VerifiedExecutionGrant {
  readonly reservationId: string;
  readonly ownerId: string;
  readonly engineId: string;
  readonly intent: OrderIntent;
  readonly issuedAt: TimestampMs;
  readonly expiresAt: TimestampMs;
}

type ConsumeAuthorizationOutcome =
  | {
      readonly ok: true;
      readonly grant: VerifiedExecutionGrant;
      readonly trustedNowMs: TimestampMs;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

type TrustedClockReadResult =
  | {
      readonly ok: true;
      readonly nowMs: TimestampMs;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

interface InternalEngineCapabilities {
  readonly consumeAuthorization: (
    token: ExecutionAuthorization,
    callerTimestamp?: TimestampMs,
  ) => ConsumeAuthorizationOutcome;
  readonly readTrustedTime: (callerTimestamp?: TimestampMs) => TrustedClockReadResult;
  readonly markSubmitted: (reservationId: string, orderId: string, clientOrderId: string) => void;
  readonly reportFailedBeforeSubmission: (reservationId: string, reason: string) => void;
  readonly reportDefiniteRejection: (reservationId: string, orderId: string, reason?: string) => void;
  readonly completeVenueSync: (reservationId: string, order: OrderRecord) => void;
  readonly markSubmissionUncertain: (
    reservationId: string,
    orderId: string,
    clientOrderId: string,
    reason: string,
  ) => void;
  readonly syncActiveOrder: (order: OrderRecord) => void;
  readonly reconcileReservation: (
    reservationId: string | undefined,
    order: OrderRecord,
    targetState: 'ACCEPTED' | 'REJECTED' | 'TERMINAL',
  ) => void;
}

function isDefiniteVenueRejectionError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  return (err as { readonly isDefiniteRejection?: unknown }).isDefiniteRejection === true;
}

/**
 * Non-exported execution engine implementation. Can ONLY be instantiated by
 * `RiskGuardian.createExecutionEngine()` using `GUARDIAN_CONSTRUCT_CAP` and
 * guardian-bound private closures. Invoking `new (engine.constructor)(...)`
 * without the module-private Symbol fails immediately.
 */
class GuardianBoundExecutionEngine implements ExecutionEngine {
  readonly #caps: InternalEngineCapabilities;
  private readonly ownerId: string;
  private readonly engineId: string;
  private readonly venue: VenueAdapter;
  private readonly orderManager = new OrderManager();
  private readonly fillHandler = new FillHandler();
  private readonly hooks: ExecutionHooks;
  private readonly reservationIdByOrderId = new Map<string, string>();
  private readonly uncertainClientOrderIds = new Set<string>();
  private orderSeq = 0;
  private lastKnownMarkTicks: PriceTicks | null = null;

  public constructor(
    constructSecret: symbol,
    ownerId: string,
    engineId: string,
    venue: VenueAdapter,
    caps: InternalEngineCapabilities,
    hooks: ExecutionHooks,
  ) {
    if (constructSecret !== GUARDIAN_CONSTRUCT_CAP) {
      throw new ExecutionError(
        'UNAUTHORIZED_CONSTRUCTION',
        'ExecutionEngine can only be constructed by an owning RiskGuardian',
      );
    }
    this.ownerId = ownerId;
    this.engineId = engineId;
    this.venue = venue;
    this.#caps = caps;
    this.hooks = hooks;
  }

  public getEngineId(): string {
    return this.engineId;
  }

  public getUncertainClientOrderIds(): readonly string[] {
    return [...this.uncertainClientOrderIds];
  }

  public submitAuthorizedOrder(
    auth: ExecutionAuthorization,
    callerTimestamp?: TimestampMs,
  ): SubmitOrderResult {
    const consumed = this.#caps.consumeAuthorization(auth, callerTimestamp);
    if (!consumed.ok) {
      throw new ExecutionError('UNAUTHORIZED_EXECUTION', consumed.reason);
    }

    const { grant, trustedNowMs } = consumed;
    const intent = grant.intent;
    let orderId: string | undefined;
    let registered = false;
    let submission: MatchSubmission;

    // Phase 1 (D1-D3): Failures before invoking venue.submitOrder cannot create venue exposure.
    try {
      this.hooks.onBeforeOrderRegistration?.(intent, grant.reservationId);

      this.orderSeq += 1;
      orderId = `${this.ownerId}-ord-${this.orderSeq}`;
      const pendingOrder = this.orderManager.registerPending(intent, this.ownerId, orderId);
      registered = true;
      this.reservationIdByOrderId.set(orderId, grant.reservationId);

      this.hooks.onBeforeVenueSubmit?.(pendingOrder, grant.reservationId);

      submission = {
        orderId,
        clientOrderId: intent.clientOrderId,
        ownerId: this.ownerId,
        symbol: intent.symbol,
        side: intent.side,
        orderType: intent.orderType,
        timeInForce: intent.timeInForce,
        priceTicks: intent.priceTicks,
        qtyLots: intent.qtyLots,
        timestamp: intent.createdAt,
        decisionId: intent.decisionId,
      };
    } catch (preSubmitErr) {
      if (registered && orderId !== undefined) {
        try {
          const current = this.orderManager.getOrder(orderId);
          if (current !== undefined && !isTerminalOrderStatus(current.status)) {
            this.orderManager.transitionStatus(orderId, 'REJECTED', trustedNowMs);
          }
        } catch {
          // Preserve primary failure reason cleanly
        }
      }
      const reason =
        preSubmitErr instanceof Error ? preSubmitErr.message : 'Pre-submission execution failure';
      this.#caps.reportFailedBeforeSubmission(grant.reservationId, reason);
      throw preSubmitErr;
    }

    // Phase 2 (D4/D5): Mark SUBMITTED before crossing venue boundary.
    this.#caps.markSubmitted(grant.reservationId, orderId, intent.clientOrderId);

    let outcome: MatchOutcome;
    try {
      outcome = this.venue.submitOrder(submission);
    } catch (venueErr) {
      const reason = venueErr instanceof Error ? venueErr.message : 'Venue submission error';
      if (isDefiniteVenueRejectionError(venueErr)) {
        const rejected = this.orderManager.transitionStatus(orderId, 'REJECTED', trustedNowMs);
        this.#caps.reportDefiniteRejection(grant.reservationId, orderId, reason);
        this.hooks.onOrderTerminalOrPartial?.(rejected, grant.reservationId);
        throw venueErr instanceof ExecutionError
          ? venueErr
          : new ExecutionError('VENUE_ORDER_REJECTED', reason);
      }

      // Ambiguous venue exception: fail closed, keep local PENDING_NEW and retain exposure.
      this.uncertainClientOrderIds.add(intent.clientOrderId);
      this.#caps.markSubmissionUncertain(
        grant.reservationId,
        orderId,
        intent.clientOrderId,
        reason,
      );
      throw new ExecutionError(
        'EXECUTION_OUTCOME_UNCERTAIN',
        `Venue submission outcome uncertain for ${intent.clientOrderId}: ${reason}`,
        { orderId, clientOrderId: intent.clientOrderId, reservationId: grant.reservationId },
      );
    }

    // Phase 3: Classify outcome and synchronize local order + fill state (D4 vs D6).
    const isDefiniteRejectOutcome =
      !outcome.accepted &&
      outcome.order.status === 'REJECTED' &&
      outcome.takerFills.length === 0 &&
      outcome.makerFills.length === 0;
    const isValidAcceptOutcome =
      outcome.accepted &&
      outcome.order.clientOrderId === intent.clientOrderId &&
      outcome.order.orderId === orderId;

    if (!isDefiniteRejectOutcome && !isValidAcceptOutcome) {
      this.uncertainClientOrderIds.add(intent.clientOrderId);
      this.#caps.markSubmissionUncertain(
        grant.reservationId,
        orderId,
        intent.clientOrderId,
        'Inconsistent or ambiguous venue MatchOutcome',
      );
      throw new ExecutionError(
        'EXECUTION_OUTCOME_UNCERTAIN',
        `Inconsistent venue outcome for ${intent.clientOrderId}`,
        { orderId, clientOrderId: intent.clientOrderId, reservationId: grant.reservationId },
      );
    }

    if (isDefiniteRejectOutcome) {
      try {
        const rejected = this.orderManager.transitionStatus(orderId, 'REJECTED', trustedNowMs);
        this.hooks.onOrderTerminalOrPartial?.(rejected, grant.reservationId);
        this.#caps.reportDefiniteRejection(
          grant.reservationId,
          orderId,
          outcome.rejectionReason,
        );
        return {
          accepted: false,
          order: rejected,
          ownFills: [],
          ...(outcome.rejectionReason !== undefined
            ? { rejectionReason: outcome.rejectionReason }
            : {}),
        };
      } catch (rejectSyncErr) {
        const reason =
          rejectSyncErr instanceof Error ? rejectSyncErr.message : 'Local rejection sync failure';
        this.uncertainClientOrderIds.add(intent.clientOrderId);
        this.#caps.markSubmissionUncertain(
          grant.reservationId,
          orderId,
          intent.clientOrderId,
          reason,
        );
        throw new ExecutionError('EXECUTION_SYNC_FAILED', reason, {
          orderId,
          clientOrderId: intent.clientOrderId,
          reservationId: grant.reservationId,
        });
      }
    }

    try {
      for (const cancelledId of outcome.cancelledRestingOrderIds) {
        const resting = this.orderManager.getOrder(cancelledId);
        if (resting !== undefined && !isTerminalOrderStatus(resting.status)) {
          const updated = this.orderManager.transitionStatus(
            cancelledId,
            'CANCELLED',
            trustedNowMs,
          );
          this.#caps.syncActiveOrder(updated);
          this.hooks.onOrderTerminalOrPartial?.(
            updated,
            this.reservationIdByOrderId.get(cancelledId),
          );
        }
      }

      const ownFills: ExecutionReport[] = [];
      for (const fill of outcome.takerFills) {
        this.applyOwnFill(fill);
        ownFills.push(fill);
      }

      let tracked = this.orderManager.getOrder(orderId)!;
      if (tracked.status !== outcome.order.status) {
        if (
          outcome.order.status === 'OPEN' ||
          outcome.order.status === 'CANCELLED' ||
          outcome.order.status === 'REJECTED'
        ) {
          tracked = this.orderManager.transitionStatus(
            orderId,
            outcome.order.status,
            trustedNowMs,
          );
        }
      }

      this.hooks.onOrderTerminalOrPartial?.(tracked, grant.reservationId);
      this.#caps.completeVenueSync(grant.reservationId, tracked);

      return {
        accepted: outcome.accepted,
        order: tracked,
        ownFills,
        ...(outcome.rejectionReason !== undefined
          ? { rejectionReason: outcome.rejectionReason }
          : {}),
      };
    } catch (syncErr) {
      // D6: Venue accepted the order, but local synchronization failed -> fail closed and retain exposure.
      const reason = syncErr instanceof Error ? syncErr.message : 'Post-acceptance local sync failure';
      this.uncertainClientOrderIds.add(intent.clientOrderId);
      this.#caps.markSubmissionUncertain(
        grant.reservationId,
        orderId,
        intent.clientOrderId,
        reason,
      );
      throw new ExecutionError(
        'EXECUTION_SYNC_FAILED',
        `Post-acceptance local sync failed for ${intent.clientOrderId}: ${reason}`,
        { orderId, clientOrderId: intent.clientOrderId, reservationId: grant.reservationId },
      );
    }
  }

  public reconcileOrder(
    clientOrderId: string,
    callerTimestamp?: TimestampMs,
  ): ReconcileOrderResult {
    const existing = this.orderManager.getOrderByClientId(clientOrderId);
    if (existing === undefined) {
      return {
        reconciled: false,
        lookupStatus: 'UNKNOWN',
        stateChanged: false,
        reason: 'Unknown clientOrderId',
      };
    }

    const clockRes = this.#caps.readTrustedTime(callerTimestamp);
    if (!clockRes.ok) {
      return {
        reconciled: false,
        lookupStatus: 'UNKNOWN',
        order: existing,
        stateChanged: false,
        reason: clockRes.reason,
      };
    }
    const trustedNowMs = clockRes.nowMs;
    const resId = this.reservationIdByOrderId.get(existing.orderId);

    if (this.venue.reconcileOrder === undefined) {
      return {
        reconciled: false,
        lookupStatus: 'UNKNOWN',
        order: existing,
        stateChanged: false,
        reason: 'VenueAdapter does not support reconciliation',
      };
    }

    let report: VenueOrderReconciliation;
    try {
      report = this.venue.reconcileOrder(clientOrderId);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Venue reconciliation failed';
      return {
        reconciled: false,
        lookupStatus: 'UNKNOWN',
        order: existing,
        stateChanged: false,
        reason,
      };
    }

    if (report === null || typeof report !== 'object' || report.lookupStatus === 'UNKNOWN') {
      return {
        reconciled: false,
        lookupStatus: 'UNKNOWN',
        order: existing,
        stateChanged: false,
        reason: report?.diagnosticReason ?? 'Venue reconciliation status unknown; retaining exposure',
      };
    }

    let stateChanged = false;
    let current = existing;

    if (report.lookupStatus === 'AUTHORITATIVELY_NOT_FOUND') {
      if (current.status === 'PENDING_NEW') {
        current = this.orderManager.transitionStatus(current.orderId, 'REJECTED', trustedNowMs);
        stateChanged = true;
      } else if (!isTerminalOrderStatus(current.status)) {
        return {
          reconciled: false,
          lookupStatus: 'UNKNOWN',
          order: current,
          stateChanged: false,
          reason: 'Conflicting live local state when venue reports order not found',
        };
      }
      this.uncertainClientOrderIds.delete(clientOrderId);
      this.#caps.reconcileReservation(resId, current, 'REJECTED');
      return {
        reconciled: true,
        lookupStatus: 'AUTHORITATIVELY_NOT_FOUND',
        order: current,
        stateChanged,
      };
    }

    if (report.lookupStatus !== 'FOUND') {
      return {
        reconciled: false,
        lookupStatus: 'UNKNOWN',
        order: current,
        stateChanged: false,
        reason: 'Unrecognized venue reconciliation status',
      };
    }

    for (const cancelledId of report.cancelledRestingOrderIds ?? []) {
      const resting = this.orderManager.getOrder(cancelledId);
      if (resting !== undefined && !isTerminalOrderStatus(resting.status)) {
        const updated = this.orderManager.transitionStatus(cancelledId, 'CANCELLED', trustedNowMs);
        this.#caps.syncActiveOrder(updated);
        this.hooks.onOrderTerminalOrPartial?.(
          updated,
          this.reservationIdByOrderId.get(cancelledId),
        );
      }
    }

    for (const fill of [...(report.takerFills ?? []), ...(report.makerFills ?? [])]) {
      if (fill.orderId !== current.orderId) {
        continue;
      }
      if (!this.fillHandler.hasProcessedExecution(fill.execId) && this.applyOwnFill(fill)) {
        stateChanged = true;
      }
    }

    current = this.orderManager.getOrder(current.orderId)!;
    if (
      !isTerminalOrderStatus(current.status) &&
      report.status !== undefined &&
      current.status !== report.status
    ) {
      if (isValidOrderTransition(current.status, report.status)) {
        current = this.orderManager.transitionStatus(current.orderId, report.status, trustedNowMs);
        stateChanged = true;
      }
    }

    this.uncertainClientOrderIds.delete(clientOrderId);
    const targetState: 'ACCEPTED' | 'REJECTED' | 'TERMINAL' = isTerminalOrderStatus(current.status)
      ? current.status === 'REJECTED'
        ? 'REJECTED'
        : 'TERMINAL'
      : 'ACCEPTED';
    this.#caps.reconcileReservation(resId, current, targetState);

    return {
      reconciled: true,
      lookupStatus: 'FOUND',
      order: current,
      stateChanged,
    };
  }

  public reconcileUncertainOrders(callerTimestamp?: TimestampMs): readonly ReconcileOrderResult[] {
    const ids = [...this.uncertainClientOrderIds];
    return ids.map((clientOrderId) => this.reconcileOrder(clientOrderId, callerTimestamp));
  }

  public ingestExternalMatchOutcome(makerFills: readonly ExecutionReport[]): readonly ExecutionReport[] {
    const applied: ExecutionReport[] = [];
    for (const fill of makerFills) {
      const order = this.orderManager.getOrder(fill.orderId);
      if (order === undefined || order.ownerId !== this.ownerId) {
        continue;
      }
      if (this.applyOwnFill(fill)) {
        applied.push(fill);
        const updated = this.orderManager.getOrder(fill.orderId)!;
        this.#caps.syncActiveOrder(updated);
        this.hooks.onOrderTerminalOrPartial?.(
          updated,
          this.reservationIdByOrderId.get(fill.orderId),
        );
      }
    }
    return applied;
  }

  public ingestExecutionReport(report: ExecutionReport): boolean {
    const order = this.orderManager.getOrder(report.orderId);
    if (order === undefined || order.ownerId !== this.ownerId) {
      return false;
    }
    const applied = this.applyOwnFill(report);
    if (applied) {
      const updated = this.orderManager.getOrder(report.orderId)!;
      this.#caps.syncActiveOrder(updated);
    }
    return applied;
  }

  public cancelOrder(orderId: string, timestamp: TimestampMs): boolean {
    const cancelled = cancelOrderThroughVenue(orderId, this.venue, this.orderManager, timestamp);
    if (cancelled) {
      const updated = this.orderManager.getOrder(orderId);
      if (updated !== undefined) {
        this.#caps.syncActiveOrder(updated);
        this.hooks.onOrderTerminalOrPartial?.(updated, this.reservationIdByOrderId.get(orderId));
      }
    }
    return cancelled;
  }

  public cancelAllActiveOrders(timestamp: TimestampMs, side?: Side): CancellationSummary {
    const summary = cancelAllOwnerOrders(
      this.ownerId,
      this.venue,
      this.orderManager,
      timestamp,
      side,
    );
    for (const id of summary.cancelledOrderIds) {
      const updated = this.orderManager.getOrder(id);
      if (updated !== undefined) {
        this.#caps.syncActiveOrder(updated);
        this.hooks.onOrderTerminalOrPartial?.(updated, this.reservationIdByOrderId.get(id));
      }
    }
    return summary;
  }

  public getAccountSnapshot(): AccountSnapshot {
    const book = this.venue.getBookSnapshot(1);
    const currentMark =
      book.bestBidTicks !== null && book.bestAskTicks !== null
        ? ((Math.round((book.bestBidTicks + book.bestAskTicks) / 2)) as PriceTicks)
        : (book.bestBidTicks ?? book.bestAskTicks);
    if (currentMark !== null) {
      this.lastKnownMarkTicks = currentMark;
    }
    return this.fillHandler.getSnapshot(currentMark ?? this.lastKnownMarkTicks);
  }

  public getOrderManager(): OrderManager {
    return this.orderManager;
  }

  public getFillHandler(): FillHandler {
    return this.fillHandler;
  }

  private applyOwnFill(report: ExecutionReport): boolean {
    if (this.fillHandler.hasProcessedExecution(report.execId)) {
      this.fillHandler.applyExecution(report);
      return false;
    }
    this.lastKnownMarkTicks = report.fillPriceTicks;
    this.orderManager.applyFill(report.orderId, report.fillQty, report.timestamp);
    this.fillHandler.applyExecution(report);
    this.hooks.onFill?.(report);
    return true;
  }
}

const ALLOWED_LIFECYCLE_TRANSITIONS: Record<
  AuthorizationLifecycleState,
  ReadonlySet<AuthorizationLifecycleState>
> = {
  ISSUED: new Set<AuthorizationLifecycleState>([
    'CLAIMED',
    'EXPIRED',
    'FAILED_BEFORE_SUBMISSION',
  ]),
  CLAIMED: new Set<AuthorizationLifecycleState>([
    'SUBMITTED',
    'FAILED_BEFORE_SUBMISSION',
  ]),
  SUBMITTED: new Set<AuthorizationLifecycleState>([
    'ACCEPTED',
    'REJECTED',
    'TERMINAL',
    'UNCERTAIN',
  ]),
  ACCEPTED: new Set<AuthorizationLifecycleState>(['ACCEPTED', 'TERMINAL']),
  UNCERTAIN: new Set<AuthorizationLifecycleState>(['ACCEPTED', 'REJECTED', 'TERMINAL']),
  REJECTED: new Set<AuthorizationLifecycleState>(),
  TERMINAL: new Set<AuthorizationLifecycleState>(),
  EXPIRED: new Set<AuthorizationLifecycleState>(),
  FAILED_BEFORE_SUBMISSION: new Set<AuthorizationLifecycleState>(),
};

interface ActiveReservation {
  readonly reservationId: string;
  readonly ownerId: string;
  readonly engineId: string;
  readonly side: Side;
  readonly issuedAt: TimestampMs;
  readonly expiresAt: TimestampMs;
  state: AuthorizationLifecycleState;
  remainingLots: number;
  orderId: string | null;
}

interface ExpiryHeapNode {
  readonly reservationId: string;
  readonly expiresAt: TimestampMs;
  readonly seq: number;
}

/**
 * Indexed min-heap keyed by `(expiresAt, seq)` supporting O(log N) removal on claim
 * and O(1) peek / bounded O(K log N) expiry sweeps for abandoned ISSUED tokens.
 */
class IssuedExpiryMinHeap {
  private readonly nodes: ExpiryHeapNode[] = [];
  private readonly indexById = new Map<string, number>();

  public get size(): number {
    return this.nodes.length;
  }

  public peek(): ExpiryHeapNode | undefined {
    return this.nodes[0];
  }

  public push(node: ExpiryHeapNode): void {
    const idx = this.nodes.length;
    this.nodes.push(node);
    this.indexById.set(node.reservationId, idx);
    this.siftUp(idx);
  }

  public pop(): ExpiryHeapNode | undefined {
    if (this.nodes.length === 0) {
      return undefined;
    }
    const top = this.nodes[0]!;
    const last = this.nodes.pop()!;
    this.indexById.delete(top.reservationId);
    if (this.nodes.length > 0) {
      this.nodes[0] = last;
      this.indexById.set(last.reservationId, 0);
      this.siftDown(0);
    }
    return top;
  }

  public removeById(reservationId: string): boolean {
    const idx = this.indexById.get(reservationId);
    if (idx === undefined) {
      return false;
    }
    const last = this.nodes.pop()!;
    this.indexById.delete(reservationId);
    if (idx < this.nodes.length) {
      this.nodes[idx] = last;
      this.indexById.set(last.reservationId, idx);
      this.siftUp(idx);
      this.siftDown(idx);
    }
    return true;
  }

  private isLess(a: ExpiryHeapNode, b: ExpiryHeapNode): boolean {
    if (a.expiresAt !== b.expiresAt) {
      return a.expiresAt < b.expiresAt;
    }
    return a.seq < b.seq;
  }

  private swap(i: number, j: number): void {
    const a = this.nodes[i]!;
    const b = this.nodes[j]!;
    this.nodes[i] = b;
    this.nodes[j] = a;
    this.indexById.set(b.reservationId, i);
    this.indexById.set(a.reservationId, j);
  }

  private siftUp(startIdx: number): void {
    let idx = startIdx;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.isLess(this.nodes[idx]!, this.nodes[parent]!)) {
        this.swap(idx, parent);
        idx = parent;
      } else {
        break;
      }
    }
  }

  private siftDown(startIdx: number): void {
    let idx = startIdx;
    const len = this.nodes.length;
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && this.isLess(this.nodes[left]!, this.nodes[smallest]!)) {
        smallest = left;
      }
      if (right < len && this.isLess(this.nodes[right]!, this.nodes[smallest]!)) {
        smallest = right;
      }
      if (smallest === idx) {
        break;
      }
      this.swap(idx, smallest);
      idx = smallest;
    }
  }
}

export interface RiskGuardianStatus {
  readonly healthy: boolean;
  readonly executionConsistent: boolean;
  readonly killSwitch: KillSwitchSnapshot;
  readonly protectedConfig: ProtectedRiskConfig;
  readonly activeReservationsCount: number;
  readonly uncertainReservationsCount: number;
  readonly reservedBidLots: number;
  readonly reservedAskLots: number;
  readonly peakEquityLedgerUnits: LedgerUnits;
  readonly totalApproved: number;
  readonly totalRejected: number;
  readonly recentRejections: readonly { timestamp: TimestampMs; reasons: readonly string[] }[];
}

export interface AuthorizeOrderResult {
  readonly outcome: RiskCheckOutcome;
  readonly authorization?: ExecutionAuthorization;
}

function intentsMatchExactly(a: OrderIntent, b: OrderIntent): boolean {
  return (
    a.clientOrderId === b.clientOrderId &&
    a.symbol === b.symbol &&
    a.side === b.side &&
    a.orderType === b.orderType &&
    a.timeInForce === b.timeInForce &&
    a.priceTicks === b.priceTicks &&
    a.qtyLots === b.qtyLots &&
    a.createdAt === b.createdAt &&
    a.decisionId === b.decisionId
  );
}

export interface RiskGuardianOptions {
  /** Authoritative monotonic clock required for issuance, consumption, and expiry checks. */
  readonly clock: Clock | (() => TimestampMs);
  readonly authorizationTtlMs?: number;
}

function normalizeTrustedClock(clockInput: Clock | (() => TimestampMs) | undefined): Clock {
  if (typeof clockInput === 'function') {
    return { now: clockInput };
  }
  if (
    typeof clockInput === 'object' &&
    clockInput !== null &&
    typeof clockInput.now === 'function'
  ) {
    return clockInput;
  }
  throw new ConfigurationError('RiskGuardian requires an explicit trusted Clock provider');
}

/**
 * Independent trusted Risk Guardian boundary.
 * - Owns private `#activeGrants` WeakMap capability store, private `#reservationsById`
 *   exposure map, private `#issuedHeap` expiry index, and a mandatory trusted monotonic clock.
 * - Is the SOLE component capable of constructing executable `ExecutionEngine` instances via
 *   `GUARDIAN_CONSTRUCT_CAP`; no public `ExecutionEngine` constructor, gate interface,
 *   `createAuthorizationGate`, `issueAuthorization`, `releaseReservation`, or `syncOrderState`
 *   exists anywhere in the public API.
 * - Tracks an explicit finite-state authorization & reservation lifecycle (`ISSUED`,
 *   `CLAIMED`, `SUBMITTED`, `ACCEPTED`, `REJECTED`, `TERMINAL`, `EXPIRED`,
 *   `FAILED_BEFORE_SUBMISSION`, `UNCERTAIN`).
 */
export class RiskGuardian {
  readonly #activeGrants = new WeakMap<ExecutionAuthorization, VerifiedExecutionGrant>();
  readonly #tokenByReservationId = new Map<string, ExecutionAuthorization>();
  readonly #reservationsById = new Map<string, ActiveReservation>();
  readonly #reservationIdByOrderId = new Map<string, string>();
  readonly #lifecycleByReservationId = new Map<string, AuthorizationLifecycleState>();
  readonly #uncertainReservationIds = new Set<string>();
  readonly #issuedHeap = new IssuedExpiryMinHeap();
  readonly #clock: Clock;
  #lastTrustedClockMs: TimestampMs | null = null;

  private readonly instrument: InstrumentSpec;
  private readonly authorizationTtlMs: number;
  private readonly killSwitch = new KillSwitch();
  private protectedConfig: ProtectedRiskConfig;

  private healthy = true;
  #manualExecutionConsistent = true;
  private reservationSeq = 0;
  private engineSeq = 0;
  private readonly orderTimestamps: TimestampMs[] = [];
  private peakEquityUnits = 0;
  private totalApproved = 0;
  private totalRejected = 0;
  private readonly recentRejections: Array<{ timestamp: TimestampMs; reasons: readonly string[] }> = [];

  public constructor(
    instrument: InstrumentSpec,
    initialConfig: ProtectedRiskConfig,
    options: RiskGuardianOptions,
  ) {
    this.instrument = instrument;
    this.protectedConfig = Object.freeze(ProtectedRiskConfigSchema.parse(initialConfig));
    this.authorizationTtlMs = Math.max(100, options?.authorizationTtlMs ?? 5000);
    this.#clock = normalizeTrustedClock(options?.clock);
  }

  /**
   * Creates an ExecutionEngine bound exclusively to this RiskGuardian's internal
   * authorization verification, trusted clock, and reservation lifecycle gates.
   */
  public createExecutionEngine(
    ownerId: string,
    venue: VenueAdapter,
    extraHooks: ExecutionHooks = {},
  ): ExecutionEngine {
    this.engineSeq += 1;
    const engineId = `${ownerId}-rg-eng-${this.engineSeq}`;
    const caps = this.#createEngineCapabilities(ownerId, engineId);
    return new GuardianBoundExecutionEngine(
      GUARDIAN_CONSTRUCT_CAP,
      ownerId,
      engineId,
      venue,
      caps,
      extraHooks,
    );
  }

  public getProtectedConfig(): ProtectedRiskConfig {
    return this.protectedConfig;
  }

  /**
   * Only an Administrator may modify protected risk limits.
   * Rejects invalid payloads without mutating existing config.
   */
  public updateProtectedConfig(
    candidate: unknown,
    actorRole: UserRole,
  ): ProtectedRiskConfig {
    if (actorRole !== 'Administrator') {
      throw new AuthorizationError('Only an Administrator may modify protected risk limits');
    }
    const validated = ProtectedRiskConfigSchema.parse(candidate);
    this.protectedConfig = Object.freeze(validated);
    return this.protectedConfig;
  }

  public setHealthy(healthy: boolean): void {
    this.healthy = healthy;
  }

  public setExecutionConsistent(consistent: boolean): void {
    this.#manualExecutionConsistent = consistent;
  }

  public activateKillSwitch(
    reason: string,
    actorId: string,
    timestamp: TimestampMs,
  ): KillSwitchSnapshot {
    return this.killSwitch.activate(reason, actorId, timestamp);
  }

  public resetKillSwitch(
    actorId: string,
    actorRole: UserRole,
    confirmation: string,
    timestamp: TimestampMs,
  ): KillSwitchSnapshot {
    return this.killSwitch.reset(actorId, actorRole, confirmation, timestamp);
  }

  public isKillSwitchActive(): boolean {
    return this.killSwitch.isActive();
  }

  /**
   * Safely cleans up abandoned unused `ISSUED` authorizations whose `expiresAt < trustedNowMs`.
   * Always derives or verifies time against the guardian's trusted clock, bounded by `maxItems`.
   */
  public pruneExpiredAuthorizations(
    callerTimestamp?: TimestampMs,
    maxItems = DEFAULT_EXPIRY_CLEANUP_BATCH,
  ): number {
    if (!Number.isSafeInteger(maxItems) || maxItems < 1) {
      throw new ValidationError('Invalid cleanup batch size', { maxItems });
    }
    const clockRes = this.#readTrustedTime(callerTimestamp);
    if (!clockRes.ok) {
      throw new AuthorizationError(clockRes.reason);
    }
    return this.#pruneExpiredIssued(clockRes.nowMs, maxItems);
  }

  public getAuthorizationLifecycleState(reservationId: string): AuthorizationLifecycleState | undefined {
    return this.#lifecycleByReservationId.get(reservationId);
  }

  /**
   * Validates pre-trade risk checks and atomically reserves exposure using the
   * guardian's trusted clock. If `nowMs` is provided, it MUST match trusted time;
   * forged future or backdated timestamps are rejected fail-closed.
   */
  public validateAndReserve(params: {
    intent: OrderIntent;
    ownerId: string;
    targetEngineId?: string;
    marketState: MarketStateSnapshot;
    currentInventoryLots: SignedLots;
    netPnlLedgerUnits: LedgerUnits;
    currentEquityLedgerUnits: LedgerUnits;
    nowMs?: TimestampMs;
  }): AuthorizeOrderResult {
    const rawClock = this.#readTrustedTime();
    if (!rawClock.ok) {
      this.totalRejected += 1;
      const errTs = this.#lastTrustedClockMs ?? asTimestampMs(0);
      this.recentRejections.push({ timestamp: errTs, reasons: [rawClock.reason] });
      if (this.recentRejections.length > 50) {
        this.recentRejections.shift();
      }
      return {
        outcome: {
          approved: false,
          reasons: [rawClock.reason],
          checkedAt: errTs,
        },
      };
    }

    const nowMs = rawClock.nowMs;
    if (params.nowMs !== undefined && params.nowMs !== nowMs) {
      const reason = `Caller timestamp (${params.nowMs}) does not match trusted guardian clock (${nowMs})`;
      this.totalRejected += 1;
      this.recentRejections.push({ timestamp: nowMs, reasons: [reason] });
      if (this.recentRejections.length > 50) {
        this.recentRejections.shift();
      }
      return {
        outcome: {
          approved: false,
          reasons: [reason],
          checkedAt: nowMs,
        },
      };
    }

    if (params.intent.createdAt > nowMs) {
      const reason = `Future-dated order intent rejected (createdAt=${params.intent.createdAt} > clock=${nowMs})`;
      this.totalRejected += 1;
      this.recentRejections.push({ timestamp: nowMs, reasons: [reason] });
      if (this.recentRejections.length > 50) {
        this.recentRejections.shift();
      }
      return {
        outcome: {
          approved: false,
          reasons: [reason],
          checkedAt: nowMs,
        },
      };
    }

    this.#pruneExpiredIssued(nowMs, DEFAULT_EXPIRY_CLEANUP_BATCH);

    if (params.currentEquityLedgerUnits > this.peakEquityUnits) {
      this.peakEquityUnits = params.currentEquityLedgerUnits;
    }

    this.pruneRateWindow(nowMs);
    const { reservedBidLots, reservedAskLots } = this.computeReservedExposure(params.ownerId);
    const openOrderCount = this.countReservations(params.ownerId);

    const check = runPreTradeChecks(
      {
        intent: params.intent,
        instrument: this.instrument,
        marketState: params.marketState,
        exposure: {
          currentInventoryLots: params.currentInventoryLots,
          reservedBidLots,
          reservedAskLots,
          openOrderCount,
        },
        lossState: {
          netPnlLedgerUnits: params.netPnlLedgerUnits,
          peakEquityLedgerUnits: asLedgerUnits(this.peakEquityUnits),
          currentEquityLedgerUnits: params.currentEquityLedgerUnits,
        },
        ordersInRateWindow: this.orderTimestamps.length,
        killSwitchActive: this.killSwitch.isActive(),
        killSwitchReason: this.killSwitch.getSnapshot().reason,
        guardianHealthy: this.healthy,
        executionConsistent: this.#isExecutionConsistent(),
        nowMs,
      },
      this.protectedConfig,
    );

    if (check.shouldTripKillSwitch && !this.killSwitch.isActive()) {
      this.killSwitch.activate(check.reasons.join('; '), 'RISK_GUARDIAN', nowMs);
    }

    if (!check.approved) {
      this.totalRejected += 1;
      this.recentRejections.push({ timestamp: nowMs, reasons: check.reasons });
      if (this.recentRejections.length > 50) {
        this.recentRejections.shift();
      }
      return {
        outcome: {
          approved: false,
          reasons: check.reasons,
          checkedAt: nowMs,
        },
      };
    }

    // Atomic reservation & private capability grant minting
    this.reservationSeq += 1;
    const reservationId = `res-${this.reservationSeq}`;
    const boundEngineId = params.targetEngineId ?? `${params.ownerId}-rg-eng-1`;
    const expiresAt = asTimestampMs(nowMs + this.authorizationTtlMs);

    const reservation: ActiveReservation = {
      reservationId,
      ownerId: params.ownerId,
      engineId: boundEngineId,
      side: params.intent.side,
      issuedAt: nowMs,
      expiresAt,
      state: 'ISSUED',
      remainingLots: params.intent.qtyLots,
      orderId: null,
    };
    this.#reservationsById.set(reservationId, reservation);
    this.#recordLifecycleState(reservationId, 'ISSUED');
    this.#issuedHeap.push({
      reservationId,
      expiresAt,
      seq: this.reservationSeq,
    });

    this.orderTimestamps.push(nowMs);
    this.totalApproved += 1;

    const frozenIntent: OrderIntent = Object.freeze({ ...params.intent });

    const grant: VerifiedExecutionGrant = Object.freeze({
      reservationId,
      ownerId: params.ownerId,
      engineId: boundEngineId,
      intent: frozenIntent,
      issuedAt: nowMs,
      expiresAt,
    });

    const authorization = Object.freeze({
      reservationId,
      ownerId: params.ownerId,
      engineId: boundEngineId,
      intent: frozenIntent,
      issuedAt: nowMs,
      expiresAt,
    }) as ExecutionAuthorization;

    this.#activeGrants.set(authorization, grant);
    this.#tokenByReservationId.set(reservationId, authorization);

    return {
      outcome: {
        approved: true,
        reasons: [],
        reservationId,
        checkedAt: nowMs,
      },
      authorization,
    };
  }

  public getStatus(ownerId?: string): RiskGuardianStatus {
    const { reservedBidLots, reservedAskLots } = this.computeReservedExposure(ownerId);
    return {
      healthy: this.healthy,
      executionConsistent: this.#isExecutionConsistent(),
      killSwitch: this.killSwitch.getSnapshot(),
      protectedConfig: this.protectedConfig,
      activeReservationsCount: this.countReservations(ownerId),
      uncertainReservationsCount: this.countUncertainReservations(ownerId),
      reservedBidLots,
      reservedAskLots,
      peakEquityLedgerUnits: asLedgerUnits(this.peakEquityUnits),
      totalApproved: this.totalApproved,
      totalRejected: this.totalRejected,
      recentRejections: [...this.recentRejections],
    };
  }

  #readTrustedTime(callerTimestamp?: TimestampMs): TrustedClockReadResult {
    let rawNow: unknown;
    try {
      rawNow = this.#clock.now();
    } catch (err) {
      return {
        ok: false,
        reason: `Trusted clock failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      };
    }

    if (typeof rawNow !== 'number' || !Number.isSafeInteger(rawNow) || rawNow < 0) {
      return { ok: false, reason: 'Trusted clock returned invalid non-integer timestamp' };
    }
    if (this.#lastTrustedClockMs !== null && rawNow < this.#lastTrustedClockMs) {
      return {
        ok: false,
        reason: `Trusted clock rollback detected (${rawNow} < ${this.#lastTrustedClockMs})`,
      };
    }

    const trustedNowMs = asTimestampMs(rawNow);
    this.#lastTrustedClockMs = trustedNowMs;

    if (callerTimestamp !== undefined) {
      if (!Number.isSafeInteger(callerTimestamp) || callerTimestamp < 0) {
        return { ok: false, reason: 'Invalid caller execution timestamp' };
      }
      if (callerTimestamp !== trustedNowMs) {
        return {
          ok: false,
          reason: `Caller timestamp (${callerTimestamp}) does not match trusted guardian clock (${trustedNowMs})`,
        };
      }
    }

    return { ok: true, nowMs: trustedNowMs };
  }

  #createEngineCapabilities(
    boundOwnerId: string,
    boundEngineId: string,
  ): InternalEngineCapabilities {
    return Object.freeze({
      consumeAuthorization: (
        token: ExecutionAuthorization,
        callerTimestamp?: TimestampMs,
      ): ConsumeAuthorizationOutcome => {
        if (typeof token !== 'object' || token === null) {
          return { ok: false, reason: 'Missing or invalid authorization token' };
        }
        const grant = this.#activeGrants.get(token);
        if (grant === undefined) {
          // Forged, cloned, already-claimed, or previously cleaned token: never mutate reservations.
          return {
            ok: false,
            reason: 'Order submission rejected: invalid, forged, or already-used authorization',
          };
        }

        // Strict single-use: delete grant immediately once genuine identity is verified.
        this.#activeGrants.delete(token);
        this.#tokenByReservationId.delete(grant.reservationId);
        this.#issuedHeap.removeById(grant.reservationId);

        const res = this.#reservationsById.get(grant.reservationId);
        if (res === undefined || res.state !== 'ISSUED') {
          return { ok: false, reason: 'Authorization reservation is no longer in ISSUED state' };
        }

        // Always read trusted clock inside consumption BEFORE evaluating expiry/caller hint.
        const rawClock = this.#readTrustedTime();
        if (!rawClock.ok) {
          this.#releaseReservationWithState(res, 'FAILED_BEFORE_SUBMISSION');
          return { ok: false, reason: rawClock.reason };
        }
        const trustedNowMs = rawClock.nowMs;

        if (trustedNowMs > grant.expiresAt) {
          this.#releaseReservationWithState(res, 'EXPIRED');
          return {
            ok: false,
            reason: `Authorization expired under trusted clock (${trustedNowMs} > ${grant.expiresAt})`,
          };
        }
        if (trustedNowMs < grant.issuedAt) {
          this.#releaseReservationWithState(res, 'FAILED_BEFORE_SUBMISSION');
          return { ok: false, reason: 'Trusted clock precedes authorization issuedAt' };
        }
        if (callerTimestamp !== undefined && callerTimestamp !== trustedNowMs) {
          this.#releaseReservationWithState(res, 'FAILED_BEFORE_SUBMISSION');
          return {
            ok: false,
            reason: `Caller execution timestamp (${callerTimestamp}) cannot override trusted clock (${trustedNowMs})`,
          };
        }

        if (grant.engineId !== boundEngineId || token.engineId !== grant.engineId) {
          this.#releaseReservationWithState(res, 'FAILED_BEFORE_SUBMISSION');
          return { ok: false, reason: 'Authorization engine binding mismatch' };
        }
        if (grant.ownerId !== boundOwnerId || token.ownerId !== boundOwnerId) {
          this.#releaseReservationWithState(res, 'FAILED_BEFORE_SUBMISSION');
          return { ok: false, reason: 'Authorization owner binding mismatch' };
        }
        if (token.reservationId !== grant.reservationId) {
          this.#releaseReservationWithState(res, 'FAILED_BEFORE_SUBMISSION');
          return { ok: false, reason: 'Authorization reservation binding mismatch' };
        }
        if (
          typeof token.intent !== 'object' ||
          token.intent === null ||
          !intentsMatchExactly(token.intent, grant.intent)
        ) {
          this.#releaseReservationWithState(res, 'FAILED_BEFORE_SUBMISSION');
          return { ok: false, reason: 'Authorization intent mismatch' };
        }

        this.#transitionReservationState(res, 'CLAIMED');
        return { ok: true, grant, trustedNowMs };
      },

      readTrustedTime: (callerTimestamp?: TimestampMs): TrustedClockReadResult => {
        return this.#readTrustedTime(callerTimestamp);
      },

      markSubmitted: (reservationId: string, orderId: string): void => {
        const res = this.#requireOwnedReservation(reservationId, boundOwnerId, boundEngineId);
        this.#transitionReservationState(res, 'SUBMITTED');
        res.orderId = orderId;
        this.#reservationIdByOrderId.set(orderId, reservationId);
      },

      reportFailedBeforeSubmission: (reservationId: string): void => {
        const res = this.#reservationsById.get(reservationId);
        if (res === undefined) {
          return;
        }
        if (res.ownerId !== boundOwnerId || res.engineId !== boundEngineId) {
          return;
        }
        if (res.state !== 'CLAIMED' && res.state !== 'ISSUED') {
          return;
        }
        this.#releaseReservationWithState(res, 'FAILED_BEFORE_SUBMISSION');
      },

      reportDefiniteRejection: (reservationId: string, orderId: string): void => {
        const res = this.#reservationsById.get(reservationId);
        if (res === undefined) {
          return;
        }
        if (res.ownerId !== boundOwnerId || res.engineId !== boundEngineId) {
          return;
        }
        if (res.state !== 'SUBMITTED') {
          return;
        }
        res.orderId = orderId;
        this.#releaseReservationWithState(res, 'REJECTED');
      },

      completeVenueSync: (reservationId: string, order: OrderRecord): void => {
        if (order.ownerId !== boundOwnerId) {
          return;
        }
        const res = this.#reservationsById.get(reservationId);
        if (res === undefined || res.ownerId !== boundOwnerId || res.engineId !== boundEngineId) {
          return;
        }
        if (res.state !== 'SUBMITTED') {
          return;
        }
        if (isTerminalOrderStatus(order.status) || order.remainingQty === 0) {
          const terminalState: AuthorizationLifecycleState =
            order.status === 'REJECTED' ? 'REJECTED' : 'TERMINAL';
          this.#releaseReservationWithState(res, terminalState);
          return;
        }
        this.#transitionReservationState(res, 'ACCEPTED');
        res.orderId = order.orderId;
        res.remainingLots = order.remainingQty;
        this.#reservationIdByOrderId.set(order.orderId, reservationId);
      },

      markSubmissionUncertain: (reservationId: string, orderId: string): void => {
        const res = this.#reservationsById.get(reservationId);
        if (res === undefined || res.ownerId !== boundOwnerId || res.engineId !== boundEngineId) {
          this.#uncertainReservationIds.add(reservationId);
          return;
        }
        if (res.state === 'SUBMITTED') {
          this.#transitionReservationState(res, 'UNCERTAIN');
        }
        res.orderId = orderId;
        this.#reservationIdByOrderId.set(orderId, reservationId);
        this.#uncertainReservationIds.add(reservationId);
      },

      syncActiveOrder: (order: OrderRecord): void => {
        if (order.ownerId !== boundOwnerId) {
          return;
        }
        const resolvedResId = this.#reservationIdByOrderId.get(order.orderId);
        if (resolvedResId === undefined) {
          return;
        }
        const res = this.#reservationsById.get(resolvedResId);
        if (res === undefined || res.ownerId !== boundOwnerId || res.engineId !== boundEngineId) {
          return;
        }
        if (res.state !== 'ACCEPTED') {
          return;
        }
        if (isTerminalOrderStatus(order.status) || order.remainingQty === 0) {
          this.#releaseReservationWithState(res, 'TERMINAL');
          return;
        }
        res.remainingLots = order.remainingQty;
      },

      reconcileReservation: (
        reservationId: string | undefined,
        order: OrderRecord,
        targetState: 'ACCEPTED' | 'REJECTED' | 'TERMINAL',
      ): void => {
        if (order.ownerId !== boundOwnerId) {
          return;
        }
        const resolvedResId = reservationId ?? this.#reservationIdByOrderId.get(order.orderId);
        if (resolvedResId === undefined) {
          return;
        }

        const res = this.#reservationsById.get(resolvedResId);
        this.#uncertainReservationIds.delete(resolvedResId);

        if (res === undefined) {
          return;
        }
        if (res.ownerId !== boundOwnerId || res.engineId !== boundEngineId) {
          return;
        }

        if (
          targetState === 'REJECTED' ||
          targetState === 'TERMINAL' ||
          isTerminalOrderStatus(order.status) ||
          order.remainingQty === 0
        ) {
          const finalState: AuthorizationLifecycleState =
            targetState === 'REJECTED' || order.status === 'REJECTED' ? 'REJECTED' : 'TERMINAL';
          this.#releaseReservationWithState(res, finalState);
          return;
        }

        if (res.state === 'UNCERTAIN' || res.state === 'SUBMITTED' || res.state === 'ACCEPTED') {
          this.#transitionReservationState(res, 'ACCEPTED');
          res.orderId = order.orderId;
          res.remainingLots = order.remainingQty;
          this.#reservationIdByOrderId.set(order.orderId, resolvedResId);
        }
      },
    });
  }

  #isExecutionConsistent(): boolean {
    return this.#manualExecutionConsistent && this.#uncertainReservationIds.size === 0;
  }

  #requireOwnedReservation(
    reservationId: string,
    ownerId: string,
    engineId: string,
  ): ActiveReservation {
    const res = this.#reservationsById.get(reservationId);
    if (res === undefined || res.ownerId !== ownerId || res.engineId !== engineId) {
      throw new AuthorizationError('Reservation not owned by execution engine boundary');
    }
    return res;
  }

  #transitionReservationState(
    res: ActiveReservation,
    nextState: AuthorizationLifecycleState,
  ): void {
    const allowed = ALLOWED_LIFECYCLE_TRANSITIONS[res.state];
    if (!allowed.has(nextState)) {
      throw new AuthorizationError(
        `Invalid authorization lifecycle transition ${res.state} -> ${nextState}`,
      );
    }
    res.state = nextState;
    this.#recordLifecycleState(res.reservationId, nextState);
  }

  #releaseReservationWithState(
    res: ActiveReservation,
    terminalState: AuthorizationLifecycleState,
  ): void {
    this.#transitionReservationState(res, terminalState);
    this.#issuedHeap.removeById(res.reservationId);
    const token = this.#tokenByReservationId.get(res.reservationId);
    if (token !== undefined) {
      this.#activeGrants.delete(token);
      this.#tokenByReservationId.delete(res.reservationId);
    }
    if (res.orderId !== null) {
      this.#reservationIdByOrderId.delete(res.orderId);
    }
    this.#uncertainReservationIds.delete(res.reservationId);
    this.#reservationsById.delete(res.reservationId);
  }

  #pruneExpiredIssued(nowMs: TimestampMs, maxItems: number): number {
    let cleaned = 0;
    while (cleaned < maxItems) {
      const top = this.#issuedHeap.peek();
      if (top === undefined || top.expiresAt >= nowMs) {
        break;
      }
      this.#issuedHeap.pop();
      const res = this.#reservationsById.get(top.reservationId);
      if (res === undefined || res.state !== 'ISSUED') {
        continue;
      }
      this.#releaseReservationWithState(res, 'EXPIRED');
      cleaned += 1;
    }
    return cleaned;
  }

  #recordLifecycleState(reservationId: string, state: AuthorizationLifecycleState): void {
    this.#lifecycleByReservationId.set(reservationId, state);
    if (this.#lifecycleByReservationId.size > MAX_LIFECYCLE_HISTORY) {
      for (const [id, recordedState] of this.#lifecycleByReservationId) {
        if (this.#reservationsById.has(id)) {
          continue;
        }
        if (
          recordedState === 'TERMINAL' ||
          recordedState === 'REJECTED' ||
          recordedState === 'EXPIRED' ||
          recordedState === 'FAILED_BEFORE_SUBMISSION'
        ) {
          this.#lifecycleByReservationId.delete(id);
          if (this.#lifecycleByReservationId.size <= MAX_LIFECYCLE_HISTORY) {
            break;
          }
        }
      }
    }
  }

  private computeReservedExposure(ownerId?: string): {
    reservedBidLots: number;
    reservedAskLots: number;
  } {
    let reservedBidLots = 0;
    let reservedAskLots = 0;
    for (const res of this.#reservationsById.values()) {
      if (ownerId !== undefined && res.ownerId !== ownerId) {
        continue;
      }
      if (res.side === 'BID') {
        reservedBidLots += res.remainingLots;
      } else {
        reservedAskLots += res.remainingLots;
      }
    }
    return { reservedBidLots, reservedAskLots };
  }

  private countReservations(ownerId?: string): number {
    if (ownerId === undefined) {
      return this.#reservationsById.size;
    }
    let count = 0;
    for (const res of this.#reservationsById.values()) {
      if (res.ownerId === ownerId) {
        count += 1;
      }
    }
    return count;
  }

  private countUncertainReservations(ownerId?: string): number {
    let count = 0;
    for (const resId of this.#uncertainReservationIds) {
      const res = this.#reservationsById.get(resId);
      if (ownerId === undefined || res === undefined || res.ownerId === ownerId) {
        count += 1;
      }
    }
    return count;
  }

  private pruneRateWindow(nowMs: TimestampMs): void {
    const cutoff = nowMs - this.protectedConfig.orderRateWindowMs;
    while (this.orderTimestamps.length > 0 && this.orderTimestamps[0]! < cutoff) {
      this.orderTimestamps.shift();
    }
  }
}

import { ExecutionError } from '../core/errors';
import { asNonNegativeLots } from '../core/precision';
import type { ExecutionReport, OrderStatus, QtyLots } from '../core/types';
import type { OrderBook, OrderBookSnapshot } from '../orderbook/order-book';
import type { MatchOutcome, MatchSubmission, MatchingEngine } from '../orderbook/matching-engine';

/**
 * Thrown when a venue explicitly confirms an order was rejected before
 * resting or executing (zero exposure created on the venue).
 */
export class VenueDefiniteRejectionError extends ExecutionError {
  public readonly isDefiniteRejection = true;

  public constructor(message: string, details?: Record<string, unknown>) {
    super('VENUE_ORDER_REJECTED', message, details);
  }
}

/**
 * Thrown when a venue submission outcome cannot be established (timeout,
 * transport reset, partial outage). Callers MUST fail closed and retain exposure.
 */
export class VenueUncertainError extends ExecutionError {
  public constructor(message: string, details?: Record<string, unknown>) {
    super('EXECUTION_OUTCOME_UNCERTAIN', message, details);
  }
}

export type VenueReconciliationStatus =
  | 'FOUND'
  | 'AUTHORITATIVELY_NOT_FOUND'
  | 'UNKNOWN';

/**
 * Authoritative reconciliation report returned by VenueAdapter.
 * - `FOUND`: Venue holds an authoritative order state for `clientOrderId`.
 * - `AUTHORITATIVELY_NOT_FOUND`: Venue guarantees `clientOrderId` was never
 *   accepted and cannot later appear (safe for `SimulatedVenueAdapter` owning
 *   the synchronous matching state; an eventually consistent or degraded remote
 *   adapter MUST return `UNKNOWN` instead).
 * - `UNKNOWN`: Venue cannot determine outcome yet; ExecutionEngine and RiskGuardian
 *   MUST remain fail-closed and retain reservation exposure.
 */
export interface VenueOrderReconciliation {
  readonly lookupStatus: VenueReconciliationStatus;
  readonly clientOrderId: string;
  readonly orderId?: string;
  readonly accepted?: boolean;
  readonly status?: OrderStatus;
  readonly submittedQty?: QtyLots;
  readonly filledQty?: QtyLots;
  readonly remainingQty?: QtyLots;
  readonly takerFills?: readonly ExecutionReport[];
  readonly makerFills?: readonly ExecutionReport[];
  readonly cancelledRestingOrderIds?: readonly string[];
  readonly rejectionReason?: string;
  readonly diagnosticReason?: string;
}

/**
 * Clean protocol adapter boundary isolating SentinelMM's execution engine
 * from concrete venue implementations.
 *
 * NOTE: Official Yubi Engineering Campus Challenge Problem 3 tournament
 * network/wire specifications are not present in this repository. No unverified
 * external tournament protocol details are assumed or implemented here.
 */
export interface VenueAdapter {
  readonly venueId: string;
  readonly isSimulated: boolean;
  submitOrder(submission: MatchSubmission): MatchOutcome;
  cancelOrder(orderId: string): boolean;
  getBookSnapshot(depth?: number): OrderBookSnapshot;
  reconcileOrder?(clientOrderId: string): VenueOrderReconciliation;
}

export class SimulatedVenueAdapter implements VenueAdapter {
  public readonly venueId = 'sentinel-sim-clob';
  public readonly isSimulated = true;
  private readonly book: OrderBook;
  private readonly matchingEngine: MatchingEngine;
  private readonly matchListeners = new Set<(outcome: MatchOutcome) => void>();
  private readonly outcomesByClientOrderId = new Map<string, MatchOutcome>();
  private readonly makerFillsByOrderId = new Map<string, ExecutionReport[]>();
  private readonly cancelledOrderIds = new Set<string>();

  public constructor(book: OrderBook, matchingEngine: MatchingEngine) {
    this.book = book;
    this.matchingEngine = matchingEngine;
  }

  public onMatchOutcome(listener: (outcome: MatchOutcome) => void): () => void {
    this.matchListeners.add(listener);
    return () => {
      this.matchListeners.delete(listener);
    };
  }

  public submitOrder(submission: MatchSubmission): MatchOutcome {
    const existing = this.outcomesByClientOrderId.get(submission.clientOrderId);
    if (existing !== undefined) {
      const prev = existing.order;
      if (
        prev.ownerId !== submission.ownerId ||
        prev.symbol !== submission.symbol ||
        prev.side !== submission.side ||
        prev.orderType !== submission.orderType ||
        prev.timeInForce !== submission.timeInForce ||
        prev.priceTicks !== submission.priceTicks ||
        prev.submittedQty !== submission.qtyLots
      ) {
        throw new VenueDefiniteRejectionError(
          `Conflicting resubmission for clientOrderId ${submission.clientOrderId}`,
          { clientOrderId: submission.clientOrderId },
        );
      }
      return existing;
    }

    const outcome = this.matchingEngine.submitOrder(submission);
    this.outcomesByClientOrderId.set(submission.clientOrderId, outcome);

    for (const cancelledId of outcome.cancelledRestingOrderIds) {
      this.cancelledOrderIds.add(cancelledId);
    }

    if (outcome.makerFills.length > 0) {
      for (const fill of outcome.makerFills) {
        const list = this.makerFillsByOrderId.get(fill.orderId);
        if (list !== undefined) {
          list.push(fill);
        } else {
          this.makerFillsByOrderId.set(fill.orderId, [fill]);
        }
      }
      for (const listener of this.matchListeners) {
        listener(outcome);
      }
    }
    return outcome;
  }

  public cancelOrder(orderId: string): boolean {
    const cancelled = this.matchingEngine.cancelOrder(orderId);
    if (cancelled) {
      this.cancelledOrderIds.add(orderId);
    }
    return cancelled;
  }

  public getBookSnapshot(depth = 10): OrderBookSnapshot {
    return this.book.getSnapshot(depth);
  }

  public reconcileOrder(clientOrderId: string): VenueOrderReconciliation {
    const outcome = this.outcomesByClientOrderId.get(clientOrderId);
    if (outcome === undefined) {
      return {
        lookupStatus: 'AUTHORITATIVELY_NOT_FOUND',
        clientOrderId,
      };
    }

    const orderId = outcome.order.orderId;
    const resting = this.book.getOrder(orderId);
    const makerFills = this.makerFillsByOrderId.get(orderId) ?? [];
    let makerFilled = 0;
    for (const fill of makerFills) {
      makerFilled += fill.fillQty;
    }
    const totalFilled = Math.min(outcome.order.submittedQty, outcome.order.filledQty + makerFilled);

    let status: OrderStatus;
    let remainingQty: QtyLots;
    if (resting !== undefined) {
      status = resting.remainingQty < outcome.order.submittedQty ? 'PARTIAL' : 'OPEN';
      remainingQty = resting.remainingQty;
    } else if (!outcome.accepted && outcome.order.status === 'REJECTED') {
      status = 'REJECTED';
      remainingQty = asNonNegativeLots(0);
    } else if (totalFilled === outcome.order.submittedQty) {
      status = 'FILLED';
      remainingQty = asNonNegativeLots(0);
    } else {
      status = 'CANCELLED';
      remainingQty = asNonNegativeLots(0);
    }

    return {
      lookupStatus: 'FOUND',
      clientOrderId,
      orderId,
      accepted: outcome.accepted,
      status,
      submittedQty: outcome.order.submittedQty,
      filledQty: asNonNegativeLots(totalFilled),
      remainingQty,
      takerFills: outcome.takerFills,
      makerFills: [...makerFills],
      cancelledRestingOrderIds: outcome.cancelledRestingOrderIds,
      ...(outcome.rejectionReason !== undefined ? { rejectionReason: outcome.rejectionReason } : {}),
    };
  }
}

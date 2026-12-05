import type { ExecutionReport, OrderIntent, OrderRecord, TimestampMs } from '../core/types';
import { cancelOrderThroughVenue } from './cancellation';
import { FillHandler } from './fill-handler';
import { OrderManager, isTerminalOrderStatus } from './order-manager';
import type { VenueAdapter } from './venue-adapter';

export interface ExternalSubmitResult {
  readonly accepted: boolean;
  readonly order: OrderRecord;
  readonly ownFills: readonly ExecutionReport[];
}

/**
 * Unprivileged simulated market participant submitting directly through VenueAdapter.
 * Holds NO RiskGuardian authority and cannot mint ExecutionAuthorization tokens.
 */
export class ExternalVenueParticipant {
  public readonly ownerId: string;
  private readonly venue: VenueAdapter;
  private readonly orderManager = new OrderManager();
  private readonly fillHandler = new FillHandler();
  private orderSeq = 0;

  public constructor(ownerId: string, venue: VenueAdapter) {
    this.ownerId = ownerId;
    this.venue = venue;
  }

  public submitOrder(intent: OrderIntent): ExternalSubmitResult {
    this.orderSeq += 1;
    const orderId = `${this.ownerId}-ord-${this.orderSeq}`;
    this.orderManager.registerPending(intent, this.ownerId, orderId);

    const outcome = this.venue.submitOrder({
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
    });

    for (const cancelledId of outcome.cancelledRestingOrderIds) {
      const resting = this.orderManager.getOrder(cancelledId);
      if (resting !== undefined && !isTerminalOrderStatus(resting.status)) {
        this.orderManager.transitionStatus(cancelledId, 'CANCELLED', intent.createdAt);
      }
    }

    const ownFills: ExecutionReport[] = [];
    for (const fill of outcome.takerFills) {
      if (!this.fillHandler.hasProcessedExecution(fill.execId)) {
        this.orderManager.applyFill(fill.orderId, fill.fillQty, fill.timestamp);
        this.fillHandler.applyExecution(fill);
        ownFills.push(fill);
      }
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
          intent.createdAt,
        );
      }
    }

    return { accepted: outcome.accepted, order: tracked, ownFills };
  }

  public ingestMakerFills(makerFills: readonly ExecutionReport[]): void {
    for (const fill of makerFills) {
      const order = this.orderManager.getOrder(fill.orderId);
      if (order === undefined || order.ownerId !== this.ownerId) {
        continue;
      }
      if (!this.fillHandler.hasProcessedExecution(fill.execId)) {
        this.orderManager.applyFill(fill.orderId, fill.fillQty, fill.timestamp);
        this.fillHandler.applyExecution(fill);
      }
    }
  }

  public cancelOrder(orderId: string, timestamp: TimestampMs): boolean {
    return cancelOrderThroughVenue(orderId, this.venue, this.orderManager, timestamp);
  }

  public getOrderManager(): OrderManager {
    return this.orderManager;
  }

  public getFillHandler(): FillHandler {
    return this.fillHandler;
  }
}

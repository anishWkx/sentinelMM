import type { Side, TimestampMs } from '../core/types';
import { OrderManager } from './order-manager';
import type { VenueAdapter } from './venue-adapter';

export interface CancellationSummary {
  readonly cancelledOrderIds: readonly string[];
  readonly failedOrderIds: readonly string[];
}

export function cancelOrderThroughVenue(
  orderId: string,
  venue: VenueAdapter,
  orderManager: OrderManager,
  timestamp: TimestampMs,
): boolean {
  const existing = orderManager.getOrder(orderId);
  if (existing === undefined) {
    return false;
  }
  const cancelledOnVenue = venue.cancelOrder(orderId);
  if (!cancelledOnVenue) {
    return false;
  }
  orderManager.transitionStatus(orderId, 'CANCELLED', timestamp);
  return true;
}

export function cancelAllOwnerOrders(
  ownerId: string,
  venue: VenueAdapter,
  orderManager: OrderManager,
  timestamp: TimestampMs,
  side?: Side,
): CancellationSummary {
  const active = orderManager
    .getActiveOrders(ownerId)
    .filter((o) => side === undefined || o.side === side);

  const cancelledOrderIds: string[] = [];
  const failedOrderIds: string[] = [];

  for (const order of active) {
    const ok = cancelOrderThroughVenue(order.orderId, venue, orderManager, timestamp);
    if (ok) {
      cancelledOrderIds.push(order.orderId);
    } else {
      failedOrderIds.push(order.orderId);
    }
  }

  return { cancelledOrderIds, failedOrderIds };
}

import { ExecutionError } from '../core/errors';
import { asNonNegativeLots, asSequenceNumber, safeAdd, safeSub } from '../core/precision';
import type {
  OrderIntent,
  OrderRecord,
  OrderStatus,
  QtyLots,
  SequenceNumber,
  TimestampMs,
} from '../core/types';

const ALLOWED_TRANSITIONS: Record<OrderStatus, ReadonlySet<OrderStatus>> = {
  PENDING_NEW: new Set<OrderStatus>(['OPEN', 'PARTIAL', 'FILLED', 'CANCELLED', 'REJECTED']),
  OPEN: new Set<OrderStatus>(['PARTIAL', 'FILLED', 'CANCELLED']),
  PARTIAL: new Set<OrderStatus>(['PARTIAL', 'FILLED', 'CANCELLED']),
  FILLED: new Set<OrderStatus>(),
  CANCELLED: new Set<OrderStatus>(),
  REJECTED: new Set<OrderStatus>(),
};

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return status === 'FILLED' || status === 'CANCELLED' || status === 'REJECTED';
}

export function isValidOrderTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[from].has(to);
}

/**
 * Authoritative order lifecycle registry enforcing valid state transitions,
 * unique order/client IDs, and quantity invariants.
 */
export class OrderManager {
  private readonly ordersById = new Map<string, OrderRecord>();
  private readonly orderIdByClientId = new Map<string, string>();
  private nextOrderSeq = 0;

  public registerPending(
    intent: OrderIntent,
    ownerId: string,
    orderId: string,
  ): OrderRecord {
    if (this.ordersById.has(orderId)) {
      throw new ExecutionError('DUPLICATE_ORDER_ID', 'Order ID already registered', { orderId });
    }
    if (this.orderIdByClientId.has(intent.clientOrderId)) {
      throw new ExecutionError('DUPLICATE_CLIENT_ORDER_ID', 'Client order ID already registered', {
        clientOrderId: intent.clientOrderId,
      });
    }

    this.nextOrderSeq += 1;
    const seq: SequenceNumber = asSequenceNumber(this.nextOrderSeq);

    const record: OrderRecord = {
      orderId,
      clientOrderId: intent.clientOrderId,
      ownerId,
      symbol: intent.symbol,
      side: intent.side,
      orderType: intent.orderType,
      timeInForce: intent.timeInForce,
      priceTicks: intent.priceTicks,
      submittedQty: intent.qtyLots,
      filledQty: asNonNegativeLots(0),
      remainingQty: intent.qtyLots,
      status: 'PENDING_NEW',
      createdAt: intent.createdAt,
      updatedAt: intent.createdAt,
      sequence: seq,
      decisionId: intent.decisionId,
    };

    this.ordersById.set(orderId, record);
    this.orderIdByClientId.set(intent.clientOrderId, orderId);
    return record;
  }

  public transitionStatus(
    orderId: string,
    nextStatus: OrderStatus,
    updatedAt: TimestampMs,
  ): OrderRecord {
    const existing = this.requireOrder(orderId);
    if (!isValidOrderTransition(existing.status, nextStatus)) {
      throw new ExecutionError(
        'INVALID_ORDER_TRANSITION',
        `Cannot transition order ${orderId} from ${existing.status} to ${nextStatus}`,
        { orderId, from: existing.status, to: nextStatus },
      );
    }

    const remainingQty =
      nextStatus === 'CANCELLED' || nextStatus === 'REJECTED'
        ? asNonNegativeLots(0)
        : existing.remainingQty;

    const updated: OrderRecord = {
      ...existing,
      status: nextStatus,
      remainingQty,
      updatedAt,
    };
    this.ordersById.set(orderId, updated);
    return updated;
  }

  public applyFill(orderId: string, fillQty: QtyLots, updatedAt: TimestampMs): OrderRecord {
    const existing = this.requireOrder(orderId);
    if (isTerminalOrderStatus(existing.status)) {
      throw new ExecutionError(
        'FILL_ON_TERMINAL_ORDER',
        `Cannot apply fill to terminal order ${orderId} (${existing.status})`,
        { orderId, status: existing.status },
      );
    }
    if (fillQty <= 0 || fillQty > existing.remainingQty) {
      throw new ExecutionError('INVALID_FILL_QUANTITY', 'Fill quantity exceeds remaining quantity', {
        orderId,
        fillQty,
        remainingQty: existing.remainingQty,
      });
    }

    const nextFilled = asNonNegativeLots(safeAdd(existing.filledQty, fillQty, 'order.filledQty'));
    const nextRemaining = asNonNegativeLots(
      safeSub(existing.remainingQty, fillQty, 'order.remainingQty'),
    );
    if (nextFilled + nextRemaining !== existing.submittedQty) {
      throw new ExecutionError('ORDER_QTY_INVARIANT_BROKEN', 'filled + remaining != submitted', {
        orderId,
        nextFilled,
        nextRemaining,
        submittedQty: existing.submittedQty,
      });
    }

    const nextStatus: OrderStatus = nextRemaining === 0 ? 'FILLED' : 'PARTIAL';
    if (!isValidOrderTransition(existing.status, nextStatus)) {
      throw new ExecutionError(
        'INVALID_ORDER_TRANSITION',
        `Cannot transition order ${orderId} from ${existing.status} to ${nextStatus}`,
      );
    }

    const updated: OrderRecord = {
      ...existing,
      filledQty: nextFilled,
      remainingQty: nextRemaining,
      status: nextStatus,
      updatedAt,
    };
    this.ordersById.set(orderId, updated);
    return updated;
  }

  public getOrder(orderId: string): OrderRecord | undefined {
    return this.ordersById.get(orderId);
  }

  public getOrderByClientId(clientOrderId: string): OrderRecord | undefined {
    const orderId = this.orderIdByClientId.get(clientOrderId);
    return orderId !== undefined ? this.ordersById.get(orderId) : undefined;
  }

  public getActiveOrders(ownerId?: string): OrderRecord[] {
    const active: OrderRecord[] = [];
    for (const order of this.ordersById.values()) {
      if (!isTerminalOrderStatus(order.status) && (ownerId === undefined || order.ownerId === ownerId)) {
        active.push(order);
      }
    }
    return active;
  }

  public getAllOrders(ownerId?: string): OrderRecord[] {
    const all: OrderRecord[] = [];
    for (const order of this.ordersById.values()) {
      if (ownerId === undefined || order.ownerId === ownerId) {
        all.push(order);
      }
    }
    return all;
  }

  public countActiveOrders(ownerId?: string): number {
    let count = 0;
    for (const order of this.ordersById.values()) {
      if (!isTerminalOrderStatus(order.status) && (ownerId === undefined || order.ownerId === ownerId)) {
        count += 1;
      }
    }
    return count;
  }

  private requireOrder(orderId: string): OrderRecord {
    const order = this.ordersById.get(orderId);
    if (order === undefined) {
      throw new ExecutionError('ORDER_NOT_FOUND', `Unknown order ${orderId}`, { orderId });
    }
    return order;
  }
}

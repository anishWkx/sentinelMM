import { ExecutionError } from '../core/errors';
import { asNonNegativeLots, safeAdd, safeSub } from '../core/precision';
import type { OrderRecord, PriceTicks, QtyLots } from '../core/types';

export interface RestingBookOrder {
  readonly order: OrderRecord;
  remainingQty: QtyLots;
}

/**
 * Single price level maintaining strict FIFO price-time queue and exact total volume.
 */
export class PriceLevel {
  public readonly priceTicks: PriceTicks;
  private readonly queue: RestingBookOrder[] = [];
  private totalQty: number = 0;

  public constructor(priceTicks: PriceTicks) {
    this.priceTicks = priceTicks;
  }

  public get totalQtyLots(): QtyLots {
    return asNonNegativeLots(this.totalQty);
  }

  public get orderCount(): number {
    return this.queue.length;
  }

  public isEmpty(): boolean {
    return this.queue.length === 0;
  }

  public enqueue(entry: RestingBookOrder): void {
    if (entry.order.priceTicks !== this.priceTicks) {
      throw new ExecutionError('PRICE_LEVEL_MISMATCH', 'Order price does not match level price', {
        levelPrice: this.priceTicks,
        orderPrice: entry.order.priceTicks,
      });
    }
    if (entry.remainingQty <= 0) {
      throw new ExecutionError('INVALID_RESTING_QTY', 'Cannot enqueue zero-quantity order');
    }
    this.queue.push(entry);
    this.totalQty = safeAdd(this.totalQty, entry.remainingQty, 'priceLevel.totalQty');
  }

  public peekFront(): RestingBookOrder | undefined {
    return this.queue[0];
  }

  public applyFrontFill(fillQty: QtyLots): void {
    const front = this.queue[0];
    if (front === undefined) {
      throw new ExecutionError('EMPTY_PRICE_LEVEL', 'Cannot fill from empty price level');
    }
    if (fillQty <= 0 || fillQty > front.remainingQty) {
      throw new ExecutionError('INVALID_FILL_QTY', 'Fill quantity exceeds resting order remaining qty', {
        fillQty,
        remainingQty: front.remainingQty,
      });
    }
    front.remainingQty = asNonNegativeLots(safeSub(front.remainingQty, fillQty, 'front.remainingQty'));
    this.totalQty = safeSub(this.totalQty, fillQty, 'priceLevel.totalQty');
    if (front.remainingQty === 0) {
      this.queue.shift();
    }
  }

  public removeOrder(orderId: string): RestingBookOrder | undefined {
    const idx = this.queue.findIndex((item) => item.order.orderId === orderId);
    if (idx === -1) {
      return undefined;
    }
    const [removed] = this.queue.splice(idx, 1);
    if (removed !== undefined) {
      this.totalQty = safeSub(this.totalQty, removed.remainingQty, 'priceLevel.totalQty');
    }
    return removed;
  }

  public entries(): readonly RestingBookOrder[] {
    return this.queue;
  }
}

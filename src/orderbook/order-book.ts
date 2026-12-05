import { ExecutionError } from '../core/errors';
import { asNonNegativeLots } from '../core/precision';
import type {
  BookHealthStatus,
  InstrumentSpec,
  OrderRecord,
  PriceTicks,
  QtyLots,
  Side,
} from '../core/types';
import { PriceLevel, type RestingBookOrder } from './price-level';
import { estimateQueuePosition, type QueuePositionSnapshot } from './queue-position';

export interface BookLevelView {
  readonly priceTicks: PriceTicks;
  readonly totalQtyLots: QtyLots;
  readonly orderCount: number;
}

export interface OrderBookSnapshot {
  readonly symbol: string;
  readonly bids: readonly BookLevelView[];
  readonly asks: readonly BookLevelView[];
  readonly bestBidTicks: PriceTicks | null;
  readonly bestAskTicks: PriceTicks | null;
  readonly midPriceTicks: number | null;
  readonly spreadTicks: number | null;
  readonly health: BookHealthStatus;
}

interface IndexedEntry {
  readonly side: Side;
  readonly priceTicks: PriceTicks;
  readonly entry: RestingBookOrder;
}

/**
 * Deterministic L2/L3 Limit Order Book maintaining strict price-time priority.
 * Bids sorted descending by price; Asks sorted ascending by price.
 */
export class OrderBook {
  public readonly instrument: InstrumentSpec;
  private readonly bidLevels = new Map<PriceTicks, PriceLevel>();
  private readonly askLevels = new Map<PriceTicks, PriceLevel>();
  private readonly sortedBidPrices: PriceTicks[] = [];
  private readonly sortedAskPrices: PriceTicks[] = [];
  private readonly orderIndex = new Map<string, IndexedEntry>();

  public constructor(instrument: InstrumentSpec) {
    this.instrument = instrument;
  }

  public addRestingOrder(order: OrderRecord): void {
    if (order.symbol !== this.instrument.symbol) {
      throw new ExecutionError('SYMBOL_MISMATCH', 'Order symbol does not match book', {
        expected: this.instrument.symbol,
        received: order.symbol,
      });
    }
    if (this.orderIndex.has(order.orderId)) {
      throw new ExecutionError('DUPLICATE_ORDER_ID', 'Order already exists in book', {
        orderId: order.orderId,
      });
    }
    if (order.remainingQty <= 0) {
      throw new ExecutionError('INVALID_RESTING_QTY', 'Cannot add order with zero remainingQty');
    }

    const levelMap = order.side === 'BID' ? this.bidLevels : this.askLevels;
    const priceList = order.side === 'BID' ? this.sortedBidPrices : this.sortedAskPrices;
    let level = levelMap.get(order.priceTicks);
    if (level === undefined) {
      level = new PriceLevel(order.priceTicks);
      levelMap.set(order.priceTicks, level);
      this.insertSortedPrice(priceList, order.priceTicks, order.side === 'BID');
    }

    const entry: RestingBookOrder = {
      order,
      remainingQty: order.remainingQty,
    };
    level.enqueue(entry);
    this.orderIndex.set(order.orderId, {
      side: order.side,
      priceTicks: order.priceTicks,
      entry,
    });
  }

  public cancelOrder(orderId: string): RestingBookOrder | undefined {
    const indexed = this.orderIndex.get(orderId);
    if (indexed === undefined) {
      return undefined;
    }
    const levelMap = indexed.side === 'BID' ? this.bidLevels : this.askLevels;
    const priceList = indexed.side === 'BID' ? this.sortedBidPrices : this.sortedAskPrices;
    const level = levelMap.get(indexed.priceTicks);
    if (level === undefined) {
      this.orderIndex.delete(orderId);
      return undefined;
    }

    const removed = level.removeOrder(orderId);
    this.orderIndex.delete(orderId);
    if (level.isEmpty()) {
      levelMap.delete(indexed.priceTicks);
      this.removeSortedPrice(priceList, indexed.priceTicks);
    }
    return removed;
  }

  public getBestPrice(side: Side): PriceTicks | null {
    const list = side === 'BID' ? this.sortedBidPrices : this.sortedAskPrices;
    return list[0] ?? null;
  }

  public getBestLevel(side: Side): PriceLevel | undefined {
    const best = this.getBestPrice(side);
    if (best === null) {
      return undefined;
    }
    const map = side === 'BID' ? this.bidLevels : this.askLevels;
    return map.get(best);
  }

  public applyBestLevelFill(side: Side, fillQty: QtyLots): RestingBookOrder {
    const level = this.getBestLevel(side);
    if (level === undefined) {
      throw new ExecutionError('EMPTY_BOOK_SIDE', `No resting ${side} level to fill`);
    }
    const front = level.peekFront();
    if (front === undefined) {
      throw new ExecutionError('EMPTY_PRICE_LEVEL', 'Best price level unexpectedly empty');
    }
    level.applyFrontFill(fillQty);
    if (front.remainingQty === 0) {
      this.orderIndex.delete(front.order.orderId);
    }
    if (level.isEmpty()) {
      const map = side === 'BID' ? this.bidLevels : this.askLevels;
      const list = side === 'BID' ? this.sortedBidPrices : this.sortedAskPrices;
      map.delete(level.priceTicks);
      this.removeSortedPrice(list, level.priceTicks);
    }
    return front;
  }

  public hasOrder(orderId: string): boolean {
    return this.orderIndex.has(orderId);
  }

  public getOrder(orderId: string): RestingBookOrder | undefined {
    return this.orderIndex.get(orderId)?.entry;
  }

  public getQueuePosition(orderId: string): QueuePositionSnapshot | undefined {
    const indexed = this.orderIndex.get(orderId);
    if (indexed === undefined) {
      return undefined;
    }
    const levelMap = indexed.side === 'BID' ? this.bidLevels : this.askLevels;
    const level = levelMap.get(indexed.priceTicks);
    if (level === undefined) {
      return undefined;
    }
    return estimateQueuePosition(level, orderId);
  }

  public getHealthStatus(): BookHealthStatus {
    const bestBid = this.getBestPrice('BID');
    const bestAsk = this.getBestPrice('ASK');
    if (bestBid === null && bestAsk === null) {
      return 'EMPTY';
    }
    if (bestBid === null || bestAsk === null) {
      return 'ONE_SIDED';
    }
    if (bestBid === bestAsk) {
      return 'LOCKED';
    }
    if (bestBid > bestAsk) {
      return 'CROSSED';
    }
    return 'VALID';
  }

  public getSnapshot(maxDepth = 10): OrderBookSnapshot {
    const depth = Math.max(1, maxDepth);
    const bids: BookLevelView[] = [];
    for (let i = 0; i < Math.min(depth, this.sortedBidPrices.length); i += 1) {
      const px = this.sortedBidPrices[i]!;
      const lvl = this.bidLevels.get(px)!;
      bids.push({
        priceTicks: px,
        totalQtyLots: lvl.totalQtyLots,
        orderCount: lvl.orderCount,
      });
    }

    const asks: BookLevelView[] = [];
    for (let i = 0; i < Math.min(depth, this.sortedAskPrices.length); i += 1) {
      const px = this.sortedAskPrices[i]!;
      const lvl = this.askLevels.get(px)!;
      asks.push({
        priceTicks: px,
        totalQtyLots: lvl.totalQtyLots,
        orderCount: lvl.orderCount,
      });
    }

    const bestBidTicks = this.getBestPrice('BID');
    const bestAskTicks = this.getBestPrice('ASK');
    const midPriceTicks =
      bestBidTicks !== null && bestAskTicks !== null ? (bestBidTicks + bestAskTicks) / 2 : null;
    const spreadTicks =
      bestBidTicks !== null && bestAskTicks !== null ? bestAskTicks - bestBidTicks : null;

    return {
      symbol: this.instrument.symbol,
      bids,
      asks,
      bestBidTicks,
      bestAskTicks,
      midPriceTicks,
      spreadTicks,
      health: this.getHealthStatus(),
    };
  }

  public getTotalDepthLots(side: Side, maxLevels = 10): QtyLots {
    const prices = side === 'BID' ? this.sortedBidPrices : this.sortedAskPrices;
    const map = side === 'BID' ? this.bidLevels : this.askLevels;
    let total = 0;
    for (let i = 0; i < Math.min(maxLevels, prices.length); i += 1) {
      const lvl = map.get(prices[i]!);
      if (lvl !== undefined) {
        total += lvl.totalQtyLots;
      }
    }
    return asNonNegativeLots(total);
  }

  public clear(): void {
    this.bidLevels.clear();
    this.askLevels.clear();
    this.sortedBidPrices.length = 0;
    this.sortedAskPrices.length = 0;
    this.orderIndex.clear();
  }

  private insertSortedPrice(list: PriceTicks[], price: PriceTicks, descending: boolean): void {
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const midVal = list[mid]!;
      const shouldGoRight = descending ? midVal > price : midVal < price;
      if (shouldGoRight) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    list.splice(low, 0, price);
  }

  private removeSortedPrice(list: PriceTicks[], price: PriceTicks): void {
    const idx = list.indexOf(price);
    if (idx !== -1) {
      list.splice(idx, 1);
    }
  }
}

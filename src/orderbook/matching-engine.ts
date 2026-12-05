import { ExecutionError } from '../core/errors';
import {
  asNonNegativeLots,
  asPriceTicks,
  asQtyLots,
  asSequenceNumber,
  computeFeeLedgerUnits,
} from '../core/precision';
import type {
  ExecutionReport,
  OrderRecord,
  OrderType,
  PriceTicks,
  QtyLots,
  SequenceNumber,
  Side,
  TimeInForce,
  TimestampMs,
} from '../core/types';
import type { OrderBook } from './order-book';

export type SelfTradePreventionMode = 'CANCEL_RESTING' | 'REJECT_INCOMING' | 'ALLOW';

export interface MatchSubmission {
  readonly orderId: string;
  readonly clientOrderId: string;
  readonly ownerId: string;
  readonly symbol: string;
  readonly side: Side;
  readonly orderType: OrderType;
  readonly timeInForce: TimeInForce;
  readonly priceTicks: PriceTicks;
  readonly qtyLots: QtyLots;
  readonly timestamp: TimestampMs;
  readonly decisionId?: string;
}

export interface MatchOutcome {
  readonly accepted: boolean;
  readonly order: OrderRecord;
  readonly takerFills: readonly ExecutionReport[];
  readonly makerFills: readonly ExecutionReport[];
  readonly cancelledRestingOrderIds: readonly string[];
  readonly rejectionReason?: string;
}

/**
 * Deterministic single-instrument price-time priority matching engine.
 * - Matches incoming aggressive orders against opposite resting queue at maker's price.
 * - Supports explicit self-trade prevention (default: CANCEL_RESTING).
 * - Never allows IOC remainders to rest on the book.
 */
export class MatchingEngine {
  private readonly book: OrderBook;
  private readonly stpMode: SelfTradePreventionMode;
  private nextSeq = 0;
  private nextExecNum = 0;

  public constructor(book: OrderBook, stpMode: SelfTradePreventionMode = 'CANCEL_RESTING') {
    this.book = book;
    this.stpMode = stpMode;
  }

  public submitOrder(submission: MatchSubmission): MatchOutcome {
    const instrument = this.book.instrument;
    if (submission.symbol !== instrument.symbol) {
      const seq = this.allocateSeq();
      const rejected = this.buildRejectedOrder(submission, seq);
      return {
        accepted: false,
        order: rejected,
        takerFills: [],
        makerFills: [],
        cancelledRestingOrderIds: [],
        rejectionReason: `Symbol mismatch: expected ${instrument.symbol}`,
      };
    }

    // Re-validate price & qty against instrument bounds at execution boundary.
    const priceTicks = asPriceTicks(submission.priceTicks, instrument);
    const qtyLots = asQtyLots(submission.qtyLots, instrument);

    const seq = this.allocateSeq();
    const oppositeSide: Side = submission.side === 'BID' ? 'ASK' : 'BID';
    const takerFills: ExecutionReport[] = [];
    const makerFills: ExecutionReport[] = [];
    const cancelledRestingOrderIds: string[] = [];

    let remaining = qtyLots as number;
    let filled = 0;

    while (remaining > 0) {
      const bestOppositePrice = this.book.getBestPrice(oppositeSide);
      if (bestOppositePrice === null) {
        break;
      }
      const crosses =
        submission.side === 'BID'
          ? priceTicks >= bestOppositePrice
          : priceTicks <= bestOppositePrice;
      if (!crosses) {
        break;
      }

      const bestLevel = this.book.getBestLevel(oppositeSide);
      const resting = bestLevel?.peekFront();
      if (resting === undefined) {
        break;
      }

      if (resting.order.ownerId === submission.ownerId && this.stpMode !== 'ALLOW') {
        if (this.stpMode === 'REJECT_INCOMING') {
          const cancelledOrder: OrderRecord = {
            orderId: submission.orderId,
            clientOrderId: submission.clientOrderId,
            ownerId: submission.ownerId,
            symbol: submission.symbol,
            side: submission.side,
            orderType: submission.orderType,
            timeInForce: submission.timeInForce,
            priceTicks,
            submittedQty: qtyLots,
            filledQty: asNonNegativeLots(filled),
            remainingQty: asNonNegativeLots(0),
            status: filled > 0 ? 'CANCELLED' : 'REJECTED',
            createdAt: submission.timestamp,
            updatedAt: submission.timestamp,
            sequence: seq,
            ...(submission.decisionId !== undefined ? { decisionId: submission.decisionId } : {}),
          };
          return {
            accepted: filled > 0,
            order: cancelledOrder,
            takerFills,
            makerFills,
            cancelledRestingOrderIds,
            rejectionReason: 'Self-trade prevented (REJECT_INCOMING)',
          };
        }
        // CANCEL_RESTING: cancel stale self order and continue matching.
        const removed = this.book.cancelOrder(resting.order.orderId);
        if (removed !== undefined) {
          cancelledRestingOrderIds.push(removed.order.orderId);
        }
        continue;
      }

      const matchQty = asQtyLots(Math.min(remaining, resting.remainingQty), instrument);
      const execPrice = resting.order.priceTicks;

      const filledResting = this.book.applyBestLevelFill(oppositeSide, matchQty);
      const execSeq = this.allocateSeq();

      const takerFee = computeFeeLedgerUnits(execPrice, matchQty, instrument.takerFeeBps);
      const makerFee = computeFeeLedgerUnits(execPrice, matchQty, instrument.makerFeeBps);

      remaining -= matchQty;
      filled += matchQty;

      const takerExecId = this.allocateExecId();
      const makerExecId = this.allocateExecId();

      takerFills.push({
        execId: takerExecId,
        orderId: submission.orderId,
        clientOrderId: submission.clientOrderId,
        symbol: submission.symbol,
        side: submission.side,
        fillPriceTicks: execPrice,
        fillQty: matchQty,
        remainingQty: asNonNegativeLots(remaining),
        liquidityRole: 'TAKER',
        feeLedgerUnits: takerFee,
        timestamp: submission.timestamp,
        sequence: execSeq,
      });

      makerFills.push({
        execId: makerExecId,
        orderId: filledResting.order.orderId,
        clientOrderId: filledResting.order.clientOrderId,
        symbol: filledResting.order.symbol,
        side: filledResting.order.side,
        fillPriceTicks: execPrice,
        fillQty: matchQty,
        remainingQty: filledResting.remainingQty,
        liquidityRole: 'MAKER',
        feeLedgerUnits: makerFee,
        timestamp: submission.timestamp,
        sequence: execSeq,
      });
    }

    let finalStatus: OrderRecord['status'];
    let finalRemaining = remaining;

    if (remaining === 0) {
      finalStatus = 'FILLED';
    } else if (submission.timeInForce === 'IOC' || submission.orderType === 'MARKETABLE_LIMIT') {
      finalStatus = 'CANCELLED';
      finalRemaining = 0;
    } else {
      finalStatus = filled > 0 ? 'PARTIAL' : 'OPEN';
    }

    const finalOrder: OrderRecord = {
      orderId: submission.orderId,
      clientOrderId: submission.clientOrderId,
      ownerId: submission.ownerId,
      symbol: submission.symbol,
      side: submission.side,
      orderType: submission.orderType,
      timeInForce: submission.timeInForce,
      priceTicks,
      submittedQty: qtyLots,
      filledQty: asNonNegativeLots(filled),
      remainingQty: asNonNegativeLots(finalRemaining),
      status: finalStatus,
      createdAt: submission.timestamp,
      updatedAt: submission.timestamp,
      sequence: seq,
      ...(submission.decisionId !== undefined ? { decisionId: submission.decisionId } : {}),
    };

    if (finalStatus === 'OPEN' || finalStatus === 'PARTIAL') {
      this.book.addRestingOrder(finalOrder);
    }

    return {
      accepted: true,
      order: finalOrder,
      takerFills,
      makerFills,
      cancelledRestingOrderIds,
    };
  }

  public cancelOrder(orderId: string): boolean {
    return this.book.cancelOrder(orderId) !== undefined;
  }

  public resetSequenceCounters(): void {
    this.nextSeq = 0;
    this.nextExecNum = 0;
  }

  private allocateSeq(): SequenceNumber {
    this.nextSeq += 1;
    return asSequenceNumber(this.nextSeq);
  }

  private allocateExecId(): string {
    this.nextExecNum += 1;
    return `exec-${this.nextExecNum}`;
  }

  private buildRejectedOrder(submission: MatchSubmission, seq: SequenceNumber): OrderRecord {
    if (submission.qtyLots <= 0 || submission.priceTicks <= 0) {
      throw new ExecutionError('INVALID_ORDER_PARAMS', 'Invalid price or quantity in submission');
    }
    return {
      orderId: submission.orderId,
      clientOrderId: submission.clientOrderId,
      ownerId: submission.ownerId,
      symbol: submission.symbol,
      side: submission.side,
      orderType: submission.orderType,
      timeInForce: submission.timeInForce,
      priceTicks: submission.priceTicks,
      submittedQty: submission.qtyLots,
      filledQty: asNonNegativeLots(0),
      remainingQty: asNonNegativeLots(0),
      status: 'REJECTED',
      createdAt: submission.timestamp,
      updatedAt: submission.timestamp,
      sequence: seq,
      ...(submission.decisionId !== undefined ? { decisionId: submission.decisionId } : {}),
    };
  }
}

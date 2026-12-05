import { z } from 'zod';
import {
  asPriceTicks,
  asQtyLots,
  asSequenceNumber,
  asTimestampMs,
} from '../core/precision';
import type {
  BookHealthStatus,
  InstrumentSpec,
  PriceTicks,
  QtyLots,
  SequenceNumber,
  Side,
  TimestampMs,
} from '../core/types';

export const TradeEventSchema = z
  .object({
    type: z.literal('TRADE'),
    symbol: z.string().min(1),
    tradeId: z.string().min(1),
    aggressorSide: z.enum(['BID', 'ASK']),
    price: z.number().finite().positive(),
    qty: z.number().finite().positive(),
    timestamp: z.number().int().nonnegative(),
    sequence: z.number().int().nonnegative(),
  })
  .strict();

export const BookTopEventSchema = z
  .object({
    type: z.literal('BOOK_TOP'),
    symbol: z.string().min(1),
    bestBid: z.number().finite().positive().nullable(),
    bestBidQty: z.number().finite().nonnegative(),
    bestAsk: z.number().finite().positive().nullable(),
    bestAskQty: z.number().finite().nonnegative(),
    timestamp: z.number().int().nonnegative(),
    sequence: z.number().int().nonnegative(),
  })
  .strict();

export const RawMarketEventSchema = z.discriminatedUnion('type', [
  TradeEventSchema,
  BookTopEventSchema,
]);

export type RawMarketEvent = z.infer<typeof RawMarketEventSchema>;

export interface ValidatedTrade {
  readonly tradeId: string;
  readonly symbol: string;
  readonly aggressorSide: Side;
  readonly priceTicks: PriceTicks;
  readonly qtyLots: QtyLots;
  readonly timestamp: TimestampMs;
  readonly sequence: SequenceNumber;
}

export interface DataIntegrityResult {
  readonly valid: boolean;
  readonly action: 'ACCEPT' | 'IGNORE_DUPLICATE' | 'QUARANTINE_OUT_OF_ORDER' | 'REJECT_INVALID';
  readonly reason: string;
  readonly bookHealthOverride?: BookHealthStatus;
}

/**
 * Validates incoming market-data events against schema, tick/lot increments,
 * sequence monotonicity, duplicate detection, and freshness policies.
 * Never silently repairs invalid or crossed market states.
 */
export class MarketDataValidator {
  private readonly instrument: InstrumentSpec;
  private readonly maxStaleMs: number;
  private readonly maxJumpBps: number;
  private lastSequence = -1;
  private lastTimestamp = -1;
  private lastValidMidTicks: number | null = null;
  private readonly seenTradeIds = new Set<string>();
  private readonly maxSeenTradeIds: number;
  private readonly tradeIdQueue: string[] = [];

  public constructor(
    instrument: InstrumentSpec,
    options: { maxStaleMs?: number; maxJumpBps?: number; maxSeenTradeIds?: number } = {},
  ) {
    this.instrument = instrument;
    this.maxStaleMs = options.maxStaleMs ?? 5000;
    this.maxJumpBps = options.maxJumpBps ?? 1500; // 15% single-tick jump circuit flag
    this.maxSeenTradeIds = options.maxSeenTradeIds ?? 50_000;
  }

  public validateEvent(raw: unknown, currentClockMs: TimestampMs): DataIntegrityResult {
    const parsed = RawMarketEventSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        valid: false,
        action: 'REJECT_INVALID',
        reason: 'Malformed market data schema',
        bookHealthOverride: 'INVALID',
      };
    }

    const event = parsed.data;

    if (event.symbol !== this.instrument.symbol) {
      return {
        valid: false,
        action: 'REJECT_INVALID',
        reason: `Unexpected symbol ${event.symbol}`,
        bookHealthOverride: 'INVALID',
      };
    }

    if (currentClockMs - event.timestamp > this.maxStaleMs) {
      return {
        valid: false,
        action: 'REJECT_INVALID',
        reason: `Stale market event (${currentClockMs - event.timestamp}ms old)`,
        bookHealthOverride: 'STALE',
      };
    }

    if (event.sequence === this.lastSequence) {
      return {
        valid: false,
        action: 'IGNORE_DUPLICATE',
        reason: `Duplicate sequence ${event.sequence}`,
      };
    }

    if (event.sequence < this.lastSequence) {
      return {
        valid: false,
        action: 'QUARANTINE_OUT_OF_ORDER',
        reason: `Out-of-order sequence ${event.sequence} < ${this.lastSequence}`,
      };
    }

    if (event.timestamp < this.lastTimestamp) {
      return {
        valid: false,
        action: 'QUARANTINE_OUT_OF_ORDER',
        reason: `Timestamp regression ${event.timestamp} < ${this.lastTimestamp}`,
      };
    }

    if (event.type === 'TRADE') {
      if (this.seenTradeIds.has(event.tradeId)) {
        return {
          valid: false,
          action: 'IGNORE_DUPLICATE',
          reason: `Duplicate tradeId ${event.tradeId}`,
        };
      }
      try {
        const pxTicks = asPriceTicks(Math.round(event.price / this.instrument.tickSize), this.instrument);
        const exactCheck = Math.abs(event.price / this.instrument.tickSize - pxTicks) <= 1e-6;
        if (!exactCheck) {
          return {
            valid: false,
            action: 'REJECT_INVALID',
            reason: 'Trade price is off-tick',
            bookHealthOverride: 'INVALID',
          };
        }
        const qtyLots = asQtyLots(Math.round(event.qty / this.instrument.lotSize), this.instrument);
        const exactQty = Math.abs(event.qty / this.instrument.lotSize - qtyLots) <= 1e-6;
        if (!exactQty) {
          return {
            valid: false,
            action: 'REJECT_INVALID',
            reason: 'Trade quantity is off-lot',
            bookHealthOverride: 'INVALID',
          };
        }
        if (this.lastValidMidTicks !== null && this.lastValidMidTicks > 0) {
          const moveBps =
            (Math.abs(pxTicks - this.lastValidMidTicks) / this.lastValidMidTicks) * 10_000;
          if (moveBps > this.maxJumpBps) {
            return {
              valid: false,
              action: 'REJECT_INVALID',
              reason: `Abnormal price jump (${moveBps.toFixed(1)} bps exceeds ${this.maxJumpBps} bps)`,
              bookHealthOverride: 'INVALID',
            };
          }
        }
      } catch {
        return {
          valid: false,
          action: 'REJECT_INVALID',
          reason: 'Trade price or quantity failed precision bounds',
          bookHealthOverride: 'INVALID',
        };
      }
      this.recordTradeId(event.tradeId);
    } else {
      if (event.bestBid !== null && event.bestAsk !== null) {
        if (event.bestBid === event.bestAsk) {
          return {
            valid: false,
            action: 'REJECT_INVALID',
            reason: 'Locked book detected (bestBid === bestAsk)',
            bookHealthOverride: 'LOCKED',
          };
        }
        if (event.bestBid > event.bestAsk) {
          return {
            valid: false,
            action: 'REJECT_INVALID',
            reason: 'Crossed book detected (bestBid > bestAsk)',
            bookHealthOverride: 'CROSSED',
          };
        }
        const midTicks = ((event.bestBid + event.bestAsk) / 2) / this.instrument.tickSize;
        this.lastValidMidTicks = midTicks;
      }
    }

    this.lastSequence = event.sequence;
    this.lastTimestamp = event.timestamp;
    asTimestampMs(event.timestamp);
    asSequenceNumber(event.sequence);

    return {
      valid: true,
      action: 'ACCEPT',
      reason: 'Market event validated',
    };
  }

  public isStale(lastUpdateMs: TimestampMs | null, currentClockMs: TimestampMs): boolean {
    if (lastUpdateMs === null) {
      return true;
    }
    return currentClockMs - lastUpdateMs > this.maxStaleMs;
  }

  private recordTradeId(tradeId: string): void {
    this.seenTradeIds.add(tradeId);
    this.tradeIdQueue.push(tradeId);
    if (this.tradeIdQueue.length > this.maxSeenTradeIds) {
      const oldest = this.tradeIdQueue.shift();
      if (oldest !== undefined) {
        this.seenTradeIds.delete(oldest);
      }
    }
  }
}

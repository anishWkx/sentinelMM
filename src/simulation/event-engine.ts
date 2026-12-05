import { ResourceLimitError } from '../core/errors';
import type { TimestampMs } from '../core/types';

export interface ScheduledEvent<T = unknown> {
  readonly timestamp: TimestampMs;
  readonly sequence: number;
  readonly kind: string;
  readonly payload: T;
}

/**
 * Bounded deterministic event queue ordered by (timestamp, sequence).
 * Prevents unbounded queue memory exhaustion via explicit hard capacity limit.
 */
export class EventEngine<T = unknown> {
  private readonly maxQueueSize: number;
  private readonly queue: ScheduledEvent<T>[] = [];
  private nextSeq = 0;

  public constructor(maxQueueSize = 50_000) {
    this.maxQueueSize = Math.max(10, maxQueueSize);
  }

  public enqueue(timestamp: TimestampMs, kind: string, payload: T): ScheduledEvent<T> {
    if (this.queue.length >= this.maxQueueSize) {
      throw new ResourceLimitError('Simulation event queue capacity exceeded', {
        maxQueueSize: this.maxQueueSize,
      });
    }
    this.nextSeq += 1;
    const event: ScheduledEvent<T> = {
      timestamp,
      sequence: this.nextSeq,
      kind,
      payload,
    };

    // Binary insert to preserve strict (timestamp, sequence) ordering
    let low = 0;
    let high = this.queue.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const cur = this.queue[mid]!;
      const before =
        cur.timestamp < event.timestamp ||
        (cur.timestamp === event.timestamp && cur.sequence < event.sequence);
      if (before) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    this.queue.splice(low, 0, event);
    return event;
  }

  public dequeue(): ScheduledEvent<T> | undefined {
    return this.queue.shift();
  }

  public peek(): ScheduledEvent<T> | undefined {
    return this.queue[0];
  }

  public size(): number {
    return this.queue.length;
  }

  public clear(): void {
    this.queue.length = 0;
    this.nextSeq = 0;
  }
}

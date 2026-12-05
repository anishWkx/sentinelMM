import { PrecisionError } from './errors';
import { asTimestampMs } from './precision';
import type { TimestampMs } from './types';

export interface Clock {
  now(): TimestampMs;
}

/**
 * Deterministic simulated clock that advances strictly monotonically.
 * Rejects non-finite, negative, or backward time jumps.
 */
export class SimulatedClock implements Clock {
  private currentMs: TimestampMs;

  public constructor(initialMs = 0) {
    this.currentMs = asTimestampMs(initialMs);
  }

  public now(): TimestampMs {
    return this.currentMs;
  }

  public advanceBy(deltaMs: number): TimestampMs {
    if (!Number.isSafeInteger(deltaMs) || deltaMs < 0) {
      throw new PrecisionError('Clock advance delta must be a non-negative safe integer', {
        deltaMs,
      });
    }
    this.currentMs = asTimestampMs(this.currentMs + deltaMs);
    return this.currentMs;
  }

  public advanceTo(targetMs: number): TimestampMs {
    const validated = asTimestampMs(targetMs);
    if (validated < this.currentMs) {
      throw new PrecisionError('Simulated clock cannot move backwards', {
        currentMs: this.currentMs,
        targetMs: validated,
      });
    }
    this.currentMs = validated;
    return this.currentMs;
  }

  public reset(initialMs = 0): void {
    this.currentMs = asTimestampMs(initialMs);
  }
}

/**
 * Wall-clock implementation for HTTP/security session timing only.
 * Never use SystemClock inside deterministic trading or simulation loops.
 */
export class SystemClock implements Clock {
  public now(): TimestampMs {
    return asTimestampMs(Date.now());
  }
}

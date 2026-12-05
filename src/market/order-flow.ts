import type { QtyLots, Side, TimestampMs } from '../core/types';

export interface FlowObservation {
  readonly timestamp: TimestampMs;
  readonly side: Side;
  readonly qtyLots: QtyLots;
}

export interface OrderFlowMetrics {
  readonly signedTradeFlowLots: number;
  readonly totalTradeVolumeLots: number;
  readonly tradeCountInWindow: number;
  readonly tradeIntensityPerSecond: number;
  readonly normalizedFlow: number;
}

/**
 * Causal rolling-window signed trade flow and intensity tracker.
 * Only inspects trades within [nowMs - windowMs, nowMs].
 */
export class OrderFlowTracker {
  private readonly windowMs: number;
  /**
   * Prior volume damping constant (lots) preventing single small fills from
   * saturating normalized flow to +-1.0.
   */
  private readonly minConfidenceVolumeLots: number;
  private readonly buffer: FlowObservation[] = [];

  public constructor(windowMs = 5000, minConfidenceVolumeLots = 12) {
    this.windowMs = Math.max(100, windowMs);
    this.minConfidenceVolumeLots = Math.max(0, minConfidenceVolumeLots);
  }

  public recordTrade(side: Side, qtyLots: QtyLots, timestamp: TimestampMs): void {
    this.buffer.push({ timestamp, side, qtyLots });
    this.pruneExpired(timestamp);
  }

  public getMetrics(nowMs: TimestampMs): OrderFlowMetrics {
    this.pruneExpired(nowMs);
    let signed = 0;
    let total = 0;
    for (const obs of this.buffer) {
      const qty = obs.qtyLots as number;
      total += qty;
      signed += obs.side === 'BID' ? qty : -qty;
    }
    const windowSec = this.windowMs / 1000;
    const intensity = this.buffer.length / windowSec;
    const denom = total + this.minConfidenceVolumeLots;
    const normalizedFlow = total > 0 && denom > 0 ? signed / denom : 0;

    return {
      signedTradeFlowLots: signed,
      totalTradeVolumeLots: total,
      tradeCountInWindow: this.buffer.length,
      tradeIntensityPerSecond: intensity,
      normalizedFlow,
    };
  }

  public reset(): void {
    this.buffer.length = 0;
  }

  private pruneExpired(nowMs: TimestampMs): void {
    const cutoff = nowMs - this.windowMs;
    while (this.buffer.length > 0 && this.buffer[0]!.timestamp < cutoff) {
      this.buffer.shift();
    }
  }
}

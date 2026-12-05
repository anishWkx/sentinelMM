import type { PriceTicks, QtyLots, Side } from '../core/types';
import type { PriceLevel } from './price-level';

export interface QueuePositionSnapshot {
  readonly orderId: string;
  readonly side: Side;
  readonly priceTicks: PriceTicks;
  readonly ownRemainingQty: QtyLots;
  readonly aheadQtyLots: number;
  readonly behindQtyLots: number;
  readonly levelTotalLots: QtyLots;
  readonly queueIndex: number;
  /**
   * Heuristic fill-priority ratio = ownRemainingQty / (aheadQtyLots + ownRemainingQty).
   * Simulation approximation only; real exchange queue dynamics depend on hidden/iceberg
   * orders and cancel rates ahead in the queue.
   */
  readonly heuristicPriorityRatio: number;
}

export function estimateQueuePosition(
  level: PriceLevel,
  orderId: string,
): QueuePositionSnapshot | undefined {
  const entries = level.entries();
  let aheadQty = 0;
  let foundIndex = -1;
  let ownRemainingQty: QtyLots | undefined;
  let side: Side | undefined;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.order.orderId === orderId) {
      foundIndex = i;
      ownRemainingQty = entry.remainingQty;
      side = entry.order.side;
      break;
    }
    aheadQty += entry.remainingQty;
  }

  if (foundIndex === -1 || ownRemainingQty === undefined || side === undefined) {
    return undefined;
  }

  const levelTotal = level.totalQtyLots;
  const behindQty = Math.max(0, levelTotal - aheadQty - ownRemainingQty);
  const denom = aheadQty + ownRemainingQty;
  const heuristicPriorityRatio = denom > 0 ? ownRemainingQty / denom : 0;

  return {
    orderId,
    side,
    priceTicks: level.priceTicks,
    ownRemainingQty,
    aheadQtyLots: aheadQty,
    behindQtyLots: behindQty,
    levelTotalLots: levelTotal,
    queueIndex: foundIndex,
    heuristicPriorityRatio,
  };
}

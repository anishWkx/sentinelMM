import type { OrderRecord } from '../core/types';

export interface FillRateMetrics {
  readonly totalSubmittedOrders: number;
  readonly filledOrders: number;
  readonly partialOrders: number;
  readonly cancelledOrders: number;
  readonly rejectedOrders: number;
  readonly fillRateOrders: number;
  readonly cancellationRate: number;
  readonly rejectionRate: number;
  readonly submittedQtyLots: number;
  readonly filledQtyLots: number;
  readonly fillRateQty: number;
}

export function computeFillRateMetrics(
  orders: readonly OrderRecord[],
  riskRejectedCount: number,
): FillRateMetrics {
  let filledOrders = 0;
  let partialOrders = 0;
  let cancelledOrders = 0;
  let rejectedOrders = riskRejectedCount;
  let submittedQtyLots = 0;
  let filledQtyLots = 0;

  for (const order of orders) {
    submittedQtyLots += order.submittedQty;
    filledQtyLots += order.filledQty;
    if (order.status === 'FILLED') {
      filledOrders += 1;
    } else if (order.status === 'PARTIAL') {
      partialOrders += 1;
    } else if (order.status === 'CANCELLED') {
      cancelledOrders += 1;
    } else if (order.status === 'REJECTED') {
      rejectedOrders += 1;
    }
  }

  const totalAttempts = orders.length + riskRejectedCount;
  return {
    totalSubmittedOrders: totalAttempts,
    filledOrders,
    partialOrders,
    cancelledOrders,
    rejectedOrders,
    fillRateOrders: orders.length > 0 ? (filledOrders + partialOrders) / orders.length : 0,
    cancellationRate: orders.length > 0 ? cancelledOrders / orders.length : 0,
    rejectionRate: totalAttempts > 0 ? rejectedOrders / totalAttempts : 0,
    submittedQtyLots,
    filledQtyLots,
    fillRateQty: submittedQtyLots > 0 ? filledQtyLots / submittedQtyLots : 0,
  };
}

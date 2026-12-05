import React from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import type { EngineStatePayload } from '../types/engine';

export const ExecutionMonitorPage: React.FC<{ readonly state: EngineStatePayload }> = ({
  state,
}) => {
  const { orders, fillMetrics, latency, pnl } = state.result;
  const tick = state.instrument.tickSize;

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Order Lifecycle & Latency"
        title="Execution Monitor"
        subtitle="Price-time matching outcomes, maker/taker fees, fill rates, and decision latency percentiles"
      />
      <div className="grid-kpi">
        <div className="kpi-box">
          <div className="editorial-label">Fill Rate (Orders / Qty)</div>
          <div className="kpi-value">
            {(fillMetrics.fillRateOrders * 100).toFixed(1)}% / {(fillMetrics.fillRateQty * 100).toFixed(1)}%
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Cancellation Rate</div>
          <div className="kpi-value">{(fillMetrics.cancellationRate * 100).toFixed(1)}%</div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Net Fees / Rebates</div>
          <div className={`kpi-value ${pnl.feesAndRebatesTickLots <= 0 ? 'pos' : 'neg'}`}>
            {pnl.feesAndRebatesTickLots.toFixed(3)}
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Latency p50 / p95 / p99</div>
          <div className="kpi-value">
            {latency.p50Ms.toFixed(2)} / {latency.p95Ms.toFixed(2)} / {latency.p99Ms.toFixed(2)} ms
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Throughput</div>
          <div className="kpi-value champagne-accent">
            {Math.round(latency.decisionsPerSecond).toLocaleString()} dec/s
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Order Lifecycle Ledger (Recent 60)</h3>
          <span className="editorial-label">{orders.length} total orders</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Order ID</th>
                <th>Side</th>
                <th>Type / TIF</th>
                <th>Price</th>
                <th>Submitted</th>
                <th>Filled</th>
                <th>Remaining</th>
                <th>Status</th>
                <th>Decision Ref</th>
              </tr>
            </thead>
            <tbody>
              {[...orders]
                .slice(-60)
                .reverse()
                .map((o) => (
                  <tr key={o.orderId}>
                    <td>{o.orderId}</td>
                    <td className={o.side === 'BID' ? 'pos' : 'neg'}>{o.side}</td>
                    <td>
                      {o.orderType} · {o.timeInForce}
                    </td>
                    <td>{(o.priceTicks * tick).toFixed(2)}</td>
                    <td>{o.submittedQty}</td>
                    <td>{o.filledQty}</td>
                    <td>{o.remainingQty}</td>
                    <td>{o.status}</td>
                    <td>{o.decisionId ?? '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

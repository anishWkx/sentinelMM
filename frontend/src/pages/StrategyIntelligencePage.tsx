import React from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import type { EngineStatePayload } from '../types/engine';

export const StrategyIntelligencePage: React.FC<{ readonly state: EngineStatePayload }> = ({
  state,
}) => {
  const { recentDecisions, latestMarketState: m } = state.result;
  const latest = recentDecisions[recentDecisions.length - 1];
  const tick = state.instrument.tickSize;

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Quantitative Quoting Brain"
        title="Strategy Intelligence & Trace"
        subtitle="Causal fair value, Avellaneda–Stoikov reservation price, toxicity hysteresis, and decision rationale"
        rightBadge={<span className="badge badge-champagne">{m.regime}</span>}
      />
      <div className="grid-kpi">
        <div className="kpi-box">
          <div className="editorial-label">Fair Value</div>
          <div className="kpi-value champagne-accent">
            {latest?.fairValueTicks !== null && latest?.fairValueTicks !== undefined
              ? (latest.fairValueTicks * tick).toFixed(3)
              : '—'}
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Reservation Price</div>
          <div className="kpi-value">
            {latest?.reservationPriceTicks !== null && latest?.reservationPriceTicks !== undefined
              ? (latest.reservationPriceTicks * tick).toFixed(3)
              : '—'}
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Inventory Skew</div>
          <div className="kpi-value">
            {latest !== undefined ? `${latest.inventorySkewTicks.toFixed(2)}t` : '—'}
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Target Spread</div>
          <div className="kpi-value">
            {latest?.targetSpreadTicks !== null && latest?.targetSpreadTicks !== undefined
              ? `${latest.targetSpreadTicks}t`
              : '—'}
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Toxicity State (Score)</div>
          <div className={`kpi-value ${m.toxicityState === 'DEFENSIVE' ? 'neg' : ''}`}>
            {m.toxicityState} ({m.toxicityScore.toFixed(2)})
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Market Regime</div>
          <div className="kpi-value">{m.regime}</div>
        </div>
      </div>

      {latest !== undefined && (
        <div className="panel-elevated">
          <div className="panel-header">
            <h3 className="panel-title">Latest Explainable Decision Trace ({latest.decisionId})</h3>
            <span className={`badge ${latest.suppressed ? 'badge-neg' : 'badge-champagne'}`}>
              {latest.action}
            </span>
          </div>
          <div className="grid-3">
            <div>
              <div className="editorial-label">Proposed Bid Quote</div>
              <div className="tabular pos" style={{ fontSize: 15, marginTop: 4 }}>
                {latest.proposedBidTicks !== null
                  ? `${(latest.proposedBidTicks * tick).toFixed(2)} × ${latest.proposedBidQty}`
                  : 'SUPPRESSED'}
              </div>
            </div>
            <div>
              <div className="editorial-label">Proposed Ask Quote</div>
              <div className="tabular neg" style={{ fontSize: 15, marginTop: 4 }}>
                {latest.proposedAskTicks !== null
                  ? `${(latest.proposedAskTicks * tick).toFixed(2)} × ${latest.proposedAskQty}`
                  : 'SUPPRESSED'}
              </div>
            </div>
            <div>
              <div className="editorial-label">Rationale</div>
              <div style={{ fontSize: 12.5, marginTop: 4, color: 'var(--text-primary)' }}>
                {latest.reason}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Recent Decision Trace Stream (Last 25)</h3>
          <span className="editorial-label">{recentDecisions.length} buffered traces</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Decision ID</th>
                <th>Action</th>
                <th>Regime</th>
                <th>Toxicity</th>
                <th>Inv</th>
                <th>Spread</th>
                <th>Bid</th>
                <th>Ask</th>
                <th>Risk</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {[...recentDecisions]
                .slice(-25)
                .reverse()
                .map((d) => (
                  <tr key={d.decisionId}>
                    <td>{d.decisionId}</td>
                    <td>{d.action}</td>
                    <td>{d.regime}</td>
                    <td>{d.toxicityState}</td>
                    <td>{d.inventoryLots}</td>
                    <td>{d.targetSpreadTicks ?? '—'}t</td>
                    <td className="pos">
                      {d.proposedBidTicks !== null ? `${d.proposedBidTicks}×${d.proposedBidQty}` : '—'}
                    </td>
                    <td className="neg">
                      {d.proposedAskTicks !== null ? `${d.proposedAskTicks}×${d.proposedAskQty}` : '—'}
                    </td>
                    <td>
                      {d.riskOutcomes.length === 0
                        ? '—'
                        : d.riskOutcomes.every((r) => r.approved)
                          ? 'PASS'
                          : 'BLOCK'}
                    </td>
                    <td style={{ fontFamily: 'var(--font-sans)', color: 'var(--text-secondary)' }}>
                      {d.reason}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

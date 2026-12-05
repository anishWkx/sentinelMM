import React, { useState } from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import { api } from '../services/api';
import type { AuthSessionState, EngineStatePayload } from '../types/engine';

interface InventoryRiskPageProps {
  readonly state: EngineStatePayload;
  readonly session: AuthSessionState;
  readonly onRefresh: () => void;
}

export const InventoryRiskPage: React.FC<InventoryRiskPageProps> = ({
  state,
  session,
  onRefresh,
}) => {
  const [reason, setReason] = useState('Operator risk intervention');
  const [confirmText, setConfirmText] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { riskStatus, drawdown, pnl, equityCurve } = state.result;
  const latestEq = equityCurve[equityCurve.length - 1];
  const inv = latestEq?.inventoryLots ?? 0;
  const canKill = session.permissions.includes('killswitch:activate');
  const canReset = session.permissions.includes('killswitch:reset');

  const handleActivate = async () => {
    setError(null);
    setFeedback(null);
    try {
      await api.activateKillSwitch(reason);
      setFeedback('Kill switch activated.');
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Activation failed');
    }
  };

  const handleReset = async () => {
    setError(null);
    setFeedback(null);
    try {
      await api.resetKillSwitch(confirmText);
      setFeedback('Kill switch reset.');
      setConfirmText('');
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Reset failed');
    }
  };

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Trusted Control Boundary"
        title="Inventory & Risk Guardian"
        subtitle="Atomic pre-trade exposure reservations, protected limits, and independent kill switch authority"
        rightBadge={
          <span className={`badge ${state.killSwitch.active ? 'badge-neg' : 'badge-pos'}`}>
            {state.killSwitch.active ? 'KILL SWITCH ACTIVE' : 'GUARDIAN ARMED'}
          </span>
        }
      />
      <div className="grid-kpi">
        <div className="kpi-box">
          <div className="editorial-label">Current Inventory</div>
          <div className="kpi-value">
            {inv} / ±{state.riskConfig.maxInventoryLots} lots
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Reserved Bid / Ask</div>
          <div className="kpi-value">
            +{riskStatus.reservedBidLots} / -{riskStatus.reservedAskLots}
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Net Session PnL</div>
          <div className={`kpi-value ${pnl.netPnlTickLots >= 0 ? 'pos' : 'neg'}`}>
            {pnl.netPnlTickLots.toFixed(2)} tick-lots
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Max Drawdown</div>
          <div className="kpi-value neg">
            {(drawdown.maxDrawdownLedgerUnits / 10_000).toFixed(2)} tick-lots
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Pre-Trade Approved / Rejected</div>
          <div className="kpi-value">
            {riskStatus.totalApproved} / <span className="neg">{riskStatus.totalRejected}</span>
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Guardian Status</div>
          <div className={`kpi-value ${riskStatus.healthy ? 'pos' : 'neg'}`}>
            {riskStatus.healthy ? 'FAIL-CLOSED READY' : 'UNAVAILABLE'}
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">Independent Kill Switch Control</h3>
            <span className={`badge ${state.killSwitch.active ? 'badge-neg' : 'badge-pos'}`}>
              {state.killSwitch.active ? 'ACTIVE' : 'DISARMED'}
            </span>
          </div>

          {error !== null && <div className="alert-banner" style={{ marginBottom: 10 }}>{error}</div>}
          {feedback !== null && (
            <div className="badge badge-pos" style={{ marginBottom: 10 }}>{feedback}</div>
          )}

          <div className="stack">
            <div className="form-field">
              <label className="editorial-label" htmlFor="ks-reason">
                Activation Reason
              </label>
              <input
                id="ks-reason"
                className="input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={!canKill || state.killSwitch.active}
              />
            </div>
            <button
              type="button"
              className="btn btn-danger"
              onClick={handleActivate}
              disabled={!canKill || state.killSwitch.active}
            >
              Activate Kill Switch
            </button>

            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
              <div className="editorial-label">Administrator Recovery</div>
              <div className="form-field" style={{ marginTop: 6 }}>
                <input
                  className="input"
                  placeholder="Enter CONFIRM_KILL_SWITCH_RESET"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  disabled={!canReset || !state.killSwitch.active}
                />
              </div>
              <button
                type="button"
                className="btn"
                style={{ marginTop: 8 }}
                onClick={handleReset}
                disabled={!canReset || !state.killSwitch.active}
              >
                Authorized Reset
              </button>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">Protected Risk Limits (Read-Only View)</h3>
            <span className="editorial-label">Immutable from Strategy</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <tbody>
                <tr>
                  <td>Max Inventory</td>
                  <td>±{state.riskConfig.maxInventoryLots} lots</td>
                </tr>
                <tr>
                  <td>Max Order Qty</td>
                  <td>{state.riskConfig.maxOrderQtyLots} lots</td>
                </tr>
                <tr>
                  <td>Max Order Notional</td>
                  <td>{state.riskConfig.maxOrderNotionalTickLots.toLocaleString()} tick-lots</td>
                </tr>
                <tr>
                  <td>Max Outstanding Orders</td>
                  <td>{state.riskConfig.maxOutstandingOrders}</td>
                </tr>
                <tr>
                  <td>Max Order Rate</td>
                  <td>
                    {state.riskConfig.maxOrdersPerWindow} / {state.riskConfig.orderRateWindowMs}ms
                  </td>
                </tr>
                <tr>
                  <td>Max Session Loss</td>
                  <td>{(state.riskConfig.maxSessionLossLedgerUnits / 10_000).toFixed(0)} tick-lots</td>
                </tr>
                <tr>
                  <td>Max Drawdown</td>
                  <td>{(state.riskConfig.maxDrawdownLedgerUnits / 10_000).toFixed(0)} tick-lots</td>
                </tr>
                <tr>
                  <td>Max Market Data Stale</td>
                  <td>{state.riskConfig.maxMarketDataStaleMs} ms</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Recent Risk Rejections</h3>
          <span className="editorial-label">{riskStatus.recentRejections.length} recorded</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Rejection Reasons</th>
              </tr>
            </thead>
            <tbody>
              {riskStatus.recentRejections.length === 0 ? (
                <tr>
                  <td colSpan={2} style={{ color: 'var(--text-secondary)' }}>
                    Zero pre-trade rejections in current run.
                  </td>
                </tr>
              ) : (
                riskStatus.recentRejections.slice(-20).reverse().map((r, i) => (
                  <tr key={`${r.timestamp}-${i}`}>
                    <td>{new Date(r.timestamp).toISOString()}</td>
                    <td className="neg">{r.reasons.join(' | ')}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

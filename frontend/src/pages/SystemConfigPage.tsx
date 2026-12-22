import React, { useEffect, useState } from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import { api } from '../services/api';
import type {
  AuthSessionState,
  EngineStatePayload,
  ProtectedRiskConfig,
  StrategyConfig,
} from '../types/engine';

interface SystemConfigPageProps {
  readonly state: EngineStatePayload;
  readonly session: AuthSessionState | null;
  readonly onRefresh: () => void;
  readonly onRequireSignIn: (reason: string) => void;
}

export const SystemConfigPage: React.FC<SystemConfigPageProps> = ({
  state,
  session,
  onRefresh,
  onRequireSignIn,
}) => {
  const [strategyDraft, setStrategyDraft] = useState<StrategyConfig | null>(
    state.strategyConfig ?? null,
  );
  const [riskDraft, setRiskDraft] = useState<ProtectedRiskConfig | null>(
    state.riskConfig ?? null,
  );
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStrategyDraft(state.strategyConfig ?? null);
  }, [state.strategyConfig]);

  useEffect(() => {
    setRiskDraft(state.riskConfig ?? null);
  }, [state.riskConfig]);

  const isGuest = session === null;
  const canEditStrategy = session?.permissions.includes('strategy:configure') ?? false;
  const canEditRisk = session?.permissions.includes('risk:configure') ?? false;

  const saveStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isGuest || strategyDraft === null) {
      onRequireSignIn(
        'Sign in with an Operator or Administrator account to modify strategy parameters.',
      );
      return;
    }
    setError(null);
    setMessage(null);
    try {
      await api.updateStrategyConfig(strategyDraft);
      setMessage('Strategy configuration updated.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Strategy update failed');
    }
  };

  const saveRisk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isGuest || riskDraft === null) {
      onRequireSignIn(
        'Sign in with an Administrator account to modify protected risk limits.',
      );
      return;
    }
    setError(null);
    setMessage(null);
    try {
      await api.updateRiskConfig(riskDraft);
      setMessage('Protected risk configuration updated by Administrator.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Risk update failed');
    }
  };

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Separated Control Planes"
        title="System Configuration"
        subtitle="Strategy quoting parameters remain strictly isolated from Administrator-protected Risk Guardian limits"
      />
      {error !== null && <div className="alert-banner">{error}</div>}
      {message !== null && <div className="badge badge-pos">{message}</div>}

      <div className="grid-2">
        {strategyDraft === null ? (
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Strategy Quoting Parameters</h3>
              <span className="badge badge-guest">SIGN IN REQUIRED</span>
            </div>
            <p style={{ margin: '0 0 12px', color: 'var(--text-secondary)', fontSize: 12.5 }}>
              Active strategy ID:{' '}
              <span className="tabular champagne-accent">
                {state.strategySummary?.strategyId ?? 'sentinel-mm-v1'}
              </span>
              . Detailed spread, skew, volatility, and toxicity parameters are hidden in public
              demo mode.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                onRequireSignIn(
                  'Sign in to inspect or modify strategy quoting parameters.',
                )
              }
            >
              Sign In to View Strategy Config
            </button>
          </div>
        ) : (
        <form className="panel" onSubmit={saveStrategy}>
          <div className="panel-header">
            <h3 className="panel-title">Strategy Quoting Parameters</h3>
            <span className="editorial-label">
              {canEditStrategy ? 'Operator / Admin Editable' : 'Read Only'}
            </span>
          </div>
          <div className="form-grid">
            <div className="form-field">
              <label className="editorial-label">Base Half Spread (Ticks)</label>
              <input
                className="input"
                type="number"
                value={strategyDraft.baseHalfSpreadTicks}
                onChange={(e) =>
                  setStrategyDraft({ ...strategyDraft, baseHalfSpreadTicks: Number(e.target.value) })
                }
                disabled={!canEditStrategy}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Default Quote Size (Lots)</label>
              <input
                className="input"
                type="number"
                value={strategyDraft.defaultQuoteSizeLots}
                onChange={(e) =>
                  setStrategyDraft({ ...strategyDraft, defaultQuoteSizeLots: Number(e.target.value) })
                }
                disabled={!canEditStrategy}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Risk Aversion (γ)</label>
              <input
                className="input"
                type="number"
                step="0.01"
                value={strategyDraft.riskAversionGamma}
                onChange={(e) =>
                  setStrategyDraft({ ...strategyDraft, riskAversionGamma: Number(e.target.value) })
                }
                disabled={!canEditStrategy}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Volatility Spread Mult</label>
              <input
                className="input"
                type="number"
                step="0.1"
                value={strategyDraft.volatilitySpreadMultiplier}
                onChange={(e) =>
                  setStrategyDraft({
                    ...strategyDraft,
                    volatilitySpreadMultiplier: Number(e.target.value),
                  })
                }
                disabled={!canEditStrategy}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Toxicity Caution Threshold</label>
              <input
                className="input"
                type="number"
                step="0.1"
                value={strategyDraft.toxicityCautionThreshold}
                onChange={(e) =>
                  setStrategyDraft({
                    ...strategyDraft,
                    toxicityCautionThreshold: Number(e.target.value),
                  })
                }
                disabled={!canEditStrategy}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Toxicity Defensive Threshold</label>
              <input
                className="input"
                type="number"
                step="0.1"
                value={strategyDraft.toxicityDefensiveThreshold}
                onChange={(e) =>
                  setStrategyDraft({
                    ...strategyDraft,
                    toxicityDefensiveThreshold: Number(e.target.value),
                  })
                }
                disabled={!canEditStrategy}
              />
            </div>
          </div>
          <button
            type="submit"
            className="btn btn-primary"
            style={{ marginTop: 14 }}
            disabled={!isGuest && !canEditStrategy}
            title={isGuest ? 'Sign in required' : undefined}
          >
            Save Strategy Parameters
          </button>
        </form>
        )}

        {riskDraft === null ? (
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Protected Risk Guardian Limits</h3>
              <span className="badge badge-guest">SIGN IN REQUIRED</span>
            </div>
            <p style={{ margin: '0 0 12px', color: 'var(--text-secondary)', fontSize: 12.5 }}>
              Protected operational risk thresholds (inventory, notional, session loss, drawdown,
              order rate, and staleness limits) are not exposed to unauthenticated visitors.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                onRequireSignIn(
                  'Sign in with an Administrator account to manage protected risk limits.',
                )
              }
            >
              Sign In to View Risk Limits
            </button>
          </div>
        ) : (
        <form className="panel" onSubmit={saveRisk}>
          <div className="panel-header">
            <h3 className="panel-title">Protected Risk Guardian Limits</h3>
            <span className="badge badge-champagne">
              {canEditRisk ? 'Administrator Boundary' : 'Admin Only'}
            </span>
          </div>
          <div className="form-grid">
            <div className="form-field">
              <label className="editorial-label">Max Inventory (Lots)</label>
              <input
                className="input"
                type="number"
                value={riskDraft.maxInventoryLots}
                onChange={(e) =>
                  setRiskDraft({ ...riskDraft, maxInventoryLots: Number(e.target.value) })
                }
                disabled={!canEditRisk}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Max Order Qty (Lots)</label>
              <input
                className="input"
                type="number"
                value={riskDraft.maxOrderQtyLots}
                onChange={(e) =>
                  setRiskDraft({ ...riskDraft, maxOrderQtyLots: Number(e.target.value) })
                }
                disabled={!canEditRisk}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Max Outstanding Orders</label>
              <input
                className="input"
                type="number"
                value={riskDraft.maxOutstandingOrders}
                onChange={(e) =>
                  setRiskDraft({ ...riskDraft, maxOutstandingOrders: Number(e.target.value) })
                }
                disabled={!canEditRisk}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Max Orders / Window</label>
              <input
                className="input"
                type="number"
                value={riskDraft.maxOrdersPerWindow}
                onChange={(e) =>
                  setRiskDraft({ ...riskDraft, maxOrdersPerWindow: Number(e.target.value) })
                }
                disabled={!canEditRisk}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Max Session Loss (Ledger Units)</label>
              <input
                className="input"
                type="number"
                value={riskDraft.maxSessionLossLedgerUnits}
                onChange={(e) =>
                  setRiskDraft({ ...riskDraft, maxSessionLossLedgerUnits: Number(e.target.value) })
                }
                disabled={!canEditRisk}
              />
            </div>
            <div className="form-field">
              <label className="editorial-label">Max Market Data Stale (ms)</label>
              <input
                className="input"
                type="number"
                value={riskDraft.maxMarketDataStaleMs}
                onChange={(e) =>
                  setRiskDraft({ ...riskDraft, maxMarketDataStaleMs: Number(e.target.value) })
                }
                disabled={!canEditRisk}
              />
            </div>
          </div>
          <button
            type="submit"
            className="btn btn-danger"
            style={{ marginTop: 14 }}
            disabled={!isGuest && !canEditRisk}
            title={isGuest ? 'Sign in required' : undefined}
          >
            Update Protected Risk Limits
          </button>
        </form>
        )}
      </div>
    </div>
  );
};

import React, { useState } from 'react';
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
  readonly session: AuthSessionState;
  readonly onRefresh: () => void;
}

export const SystemConfigPage: React.FC<SystemConfigPageProps> = ({
  state,
  session,
  onRefresh,
}) => {
  const [strategyDraft, setStrategyDraft] = useState<StrategyConfig>(state.strategyConfig);
  const [riskDraft, setRiskDraft] = useState<ProtectedRiskConfig>(state.riskConfig);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canEditStrategy = session.permissions.includes('strategy:configure');
  const canEditRisk = session.permissions.includes('risk:configure');

  const saveStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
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
            disabled={!canEditStrategy}
          >
            Save Strategy Parameters
          </button>
        </form>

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
            disabled={!canEditRisk}
          >
            Update Protected Risk Limits
          </button>
        </form>
      </div>
    </div>
  );
};

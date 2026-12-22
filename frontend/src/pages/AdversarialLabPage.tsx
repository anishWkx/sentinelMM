import React, { useState } from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import { api } from '../services/api';
import type { AuthSessionState, EngineStatePayload } from '../types/engine';

const SCENARIOS = [
  'NORMAL_LIQUIDITY',
  'MOMENTUM_PRESSURE',
  'SUDDEN_LIQUIDITY_WITHDRAWAL',
  'INFORMED_FLOW',
  'LARGE_DIRECTIONAL_PRESSURE',
  'EXTREME_VOLATILITY',
  'SPOOFING_PRESSURE',
  'FEED_INTERRUPTION',
  'OUT_OF_ORDER_DUPLICATE_EVENTS',
];

const STRATEGIES = [
  'sentinel-mm-v1',
  'baseline-inventory-aware',
  'baseline-vol-adaptive',
  'baseline-fixed-spread',
];

interface AdversarialLabPageProps {
  readonly state: EngineStatePayload;
  readonly session: AuthSessionState | null;
  readonly onUpdated: (next: EngineStatePayload) => void;
  readonly onRequireSignIn: (reason: string) => void;
}

export const AdversarialLabPage: React.FC<AdversarialLabPageProps> = ({
  state,
  session,
  onUpdated,
  onRequireSignIn,
}) => {
  const [scenario, setScenario] = useState(state.result.config.scenario);
  const [strategy, setStrategy] = useState(state.result.config.strategy);
  const [seed, setSeed] = useState(
    state.result.config.seed !== undefined ? Number(state.result.config.seed) || 2026 : 2026,
  );
  const [steps, setSteps] = useState(300);
  const [volScale, setVolScale] = useState(1.2);
  const [liqScale, setLiqScale] = useState(1.0);
  const [advIntensity, setAdvIntensity] = useState(1.3);
  const [drift, setDrift] = useState(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isGuest = session === null;
  const canRun = session?.permissions.includes('simulation:control') ?? false;

  const handleRun = async (live: boolean) => {
    if (isGuest) {
      onRequireSignIn(
        live
          ? 'Sign in with an Operator or Administrator account to start live simulation playback.'
          : 'Sign in with an Operator or Administrator account to run a new simulation.',
      );
      return;
    }
    setError(null);
    setRunning(true);
    try {
      const payload = {
        scenario,
        strategy,
        seed,
        steps,
        volatilityScale: volScale,
        liquidityScale: liqScale,
        adversaryIntensity: advIntensity,
        directionalDriftTicks: drift,
        recordReplay: true,
      };
      const next = live ? await api.startSimulation(payload) : await api.runSimulation(payload);
      onUpdated(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Simulation failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Controlled Stress Laboratory"
        title="Adversarial Scenario Lab"
        subtitle="Configure seeded informed traders, momentum bursts, liquidity shocks, spoofing stress, and feed faults"
      />
      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Adversarial Scenario & Flow Configuration</h3>
          <span className="editorial-label">Deterministic Seeded Ensemble</span>
        </div>

        {error !== null && <div className="alert-banner" style={{ marginBottom: 12 }}>{error}</div>}

        <div className="form-grid">
          <div className="form-field">
            <label className="editorial-label">Scenario</label>
            <select className="select" value={scenario} onChange={(e) => setScenario(e.target.value)}>
              {SCENARIOS.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label className="editorial-label">Strategy</label>
            <select className="select" value={strategy} onChange={(e) => setStrategy(e.target.value)}>
              {STRATEGIES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label className="editorial-label">Random Seed</label>
            <input
              className="input"
              type="number"
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value))}
            />
          </div>
          <div className="form-field">
            <label className="editorial-label">Steps (20..20,000)</label>
            <input
              className="input"
              type="number"
              min={20}
              max={20000}
              value={steps}
              onChange={(e) => setSteps(Number(e.target.value))}
            />
          </div>
          <div className="form-field">
            <label className="editorial-label">Volatility Scale</label>
            <input
              className="input"
              type="number"
              step="0.1"
              min={0.1}
              max={10}
              value={volScale}
              onChange={(e) => setVolScale(Number(e.target.value))}
            />
          </div>
          <div className="form-field">
            <label className="editorial-label">Liquidity Scale</label>
            <input
              className="input"
              type="number"
              step="0.1"
              min={0.1}
              max={5}
              value={liqScale}
              onChange={(e) => setLiqScale(Number(e.target.value))}
            />
          </div>
          <div className="form-field">
            <label className="editorial-label">Adversary Intensity</label>
            <input
              className="input"
              type="number"
              step="0.1"
              min={0}
              max={5}
              value={advIntensity}
              onChange={(e) => setAdvIntensity(Number(e.target.value))}
            />
          </div>
          <div className="form-field">
            <label className="editorial-label">Directional Drift (Ticks)</label>
            <input
              className="input"
              type="number"
              step="0.05"
              min={-5}
              max={5}
              value={drift}
              onChange={(e) => setDrift(Number(e.target.value))}
            />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleRun(false)}
            disabled={!isGuest && (!canRun || running)}
            title={isGuest ? 'Sign in required' : undefined}
          >
            {running ? 'Executing...' : 'Execute Deterministic Run'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleRun(true)}
            disabled={!isGuest && (!canRun || running || state.killSwitch.active)}
            title={isGuest ? 'Sign in required' : undefined}
          >
            Stream Live Playback
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Active Scenario Outcome ({state.result.simulationId})</h3>
          <span className="badge badge-champagne">
            {state.result.config.seed !== undefined
              ? `Seed: ${state.result.config.seed}`
              : 'Public Demo'}
          </span>
        </div>
        <div className="grid-kpi">
          <div className="kpi-box">
            <div className="editorial-label">Net PnL</div>
            <div className={`kpi-value ${state.result.pnl.netPnlTickLots >= 0 ? 'pos' : 'neg'}`}>
              {state.result.pnl.netPnlTickLots.toFixed(2)}
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Spread Capture</div>
            <div className="kpi-value">{state.result.pnl.spreadCaptureTickLots.toFixed(2)}</div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Adverse Markout Cost</div>
            <div className="kpi-value neg">
              {state.result.markout.adverseSelectionCostTicksLots.toFixed(2)}
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Max Drawdown</div>
            <div className="kpi-value neg">
              {(state.result.drawdown.maxDrawdownLedgerUnits / 10_000).toFixed(2)}
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Throughput</div>
            <div className="kpi-value">
              {Math.round(state.result.latency.eventsPerSecond).toLocaleString()} ev/s
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

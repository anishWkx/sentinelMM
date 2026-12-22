import React, { useEffect, useState } from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import { api } from '../services/api';
import type { AuthSessionState, BenchmarkComparisonReport } from '../types/engine';

const SCENARIOS = [
  'INFORMED_FLOW',
  'NORMAL_LIQUIDITY',
  'MOMENTUM_PRESSURE',
  'SUDDEN_LIQUIDITY_WITHDRAWAL',
  'EXTREME_VOLATILITY',
  'SPOOFING_PRESSURE',
];

interface BacktestingPageProps {
  readonly session: AuthSessionState | null;
  readonly onRequireSignIn: (reason: string) => void;
}

export const BacktestingPage: React.FC<BacktestingPageProps> = ({
  session,
  onRequireSignIn,
}) => {
  const [scenario, setScenario] = useState('INFORMED_FLOW');
  const [sampleSplit, setSampleSplit] = useState<'IN_SAMPLE' | 'OUT_OF_SAMPLE'>('OUT_OF_SAMPLE');
  const [stepsPerRun, setStepsPerRun] = useState(200);
  const [report, setReport] = useState<BenchmarkComparisonReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isGuest = session === null;
  const canRun = session?.permissions.includes('simulation:control') ?? false;

  useEffect(() => {
    let active = true;

    // Clear data from the previous session immediately.
    setReport(null);

    void api
      .getLatestBenchmark()
      .then((r) => {
        if (active) setReport(r.report);
      })
      .catch(() => {
        if (active) setReport(null);
      });

    return () => {
      active = false;
    };
  }, [isGuest]);

  const handleRun = async () => {
    if (isGuest) {
      onRequireSignIn(
        'Sign in with an Operator or Administrator account to run the multi-seed benchmark suite.',
      );
      return;
    }
    setError(null);
    setRunning(true);
    try {
      const res = await api.runBenchmark({ scenario, sampleSplit, stepsPerRun });
      setReport(res.report);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Benchmark failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Empirical Strategy Evaluation"
        title="Multi-Seed Backtesting"
        subtitle="Compare Fixed-Spread, Volatility-Adaptive, Inventory-Aware, and SentinelMM under identical seeds"
      />
      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Multi-Seed Baseline Comparison Benchmark</h3>
          <span className="editorial-label">Fixed-Spread · Vol-Adaptive · Inventory · SentinelMM</span>
        </div>
        {error !== null && <div className="alert-banner" style={{ marginBottom: 10 }}>{error}</div>}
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
            <label className="editorial-label">Sample Split</label>
            <select
              className="select"
              value={sampleSplit}
              onChange={(e) => setSampleSplit(e.target.value as 'IN_SAMPLE' | 'OUT_OF_SAMPLE')}
            >
              <option value="OUT_OF_SAMPLE">OUT_OF_SAMPLE (Seeds 101..505)</option>
              <option value="IN_SAMPLE">IN_SAMPLE (Seeds 11..44)</option>
            </select>
          </div>
          <div className="form-field">
            <label className="editorial-label">Steps Per Run</label>
            <input
              className="input"
              type="number"
              min={50}
              max={500}
              value={stepsPerRun}
              onChange={(e) => setStepsPerRun(Number(e.target.value))}
            />
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          style={{ marginTop: 14 }}
          onClick={handleRun}
          disabled={!isGuest && (!canRun || running)}
          title={isGuest ? 'Sign in required' : undefined}
        >
          {running ? 'Running Multi-Seed Benchmark...' : 'Run Benchmark Suite'}
        </button>
        {isGuest && report === null && (
          <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-secondary)' }}>
            No benchmark report has been recorded yet. Sign in to execute a new comparison suite.
          </div>
        )}
      </div>

      {report !== null && (
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">
              Measured Comparison ({report.scenario} · {report.sampleSplit})
            </h3>
            <span className="editorial-label">
              {report.warmupRuns !== undefined && report.seeds !== undefined
                ? `Warmup=${report.warmupRuns} · Seeds=${report.seeds.join(', ')}`
                : 'Aggregate Summary'}
            </span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Strategy</th>
                  <th>N</th>
                  <th>Mean Net PnL</th>
                  <th>StdDev PnL</th>
                  <th>Worst PnL</th>
                  <th>Mean Max DD</th>
                  <th>Adverse Sel. Cost</th>
                  <th>Fill Rate</th>
                  <th>Throughput</th>
                  <th>p95 Latency</th>
                  <th>Ledger</th>
                </tr>
              </thead>
              <tbody>
                {report.strategies.map((s) => (
                  <tr key={s.strategy}>
                    <td style={{ color: s.strategy === 'sentinel-mm-v1' ? 'var(--accent-champagne)' : undefined }}>
                      {s.strategy}
                    </td>
                    <td>{s.sampleSize}</td>
                    <td className={s.meanNetPnlTickLots >= 0 ? 'pos' : 'neg'}>
                      {s.meanNetPnlTickLots.toFixed(2)}
                    </td>
                    <td>{s.stdDevNetPnlTickLots.toFixed(2)}</td>
                    <td className={s.worstCaseNetPnlTickLots >= 0 ? 'pos' : 'neg'}>
                      {s.worstCaseNetPnlTickLots.toFixed(2)}
                    </td>
                    <td className="neg">{s.meanMaxDrawdownTickLots.toFixed(2)}</td>
                    <td className="neg">{s.meanAdverseSelectionCostTickLots.toFixed(2)}</td>
                    <td>{(s.meanFillRate * 100).toFixed(1)}%</td>
                    <td>
                      {s.meanDecisionsPerSec !== undefined
                        ? `${Math.round(s.meanDecisionsPerSec).toLocaleString()} dec/s`
                        : '—'}
                    </td>
                    <td>
                      {s.meanP95LatencyMs !== undefined
                        ? `${s.meanP95LatencyMs.toFixed(3)} ms`
                        : '—'}
                    </td>
                    <td className={s.allAccountingVerified ? 'pos' : 'neg'}>
                      {s.allAccountingVerified ? 'EXACT' : 'FAIL'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

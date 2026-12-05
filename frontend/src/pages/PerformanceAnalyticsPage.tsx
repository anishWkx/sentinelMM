import React, { useEffect } from 'react';
import Lenis from 'lenis';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import { PrecisionChart } from '../components/PrecisionChart';
import type { EngineStatePayload } from '../types/engine';

export const PerformanceAnalyticsPage: React.FC<{ readonly state: EngineStatePayload }> = ({
  state,
}) => {
  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const lenis = new Lenis({
      duration: 0.9,
      smoothWheel: true,
    });
    let rafId = 0;
    const raf = (time: number) => {
      lenis.raf(time);
      rafId = requestAnimationFrame(raf);
    };
    rafId = requestAnimationFrame(raf);

    return () => {
      cancelAnimationFrame(rafId);
      lenis.destroy();
    };
  }, []);

  const { pnl, drawdown, sharpe, markout, equityCurve } = state.result;
  let runningPeak = 0;
  const drawdownSeries = equityCurve.map((pt) => {
    if (pt.equityLedgerUnits > runningPeak) runningPeak = pt.equityLedgerUnits;
    return { x: pt.step, y: -(runningPeak - pt.equityLedgerUnits) / 10_000 };
  });
  const invSeries = equityCurve.map((pt) => ({ x: pt.step, y: pt.inventoryLots }));

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Quantitative Attribution"
        title="Performance Analytics"
        subtitle="PnL decomposition, drawdown profile, inventory path, synthetic Sharpe, and post-fill markout"
      />
      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">PnL Decomposition & Risk-Adjusted Analytics</h3>
          <span className="editorial-label">Synthetic Simulation Units (Tick-Lots)</span>
        </div>
        <div className="grid-kpi">
          <div className="kpi-box">
            <div className="editorial-label">Realized PnL</div>
            <div className={`kpi-value ${pnl.realizedPnlTickLots >= 0 ? 'pos' : 'neg'}`}>
              {pnl.realizedPnlTickLots.toFixed(2)}
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Unrealized MTM</div>
            <div className={`kpi-value ${pnl.unrealizedPnlTickLots >= 0 ? 'pos' : 'neg'}`}>
              {pnl.unrealizedPnlTickLots.toFixed(2)}
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Fees / Maker Rebates</div>
            <div className={`kpi-value ${pnl.feesAndRebatesTickLots <= 0 ? 'pos' : 'neg'}`}>
              {pnl.feesAndRebatesTickLots.toFixed(3)}
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Spread Capture</div>
            <div className="kpi-value champagne-accent">
              {pnl.spreadCaptureTickLots.toFixed(2)}
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Annualized Sharpe (Synthetic)</div>
            <div className="kpi-value">
              {sharpe.sharpeRatio !== null ? sharpe.sharpeRatio.toFixed(2) : 'N/A'}
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Max Drawdown</div>
            <div className="kpi-value neg">
              {(drawdown.maxDrawdownLedgerUnits / 10_000).toFixed(2)}
            </div>
          </div>
        </div>
        <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-secondary)' }}>
          <strong>Sharpe Methodology Note:</strong> {sharpe.note}. Annualization factor ={' '}
          <span className="tabular">{sharpe.annualizationFactor.toFixed(2)}</span> (synthetic
          equity-session scaling; not comparable to live calendar-day returns).
        </div>
      </div>

      <div className="grid-2">
        <PrecisionChart
          title="Drawdown Curve (Tick-Lots)"
          series={drawdownSeries}
          strokeColor="#C16D75"
          formatValue={(v) => v.toFixed(2)}
        />
        <PrecisionChart
          title="Inventory Path (Lots)"
          series={invSeries}
          strokeColor="#829681"
          formatValue={(v) => v.toFixed(0)}
        />
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Post-Fill Markout Attribution</h3>
          <span className="editorial-label">Evaluated Strictly Causally Across Future Horizons</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Horizon (Steps)</th>
                <th>Samples</th>
                <th>Weighted Mean Markout (Ticks)</th>
                <th>Adverse Selection Fills</th>
              </tr>
            </thead>
            <tbody>
              {markout.byHorizon.length === 0 ? (
                <tr>
                  <td colSpan={4} style={{ color: 'var(--text-secondary)' }}>
                    No matured markout horizons recorded yet.
                  </td>
                </tr>
              ) : (
                markout.byHorizon.map((h) => (
                  <tr key={h.horizonSteps}>
                    <td>+{h.horizonSteps} steps</td>
                    <td>{h.sampleCount}</td>
                    <td className={h.meanMarkoutTicks >= 0 ? 'pos' : 'neg'}>
                      {h.meanMarkoutTicks.toFixed(3)}
                    </td>
                    <td>{h.adverseSelectionCount}</td>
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

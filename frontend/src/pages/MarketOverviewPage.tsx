import React from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import { PrecisionChart } from '../components/PrecisionChart';
import type { EngineStatePayload } from '../types/engine';

export const MarketOverviewPage: React.FC<{ readonly state: EngineStatePayload }> = ({ state }) => {
  const { result, instrument } = state;
  const m = result.latestMarketState;
  const latestEq = result.equityCurve[result.equityCurve.length - 1];
  const netPnl = latestEq !== undefined ? latestEq.netPnlLedgerUnits / 10_000 : result.pnl.netPnlTickLots;
  const inv = latestEq !== undefined ? latestEq.inventoryLots : 0;

  const equitySeries = result.equityCurve.map((pt) => ({
    x: pt.step,
    y: pt.equityLedgerUnits / 10_000,
  }));

  const priceSeries = result.equityCurve
    .filter((pt) => pt.midPriceTicks !== null)
    .map((pt) => ({
      x: pt.step,
      y: (pt.midPriceTicks ?? 0) * instrument.tickSize,
    }));

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Market Command Center"
        title="Market Overview & Telemetry"
        subtitle={
          result.config.seed !== undefined
            ? `Scenario: ${result.config.scenario} · Strategy: ${result.config.strategy} · Deterministic Seed ${result.config.seed}`
            : `Scenario: ${result.config.scenario} · Strategy: ${result.config.strategy} · Public Read-Only Simulation`
        }
        rightBadge={
          <span className={`badge ${result.accountingVerified ? 'badge-pos' : 'badge-neg'}`}>
            Ledger Identity: {result.accountingVerified ? 'EXACT RECONCILIATION' : 'MISMATCH'}
          </span>
        }
      />

      <div className="hero-strip">
        <div className="hero-cell">
          <div className="editorial-label">Net Session PnL</div>
          <div className={`hero-number ${netPnl >= 0 ? 'pos' : 'neg'}`}>
            {netPnl >= 0 ? '+' : ''}
            {netPnl.toFixed(2)}
          </div>
          <div className="hero-sub">
            Realized {result.pnl.realizedPnlTickLots.toFixed(2)} · Fees{' '}
            {result.pnl.feesAndRebatesTickLots.toFixed(2)}
          </div>
        </div>

        <div className="hero-cell">
          <div className="editorial-label">Mid / Fair Value</div>
          <div className="hero-number champagne-accent">
            {m.midPriceTicks !== null ? (m.midPriceTicks * instrument.tickSize).toFixed(2) : '—'}
          </div>
          <div className="hero-sub">
            FV {m.fairValueTicks !== null ? (m.fairValueTicks * instrument.tickSize).toFixed(3) : '—'} ·
            Micro {m.micropriceTicks !== null ? (m.micropriceTicks * instrument.tickSize).toFixed(3) : '—'}
          </div>
        </div>

        <div className="hero-cell">
          <div className="editorial-label">Inventory</div>
          <div className="hero-number" style={{ fontSize: 21 }}>
            {inv}
          </div>
          <div className="hero-sub">
            {state.riskConfig !== undefined
              ? `Limit ±${state.riskConfig.maxInventoryLots} lots`
              : 'Simulated net position'}
          </div>
        </div>

        <div className="hero-cell">
          <div className="editorial-label">Spread / Vol</div>
          <div className="hero-number" style={{ fontSize: 21 }}>
            {m.spreadTicks ?? '—'}t
          </div>
          <div className="hero-sub">EWMA {m.volatilityTicks.toFixed(2)}t</div>
        </div>

        <div className="hero-cell">
          <div className="editorial-label">Order Fill Rate</div>
          <div className="hero-number" style={{ fontSize: 21 }}>
            {(result.fillMetrics.fillRateOrders * 100).toFixed(1)}%
          </div>
          <div className="hero-sub">
            {result.fillMetrics.filledOrders}/{result.fillMetrics.totalSubmittedOrders} orders
          </div>
        </div>

        <div className="hero-cell">
          <div className="editorial-label">Adverse Cost</div>
          <div className="hero-number neg" style={{ fontSize: 21 }}>
            {result.markout.adverseSelectionCostTicksLots.toFixed(1)}
          </div>
          <div className="hero-sub">Tox {m.toxicityState}</div>
        </div>
      </div>

      <div className="grid-2">
        <PrecisionChart
          title="Simulation Equity Curve"
          subtitle="Interactive crosshair · Units: Tick-Lots"
          series={equitySeries}
          strokeColor="#D5BD96"
          formatValue={(v) => v.toFixed(1)}
        />
        <PrecisionChart
          title="Instrument Mid-Price Trajectory"
          subtitle={`${instrument.symbol} (Decimal Price)`}
          series={priceSeries}
          strokeColor="#9E6A70"
          zeroLine={false}
          formatValue={(v) => v.toFixed(2)}
        />
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Execution & Integrity Breakdown</h3>
          <span className="editorial-label">
            Regime: {m.regime} · Freshness: {m.freshness}
          </span>
        </div>
        <div className="grid-kpi">
          <div className="kpi-box">
            <div className="editorial-label">Submitted Orders</div>
            <div className="kpi-value">{result.fillMetrics.totalSubmittedOrders}</div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Filled / Partial</div>
            <div className="kpi-value pos">
              {result.fillMetrics.filledOrders} / {result.fillMetrics.partialOrders}
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Cancelled</div>
            <div className="kpi-value">{result.fillMetrics.cancelledOrders}</div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Risk Rejected</div>
            <div className="kpi-value neg">{result.fillMetrics.rejectedOrders}</div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Throughput</div>
            <div className="kpi-value champagne-accent">
              {Math.round(result.latency.decisionsPerSecond).toLocaleString()} dec/s
            </div>
          </div>
          <div className="kpi-box">
            <div className="editorial-label">Integrity Quarantined</div>
            <div className="kpi-value">{result.integrityEventsRejected}</div>
          </div>
        </div>
      </div>
    </div>
  );
};

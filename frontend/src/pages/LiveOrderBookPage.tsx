import React, { Suspense, lazy } from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import { LazyPageBoundary, PageLoadingFallback } from '../components/PageFallback';
import type { EngineStatePayload } from '../types/engine';

const LiquidityLandscape3D = lazy(() =>
  import('../three/LiquidityLandscape3D').then((m) => ({ default: m.LiquidityLandscape3D })),
);

export const LiveOrderBookPage: React.FC<{ readonly state: EngineStatePayload }> = ({ state }) => {
  const { latestBookSnapshot: book, latestMarketState: m } = state.result;
  const tick = state.instrument.tickSize;

  const maxBidQty = Math.max(1, ...book.bids.map((l) => l.totalQtyLots));
  const maxAskQty = Math.max(1, ...book.asks.map((l) => l.totalQtyLots));
  const spreadBps =
    book.spreadTicks !== null && book.midPriceTicks !== null && book.midPriceTicks > 0
      ? (book.spreadTicks / book.midPriceTicks) * 10_000
      : null;

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Market Microstructure"
        title="Live Order Book & Depth"
        subtitle="Price-time priority resting L2/L3 book with microprice, OBI, and 3D liquidity profile"
        rightBadge={
          <span className={`badge ${book.health === 'VALID' ? 'badge-pos' : 'badge-neg'}`}>
            Book Health: {book.health}
          </span>
        }
      />

      <div className="bbo-ribbon">
        <div>
          <div className="editorial-label">Best Bid</div>
          <div className="tabular pos" style={{ fontSize: 22, fontWeight: 600 }}>
            {book.bestBidTicks !== null ? (book.bestBidTicks * tick).toFixed(2) : '—'}
            <span style={{ fontSize: 12, color: 'var(--text-secondary)', marginLeft: 8 }}>
              ({book.bids[0]?.totalQtyLots ?? 0} lots)
            </span>
          </div>
        </div>

        <div style={{ textAlign: 'center' }}>
          <div className="editorial-label">Spread · Mid · Microprice</div>
          <div className="tabular champagne-accent" style={{ fontSize: 15, fontWeight: 600, marginTop: 3 }}>
            {book.spreadTicks ?? '—'}t
            {spreadBps !== null ? ` (${spreadBps.toFixed(1)} bps)` : ''} · Mid{' '}
            {m.midPriceTicks !== null ? (m.midPriceTicks * tick).toFixed(2) : '—'} · Micro{' '}
            {m.micropriceTicks !== null ? (m.micropriceTicks * tick).toFixed(4) : '—'}
          </div>
        </div>

        <div style={{ textAlign: 'right' }}>
          <div className="editorial-label">Best Ask</div>
          <div className="tabular neg" style={{ fontSize: 22, fontWeight: 600 }}>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)', marginRight: 8 }}>
              ({book.asks[0]?.totalQtyLots ?? 0} lots)
            </span>
            {book.bestAskTicks !== null ? (book.bestAskTicks * tick).toFixed(2) : '—'}
          </div>
        </div>
      </div>

      <div className="grid-kpi">
        <div className="kpi-box">
          <div className="editorial-label">Order Book Imbalance</div>
          <div className="kpi-value">{(m.orderBookImbalance * 100).toFixed(1)}%</div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">OBI Velocity (Δ)</div>
          <div className="kpi-value">{(m.obiDelta * 100).toFixed(1)}%</div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Signed Trade Flow</div>
          <div className={`kpi-value ${m.signedTradeFlowLots >= 0 ? 'pos' : 'neg'}`}>
            {m.signedTradeFlowLots >= 0 ? '+' : ''}
            {m.signedTradeFlowLots} lots
          </div>
        </div>
        <div className="kpi-box">
          <div className="editorial-label">Liquidity Ratio</div>
          <div className="kpi-value">{(m.liquidityRatio * 100).toFixed(0)}%</div>
        </div>
      </div>

      <LazyPageBoundary resetKey="three-landscape">
        <Suspense fallback={<PageLoadingFallback label="Initializing 3D Liquidity Landscape..." />}>
          <LiquidityLandscape3D book={book} tickSize={tick} />
        </Suspense>
      </LazyPageBoundary>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">Bid Depth Ladder</h3>
            <span className="tabular editorial-label">Total {m.bidDepthLots} lots</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Level</th>
                  <th>Price</th>
                  <th>Ticks</th>
                  <th>Qty Lots</th>
                  <th>Orders</th>
                </tr>
              </thead>
              <tbody>
                {book.bids.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: 'var(--text-secondary)' }}>
                      No resting bids
                    </td>
                  </tr>
                ) : (
                  book.bids.map((lvl, idx) => {
                    const pct = Math.round((lvl.totalQtyLots / maxBidQty) * 100);
                    return (
                      <tr key={lvl.priceTicks} className="ladder-row">
                        <td>L{idx + 1}</td>
                        <td className="pos">{(lvl.priceTicks * tick).toFixed(2)}</td>
                        <td>{lvl.priceTicks}</td>
                        <td style={{ position: 'relative' }}>
                          <span className="ladder-bar bid" style={{ width: `${pct}%` }} />
                          <span style={{ position: 'relative' }}>{lvl.totalQtyLots}</span>
                        </td>
                        <td>{lvl.orderCount}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">Ask Depth Ladder</h3>
            <span className="tabular editorial-label">Total {m.askDepthLots} lots</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Level</th>
                  <th>Price</th>
                  <th>Ticks</th>
                  <th>Qty Lots</th>
                  <th>Orders</th>
                </tr>
              </thead>
              <tbody>
                {book.asks.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: 'var(--text-secondary)' }}>
                      No resting asks
                    </td>
                  </tr>
                ) : (
                  book.asks.map((lvl, idx) => {
                    const pct = Math.round((lvl.totalQtyLots / maxAskQty) * 100);
                    return (
                      <tr key={lvl.priceTicks} className="ladder-row">
                        <td>L{idx + 1}</td>
                        <td className="neg">{(lvl.priceTicks * tick).toFixed(2)}</td>
                        <td>{lvl.priceTicks}</td>
                        <td style={{ position: 'relative' }}>
                          <span className="ladder-bar ask" style={{ width: `${pct}%` }} />
                          <span style={{ position: 'relative' }}>{lvl.totalQtyLots}</span>
                        </td>
                        <td>{lvl.orderCount}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};

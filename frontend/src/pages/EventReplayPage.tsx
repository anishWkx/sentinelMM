import React, { useEffect, useState } from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import { api } from '../services/api';
import type { AuthSessionState, SignedReplayBundle } from '../types/engine';

interface EventReplayPageProps {
  readonly session: AuthSessionState | null;
  readonly onRequireSignIn: (reason: string) => void;
}

export const EventReplayPage: React.FC<EventReplayPageProps> = ({
  session,
  onRequireSignIn,
}) => {
  const isAuthenticated = session !== null;
  const [bundle, setBundle] = useState<SignedReplayBundle | null>(null);
  const [cursor, setCursor] = useState(0);
  const [verification, setVerification] = useState<{
    signatureValid: boolean;
    bitIdentical: boolean;
    frameCount: number;
    originalFingerprint: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadReplay = async () => {
    if (!isAuthenticated) {
      onRequireSignIn('Sign in to inspect signed deterministic replay bundles.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await api.getReplay();
      setBundle(res.signedReplay);
      setCursor(0);
      setVerification(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load replay');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isAuthenticated) {
      setBundle(null);
      setCursor(0);
      setVerification(null);
      setError(null);
      return;
    }
    void loadReplay();
  }, [isAuthenticated]);

  const handleVerify = async () => {
    if (!isAuthenticated) {
      onRequireSignIn('Sign in to verify HMAC-signed replay integrity.');
      return;
    }
    if (bundle === null) return;
    setError(null);
    setLoading(true);
    try {
      const rep = await api.verifyReplay(bundle);
      setVerification(rep);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Replay verification failed');
    } finally {
      setLoading(false);
    }
  };

  const frames = bundle?.payload.frames ?? [];
  const frame = frames[cursor];

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Deterministic Auditability"
        title="Event Replay Inspector"
        subtitle="Verify HMAC-SHA256 bundle integrity and step frame-by-frame through market states and decisions"
      />
      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Deterministic Event Replay & HMAC Integrity</h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={() => void loadReplay()} disabled={loading}>
              Reload Bundle
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleVerify()}
              disabled={isAuthenticated && (bundle === null || loading)}
              title={!isAuthenticated ? 'Sign in required' : undefined}
            >
              Verify HMAC & Bit-Identical Replay
            </button>
          </div>
        </div>

        {error !== null && <div className="alert-banner" style={{ marginBottom: 10 }}>{error}</div>}

        {!isAuthenticated ? (
          <div className="alert-banner guest-lock-banner">
            Signed event replay bundles include latent simulation frames and HMAC verification
            envelopes, so replay inspection and verification require authentication.
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  onRequireSignIn('Sign in to inspect and verify HMAC-signed replay bundles.')
                }
              >
                Sign In to Inspect Replay
              </button>
            </div>
          </div>
        ) : bundle === null ? (
          <div style={{ color: 'var(--text-secondary)' }}>No replay bundle recorded.</div>
        ) : (
          <div className="stack">
            <div className="grid-kpi">
              <div className="kpi-box">
                <div className="editorial-label">Simulation ID</div>
                <div className="tabular" style={{ fontSize: 13, marginTop: 4 }}>
                  {bundle.payload.simulationId}
                </div>
              </div>
              <div className="kpi-box">
                <div className="editorial-label">Recorded Frames</div>
                <div className="kpi-value">{frames.length}</div>
              </div>
              <div className="kpi-box">
                <div className="editorial-label">HMAC-SHA256</div>
                <div className="tabular" style={{ fontSize: 11.5, marginTop: 6, wordBreak: 'break-all' }}>
                  {bundle.hmacSha256.slice(0, 24)}...
                </div>
              </div>
              <div className="kpi-box">
                <div className="editorial-label">Replay Integrity</div>
                <div className={`kpi-value ${verification?.bitIdentical ? 'pos' : ''}`}>
                  {verification === null
                    ? 'UNVERIFIED'
                    : verification.signatureValid && verification.bitIdentical
                      ? 'BIT-IDENTICAL'
                      : 'FAILED'}
                </div>
              </div>
            </div>

            {frames.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setCursor((c) => Math.max(0, c - 1))}
                  disabled={cursor === 0}
                >
                  Prev Step
                </button>
                <input
                  type="range"
                  min={0}
                  max={frames.length - 1}
                  value={cursor}
                  onChange={(e) => setCursor(Number(e.target.value))}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() => setCursor((c) => Math.min(frames.length - 1, c + 1))}
                  disabled={cursor >= frames.length - 1}
                >
                  Next Step
                </button>
                <span className="tabular">
                  Frame {cursor + 1} / {frames.length}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {frame !== undefined && (
        <div className="grid-2">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Step {frame.step} Market & Account Frame</h3>
              <span className="badge">{frame.marketState.regime}</span>
            </div>
            <table className="data-table">
              <tbody>
                <tr>
                  <td>Best Bid / Ask (Ticks)</td>
                  <td>
                    {frame.bookSnapshot.bestBidTicks ?? '—'} / {frame.bookSnapshot.bestAskTicks ?? '—'}
                  </td>
                </tr>
                <tr>
                  <td>Fair Value / Mid</td>
                  <td>
                    {frame.marketState.fairValueTicks?.toFixed(2) ?? '—'} /{' '}
                    {frame.marketState.midPriceTicks?.toFixed(2) ?? '—'}
                  </td>
                </tr>
                <tr>
                  <td>Toxicity State (Score)</td>
                  <td>
                    {frame.marketState.toxicityState} ({frame.marketState.toxicityScore.toFixed(2)})
                  </td>
                </tr>
                <tr>
                  <td>Inventory / Equity</td>
                  <td>
                    {frame.inventoryLots} lots · {(frame.equityLedgerUnits / 10_000).toFixed(2)} tick-lots
                  </td>
                </tr>
                <tr>
                  <td>Cumulative Orders</td>
                  <td>{frame.ordersCount}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Decision & Risk Inspection</h3>
              <span className="badge badge-champagne">{frame.decision?.action ?? 'NONE'}</span>
            </div>
            {frame.decision === null ? (
              <div style={{ color: 'var(--text-secondary)' }}>No decision recorded on this step.</div>
            ) : (
              <table className="data-table">
                <tbody>
                  <tr>
                    <td>Decision ID</td>
                    <td>{frame.decision.decisionId}</td>
                  </tr>
                  <tr>
                    <td>Reservation Price</td>
                    <td>{frame.decision.reservationPriceTicks?.toFixed(2) ?? '—'}</td>
                  </tr>
                  <tr>
                    <td>Target Spread</td>
                    <td>{frame.decision.targetSpreadTicks ?? '—'}t</td>
                  </tr>
                  <tr>
                    <td>Proposed Bid / Ask</td>
                    <td>
                      {frame.decision.proposedBidTicks ?? '—'}×{frame.decision.proposedBidQty ?? 0} /{' '}
                      {frame.decision.proposedAskTicks ?? '—'}×{frame.decision.proposedAskQty ?? 0}
                    </td>
                  </tr>
                  <tr>
                    <td>Reason</td>
                    <td style={{ fontFamily: 'var(--font-sans)' }}>{frame.decision.reason}</td>
                  </tr>
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

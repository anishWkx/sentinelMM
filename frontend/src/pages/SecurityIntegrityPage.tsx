import React, { useEffect, useState } from 'react';
import { EditorialPageHeader } from '../components/EditorialPageHeader';
import { api } from '../services/api';
import type { AuthSessionState, FailureLabRunReport, SecurityStatusPayload } from '../types/engine';

interface SecurityIntegrityPageProps {
  readonly session: AuthSessionState | null;
  readonly onRequireSignIn: (reason: string) => void;
}

export const SecurityIntegrityPage: React.FC<SecurityIntegrityPageProps> = ({
  session,
  onRequireSignIn,
}) => {
  const [secStatus, setSecStatus] = useState<SecurityStatusPayload | null>(null);
  const [labReport, setLabReport] = useState<FailureLabRunReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runningLab, setRunningLab] = useState(false);

  const isGuest = session === null;
  const canReadSecurity = session?.permissions.includes('security:read') ?? false;
  const canRunLab = session?.permissions.includes('failurelab:run') ?? false;
  const canManageUsers = session?.permissions.includes('users:manage') ?? false;

  const refresh = async () => {
    if (!canReadSecurity) return;
    try {
      const status = await api.getSecurityStatus();
      setSecStatus(status);
      if (status.latestFailureLab !== null) {
        setLabReport(status.latestFailureLab);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load security status');
    }
  };

  useEffect(() => {
    if (!canReadSecurity) {
      setSecStatus(null);
      setLabReport(null);
      setError(null);
      return;
    }
    void refresh();
  }, [canReadSecurity]);

  const handleRunFailureLab = async () => {
    if (isGuest) {
      onRequireSignIn(
        'Sign in with an Operator or Administrator account to run security failure tests.',
      );
      return;
    }
    setError(null);
    setRunningLab(true);
    try {
      const res = await api.runFailureLab();
      setLabReport(res.report);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failure Lab execution failed');
    } finally {
      setRunningLab(false);
    }
  };

  const handleRevoke = async (sessionId: string) => {
    try {
      await api.revokeSession(sessionId);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Revoke failed');
    }
  };

  return (
    <div className="stack">
      <EditorialPageHeader
        eyebrow="Sentinel Shield"
        title="Security & System Integrity"
        subtitle="Live session controls, HMAC-chained audit verification, and executable Failure Lab diagnostics"
      />
      <div className="panel">
        <div className="panel-header">
          <div>
            <h3 className="panel-title">Security & Risk Failure Lab (Executable Verification)</h3>
            <div className="editorial-label" style={{ marginTop: 2 }}>
              Invokes real Sentinel Shield, MarketDataValidator, RiskGuardian & ExecutionEngine controls
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleRunFailureLab}
            disabled={!isGuest && (!canRunLab || runningLab)}
            title={isGuest ? 'Sign in required' : undefined}
          >
            {runningLab ? 'Running Injections...' : 'Execute Failure Lab Suite'}
          </button>
        </div>

        {error !== null && <div className="alert-banner" style={{ marginBottom: 12 }}>{error}</div>}

        {labReport !== null ? (
          <div className="stack">
            <div className="grid-kpi">
              <div className="kpi-box">
                <div className="editorial-label">Tests Executed</div>
                <div className="kpi-value">{labReport.totalCases}</div>
              </div>
              <div className="kpi-box">
                <div className="editorial-label">Passed / Failed</div>
                <div className={`kpi-value ${labReport.failedCases === 0 ? 'pos' : 'neg'}`}>
                  {labReport.passedCases} / {labReport.failedCases}
                </div>
              </div>
              <div className="kpi-box">
                <div className="editorial-label">Audit Chain Integrity</div>
                <div className={`kpi-value ${labReport.auditChainValid ? 'pos' : 'neg'}`}>
                  {labReport.auditChainValid ? 'VALID HMAC CHAIN' : 'BROKEN'}
                </div>
              </div>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Failure Injected</th>
                    <th>Category</th>
                    <th>Control</th>
                    <th>Actual Result</th>
                    <th>Consistent</th>
                    <th>Audit Seq</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {labReport.cases.map((c) => (
                    <tr key={c.id}>
                      <td style={{ fontFamily: 'var(--font-sans)' }}>{c.name}</td>
                      <td>{c.category}</td>
                      <td style={{ fontFamily: 'var(--font-sans)' }}>{c.controlInvolved}</td>
                      <td style={{ fontFamily: 'var(--font-sans)', color: 'var(--text-secondary)' }}>
                        {c.actualResult}
                      </td>
                      <td className={c.stateConsistent ? 'pos' : 'neg'}>
                        {c.stateConsistent ? 'YES' : 'NO'}
                      </td>
                      <td>#{c.auditSeq}</td>
                      <td className={c.passed ? 'pos' : 'neg'}>{c.passed ? 'PASS' : 'FAIL'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div style={{ color: 'var(--text-secondary)' }}>
            {isGuest
              ? 'Public guest view. Sign in to run Failure Lab injections or view security telemetry.'
              : canRunLab
                ? 'Click "Execute Failure Lab Suite" to run live security and risk failure injections.'
                : 'Your current role does not permit executing Failure Lab injections.'}
          </div>
        )}
      </div>

      {isGuest && (
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">Protected Security & Session Telemetry</h3>
            <span className="badge badge-guest">SIGN IN REQUIRED</span>
          </div>
          <p style={{ margin: '0 0 12px', color: 'var(--text-secondary)', fontSize: 12.5 }}>
            Active authenticated sessions, failed login counts, private HMAC-chained audit logs,
            and session revocation controls are restricted to authenticated Analyst and Administrator
            accounts.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() =>
              onRequireSignIn(
                'Sign in with an Analyst or Administrator account to inspect security and session records.',
              )
            }
          >
            Sign In to Access Security Console
          </button>
        </div>
      )}

      {canReadSecurity && secStatus !== null && (
        <>
          <div className="grid-kpi">
            <div className="kpi-box">
              <div className="editorial-label">Auth Subsystem</div>
              <div className="kpi-value pos">{secStatus.authHealth}</div>
            </div>
            <div className="kpi-box">
              <div className="editorial-label">Active Sessions</div>
              <div className="kpi-value">{secStatus.activeSessions.length}</div>
            </div>
            <div className="kpi-box">
              <div className="editorial-label">Failed Login Attempts</div>
              <div className="kpi-value">{secStatus.failedLoginAttempts}</div>
            </div>
            <div className="kpi-box">
              <div className="editorial-label">Audit Chain Status</div>
              <div className={`kpi-value ${secStatus.auditChainVerification.valid ? 'pos' : 'neg'}`}>
                {secStatus.auditChainVerification.valid ? 'VERIFIED' : 'TAMPERED'} ({secStatus.auditCount})
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Active Authenticated Sessions</h3>
              <span className="editorial-label">Opaque Server-Side Tokens</span>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Session ID</th>
                    <th>Username</th>
                    <th>Role</th>
                    <th>Expires</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {secStatus.activeSessions.map((s) => (
                    <tr key={s.sessionId}>
                      <td>{s.sessionId}</td>
                      <td>{s.username}</td>
                      <td>{s.role}</td>
                      <td>{new Date(s.expiresAtMs).toISOString()}</td>
                      <td>
                        {canManageUsers ? (
                          <button
                            type="button"
                            className="btn btn-danger"
                            onClick={() => void handleRevoke(s.sessionId)}
                          >
                            Revoke
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">HMAC-Chained Security & Risk Audit Log</h3>
              <span className="editorial-label">Append-Only Application Ledger</span>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Seq</th>
                    <th>Timestamp</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Resource</th>
                    <th>Result</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {secStatus.recentAuditEvents.map((ev) => (
                    <tr key={ev.seq}>
                      <td>#{ev.seq}</td>
                      <td>{ev.timestamp.slice(11, 19)}</td>
                      <td>
                        {ev.actorId.slice(0, 12)} ({ev.actorRole})
                      </td>
                      <td>{ev.action}</td>
                      <td>{ev.resource}</td>
                      <td className={ev.result === 'DENY' || ev.result === 'ERROR' ? 'neg' : 'pos'}>
                        {ev.result}
                      </td>
                      <td style={{ fontFamily: 'var(--font-sans)', color: 'var(--text-secondary)' }}>
                        {ev.reason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

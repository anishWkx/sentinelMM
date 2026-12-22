import React, { useEffect, useRef } from 'react';
import type { AuthSessionState, EngineStatePayload } from '../types/engine';
import type { ConnectionStatus } from '../hooks/useEngineSocket';

export type NavPageId =
  | 'overview'
  | 'orderbook'
  | 'strategy'
  | 'risk'
  | 'execution'
  | 'adversarial'
  | 'backtesting'
  | 'performance'
  | 'replay'
  | 'security'
  | 'config';

const NAV_GROUPS: ReadonlyArray<{
  groupLabel: string;
  items: ReadonlyArray<{ id: NavPageId; label: string }>;
}> = [
  {
    groupLabel: 'Trading Desk',
    items: [
      { id: 'overview', label: 'Market Overview' },
      { id: 'orderbook', label: 'Live Order Book' },
      { id: 'strategy', label: 'Strategy Intelligence' },
      { id: 'risk', label: 'Inventory & Risk' },
      { id: 'execution', label: 'Execution Monitor' },
    ],
  },
  {
    groupLabel: 'Quant & Lab',
    items: [
      { id: 'adversarial', label: 'Adversarial Lab' },
      { id: 'backtesting', label: 'Backtesting' },
      { id: 'performance', label: 'Performance Analytics' },
      { id: 'replay', label: 'Event Replay' },
    ],
  },
  {
    groupLabel: 'Governance',
    items: [
      { id: 'security', label: 'Security & Integrity' },
      { id: 'config', label: 'System Configuration' },
    ],
  },
];

interface AppShellProps {
  readonly activePage: NavPageId;
  readonly onSelectPage: (page: NavPageId) => void;
  readonly session: AuthSessionState | null;
  readonly engineState: EngineStatePayload | null;
  readonly connectionStatus: ConnectionStatus;
  readonly onStartLive: () => void;
  readonly onStopLive: () => void;
  readonly onReset: () => void;
  readonly onActivateKillSwitch: () => void;
  readonly onRequireSignIn: (reason: string) => void;
  readonly onLogout: () => void;
  readonly children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  activePage,
  onSelectPage,
  session,
  engineState,
  connectionStatus,
  onStartLive,
  onStopLive,
  onReset,
  onActivateKillSwitch,
  onRequireSignIn,
  onLogout,
  children,
}) => {
  const mainRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = mainRef.current;
    if (el === null) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    let cancelled = false;
    let activeTween: { kill: () => void } | null = null;
    void import('gsap').then(({ default: gsap }) => {
      if (cancelled || mainRef.current === null) return;
      activeTween = gsap.fromTo(
        mainRef.current,
        { opacity: 0.78, y: 5 },
        { opacity: 1, y: 0, duration: 0.2, ease: 'power2.out', clearProps: 'transform' },
      );
    });
    return () => {
      cancelled = true;
      activeTween?.kill();
    };
  }, [activePage]);

  const isGuest = session === null;
  const canControlSim = session?.permissions.includes('simulation:control') ?? false;
  const canKill = session?.permissions.includes('killswitch:activate') ?? false;
  const ksActive = engineState?.killSwitch.active ?? false;
  const runStatus = engineState?.runStatus ?? 'STOPPED';
  const strategyId =
    engineState?.strategyConfig?.strategyId ??
    engineState?.strategySummary?.strategyId ??
    'sentinel-mm-v1';
  const latestTs = engineState?.result.latestMarketState.timestamp;

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Primary Navigation">
        <div className="brand-block">
          <h1 className="brand-title">SENTINELMM</h1>
          <div className="brand-sub">QUANTITATIVE SYSTEMS</div>
        </div>

        <nav className="nav-list">
          {NAV_GROUPS.map((group) => (
            <div key={group.groupLabel} className="nav-group">
              <div className="nav-group-label">{group.groupLabel}</div>
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${activePage === item.id ? 'active' : ''}`}
                  onClick={() => onSelectPage(item.id)}
                >
                  <span>{item.label}</span>
                  {item.id === 'risk' && ksActive && (
                    <span className="badge badge-neg">HALT</span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 14,
            fontSize: 11.5,
            color: 'var(--text-secondary)',
          }}
        >
          {isGuest ? (
            <>
              <div className="editorial-label">Public Guest / Read-Only</div>
              <div className="tabular champagne-accent" style={{ marginTop: 4, fontWeight: 600 }}>
                PUBLIC DEMO · READ ONLY
              </div>
              <div className="tabular" style={{ marginTop: 2, fontSize: 10.5 }}>
                Build v0.1.0 · Live Read-Only Telemetry
              </div>
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%', marginTop: 10 }}
                onClick={() =>
                  onRequireSignIn(
                    'Sign in to operate simulations, change configuration, or access security controls.',
                  )
                }
              >
                Sign In
              </button>
            </>
          ) : (
            <>
              <div className="editorial-label">Authenticated Desk</div>
              <div className="tabular" style={{ color: 'var(--text-primary)', marginTop: 4 }}>
                {session.user.username} · <span className="champagne-accent">{session.user.role}</span>
              </div>
              <div className="tabular" style={{ marginTop: 2, fontSize: 10.5 }}>
                Build v0.1.0 · Simulation Engine
              </div>
              <button
                type="button"
                className="btn"
                style={{ width: '100%', marginTop: 10 }}
                onClick={onLogout}
              >
                Sign Out
              </button>
            </>
          )}
        </div>
      </aside>

      <header className="topbar">
        <div className="topbar-meta">
          {isGuest && (
            <span className="badge badge-guest" data-testid="public-demo-badge">
              PUBLIC DEMO · READ ONLY
            </span>
          )}
          <span className="badge badge-champagne">
            {engineState?.instrument.symbol ?? 'SENT-USD'} · SIMULATION
          </span>
          <span className={`badge ${runStatus === 'RUNNING' ? 'badge-pos' : ''}`}>
            <span className={`status-dot ${runStatus === 'RUNNING' ? 'live' : ''}`} />
            RUN: {runStatus}
          </span>
          <span className="badge">{strategyId}</span>
          <span className={`badge ${connectionStatus === 'CONNECTED' ? 'badge-pos' : 'badge-neg'}`}>
            <span className={`status-dot ${connectionStatus === 'CONNECTED' ? 'live' : ''}`} />
            WS: {connectionStatus}{isGuest ? ' (RO)' : ''}
          </span>
          <span className={`badge ${ksActive ? 'badge-neg' : 'badge-pos'}`}>
            {ksActive ? 'KILL SWITCH ACTIVE' : 'GUARDIAN ARMED'}
          </span>
          {latestTs !== undefined && (
            <span className="tabular" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              UTC {new Date(latestTs).toISOString().slice(11, 23)}
            </span>
          )}
        </div>

        <div className="topbar-actions">
          {isGuest ? (
            <>
              <button
                type="button"
                className="btn"
                title="Sign in required"
                onClick={() =>
                  onRequireSignIn('Authentication is required to start live simulation playback.')
                }
              >
                Start Playback
              </button>
              <button
                type="button"
                className="btn"
                title="Sign in required"
                onClick={() =>
                  onRequireSignIn('Authentication is required to stop simulation playback.')
                }
              >
                Stop
              </button>
              <button
                type="button"
                className="btn"
                title="Sign in required"
                onClick={() =>
                  onRequireSignIn('Authentication is required to reset simulation state.')
                }
              >
                Reset
              </button>
              <button
                type="button"
                className="btn btn-danger"
                title="Sign in required"
                onClick={() =>
                  onRequireSignIn('Authentication is required to activate the kill switch.')
                }
              >
                Kill Switch
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  onRequireSignIn(
                    'Sign in to operate simulations, change configuration, or access security controls.',
                  )
                }
              >
                Sign In
              </button>
            </>
          ) : (
            <>
              {canControlSim && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={onStartLive}
                    disabled={ksActive || runStatus === 'RUNNING'}
                  >
                    Start Playback
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={onStopLive}
                    disabled={runStatus !== 'RUNNING'}
                  >
                    Stop
                  </button>
                  <button type="button" className="btn" onClick={onReset}>
                    Reset
                  </button>
                </>
              )}
              {canKill && (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={onActivateKillSwitch}
                  disabled={ksActive}
                >
                  Kill Switch
                </button>
              )}
            </>
          )}
        </div>
      </header>

      <main ref={mainRef} className="main-content">
        {ksActive && (
          <div className="alert-banner" style={{ marginBottom: 18 }}>
            <strong>KILL SWITCH ACTIVE:</strong>{' '}
            {isGuest
              ? 'Emergency halt active.'
              : (engineState?.killSwitch.reason ?? 'Trading halted')}{' '}
            New orders are blocked until an Administrator performs an authorized reset.
          </div>
        )}
        {children}
      </main>
    </div>
  );
};

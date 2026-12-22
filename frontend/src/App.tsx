import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { LazyPageBoundary, PageLoadingFallback } from './components/PageFallback';
import { SignInModal } from './components/SignInModal';
import { useEngineSocket } from './hooks/useEngineSocket';
import { AppShell, type NavPageId } from './layouts/AppShell';
import { ApiError, api } from './services/api';
import type { AuthSessionState } from './types/engine';

const MarketOverviewPage = lazy(() =>
  import('./pages/MarketOverviewPage').then((m) => ({ default: m.MarketOverviewPage })),
);
const LiveOrderBookPage = lazy(() =>
  import('./pages/LiveOrderBookPage').then((m) => ({ default: m.LiveOrderBookPage })),
);
const StrategyIntelligencePage = lazy(() =>
  import('./pages/StrategyIntelligencePage').then((m) => ({
    default: m.StrategyIntelligencePage,
  })),
);
const InventoryRiskPage = lazy(() =>
  import('./pages/InventoryRiskPage').then((m) => ({ default: m.InventoryRiskPage })),
);
const ExecutionMonitorPage = lazy(() =>
  import('./pages/ExecutionMonitorPage').then((m) => ({ default: m.ExecutionMonitorPage })),
);
const AdversarialLabPage = lazy(() =>
  import('./pages/AdversarialLabPage').then((m) => ({ default: m.AdversarialLabPage })),
);
const BacktestingPage = lazy(() =>
  import('./pages/BacktestingPage').then((m) => ({ default: m.BacktestingPage })),
);
const PerformanceAnalyticsPage = lazy(() =>
  import('./pages/PerformanceAnalyticsPage').then((m) => ({
    default: m.PerformanceAnalyticsPage,
  })),
);
const EventReplayPage = lazy(() =>
  import('./pages/EventReplayPage').then((m) => ({ default: m.EventReplayPage })),
);
const SecurityIntegrityPage = lazy(() =>
  import('./pages/SecurityIntegrityPage').then((m) => ({ default: m.SecurityIntegrityPage })),
);
const SystemConfigPage = lazy(() =>
  import('./pages/SystemConfigPage').then((m) => ({ default: m.SystemConfigPage })),
);

const DEFAULT_SIGN_IN_REASON =
  'Sign in to operate simulations, modify configuration, or access protected controls.';

const GUEST_POLL_INTERVAL_MS = 10_000;

export const App: React.FC = () => {
  const [session, setSession] = useState<AuthSessionState | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activePage, setActivePage] = useState<NavPageId>('overview');
  const [actionError, setActionError] = useState<string | null>(null);
  const [signInReason, setSignInReason] = useState<string | null>(null);

  const socketMode = checkingSession
    ? 'disabled'
    : session !== null
      ? 'authenticated'
      : 'guest';

  const { engineState, setEngineState, connectionStatus, socketError } = useEngineSocket(socketMode);

  const requireSignIn = useCallback((reason: string = DEFAULT_SIGN_IN_REASON) => {
    setSignInReason(reason);
  }, []);

  const refreshOverview = useCallback(async () => {
    try {
      const next = await api.getOverview();
      setEngineState(next);
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to fetch engine state');
    }
  }, [setEngineState]);

  const handleActionError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        setEngineState(null);
        void refreshOverview();
        setSignInReason('Your session has expired. Please sign in to continue.');
        return;
      }
      setActionError(err instanceof Error ? err.message : fallback);
    },
    [refreshOverview, setEngineState],
  );

  // Check for an existing session cookie; fall back immediately to public read-only guest mode.
  useEffect(() => {
    void api
      .me()
      .then((s) => setSession(s))
      .catch(() => setSession(null))
      .finally(() => setCheckingSession(false));
  }, []);

  useEffect(() => {
    if (!checkingSession && engineState === null) {
      void refreshOverview();
    }
  }, [checkingSession, engineState, refreshOverview]);

  // Controlled polling fallback if guest WebSocket telemetry is disconnected.
  useEffect(() => {
    if (checkingSession || session !== null || connectionStatus !== 'DISCONNECTED') {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshOverview();
    }, GUEST_POLL_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [checkingSession, session, connectionStatus, refreshOverview]);

  const handleAuthenticated = (nextSession: AuthSessionState) => {
    setSession(nextSession);
    setSignInReason(null);
    setActionError(null);
    void refreshOverview();
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) {
        setActionError(
          error instanceof Error
            ? `Logout failed: ${error.message}. Please try again.`
            : 'Logout failed. Please try again.',
        );
        return;
      }
    }

    setSession(null);
    setActionError(null);
    setSignInReason(null);
    setEngineState(null);
    void refreshOverview();
  };

  const handleStartLive = async () => {
    if (session === null) {
      requireSignIn('Authentication is required to start live simulation playback.');
      return;
    }
    try {
      const next = await api.startSimulation({});
      setEngineState(next);
      setActionError(null);
    } catch (e) {
      handleActionError(e, 'Start failed');
    }
  };

  const handleStopLive = async () => {
    if (session === null) {
      requireSignIn('Authentication is required to stop simulation playback.');
      return;
    }
    try {
      const next = await api.stopSimulation();
      setEngineState(next);
      setActionError(null);
    } catch (e) {
      handleActionError(e, 'Stop failed');
    }
  };

  const handleReset = async () => {
    if (session === null) {
      requireSignIn('Authentication is required to reset simulation state.');
      return;
    }
    try {
      const next = await api.resetSimulation();
      setEngineState(next);
      setActionError(null);
    } catch (e) {
      handleActionError(e, 'Reset failed');
    }
  };

  const handleKillSwitch = async () => {
    if (session === null) {
      requireSignIn('Authentication is required to activate the kill switch.');
      return;
    }
    try {
      await api.activateKillSwitch('Emergency halt triggered from top bar');
      await refreshOverview();
    } catch (e) {
      handleActionError(e, 'Kill switch failed');
    }
  };

  if (checkingSession) {
    return (
      <div className="login-wrapper">
        <div className="tabular" style={{ color: 'var(--accent-champagne)' }}>
          Initializing SentinelMM workstation...
        </div>
      </div>
    );
  }

  return (
    <>
      <AppShell
        activePage={activePage}
        onSelectPage={setActivePage}
        session={session}
        engineState={engineState}
        connectionStatus={connectionStatus}
        onStartLive={() => void handleStartLive()}
        onStopLive={() => void handleStopLive()}
        onReset={() => void handleReset()}
        onActivateKillSwitch={() => void handleKillSwitch()}
        onRequireSignIn={requireSignIn}
        onLogout={() => void handleLogout()}
      >
        {(actionError !== null || socketError !== null) && (
          <div className="alert-banner" style={{ marginBottom: 14 }}>
            {actionError ?? socketError}
          </div>
        )}

        {engineState === null ? (
          <PageLoadingFallback label="Synchronizing engine telemetry..." />
        ) : (
          <LazyPageBoundary resetKey={activePage}>
            <Suspense fallback={<PageLoadingFallback label={`Loading ${activePage} view...`} />}>
              {activePage === 'overview' && <MarketOverviewPage state={engineState} />}
              {activePage === 'orderbook' && <LiveOrderBookPage state={engineState} />}
              {activePage === 'strategy' && <StrategyIntelligencePage state={engineState} />}
              {activePage === 'risk' && (
                <InventoryRiskPage
                  state={engineState}
                  session={session}
                  onRefresh={() => void refreshOverview()}
                  onRequireSignIn={requireSignIn}
                />
              )}
              {activePage === 'execution' && <ExecutionMonitorPage state={engineState} />}
              {activePage === 'adversarial' && (
                <AdversarialLabPage
                  state={engineState}
                  session={session}
                  onUpdated={(next) => setEngineState(next)}
                  onRequireSignIn={requireSignIn}
                />
              )}
              {activePage === 'backtesting' && (
                <BacktestingPage session={session} onRequireSignIn={requireSignIn} />
              )}
              {activePage === 'performance' && <PerformanceAnalyticsPage state={engineState} />}
              {activePage === 'replay' && (
                <EventReplayPage session={session} onRequireSignIn={requireSignIn} />
              )}
              {activePage === 'security' && (
                <SecurityIntegrityPage session={session} onRequireSignIn={requireSignIn} />
              )}
              {activePage === 'config' && (
                <SystemConfigPage
                  state={engineState}
                  session={session}
                  onRefresh={() => void refreshOverview()}
                  onRequireSignIn={requireSignIn}
                />
              )}
            </Suspense>
          </LazyPageBoundary>
        )}
      </AppShell>

      <SignInModal
        open={signInReason !== null}
        reason={signInReason ?? DEFAULT_SIGN_IN_REASON}
        onClose={() => setSignInReason(null)}
        onAuthenticated={handleAuthenticated}
      />
    </>
  );
};

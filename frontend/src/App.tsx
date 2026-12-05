import React, { Suspense, lazy, useEffect, useState } from 'react';
import { LazyPageBoundary, PageLoadingFallback } from './components/PageFallback';
import { useEngineSocket } from './hooks/useEngineSocket';
import { AppShell, type NavPageId } from './layouts/AppShell';
import { LoginPage } from './pages/LoginPage';
import { api } from './services/api';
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

export const App: React.FC = () => {
  const [session, setSession] = useState<AuthSessionState | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activePage, setActivePage] = useState<NavPageId>('overview');
  const [actionError, setActionError] = useState<string | null>(null);

  const { engineState, setEngineState, connectionStatus, socketError } = useEngineSocket(
    session !== null,
  );

  useEffect(() => {
    void api
      .me()
      .then((s) => setSession(s))
      .catch(() => setSession(null))
      .finally(() => setCheckingSession(false));
  }, []);

  const refreshOverview = async () => {
    try {
      const next = await api.getOverview();
      setEngineState(next);
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to fetch engine state');
    }
  };

  useEffect(() => {
    if (session !== null && engineState === null) {
      void refreshOverview();
    }
  }, [session]);

  if (checkingSession) {
    return (
      <div className="login-wrapper">
        <div className="tabular" style={{ color: 'var(--accent-champagne)' }}>
          Verifying Sentinel Shield session...
        </div>
      </div>
    );
  }

  if (session === null) {
    return <LoginPage onAuthenticated={(s) => setSession(s)} />;
  }

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setSession(null);
    setEngineState(null);
  };

  const handleStartLive = async () => {
    try {
      const next = await api.startSimulation({});
      setEngineState(next);
      setActionError(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Start failed');
    }
  };

  const handleStopLive = async () => {
    try {
      const next = await api.stopSimulation();
      setEngineState(next);
      setActionError(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Stop failed');
    }
  };

  const handleReset = async () => {
    try {
      const next = await api.resetSimulation();
      setEngineState(next);
      setActionError(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Reset failed');
    }
  };

  const handleKillSwitch = async () => {
    try {
      await api.activateKillSwitch('Emergency halt triggered from top bar');
      await refreshOverview();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Kill switch failed');
    }
  };

  return (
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
              />
            )}
            {activePage === 'execution' && <ExecutionMonitorPage state={engineState} />}
            {activePage === 'adversarial' && (
              <AdversarialLabPage
                state={engineState}
                session={session}
                onUpdated={(next) => setEngineState(next)}
              />
            )}
            {activePage === 'backtesting' && <BacktestingPage session={session} />}
            {activePage === 'performance' && <PerformanceAnalyticsPage state={engineState} />}
            {activePage === 'replay' && <EventReplayPage />}
            {activePage === 'security' && <SecurityIntegrityPage session={session} />}
            {activePage === 'config' && (
              <SystemConfigPage
                state={engineState}
                session={session}
                onRefresh={() => void refreshOverview()}
              />
            )}
          </Suspense>
        </LazyPageBoundary>
      )}
    </AppShell>
  );
};

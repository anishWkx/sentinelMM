import type {
  AuthSessionState,
  BenchmarkComparisonReport,
  EngineStatePayload,
  FailureLabRunReport,
  ProtectedRiskConfig,
  SecurityStatusPayload,
  SignedReplayBundle,
  StrategyConfig,
} from '../types/engine';

let csrfTokenMemory: string | null = null;

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string | undefined;

  public constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function setMemoryCsrfToken(token: string | null): void {
  csrfTokenMemory = token;
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (method !== 'GET' && method !== 'HEAD' && csrfTokenMemory !== null) {
    headers.set('x-csrf-token', csrfTokenMemory);
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errObj = data['error'] as { message?: string; code?: string } | undefined;
    throw new ApiError(
      errObj?.message ?? `Request failed (${res.status})`,
      res.status,
      errObj?.code,
    );
  }
  return data as T;
}

export const api = {
  login: async (username: string, password: string): Promise<AuthSessionState> => {
    const res = await apiFetch<AuthSessionState>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setMemoryCsrfToken(res.csrfToken);
    return res;
  },
  me: async (): Promise<AuthSessionState> => {
    const res = await apiFetch<AuthSessionState>('/api/auth/me');
    setMemoryCsrfToken(res.csrfToken);
    return res;
  },
  logout: async (): Promise<void> => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
      setMemoryCsrfToken(null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMemoryCsrfToken(null);
      }
      throw error;
    }
  },
  getOverview: () => apiFetch<EngineStatePayload>('/api/engine/overview'),
  getReplay: () => apiFetch<{ signedReplay: SignedReplayBundle | null }>('/api/engine/replay'),
  verifyReplay: (bundle: SignedReplayBundle) =>
    apiFetch<{ signatureValid: boolean; bitIdentical: boolean; frameCount: number; originalFingerprint: string }>(
      '/api/engine/replay/verify',
      { method: 'POST', body: JSON.stringify(bundle) },
    ),
  runSimulation: (config: Record<string, unknown>) =>
    apiFetch<EngineStatePayload>('/api/simulation/run', {
      method: 'POST',
      body: JSON.stringify(config),
    }),
  startSimulation: (config: Record<string, unknown>) =>
    apiFetch<EngineStatePayload>('/api/simulation/start', {
      method: 'POST',
      body: JSON.stringify(config),
    }),
  stopSimulation: () => apiFetch<EngineStatePayload>('/api/simulation/stop', { method: 'POST' }),
  resetSimulation: () => apiFetch<EngineStatePayload>('/api/simulation/reset', { method: 'POST' }),
  runBenchmark: (params: Record<string, unknown>) =>
    apiFetch<{ report: BenchmarkComparisonReport }>('/api/benchmarks/run', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  getLatestBenchmark: () =>
    apiFetch<{ report: BenchmarkComparisonReport | null }>('/api/benchmarks/latest'),
  updateStrategyConfig: (cfg: StrategyConfig) =>
    apiFetch<{ strategyConfig: StrategyConfig }>('/api/config/strategy', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  updateRiskConfig: (cfg: ProtectedRiskConfig) =>
    apiFetch<{ riskConfig: ProtectedRiskConfig }>('/api/config/risk', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  activateKillSwitch: (reason: string) =>
    apiFetch('/api/risk/kill-switch/activate', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  resetKillSwitch: (confirmation: string) =>
    apiFetch('/api/risk/kill-switch/reset', {
      method: 'POST',
      body: JSON.stringify({ confirmation }),
    }),
  getSecurityStatus: () => apiFetch<SecurityStatusPayload>('/api/security/status'),
  runFailureLab: () =>
    apiFetch<{ report: FailureLabRunReport }>('/api/security/failure-lab/run', {
      method: 'POST',
    }),
  revokeSession: (sessionId: string) =>
    apiFetch<{ revoked: boolean }>(`/api/security/sessions/${encodeURIComponent(sessionId)}/revoke`, {
      method: 'POST',
    }),
};

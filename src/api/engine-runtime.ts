import {
  ProtectedRiskConfigSchema,
  StrategyConfigSchema,
  createDefaultInstrument,
  createDefaultRiskConfig,
  createDefaultStrategyConfig,
  type AppConfig,
  type ProtectedRiskConfig,
  type StrategyConfig,
} from '../core/config';
import { ResourceLimitError } from '../core/errors';
import { SystemClock } from '../core/clock';
import { asTimestampMs } from '../core/precision';
import type { StructuredLogger } from '../core/logger';
import type { InstrumentSpec, UserRole } from '../core/types';
import { runStrategyBenchmark, type BenchmarkComparisonReport } from '../metrics/benchmark';
import type { AuditLog } from '../security/monitoring/audit-log';
import { AuthService } from '../security/auth/auth-service';
import {
  runSecurityAndRiskFailureLab,
  type FailureLabRunReport,
} from '../simulation/failure-lab';
import type { SignedReplayBundle } from '../simulation/replay';
import {
  SimulationConfigSchema,
  createScenarioPreset,
  type SimulationConfig,
} from '../simulation/scenarios';
import {
  runDeterministicSimulation,
  verifyAndReplaySimulation,
  type ReplayVerificationReport,
  type SimulationResult,
} from '../simulation/simulator';
import {
  KILL_SWITCH_RESET_CONFIRMATION,
  RiskGuardian,
} from '../risk';
import {
  serializePublicBenchmarkReport,
  serializePublicDecisionsPayload,
  serializePublicOrdersPayload,
  serializePublicOverviewPayload,
  type PublicBenchmarkReport,
  type PublicDecisionView,
  type PublicEngineStatePayload,
  type PublicOrderView,
} from './public-serializers';
import type { FillRateMetrics } from '../metrics/fill-rate';

export type SimulationRunStatus = 'STOPPED' | 'RUNNING' | 'COMPLETED';

export interface EngineStatePayload {
  readonly mode: 'SIMULATION';
  readonly runStatus: SimulationRunStatus;
  readonly activeSimulationsCount: number;
  readonly instrument: InstrumentSpec;
  readonly strategyConfig: StrategyConfig;
  readonly riskConfig: ProtectedRiskConfig;
  readonly killSwitch: ReturnType<RiskGuardian['getStatus']>['killSwitch'];
  readonly result: SimulationResult;
  readonly liveStepCursor: number;
}

/**
 * Coordinates the live simulation lifecycle, deterministic runs, benchmarks,
 * Failure Lab executions, and protected RiskGuardian state for the API/WS layer.
 */
export class EngineRuntime {
  public readonly config: AppConfig;
  public readonly logger: StructuredLogger;
  public readonly auditLog: AuditLog;
  public readonly authService: AuthService;
  public readonly instrument: InstrumentSpec;

  private strategyConfig: StrategyConfig;
  private readonly liveGuardian: RiskGuardian;
  private latestResult: SimulationResult;
  private latestBenchmark: BenchmarkComparisonReport | null = null;
  private latestFailureLab: FailureLabRunReport | null = null;

  private runStatus: SimulationRunStatus = 'STOPPED';
  private liveTimer: NodeJS.Timeout | null = null;
  private liveStepCursor = 0;
  private activeSimulationsCount = 0;
  private readonly stateListeners = new Set<(payload: EngineStatePayload) => void>();

  public constructor(
    config: AppConfig,
    logger: StructuredLogger,
    auditLog: AuditLog,
    authService: AuthService,
  ) {
    this.config = config;
    this.logger = logger;
    this.auditLog = auditLog;
    this.authService = authService;
    this.instrument = createDefaultInstrument();
    this.strategyConfig = createDefaultStrategyConfig();
    this.liveGuardian = new RiskGuardian(
      this.instrument,
      createDefaultRiskConfig(),
      { clock: new SystemClock() },
    );

    // Warm-start with a fast deterministic sample scenario so initial dashboards
    // render genuine computed engine state (never mocked data).
    this.latestResult = runDeterministicSimulation({
      simulationConfig: createScenarioPreset('NORMAL_LIQUIDITY', {
        strategy: 'sentinel-mm-v1',
        seed: 2026,
        steps: 160,
        recordReplay: true,
      }),
      strategyConfig: this.strategyConfig,
      riskConfig: this.liveGuardian.getProtectedConfig(),
      instrument: this.instrument,
      hmacKey: this.config.auditHmacKey,
    });
    this.liveStepCursor = this.latestResult.equityCurve.length;
  }

  public onStateChange(listener: (payload: EngineStatePayload) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  public getOverviewPayload(): EngineStatePayload {
    const baseRiskStatus = this.liveGuardian.getStatus();
    const effectiveRiskStatus = {
      ...this.latestResult.riskStatus,
      killSwitch: baseRiskStatus.killSwitch,
      protectedConfig: baseRiskStatus.protectedConfig,
      healthy: baseRiskStatus.healthy,
    };

    const resultView: SimulationResult = {
      ...this.latestResult,
      riskStatus: effectiveRiskStatus,
      equityCurve: this.latestResult.equityCurve.slice(0, Math.max(1, this.liveStepCursor)),
    };

    return {
      mode: 'SIMULATION',
      runStatus: this.runStatus,
      activeSimulationsCount: this.activeSimulationsCount,
      instrument: this.instrument,
      strategyConfig: this.strategyConfig,
      riskConfig: this.liveGuardian.getProtectedConfig(),
      killSwitch: baseRiskStatus.killSwitch,
      result: resultView,
      liveStepCursor: this.liveStepCursor,
    };
  }

  /**
   * Explicitly allowlisted read-only overview payload safe for unauthenticated
   * public demo visitors. Never forwards raw StrategyConfig, ProtectedRiskConfig,
   * OrderRecord, DecisionTrace, KillSwitchSnapshot, or RiskGuardianStatus objects.
   */
  public toPublicOverviewPayload(payload: EngineStatePayload): PublicEngineStatePayload {
    return serializePublicOverviewPayload(payload);
  }

  public getPublicOverviewPayload(): PublicEngineStatePayload {
    return serializePublicOverviewPayload(this.getOverviewPayload());
  }

  public getPublicOrdersPayload(): {
    readonly orders: readonly PublicOrderView[];
    readonly fillMetrics: FillRateMetrics;
  } {
    const full = this.latestResult;
    return serializePublicOrdersPayload(full.orders, full.fillMetrics);
  }

  public getPublicDecisionsPayload(): {
    readonly decisions: readonly PublicDecisionView[];
  } {
    const full = this.latestResult;
    return serializePublicDecisionsPayload(full.recentDecisions);
  }

  public getPublicLatestBenchmark(): PublicBenchmarkReport | null {
    return serializePublicBenchmarkReport(this.latestBenchmark);
  }

  public getFullLatestResult(): SimulationResult {
    return this.latestResult;
  }

  public runBatchSimulation(
    rawSimConfig: unknown,
    actor: { actorId: string; actorRole: UserRole; correlationId: string },
  ): EngineStatePayload {
    if (this.activeSimulationsCount >= this.config.maxConcurrentSimulations) {
      throw new ResourceLimitError(
        `Maximum concurrent simulations (${this.config.maxConcurrentSimulations}) reached`,
        undefined,
        actor.correlationId,
      );
    }
    const parsed = SimulationConfigSchema.parse(rawSimConfig);
    if (parsed.steps > this.config.maxSimulationEvents) {
      throw new ResourceLimitError('Requested steps exceed MAX_SIMULATION_EVENTS', undefined, actor.correlationId);
    }

    this.stopLivePlaybackInternal();
    this.activeSimulationsCount += 1;
    try {
      this.latestResult = runDeterministicSimulation({
        simulationConfig: parsed,
        strategyConfig: this.strategyConfig,
        riskConfig: this.liveGuardian.getProtectedConfig(),
        instrument: this.instrument,
        hmacKey: this.config.auditHmacKey,
      });
      this.liveStepCursor = this.latestResult.equityCurve.length;
      this.runStatus = 'COMPLETED';

      this.auditLog.record({
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        action: 'SIMULATION_RUN',
        resource: `simulation:${this.latestResult.simulationId}`,
        result: 'ALLOW',
        reason: `Executed ${parsed.scenario} (${parsed.strategy}, steps=${parsed.steps}, seed=${parsed.seed})`,
        correlationId: actor.correlationId,
      });
    } finally {
      this.activeSimulationsCount = Math.max(0, this.activeSimulationsCount - 1);
    }

    const payload = this.getOverviewPayload();
    this.broadcastState(payload);
    return payload;
  }

  public startLivePlayback(
    rawSimConfig: unknown,
    actor: { actorId: string; actorRole: UserRole; correlationId: string },
  ): EngineStatePayload {
    if (this.liveGuardian.isKillSwitchActive()) {
      this.stopLivePlaybackInternal();
      return this.getOverviewPayload();
    }
    const parsed: SimulationConfig = SimulationConfigSchema.parse(rawSimConfig ?? {});
    this.stopLivePlaybackInternal();

    this.latestResult = runDeterministicSimulation({
      simulationConfig: parsed,
      strategyConfig: this.strategyConfig,
      riskConfig: this.liveGuardian.getProtectedConfig(),
      instrument: this.instrument,
      hmacKey: this.config.auditHmacKey,
    });

    this.liveStepCursor = Math.min(20, this.latestResult.equityCurve.length);
    this.runStatus = 'RUNNING';
    this.activeSimulationsCount = 1;

    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'SIMULATION_START',
      resource: `simulation:${this.latestResult.simulationId}`,
      result: 'ALLOW',
      reason: `Started live playback (${parsed.scenario}, ${parsed.strategy})`,
      correlationId: actor.correlationId,
    });

    this.liveTimer = setInterval(() => {
      if (this.liveGuardian.isKillSwitchActive()) {
        this.stopLivePlaybackInternal();
        this.broadcastState(this.getOverviewPayload());
        return;
      }
      if (this.liveStepCursor >= this.latestResult.equityCurve.length) {
        this.stopLivePlaybackInternal('COMPLETED');
        this.broadcastState(this.getOverviewPayload());
        return;
      }
      this.liveStepCursor = Math.min(
        this.latestResult.equityCurve.length,
        this.liveStepCursor + 4,
      );
      this.broadcastState(this.getOverviewPayload());
    }, 250);

    const payload = this.getOverviewPayload();
    this.broadcastState(payload);
    return payload;
  }

  public stopLivePlayback(actor: { actorId: string; actorRole: UserRole; correlationId: string }): EngineStatePayload {
    this.stopLivePlaybackInternal('STOPPED');
    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'SIMULATION_STOP',
      resource: 'simulation',
      result: 'ALLOW',
      reason: 'Simulation stopped by user',
      correlationId: actor.correlationId,
    });
    const payload = this.getOverviewPayload();
    this.broadcastState(payload);
    return payload;
  }

  public resetSimulation(actor: { actorId: string; actorRole: UserRole; correlationId: string }): EngineStatePayload {
    this.stopLivePlaybackInternal('STOPPED');
    this.latestResult = runDeterministicSimulation({
      simulationConfig: createScenarioPreset('NORMAL_LIQUIDITY', {
        strategy: 'sentinel-mm-v1',
        seed: 2026,
        steps: 120,
        recordReplay: true,
      }),
      strategyConfig: this.strategyConfig,
      riskConfig: this.liveGuardian.getProtectedConfig(),
      instrument: this.instrument,
      hmacKey: this.config.auditHmacKey,
    });
    this.liveStepCursor = this.latestResult.equityCurve.length;

    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'SIMULATION_RESET',
      resource: 'simulation',
      result: 'ALLOW',
      reason: 'Simulation state reset to baseline NORMAL_LIQUIDITY',
      correlationId: actor.correlationId,
    });

    const payload = this.getOverviewPayload();
    this.broadcastState(payload);
    return payload;
  }

  public updateStrategyConfig(
    candidate: unknown,
    actor: { actorId: string; actorRole: UserRole; correlationId: string },
  ): StrategyConfig {
    const validated = Object.freeze(StrategyConfigSchema.parse(candidate));
    this.strategyConfig = validated;
    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'STRATEGY_CONFIG_UPDATE',
      resource: `strategy:${validated.strategyId}`,
      result: 'ALLOW',
      reason: 'Updated strategy parameters',
      correlationId: actor.correlationId,
    });
    this.broadcastState(this.getOverviewPayload());
    return this.strategyConfig;
  }

  public updateRiskConfig(
    candidate: unknown,
    actor: { actorId: string; actorRole: UserRole; correlationId: string },
  ): ProtectedRiskConfig {
    const validated = ProtectedRiskConfigSchema.parse(candidate);
    const updated = this.liveGuardian.updateProtectedConfig(validated, actor.actorRole);
    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'RISK_CONFIG_UPDATE',
      resource: 'risk-guardian',
      result: 'ALLOW',
      reason: 'Updated protected risk limits',
      correlationId: actor.correlationId,
    });
    this.broadcastState(this.getOverviewPayload());
    return updated;
  }

  public activateKillSwitch(
    reason: string,
    actor: { actorId: string; actorRole: UserRole; correlationId: string },
  ) {
    this.stopLivePlaybackInternal('STOPPED');
    const snap = this.liveGuardian.activateKillSwitch(
      reason,
      actor.actorId,
      asTimestampMs(Date.now()),
    );
    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'KILL_SWITCH_ACTIVATE',
      resource: 'risk-guardian',
      result: 'ALLOW',
      reason,
      correlationId: actor.correlationId,
    });
    this.broadcastState(this.getOverviewPayload());
    return snap;
  }

  public resetKillSwitch(
    confirmation: string,
    actor: { actorId: string; actorRole: UserRole; correlationId: string },
  ) {
    const snap = this.liveGuardian.resetKillSwitch(
      actor.actorId,
      actor.actorRole,
      confirmation,
      asTimestampMs(Date.now()),
    );
    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'KILL_SWITCH_RESET',
      resource: 'risk-guardian',
      result: 'ALLOW',
      reason: `Reset confirmed (${KILL_SWITCH_RESET_CONFIRMATION})`,
      correlationId: actor.correlationId,
    });
    this.broadcastState(this.getOverviewPayload());
    return snap;
  }

  public runBenchmarks(
    params: { scenario?: SimulationConfig['scenario']; stepsPerRun?: number; sampleSplit?: 'IN_SAMPLE' | 'OUT_OF_SAMPLE' },
    actor: { actorId: string; actorRole: UserRole; correlationId: string },
  ): BenchmarkComparisonReport {
    const seeds = params.sampleSplit === 'IN_SAMPLE' ? [11, 22, 33, 44] : [101, 202, 303, 404, 505];
    this.latestBenchmark = runStrategyBenchmark({
      scenario: params.scenario ?? 'INFORMED_FLOW',
      seeds,
      stepsPerRun: Math.min(400, params.stepsPerRun ?? 200),
      sampleSplit: params.sampleSplit ?? 'OUT_OF_SAMPLE',
      warmupRuns: 1,
    });

    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'BENCHMARK_RUN',
      resource: `benchmark:${this.latestBenchmark.scenario}`,
      result: 'ALLOW',
      reason: `Compared 4 strategies (${this.latestBenchmark.sampleSplit}, n=${seeds.length})`,
      correlationId: actor.correlationId,
    });
    return this.latestBenchmark;
  }

  public getLatestBenchmark(): BenchmarkComparisonReport | null {
    return this.latestBenchmark;
  }

  public runFailureLab(actor: {
    actorId: string;
    actorRole: UserRole;
    correlationId: string;
  }): FailureLabRunReport {
    this.latestFailureLab = runSecurityAndRiskFailureLab(this.auditLog, actor.correlationId);
    return this.latestFailureLab;
  }

  public getLatestFailureLab(): FailureLabRunReport | null {
    return this.latestFailureLab;
  }

  public verifyReplay(bundle: SignedReplayBundle): ReplayVerificationReport {
    if (
      typeof bundle === 'object' &&
      bundle !== null &&
      typeof bundle.payload === 'object' &&
      bundle.payload !== null &&
      Array.isArray(bundle.payload.frames) &&
      bundle.payload.frames.length > this.config.maxReplayEvents
    ) {
      throw new ResourceLimitError('Replay frames exceed MAX_REPLAY_EVENTS');
    }
    return verifyAndReplaySimulation(bundle, this.config.auditHmacKey);
  }

  public shutdown(): void {
    this.stopLivePlaybackInternal('STOPPED');
  }

  private stopLivePlaybackInternal(nextStatus: SimulationRunStatus = 'STOPPED'): void {
    if (this.liveTimer !== null) {
      clearInterval(this.liveTimer);
      this.liveTimer = null;
    }
    this.activeSimulationsCount = 0;
    this.runStatus = nextStatus;
  }

  private broadcastState(payload: EngineStatePayload): void {
    for (const listener of this.stateListeners) {
      listener(payload);
    }
  }
}

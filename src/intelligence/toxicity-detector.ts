import type {
  ExecutionReport,
  PriceTicks,
  QtyLots,
  Side,
  TimestampMs,
  ToxicityState,
} from '../core/types';

export interface MarkoutRecord {
  readonly execId: string;
  readonly side: Side;
  readonly fillPriceTicks: PriceTicks;
  readonly fillQty: QtyLots;
  readonly horizonSteps: number;
  readonly referenceMidTicks: number;
  /** Positive = favorable spread capture; negative = adverse selection loss. */
  readonly markoutTicks: number;
  readonly evaluatedAtStep: number;
}

interface PendingMarkout {
  readonly execId: string;
  readonly side: Side;
  readonly fillPriceTicks: PriceTicks;
  readonly fillQty: QtyLots;
  readonly fillStep: number;
  readonly pendingHorizons: number[];
}

export interface ToxicitySignals {
  readonly normalizedTradeFlow: number;
  readonly obiDelta: number;
  readonly tradeIntensityPerSecond: number;
  readonly normalizedMomentum: number;
  readonly volatilityRatio: number;
  readonly liquidityRatio: number;
}

export interface ToxicityAssessment {
  readonly score: number;
  readonly state: ToxicityState;
  readonly recentMarkoutTicks: number | null;
  readonly reasons: readonly string[];
}

export interface ToxicityDetectorConfig {
  readonly cautionThreshold: number;
  readonly defensiveThreshold: number;
  readonly hysteresisExitRatio: number;
  readonly minDwellSteps: number;
  readonly markoutHorizons: readonly number[];
  readonly baselineTradeIntensity: number;
}

/**
 * Causal adverse-selection and toxic-flow detector with state hysteresis
 * and post-fill markout tracking across discrete future step horizons.
 */
export class ToxicityDetector {
  private readonly cfg: ToxicityDetectorConfig;
  private state: ToxicityState = 'NORMAL';
  private stepsInState = 0;
  private currentStep = 0;
  private smoothedScore = 0;
  private readonly pendingMarkouts: PendingMarkout[] = [];
  private readonly completedMarkouts: MarkoutRecord[] = [];
  private readonly maxMarkoutHistory = 200;

  public constructor(config: Partial<ToxicityDetectorConfig> = {}) {
    this.cfg = {
      cautionThreshold: config.cautionThreshold ?? 1.5,
      defensiveThreshold: config.defensiveThreshold ?? 2.5,
      hysteresisExitRatio: config.hysteresisExitRatio ?? 0.7,
      minDwellSteps: config.minDwellSteps ?? 3,
      markoutHorizons: config.markoutHorizons ?? [5, 20, 50],
      baselineTradeIntensity: config.baselineTradeIntensity ?? 2.0,
    };
  }

  public recordOwnFill(report: ExecutionReport): void {
    this.pendingMarkouts.push({
      execId: report.execId,
      side: report.side,
      fillPriceTicks: report.fillPriceTicks,
      fillQty: report.fillQty,
      fillStep: this.currentStep,
      pendingHorizons: [...this.cfg.markoutHorizons].sort((a, b) => a - b),
    });
  }

  /**
   * Advances one causal observation step using only data available at `now`.
   * Evaluates matured markout horizons strictly after `horizonSteps` have elapsed.
   */
  public evaluateStep(
    signals: ToxicitySignals,
    currentMidPriceTicks: number | null,
    _now: TimestampMs,
  ): ToxicityAssessment {
    this.currentStep += 1;

    if (currentMidPriceTicks !== null && Number.isFinite(currentMidPriceTicks)) {
      this.evaluateMaturedMarkouts(currentMidPriceTicks);
    }

    const recentMarkout = this.getRecentMarkoutAverage(10);
    const reasons: string[] = [];

    const flowComponent = Math.min(2.0, Math.abs(signals.normalizedTradeFlow) * 1.15);
    if (flowComponent >= 0.55) {
      reasons.push(`signed_flow=${signals.normalizedTradeFlow.toFixed(2)}`);
    }

    // Deadzone 0.15 ignores routine passive LP quote refreshes while capturing true OBI shocks
    const obiExcess = Math.max(0, Math.abs(signals.obiDelta) - 0.15);
    const obiJumpComponent = Math.min(1.25, obiExcess * 1.45);
    if (obiJumpComponent >= 0.45) {
      reasons.push(`obi_delta=${signals.obiDelta.toFixed(2)}`);
    }

    const intensityRatio =
      this.cfg.baselineTradeIntensity > 0
        ? signals.tradeIntensityPerSecond / this.cfg.baselineTradeIntensity
        : 0;
    const intensityComponent = Math.max(0, Math.min(1.3, (intensityRatio - 1.2) * 0.55));
    if (intensityComponent >= 0.45) {
      reasons.push(`intensity_ratio=${intensityRatio.toFixed(2)}`);
    }

    // Deadzone 0.70 z-score filters ordinary mean-reverting mid-price oscillation
    const momentumExcess = Math.max(0, Math.abs(signals.normalizedMomentum) - 0.7);
    const momentumComponent = Math.min(1.25, momentumExcess * 0.55);
    if (momentumComponent >= 0.5) {
      reasons.push(`momentum_z=${signals.normalizedMomentum.toFixed(2)}`);
    }

    const volSpikeComponent = Math.max(0, Math.min(1.25, (signals.volatilityRatio - 1.3) * 0.9));
    if (volSpikeComponent >= 0.45) {
      reasons.push(`vol_ratio=${signals.volatilityRatio.toFixed(2)}`);
    }

    const liqWithdrawComponent =
      signals.liquidityRatio < 0.45 ? Math.min(1.4, (0.45 - signals.liquidityRatio) * 3.0) : 0;
    if (liqWithdrawComponent >= 0.3) {
      reasons.push(`liq_ratio=${signals.liquidityRatio.toFixed(2)}`);
    }

    let decayedMarkoutPenalty = 0;
    if (recentMarkout !== null && recentMarkout < -0.5) {
      const latestEvalStep = this.completedMarkouts[this.completedMarkouts.length - 1]!.evaluatedAtStep;
      const ageSteps = Math.max(0, this.currentStep - latestEvalStep);
      const recencyDecay = Math.exp(-ageSteps / 10);
      decayedMarkoutPenalty = Math.min(1.4, Math.abs(recentMarkout) * 0.35) * recencyDecay;
    }
    const markoutPenalty = decayedMarkoutPenalty;
    if (markoutPenalty >= 0.3) {
      reasons.push(`adverse_markout=${recentMarkout!.toFixed(2)}t`);
    }

    const rawScore =
      flowComponent +
      obiJumpComponent +
      intensityComponent +
      momentumComponent +
      volSpikeComponent +
      liqWithdrawComponent +
      markoutPenalty;

    this.smoothedScore = 0.45 * rawScore + 0.55 * this.smoothedScore;
    this.updateHysteresisState(this.smoothedScore);

    return {
      score: this.smoothedScore,
      state: this.state,
      recentMarkoutTicks: recentMarkout,
      reasons,
    };
  }

  public getState(): ToxicityState {
    return this.state;
  }

  public getCompletedMarkouts(): readonly MarkoutRecord[] {
    return this.completedMarkouts;
  }

  public getRecentMarkoutAverage(windowCount = 20): number | null {
    if (this.completedMarkouts.length === 0) {
      return null;
    }
    const slice = this.completedMarkouts.slice(-windowCount);
    let weightedSum = 0;
    let totalQty = 0;
    for (const rec of slice) {
      weightedSum += rec.markoutTicks * rec.fillQty;
      totalQty += rec.fillQty;
    }
    return totalQty > 0 ? weightedSum / totalQty : null;
  }

  public reset(): void {
    this.state = 'NORMAL';
    this.stepsInState = 0;
    this.currentStep = 0;
    this.smoothedScore = 0;
    this.pendingMarkouts.length = 0;
    this.completedMarkouts.length = 0;
  }

  private evaluateMaturedMarkouts(midTicks: number): void {
    for (let i = this.pendingMarkouts.length - 1; i >= 0; i -= 1) {
      const pending = this.pendingMarkouts[i]!;
      const elapsed = this.currentStep - pending.fillStep;
      while (pending.pendingHorizons.length > 0 && pending.pendingHorizons[0]! <= elapsed) {
        const horizon = pending.pendingHorizons.shift()!;
        const markoutTicks =
          pending.side === 'BID'
            ? midTicks - pending.fillPriceTicks
            : pending.fillPriceTicks - midTicks;
        this.completedMarkouts.push({
          execId: pending.execId,
          side: pending.side,
          fillPriceTicks: pending.fillPriceTicks,
          fillQty: pending.fillQty,
          horizonSteps: horizon,
          referenceMidTicks: midTicks,
          markoutTicks,
          evaluatedAtStep: this.currentStep,
        });
        if (this.completedMarkouts.length > this.maxMarkoutHistory) {
          this.completedMarkouts.shift();
        }
      }
      if (pending.pendingHorizons.length === 0) {
        this.pendingMarkouts.splice(i, 1);
      }
    }
  }

  private updateHysteresisState(score: number): void {
    this.stepsInState += 1;
    const exitCaution = this.cfg.cautionThreshold * this.cfg.hysteresisExitRatio;
    const exitDefensive = this.cfg.defensiveThreshold * this.cfg.hysteresisExitRatio;

    // Escalation is immediate to protect capital against sudden toxic spikes.
    if (score >= this.cfg.defensiveThreshold) {
      if (this.state !== 'DEFENSIVE') {
        this.state = 'DEFENSIVE';
        this.stepsInState = 0;
      }
      return;
    }

    if (this.state === 'NORMAL') {
      if (score >= this.cfg.cautionThreshold) {
        this.state = 'CAUTION';
        this.stepsInState = 0;
      }
      return;
    }

    // De-escalation requires both hysteresis exit threshold AND minimum dwell steps.
    if (this.stepsInState < this.cfg.minDwellSteps) {
      return;
    }

    if (this.state === 'DEFENSIVE' && score <= exitDefensive) {
      this.state = score >= this.cfg.cautionThreshold ? 'CAUTION' : 'NORMAL';
      this.stepsInState = 0;
      return;
    }

    if (this.state === 'CAUTION' && score <= exitCaution) {
      this.state = 'NORMAL';
      this.stepsInState = 0;
    }
  }
}

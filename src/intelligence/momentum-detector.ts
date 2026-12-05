export interface MomentumEstimate {
  /** Fast EMA minus slow EMA in price ticks. */
  readonly momentumTicks: number;
  /** Momentum divided by current volatility (dimensionless z-score). */
  readonly normalizedMomentum: number;
  readonly isWarmedUp: boolean;
}

/**
 * Causal dual-EMA mid-price momentum detector.
 * Positive values indicate upward directional pressure; negative downward.
 */
export class MomentumDetector {
  private readonly fastAlpha: number;
  private readonly slowAlpha: number;
  private readonly warmupSamples: number;
  private fastEma: number | null = null;
  private slowEma: number | null = null;
  private sampleCount = 0;

  public constructor(options: { fastAlpha?: number; slowAlpha?: number; warmupSamples?: number } = {}) {
    this.fastAlpha = options.fastAlpha ?? 0.35;
    this.slowAlpha = options.slowAlpha ?? 0.08;
    this.warmupSamples = options.warmupSamples ?? 6;
  }

  public update(midPriceTicks: number | null, volatilityTicks: number): MomentumEstimate {
    if (midPriceTicks === null || !Number.isFinite(midPriceTicks)) {
      return this.current(volatilityTicks);
    }

    if (this.fastEma === null || this.slowEma === null) {
      this.fastEma = midPriceTicks;
      this.slowEma = midPriceTicks;
    } else {
      this.fastEma = this.fastAlpha * midPriceTicks + (1 - this.fastAlpha) * this.fastEma;
      this.slowEma = this.slowAlpha * midPriceTicks + (1 - this.slowAlpha) * this.slowEma;
    }
    this.sampleCount += 1;
    return this.current(volatilityTicks);
  }

  public current(volatilityTicks: number): MomentumEstimate {
    if (this.fastEma === null || this.slowEma === null) {
      return { momentumTicks: 0, normalizedMomentum: 0, isWarmedUp: false };
    }
    const momentumTicks = this.fastEma - this.slowEma;
    const denom = Math.max(0.25, volatilityTicks);
    return {
      momentumTicks,
      normalizedMomentum: momentumTicks / denom,
      isWarmedUp: this.sampleCount >= this.warmupSamples,
    };
  }

  public reset(): void {
    this.fastEma = null;
    this.slowEma = null;
    this.sampleCount = 0;
  }
}

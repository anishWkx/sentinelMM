export interface VolatilityEstimate {
  /** Per-step EWMA standard deviation in price ticks. */
  readonly volatilityTicks: number;
  /** Per-step EWMA variance in ticks^2. */
  readonly varianceTicksSq: number;
  /** Ratio of current EWMA volatility to long-horizon baseline volatility. */
  readonly volatilityRatio: number;
  readonly sampleCount: number;
  readonly isWarmedUp: boolean;
}

/**
 * Causal EWMA tick-return volatility estimator with explicit warm-up floor.
 *
 * Units: tick changes per observation step.
 * Warm-up: requires `warmupSamples` price transitions before relying fully on
 * empirical variance; until then returns at least `floorVolatilityTicks` so
 * quoting spreads never collapse to zero on flat initial observations.
 */
export class VolatilityEstimator {
  private readonly fastAlpha: number;
  private readonly slowAlpha: number;
  private readonly warmupSamples: number;
  private readonly floorVarianceSq: number;

  private prevMidTicks: number | null = null;
  private fastVarianceSq: number;
  private slowVarianceSq: number;
  private sampleCount = 0;

  public constructor(options: {
    fastAlpha?: number;
    slowAlpha?: number;
    warmupSamples?: number;
    floorVolatilityTicks?: number;
  } = {}) {
    this.fastAlpha = options.fastAlpha ?? 0.2;
    this.slowAlpha = options.slowAlpha ?? 0.03;
    this.warmupSamples = options.warmupSamples ?? 10;
    const floor = options.floorVolatilityTicks ?? 0.5;
    this.floorVarianceSq = floor * floor;
    this.fastVarianceSq = this.floorVarianceSq;
    this.slowVarianceSq = this.floorVarianceSq;
  }

  public update(midPriceTicks: number | null): VolatilityEstimate {
    if (midPriceTicks === null || !Number.isFinite(midPriceTicks)) {
      return this.current();
    }

    if (this.prevMidTicks !== null) {
      const diff = midPriceTicks - this.prevMidTicks;
      const sq = diff * diff;
      this.fastVarianceSq = this.fastAlpha * sq + (1 - this.fastAlpha) * this.fastVarianceSq;
      this.slowVarianceSq = this.slowAlpha * sq + (1 - this.slowAlpha) * this.slowVarianceSq;
      this.sampleCount += 1;
    }
    this.prevMidTicks = midPriceTicks;
    return this.current();
  }

  public current(): VolatilityEstimate {
    const warmedUp = this.sampleCount >= this.warmupSamples;
    const effectiveVar = Math.max(this.fastVarianceSq, this.floorVarianceSq);
    const baselineVar = Math.max(this.slowVarianceSq, this.floorVarianceSq);
    const volTicks = Math.sqrt(effectiveVar);
    const baseVolTicks = Math.sqrt(baselineVar);
    const ratio = baseVolTicks > 0 ? volTicks / baseVolTicks : 1;

    return {
      volatilityTicks: volTicks,
      varianceTicksSq: effectiveVar,
      volatilityRatio: ratio,
      sampleCount: this.sampleCount,
      isWarmedUp: warmedUp,
    };
  }

  public reset(): void {
    this.prevMidTicks = null;
    this.fastVarianceSq = this.floorVarianceSq;
    this.slowVarianceSq = this.floorVarianceSq;
    this.sampleCount = 0;
  }
}

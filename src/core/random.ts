import { ValidationError } from './errors';

export interface PrngState {
  readonly s0: number;
  readonly s1: number;
  readonly s2: number;
  readonly s3: number;
  readonly spareGaussian: number | null;
}

function hashSeedString(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function splitMix32(state: { value: number }): number {
  state.value = (state.value + 0x9e3779b9) >>> 0;
  let z = state.value;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

/**
 * Deterministic Xoshiro128** pseudo-random generator seeded via SplitMix32.
 * Supports stream forking and exact state snapshots for reproducible replay.
 */
export class SeededRandom {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;
  private spareGaussian: number | null = null;

  public constructor(seed: number | string) {
    let baseSeed: number;
    if (typeof seed === 'string') {
      if (seed.length === 0) {
        throw new ValidationError('PRNG seed string must not be empty');
      }
      baseSeed = hashSeedString(seed);
    } else {
      if (!Number.isFinite(seed) || !Number.isInteger(seed)) {
        throw new ValidationError('PRNG numeric seed must be a finite integer', { seed });
      }
      baseSeed = seed >>> 0;
    }

    const mixer = { value: baseSeed };
    this.s0 = splitMix32(mixer);
    this.s1 = splitMix32(mixer);
    this.s2 = splitMix32(mixer);
    this.s3 = splitMix32(mixer);
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) {
      this.s0 = 0x9e3779b9;
    }
  }

  public static fromState(state: PrngState): SeededRandom {
    const rng = new SeededRandom(1);
    rng.s0 = state.s0 >>> 0;
    rng.s1 = state.s1 >>> 0;
    rng.s2 = state.s2 >>> 0;
    rng.s3 = state.s3 >>> 0;
    if ((rng.s0 | rng.s1 | rng.s2 | rng.s3) === 0) {
      throw new ValidationError('Invalid all-zero PRNG state');
    }
    rng.spareGaussian = state.spareGaussian;
    return rng;
  }

  public getState(): PrngState {
    return {
      s0: this.s0,
      s1: this.s1,
      s2: this.s2,
      s3: this.s3,
      spareGaussian: this.spareGaussian,
    };
  }

  /** Returns an unsigned 32-bit integer in [0, 2^32 - 1]. */
  public nextUint32(): number {
    const result = (Math.imul(this.rotl(Math.imul(this.s1, 5) >>> 0, 7), 9)) >>> 0;
    const t = (this.s1 << 9) >>> 0;

    this.s2 ^= this.s0;
    this.s3 ^= this.s1;
    this.s1 ^= this.s2;
    this.s0 ^= this.s3;
    this.s2 ^= t;
    this.s3 = this.rotl(this.s3, 11);

    return result;
  }

  /** Returns a float uniformly distributed in [0, 1). */
  public nextFloat(): number {
    return this.nextUint32() / 4294967296;
  }

  /** Returns an integer uniformly distributed in [minInclusive, maxInclusive]. */
  public nextInt(minInclusive: number, maxInclusive: number): number {
    if (!Number.isSafeInteger(minInclusive) || !Number.isSafeInteger(maxInclusive)) {
      throw new ValidationError('nextInt bounds must be safe integers', {
        minInclusive,
        maxInclusive,
      });
    }
    if (minInclusive > maxInclusive) {
      throw new ValidationError('nextInt minInclusive cannot exceed maxInclusive', {
        minInclusive,
        maxInclusive,
      });
    }
    const span = maxInclusive - minInclusive + 1;
    return minInclusive + Math.floor(this.nextFloat() * span);
  }

  public nextBoolean(probability = 0.5): boolean {
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
      throw new ValidationError('Probability must be within [0, 1]', { probability });
    }
    return this.nextFloat() < probability;
  }

  public nextGaussian(mean = 0, stdDev = 1): number {
    if (!Number.isFinite(mean) || !Number.isFinite(stdDev) || stdDev < 0) {
      throw new ValidationError('Invalid Gaussian parameters', { mean, stdDev });
    }
    if (stdDev === 0) {
      return mean;
    }
    if (this.spareGaussian !== null) {
      const z = this.spareGaussian;
      this.spareGaussian = null;
      return mean + z * stdDev;
    }
    // Clamp u1 strictly above 0 to prevent Math.log(0) = -Infinity.
    const u1 = Math.max(this.nextFloat(), 1e-12);
    const u2 = this.nextFloat();
    const mag = Math.sqrt(-2 * Math.log(u1));
    const angle = 2 * Math.PI * u2;
    this.spareGaussian = mag * Math.sin(angle);
    return mean + mag * Math.cos(angle) * stdDev;
  }

  public nextExponential(rate: number): number {
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new ValidationError('Exponential rate must be finite and positive', { rate });
    }
    const u = Math.max(1 - this.nextFloat(), 1e-12);
    return -Math.log(u) / rate;
  }

  /** Derives an independent deterministic child stream without mutating parent correlation. */
  public fork(label: string): SeededRandom {
    if (label.length === 0) {
      throw new ValidationError('Fork label must not be empty');
    }
    const labelHash = hashSeedString(label);
    const mixed = (this.nextUint32() ^ labelHash) >>> 0;
    return new SeededRandom(mixed);
  }

  private rotl(x: number, k: number): number {
    return ((x << k) | (x >>> (32 - k))) >>> 0;
  }
}

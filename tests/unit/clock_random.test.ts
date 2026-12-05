import fc from 'fast-check';
import { PrecisionError, SeededRandom, SimulatedClock, ValidationError } from '../../src/core';

describe('SimulatedClock & SeededRandom', () => {
  test('SimulatedClock enforces strict monotonicity and integer timestamps', () => {
    const clock = new SimulatedClock(1000);
    expect(clock.now()).toBe(1000);
    expect(clock.advanceBy(250)).toBe(1250);
    expect(clock.advanceTo(2000)).toBe(2000);

    expect(() => clock.advanceTo(1999)).toThrow(PrecisionError);
    expect(() => clock.advanceBy(-1)).toThrow(PrecisionError);
    expect(() => clock.advanceBy(1.5)).toThrow(PrecisionError);

    clock.reset(0);
    expect(clock.now()).toBe(0);
  });

  test('SeededRandom reproduces identical sequences and supports checkpoint restore', () => {
    const rngA = new SeededRandom(42);
    const rngB = new SeededRandom(42);

    const seqA = Array.from({ length: 20 }, () => rngA.nextUint32());
    const seqB = Array.from({ length: 20 }, () => rngB.nextUint32());
    expect(seqA).toEqual(seqB);

    const checkpoint = rngA.getState();
    const tailA = Array.from({ length: 10 }, () => rngA.nextGaussian(100, 5));
    const restored = SeededRandom.fromState(checkpoint);
    const tailRestored = Array.from({ length: 10 }, () => restored.nextGaussian(100, 5));
    expect(tailA).toEqual(tailRestored);
  });

  test('SeededRandom fork creates deterministic independent streams and validates inputs', () => {
    const root1 = new SeededRandom('sentinel-scenario-1');
    const root2 = new SeededRandom('sentinel-scenario-1');

    const child1 = root1.fork('adversary-momentum');
    const child2 = root2.fork('adversary-momentum');
    const otherChild = root1.fork('adversary-spoof');

    const s1 = Array.from({ length: 8 }, () => child1.nextFloat());
    const s2 = Array.from({ length: 8 }, () => child2.nextFloat());
    const sOther = Array.from({ length: 8 }, () => otherChild.nextFloat());

    expect(s1).toEqual(s2);
    expect(s1).not.toEqual(sOther);

    expect(() => new SeededRandom('')).toThrow(ValidationError);
    expect(() => new SeededRandom(1.23)).toThrow(ValidationError);
    expect(() => root1.nextInt(10, 5)).toThrow(ValidationError);
    expect(() => root1.nextBoolean(1.5)).toThrow(ValidationError);
    expect(() => root1.nextExponential(0)).toThrow(ValidationError);
  });

  test('property: nextInt and nextFloat always stay within bounds', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: -500, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        (seed, low, offset) => {
          const high = low + offset;
          const rng = new SeededRandom(seed);
          const f = rng.nextFloat();
          const i = rng.nextInt(low, high);
          expect(f).toBeGreaterThanOrEqual(0);
          expect(f).toBeLessThan(1);
          expect(i).toBeGreaterThanOrEqual(low);
          expect(i).toBeLessThanOrEqual(high);
        },
      ),
      { numRuns: 150 },
    );
  });
});

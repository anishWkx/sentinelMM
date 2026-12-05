import fc from 'fast-check';
import {
  FEE_BPS_DENOMINATOR,
  PrecisionError,
  asNonNegativeLots,
  asPriceTicks,
  asQtyLots,
  asSignedLots,
  computeFeeLedgerUnits,
  computeNotionalLedgerUnits,
  computeNotionalTickLots,
  createDefaultInstrument,
  decimalToPriceTicks,
  decimalToQtyLots,
  formatLotsDecimal,
  formatTicksDecimal,
  ledgerUnitsToTickLotsFloat,
  safeAdd,
  safeMul,
  safeSub,
} from '../../src/core';

describe('Financial Precision Utilities', () => {
  const instrument = createDefaultInstrument();

  test('rejects NaN, Infinity, non-integers, zero, negative, and out-of-range values', () => {
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5, 0, -1]) {
      expect(() => asPriceTicks(invalid, instrument)).toThrow(PrecisionError);
      expect(() => asQtyLots(invalid, instrument)).toThrow(PrecisionError);
    }

    expect(() => asPriceTicks(instrument.maxPriceTicks + 1, instrument)).toThrow(PrecisionError);
    expect(() => asQtyLots(instrument.maxQtyLots + 1, instrument)).toThrow(PrecisionError);
    expect(() => asNonNegativeLots(-1)).toThrow(PrecisionError);
    expect(asNonNegativeLots(0)).toBe(0);
    expect(asSignedLots(-25)).toBe(-25);
  });

  test('handles IEEE-754 exact decimal-to-tick conversions without floor drift', () => {
    // Classic IEEE-754 trap: 100.05 / 0.01 = 10004.999999999998 in binary float
    expect(decimalToPriceTicks(100.05, instrument, 'EXACT')).toBe(10005);
    expect(decimalToPriceTicks(100.05, instrument, 'FLOOR')).toBe(10005);
    expect(decimalToPriceTicks(100.05, instrument, 'CEIL')).toBe(10005);

    // Off-tick price must be rejected in EXACT mode
    expect(() => decimalToPriceTicks(100.053, instrument, 'EXACT')).toThrow(PrecisionError);
    expect(decimalToPriceTicks(100.053, instrument, 'FLOOR')).toBe(10005);
    expect(decimalToPriceTicks(100.053, instrument, 'CEIL')).toBe(10006);
    expect(decimalToPriceTicks(100.056, instrument, 'ROUND')).toBe(10006);

    expect(decimalToQtyLots(12, instrument, 'EXACT')).toBe(12);
    expect(() => decimalToQtyLots(12.3, instrument, 'EXACT')).toThrow(PrecisionError);
  });

  test('formats ticks and lots deterministically', () => {
    const ticks = asPriceTicks(10005, instrument);
    expect(formatTicksDecimal(ticks, instrument)).toBe('100.05');
    expect(formatLotsDecimal(-42, instrument)).toBe('-42');
  });

  test('detects safe-integer arithmetic overflows', () => {
    expect(() => safeAdd(Number.MAX_SAFE_INTEGER, 1)).toThrow(PrecisionError);
    expect(() => safeSub(Number.MIN_SAFE_INTEGER, 1)).toThrow(PrecisionError);
    expect(() => safeMul(1_000_000_000, 10_000_000)).toThrow(PrecisionError);
  });

  test('property: notional and fee calculations preserve exact integer ledger invariants', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: -50, max: 100 }),
        (rawTicks, rawLots, feeBps) => {
          const price = asPriceTicks(rawTicks, instrument);
          const qty = asQtyLots(rawLots, instrument);

          const tickLots = computeNotionalTickLots(price, qty);
          const ledgerNotional = computeNotionalLedgerUnits(price, qty);
          const feeUnits = computeFeeLedgerUnits(price, qty, feeBps);

          expect(tickLots).toBe(rawTicks * rawLots);
          expect(ledgerNotional).toBe(tickLots * FEE_BPS_DENOMINATOR);
          expect(feeUnits).toBe(rawTicks * rawLots * feeBps);
          expect(ledgerUnitsToTickLotsFloat(ledgerNotional)).toBe(tickLots);
        },
      ),
      { numRuns: 200 },
    );
  });
});

import { PrecisionError } from './errors';
import type {
  InstrumentSpec,
  LedgerUnits,
  PriceTicks,
  QtyLots,
  SequenceNumber,
  SignedLots,
  TimestampMs,
} from './types';

/**
 * 1 tick-lot equals 10,000 LedgerUnits so integer basis-point fees/rebates
 * (1 bps = 1 / 10,000) compute exactly without rounding loss.
 */
export const FEE_BPS_DENOMINATOR = 10_000;
const FEE_BPS_DENOMINATOR_BIG = 10_000n;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const EXACT_FLOAT_TOLERANCE = 1e-9;

export type RoundingMode = 'EXACT' | 'FLOOR' | 'CEIL' | 'ROUND';

export function assertFiniteNumber(value: number, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PrecisionError(`Invalid non-finite number for ${fieldName}`, { fieldName });
  }
  return value;
}

export function assertSafeInteger(value: number, fieldName: string): number {
  assertFiniteNumber(value, fieldName);
  if (!Number.isSafeInteger(value)) {
    throw new PrecisionError(`Expected safe integer for ${fieldName}`, {
      fieldName,
      value,
    });
  }
  return value;
}

export function asPriceTicks(ticks: number, instrument?: InstrumentSpec): PriceTicks {
  assertSafeInteger(ticks, 'priceTicks');
  if (ticks <= 0) {
    throw new PrecisionError('Price ticks must be strictly positive', { ticks });
  }
  if (instrument !== undefined && ticks > instrument.maxPriceTicks) {
    throw new PrecisionError('Price ticks exceed instrument maximum', {
      ticks,
      maxPriceTicks: instrument.maxPriceTicks,
    });
  }
  return ticks as PriceTicks;
}

export function asQtyLots(lots: number, instrument?: InstrumentSpec): QtyLots {
  assertSafeInteger(lots, 'qtyLots');
  if (lots <= 0) {
    throw new PrecisionError('Order quantity lots must be strictly positive', { lots });
  }
  if (instrument !== undefined && lots > instrument.maxQtyLots) {
    throw new PrecisionError('Quantity lots exceed instrument maximum', {
      lots,
      maxQtyLots: instrument.maxQtyLots,
    });
  }
  return lots as QtyLots;
}

export function asNonNegativeLots(lots: number): QtyLots {
  assertSafeInteger(lots, 'qtyLots');
  if (lots < 0) {
    throw new PrecisionError('Quantity lots cannot be negative', { lots });
  }
  return lots as QtyLots;
}

export function asSignedLots(lots: number): SignedLots {
  assertSafeInteger(lots, 'signedLots');
  return lots as SignedLots;
}

export function asLedgerUnits(units: number): LedgerUnits {
  assertSafeInteger(units, 'ledgerUnits');
  return units as LedgerUnits;
}

export function asTimestampMs(ts: number): TimestampMs {
  assertSafeInteger(ts, 'timestampMs');
  if (ts < 0) {
    throw new PrecisionError('Timestamp cannot be negative', { ts });
  }
  return ts as TimestampMs;
}

export function asSequenceNumber(seq: number): SequenceNumber {
  assertSafeInteger(seq, 'sequence');
  if (seq < 0) {
    throw new PrecisionError('Sequence number cannot be negative', { seq });
  }
  return seq as SequenceNumber;
}

function roundWithMode(scaled: number, mode: RoundingMode, fieldName: string): number {
  assertFiniteNumber(scaled, fieldName);
  const nearest = Math.round(scaled);
  const nearInt = Math.abs(scaled - nearest) <= EXACT_FLOAT_TOLERANCE;
  switch (mode) {
    case 'EXACT': {
      if (!nearInt) {
        throw new PrecisionError(`Off-increment value for ${fieldName}`, {
          fieldName,
          scaled,
        });
      }
      return nearest;
    }
    case 'FLOOR':
      return nearInt ? nearest : Math.floor(scaled);
    case 'CEIL':
      return nearInt ? nearest : Math.ceil(scaled);
    case 'ROUND':
      return nearest;
  }
}

/**
 * Converts a decimal price to integer PriceTicks using explicit rounding and
 * tolerance-guarded exact tick verification (prevents IEEE-754 floor off-by-one).
 */
export function decimalToPriceTicks(
  decimalPrice: number,
  instrument: InstrumentSpec,
  mode: RoundingMode = 'EXACT',
): PriceTicks {
  assertFiniteNumber(decimalPrice, 'decimalPrice');
  if (decimalPrice <= 0) {
    throw new PrecisionError('Decimal price must be positive', { decimalPrice });
  }
  const scaled = decimalPrice / instrument.tickSize;
  const ticks = roundWithMode(scaled, mode, 'priceTicks');
  return asPriceTicks(ticks, instrument);
}

/**
 * Converts a decimal quantity to integer QtyLots with explicit rounding.
 */
export function decimalToQtyLots(
  decimalQty: number,
  instrument: InstrumentSpec,
  mode: RoundingMode = 'EXACT',
): QtyLots {
  assertFiniteNumber(decimalQty, 'decimalQty');
  if (decimalQty <= 0) {
    throw new PrecisionError('Decimal quantity must be positive', { decimalQty });
  }
  const scaled = decimalQty / instrument.lotSize;
  const lots = roundWithMode(scaled, mode, 'qtyLots');
  return asQtyLots(lots, instrument);
}

/**
 * Formats integer ticks into a fixed-decimal string without float division drift.
 */
export function formatTicksDecimal(ticks: PriceTicks, instrument: InstrumentSpec): string {
  assertSafeInteger(ticks, 'ticks');
  const scaleFactor = 10 ** instrument.priceDecimals;
  const tickIntegerUnits = Math.round(instrument.tickSize * scaleFactor);
  const totalMinor = BigInt(ticks) * BigInt(tickIntegerUnits);
  const divisor = BigInt(scaleFactor);
  const whole = totalMinor / divisor;
  const frac = (totalMinor % divisor).toString().padStart(instrument.priceDecimals, '0');
  return instrument.priceDecimals > 0 ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Formats integer lots into a fixed-decimal string without float division drift.
 */
export function formatLotsDecimal(lots: number, instrument: InstrumentSpec): string {
  assertSafeInteger(lots, 'lots');
  const sign = lots < 0 ? '-' : '';
  const absLots = Math.abs(lots);
  const scaleFactor = 10 ** instrument.qtyDecimals;
  const lotIntegerUnits = Math.round(instrument.lotSize * scaleFactor);
  const totalMinor = BigInt(absLots) * BigInt(lotIntegerUnits);
  const divisor = BigInt(scaleFactor);
  const whole = totalMinor / divisor;
  const frac = (totalMinor % divisor).toString().padStart(instrument.qtyDecimals, '0');
  return instrument.qtyDecimals > 0 ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}

export function safeAdd(a: number, b: number, fieldName = 'sum'): number {
  assertSafeInteger(a, `${fieldName}.a`);
  assertSafeInteger(b, `${fieldName}.b`);
  const result = BigInt(a) + BigInt(b);
  if (result > MAX_SAFE_BIGINT || result < MIN_SAFE_BIGINT) {
    throw new PrecisionError(`Integer overflow in ${fieldName}`, { a, b });
  }
  return Number(result);
}

export function safeSub(a: number, b: number, fieldName = 'difference'): number {
  assertSafeInteger(a, `${fieldName}.a`);
  assertSafeInteger(b, `${fieldName}.b`);
  const result = BigInt(a) - BigInt(b);
  if (result > MAX_SAFE_BIGINT || result < MIN_SAFE_BIGINT) {
    throw new PrecisionError(`Integer overflow in ${fieldName}`, { a, b });
  }
  return Number(result);
}

export function safeMul(a: number, b: number, fieldName = 'product'): number {
  assertSafeInteger(a, `${fieldName}.a`);
  assertSafeInteger(b, `${fieldName}.b`);
  const result = BigInt(a) * BigInt(b);
  if (result > MAX_SAFE_BIGINT || result < MIN_SAFE_BIGINT) {
    throw new PrecisionError(`Integer overflow in ${fieldName}`, { a, b });
  }
  return Number(result);
}

/**
 * Computes notional in tick-lots (priceTicks * qtyLots) with overflow protection.
 */
export function computeNotionalTickLots(priceTicks: PriceTicks, qtyLots: QtyLots): number {
  assertSafeInteger(priceTicks, 'priceTicks');
  assertSafeInteger(qtyLots, 'qtyLots');
  if (priceTicks <= 0 || qtyLots <= 0) {
    throw new PrecisionError('Notional requires positive price and quantity', {
      priceTicks,
      qtyLots,
    });
  }
  return safeMul(priceTicks, qtyLots, 'notionalTickLots');
}

/**
 * Converts tick-lots into exact LedgerUnits (tickLots * 10,000).
 */
export function tickLotsToLedgerUnits(tickLots: number): LedgerUnits {
  return asLedgerUnits(safeMul(tickLots, FEE_BPS_DENOMINATOR, 'ledgerUnits'));
}

/**
 * Computes trade notional in LedgerUnits (priceTicks * qtyLots * 10,000).
 */
export function computeNotionalLedgerUnits(priceTicks: PriceTicks, qtyLots: QtyLots): LedgerUnits {
  const notionalTickLots = computeNotionalTickLots(priceTicks, qtyLots);
  return tickLotsToLedgerUnits(notionalTickLots);
}

/**
 * Computes exact fee (or negative maker rebate) in LedgerUnits:
 * fee = priceTicks * qtyLots * feeBps.
 * Because 1 tick-lot = 10,000 LedgerUnits, integer basis points are exact.
 */
export function computeFeeLedgerUnits(
  priceTicks: PriceTicks,
  qtyLots: QtyLots,
  feeBps: number,
): LedgerUnits {
  assertSafeInteger(priceTicks, 'priceTicks');
  assertSafeInteger(qtyLots, 'qtyLots');
  assertSafeInteger(feeBps, 'feeBps');
  const feeBig = BigInt(priceTicks) * BigInt(qtyLots) * BigInt(feeBps);
  if (feeBig > MAX_SAFE_BIGINT || feeBig < MIN_SAFE_BIGINT) {
    throw new PrecisionError('Fee ledger unit overflow', { priceTicks, qtyLots, feeBps });
  }
  return Number(feeBig) as LedgerUnits;
}

/**
 * Converts LedgerUnits back to fractional tick-lots for display/analytics only.
 * Never use the returned float for accounting equality checks.
 */
export function ledgerUnitsToTickLotsFloat(units: LedgerUnits): number {
  assertSafeInteger(units, 'ledgerUnits');
  return Number((BigInt(units) * 1_000_000n) / FEE_BPS_DENOMINATOR_BIG) / 1_000_000;
}

export function priceTicksEqual(a: PriceTicks, b: PriceTicks): boolean {
  assertSafeInteger(a, 'a');
  assertSafeInteger(b, 'b');
  return a === b;
}

export function qtyLotsEqual(a: number, b: number): boolean {
  assertSafeInteger(a, 'a');
  assertSafeInteger(b, 'b');
  return a === b;
}

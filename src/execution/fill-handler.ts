import { ExecutionError } from '../core/errors';
import {
  FEE_BPS_DENOMINATOR,
  asLedgerUnits,
  asSignedLots,
  computeNotionalLedgerUnits,
  safeAdd,
  safeMul,
  safeSub,
} from '../core/precision';
import type {
  ExecutionReport,
  LedgerUnits,
  PriceTicks,
  SignedLots,
} from '../core/types';

interface OpenPositionLot {
  qtyLots: number; // positive for long, negative for short
  priceTicks: PriceTicks;
}

export interface FillIngestResult {
  readonly applied: boolean;
  readonly duplicate: boolean;
  readonly inventoryLots: SignedLots;
  readonly cashLedgerUnits: LedgerUnits;
  readonly realizedPnlLedgerUnits: LedgerUnits;
  readonly totalFeesLedgerUnits: LedgerUnits;
}

export interface AccountSnapshot {
  readonly inventoryLots: SignedLots;
  readonly cashLedgerUnits: LedgerUnits;
  readonly realizedPnlLedgerUnits: LedgerUnits;
  readonly unrealizedPnlLedgerUnits: LedgerUnits;
  readonly totalFeesLedgerUnits: LedgerUnits;
  readonly netPnlLedgerUnits: LedgerUnits;
  readonly equityLedgerUnits: LedgerUnits;
  readonly averageEntryPriceTicks: number | null;
  readonly totalBoughtLots: number;
  readonly totalSoldLots: number;
  readonly fillCount: number;
  readonly makerFillCount: number;
  readonly takerFillCount: number;
  readonly duplicateExecutionsIgnored: number;
}

/**
 * Idempotent FIFO execution fill processor and exact integer ledger.
 * Invariant: cash + inventory * markPrice * 10_000 === realizedPnl + unrealizedPnl - totalFees.
 */
export class FillHandler {
  private readonly processedExecIds = new Set<string>();
  private readonly openLots: OpenPositionLot[] = [];
  private inventory = 0;
  private cashUnits = 0;
  private realizedPnlUnits = 0;
  private totalFeeUnits = 0;
  private boughtLots = 0;
  private soldLots = 0;
  private fills = 0;
  private makerFills = 0;
  private takerFills = 0;
  private duplicateCount = 0;

  public applyExecution(report: ExecutionReport): FillIngestResult {
    if (this.processedExecIds.has(report.execId)) {
      this.duplicateCount += 1;
      return {
        applied: false,
        duplicate: true,
        inventoryLots: asSignedLots(this.inventory),
        cashLedgerUnits: asLedgerUnits(this.cashUnits),
        realizedPnlLedgerUnits: asLedgerUnits(this.realizedPnlUnits),
        totalFeesLedgerUnits: asLedgerUnits(this.totalFeeUnits),
      };
    }

    if (report.fillQty <= 0 || report.fillPriceTicks <= 0) {
      throw new ExecutionError('INVALID_EXECUTION_REPORT', 'Fill price and qty must be positive', {
        execId: report.execId,
      });
    }

    this.processedExecIds.add(report.execId);

    const notionalUnits = computeNotionalLedgerUnits(report.fillPriceTicks, report.fillQty);
    const signedDelta = report.side === 'BID' ? (report.fillQty as number) : -(report.fillQty as number);

    if (report.side === 'BID') {
      this.cashUnits = safeSub(this.cashUnits, notionalUnits, 'ledger.cashBuy');
      this.boughtLots = safeAdd(this.boughtLots, report.fillQty, 'ledger.boughtLots');
    } else {
      this.cashUnits = safeAdd(this.cashUnits, notionalUnits, 'ledger.cashSell');
      this.soldLots = safeAdd(this.soldLots, report.fillQty, 'ledger.soldLots');
    }

    this.cashUnits = safeSub(this.cashUnits, report.feeLedgerUnits, 'ledger.cashFee');
    this.totalFeeUnits = safeAdd(this.totalFeeUnits, report.feeLedgerUnits, 'ledger.totalFees');
    this.inventory = safeAdd(this.inventory, signedDelta, 'ledger.inventory');

    this.reconcileFifoLots(signedDelta, report.fillPriceTicks);

    this.fills += 1;
    if (report.liquidityRole === 'MAKER') {
      this.makerFills += 1;
    } else {
      this.takerFills += 1;
    }

    return {
      applied: true,
      duplicate: false,
      inventoryLots: asSignedLots(this.inventory),
      cashLedgerUnits: asLedgerUnits(this.cashUnits),
      realizedPnlLedgerUnits: asLedgerUnits(this.realizedPnlUnits),
      totalFeesLedgerUnits: asLedgerUnits(this.totalFeeUnits),
    };
  }

  public hasProcessedExecution(execId: string): boolean {
    return this.processedExecIds.has(execId);
  }

  public getInventoryLots(): SignedLots {
    return asSignedLots(this.inventory);
  }

  public computeUnrealizedPnl(markPriceTicks: PriceTicks | null): LedgerUnits {
    if (markPriceTicks === null || this.openLots.length === 0) {
      return asLedgerUnits(0);
    }
    let unrealized = 0;
    for (const lot of this.openLots) {
      const priceDiff = markPriceTicks - lot.priceTicks;
      const lotPnl = safeMul(
        safeMul(lot.qtyLots, priceDiff, 'unrealized.qtyDiff'),
        FEE_BPS_DENOMINATOR,
        'unrealized.scaled',
      );
      unrealized = safeAdd(unrealized, lotPnl, 'unrealized.sum');
    }
    return asLedgerUnits(unrealized);
  }

  public computeAverageEntryPriceTicks(): number | null {
    if (this.openLots.length === 0 || this.inventory === 0) {
      return null;
    }
    let weightedSum = 0;
    let absQty = 0;
    for (const lot of this.openLots) {
      const qty = Math.abs(lot.qtyLots);
      weightedSum += qty * lot.priceTicks;
      absQty += qty;
    }
    return absQty > 0 ? weightedSum / absQty : null;
  }

  public getSnapshot(markPriceTicks: PriceTicks | null): AccountSnapshot {
    const unrealized = this.computeUnrealizedPnl(markPriceTicks);
    const grossPnl = safeAdd(this.realizedPnlUnits, unrealized, 'ledger.grossPnl');
    const netPnl = safeSub(grossPnl, this.totalFeeUnits, 'ledger.netPnl');
    const inventoryMarkValue =
      markPriceTicks !== null
        ? safeMul(
            safeMul(this.inventory, markPriceTicks, 'ledger.invMark'),
            FEE_BPS_DENOMINATOR,
            'ledger.invMarkScaled',
          )
        : 0;
    const equity = safeAdd(this.cashUnits, inventoryMarkValue, 'ledger.equity');

    return {
      inventoryLots: asSignedLots(this.inventory),
      cashLedgerUnits: asLedgerUnits(this.cashUnits),
      realizedPnlLedgerUnits: asLedgerUnits(this.realizedPnlUnits),
      unrealizedPnlLedgerUnits: unrealized,
      totalFeesLedgerUnits: asLedgerUnits(this.totalFeeUnits),
      netPnlLedgerUnits: asLedgerUnits(netPnl),
      equityLedgerUnits: asLedgerUnits(equity),
      averageEntryPriceTicks: this.computeAverageEntryPriceTicks(),
      totalBoughtLots: this.boughtLots,
      totalSoldLots: this.soldLots,
      fillCount: this.fills,
      makerFillCount: this.makerFills,
      takerFillCount: this.takerFills,
      duplicateExecutionsIgnored: this.duplicateCount,
    };
  }

  /**
   * Verifies exact accounting conservation identity:
   * cash + inventory * markPrice * 10_000 === realizedPnl + unrealizedPnl - totalFees
   */
  public verifyAccountingIdentity(markPriceTicks: PriceTicks): boolean {
    const snap = this.getSnapshot(markPriceTicks);
    return snap.equityLedgerUnits === snap.netPnlLedgerUnits;
  }

  private reconcileFifoLots(signedDelta: number, fillPriceTicks: PriceTicks): void {
    let remainingDelta = signedDelta;

    while (remainingDelta !== 0 && this.openLots.length > 0) {
      const front = this.openLots[0]!;
      // Same direction adds to position; opposite direction closes FIFO lots.
      if ((front.qtyLots > 0 && remainingDelta > 0) || (front.qtyLots < 0 && remainingDelta < 0)) {
        break;
      }

      const closeQty = Math.min(Math.abs(front.qtyLots), Math.abs(remainingDelta));
      if (front.qtyLots > 0) {
        // Closing long lot by selling at fillPriceTicks
        const pnlPerLot = safeSub(fillPriceTicks, front.priceTicks, 'realized.longDiff');
        const realized = safeMul(
          safeMul(closeQty, pnlPerLot, 'realized.longQty'),
          FEE_BPS_DENOMINATOR,
          'realized.longScaled',
        );
        this.realizedPnlUnits = safeAdd(this.realizedPnlUnits, realized, 'realized.sum');
        front.qtyLots -= closeQty;
        remainingDelta += closeQty; // remainingDelta was negative
      } else {
        // Closing short lot by buying at fillPriceTicks
        const pnlPerLot = safeSub(front.priceTicks, fillPriceTicks, 'realized.shortDiff');
        const realized = safeMul(
          safeMul(closeQty, pnlPerLot, 'realized.shortQty'),
          FEE_BPS_DENOMINATOR,
          'realized.shortScaled',
        );
        this.realizedPnlUnits = safeAdd(this.realizedPnlUnits, realized, 'realized.sum');
        front.qtyLots += closeQty;
        remainingDelta -= closeQty; // remainingDelta was positive
      }

      if (front.qtyLots === 0) {
        this.openLots.shift();
      }
    }

    if (remainingDelta !== 0) {
      this.openLots.push({
        qtyLots: remainingDelta,
        priceTicks: fillPriceTicks,
      });
    }
  }
}

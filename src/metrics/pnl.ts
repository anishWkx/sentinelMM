import type { AccountSnapshot } from '../execution/fill-handler';
import { ledgerUnitsToTickLotsFloat } from '../core/precision';

export interface PnlDecomposition {
  readonly realizedPnlTickLots: number;
  readonly unrealizedPnlTickLots: number;
  readonly feesAndRebatesTickLots: number;
  readonly netPnlTickLots: number;
  readonly spreadCaptureTickLots: number;
}

export function decomposePnl(account: AccountSnapshot): PnlDecomposition {
  const realized = ledgerUnitsToTickLotsFloat(account.realizedPnlLedgerUnits);
  const unrealized = ledgerUnitsToTickLotsFloat(account.unrealizedPnlLedgerUnits);
  const fees = ledgerUnitsToTickLotsFloat(account.totalFeesLedgerUnits);
  const net = ledgerUnitsToTickLotsFloat(account.netPnlLedgerUnits);

  return {
    realizedPnlTickLots: realized,
    unrealizedPnlTickLots: unrealized,
    feesAndRebatesTickLots: fees,
    netPnlTickLots: net,
    spreadCaptureTickLots: realized - fees,
  };
}

import type { ProtectedRiskConfig, StrategyConfig } from '../core/config';
import type {
  DecisionTrace,
  InstrumentSpec,
  LedgerUnits,
  OrderRecord,
  SignedLots,
  TimestampMs,
} from '../core/types';
import type { AccountSnapshot } from '../execution/fill-handler';
import type { EquityPoint } from '../metrics/drawdown';
import type { MarketStateSnapshot } from '../market/market-state';
import type { OrderBookSnapshot } from '../orderbook/order-book';
import {
  signReplayPayload,
  verifyReplayPayload,
  type SignedReplayEnvelope,
} from '../security/integrity/replay-integrity';
import type { SimulationConfig } from './scenarios';

export interface ReplayFrame {
  readonly step: number;
  readonly timestamp: TimestampMs;
  readonly fundamentalTicks: number;
  readonly marketState: MarketStateSnapshot;
  readonly bookSnapshot: OrderBookSnapshot;
  readonly decision: DecisionTrace | null;
  readonly inventoryLots: SignedLots;
  readonly equityLedgerUnits: LedgerUnits;
  readonly ordersCount: number;
}

export interface ReplayPayload {
  readonly simulationId: string;
  readonly createdAtIso: string;
  readonly instrument: InstrumentSpec;
  readonly simulationConfig: SimulationConfig;
  readonly strategyConfig: StrategyConfig;
  readonly riskConfig: ProtectedRiskConfig;
  readonly frames: readonly ReplayFrame[];
  readonly equityCurve: readonly EquityPoint[];
  readonly orders: readonly OrderRecord[];
  readonly finalAccount: AccountSnapshot;
}

export type SignedReplayBundle = SignedReplayEnvelope<ReplayPayload>;

export function signReplayBundle(payload: ReplayPayload, hmacKey: string): SignedReplayBundle {
  return signReplayPayload(payload, hmacKey);
}

export function verifyReplayBundle(bundle: SignedReplayBundle, hmacKey: string): ReplayPayload {
  return verifyReplayPayload(bundle, hmacKey);
}

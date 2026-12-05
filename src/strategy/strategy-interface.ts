import type { StrategyConfig } from '../core/config';
import type {
  DecisionTrace,
  InstrumentSpec,
  OrderIntent,
  Side,
  SignedLots,
} from '../core/types';
import type { MarketStateSnapshot } from '../market/market-state';

export interface StrategyContext {
  readonly instrument: InstrumentSpec;
  readonly config: StrategyConfig;
  /** Strategy-level soft inventory target (distinct from hard RiskGuardian limit). */
  readonly softMaxInventoryLots: number;
  readonly clientOrderIdPrefix: string;
}

export interface StrategyDecision {
  readonly intents: readonly OrderIntent[];
  readonly cancelSides: readonly Side[];
  readonly cancelAll: boolean;
  readonly trace: DecisionTrace;
}

export interface MarketMakerStrategy {
  readonly strategyId: string;
  evaluate(
    state: MarketStateSnapshot,
    inventoryLots: SignedLots,
    context: StrategyContext,
  ): StrategyDecision;
}

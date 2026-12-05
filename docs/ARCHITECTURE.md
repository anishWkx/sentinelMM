# SentinelMM Architecture

## 1. Architectural Overview
SentinelMM separates deterministic market-making execution from HTTP/WebSocket serving and browser presentation through an acyclic dependency hierarchy:

```text
core -> orderbook -> market -> intelligence -> strategy -> risk -> execution -> simulation/metrics -> security -> api -> frontend
```

- **Engine Independence:** `src/core`, `src/orderbook`, `src/market`, `src/intelligence`, `src/strategy`, `src/risk`, `src/execution`, and `src/simulation` contain zero Express, Socket.IO, or React imports.
- **Protocol Adapter Boundary (`src/execution/venue-adapter.ts`):** `ExecutionEngine` interacts with matching only through `VenueAdapter` (`SimulatedVenueAdapter`), which enforces client-ID idempotency and a 3-state reconciliation contract (`FOUND`, `AUTHORITATIVELY_NOT_FOUND`, `UNKNOWN`). Only synchronous authoritative venues (such as `SimulatedVenueAdapter`) may return `AUTHORITATIVELY_NOT_FOUND`; eventually consistent or degraded adapters must return `UNKNOWN`. Because official Yubi Engineering Campus Challenge Problem 3 tournament network specifications were not provided in the workspace, no external tournament wire protocol is assumed or claimed.

## 2. Core Entities & Data Ownership & Package Boundaries
- **`OrderBook` & `MatchingEngine` (`src/orderbook/`):** Single-writer owner of resting L2/L3 price levels (`PriceLevel`), strict FIFO price-time priority, and self-trade prevention (`CANCEL_RESTING`).
- **`OrderManager` & `FillHandler` (`src/execution/`):** Authoritative owner of order lifecycle transitions (`PENDING_NEW -> OPEN | PARTIAL -> FILLED | CANCELLED | REJECTED`), idempotent `execId` deduplication, and exact FIFO integer accounting in `LedgerUnits` (`1 tick-lot = 10,000 LedgerUnits`). `src/execution/execution-engine.ts` exports ONLY public interfaces (`ExecutionEngine`, `ExecutionAuthorization`, results/hooks) and zero constructible classes or gate interfaces.
- **`RiskGuardian` (`src/risk/`):** Trusted independent control boundary requiring an explicit monotonic `Clock` (`SystemClock` in `EngineRuntime`; `SimulatedClock` in simulator), owning frozen `ProtectedRiskConfig`, `KillSwitch`, atomic reservations, `#activeGrants` `WeakMap` capability store, bounded expiry cleanup (`IssuedExpiryMinHeap`), and the sole runtime path (`RiskGuardian.createExecutionEngine()`) instantiating unexported `GuardianBoundExecutionEngine`. `package.json` `"exports"` maps public barrel entrypoints only.
- **Sentinel Shield (`src/security/`):** Enforces Argon2id authentication, opaque SHA-256 hashed server-side sessions, RBAC, CSRF header validation, Zod `.strict()` schemas, rate limits, market-data validation, and HMAC-chained audit logs.

## 3. Event Flow & Concurrency Control
1. External/adversarial actions enter `MatchingEngine` via `VenueAdapter`.
2. `MarketDataValidator` validates schema, symbol, sequence monotonicity, duplicate `tradeId`, freshness, and locked/crossed book status.
3. Causal estimators (`OrderFlowTracker`, `VolatilityEstimator`, `ImbalanceDetector`, `MomentumDetector`, `ToxicityDetector`) produce `MarketStateSnapshot`.
4. `MarketMakerStrategy` evaluates `MarketStateSnapshot` and emits passive `OrderIntent[]` + `DecisionTrace`.
5. Each `OrderIntent` passes `RiskGuardian.validateAndReserve`, which validates against the guardian's trusted clock, prunes expired `ISSUED` grants, atomically reserves exposure (`reservedBidLots` / `reservedAskLots`), and mints a single-use `ExecutionAuthorization` token before `ExecutionEngine.submitAuthorizedOrder` can run.
6. Execution outcomes advance the private reservation lifecycle (`CLAIMED -> SUBMITTED -> ACCEPTED | REJECTED | TERMINAL | UNCERTAIN`). Ambiguous venue or post-accept sync failures retain exposure (`UNCERTAIN`, `executionConsistent = false`) until idempotent `VenueAdapter.reconcileOrder()` returns `FOUND` or `AUTHORITATIVELY_NOT_FOUND`.

## 4. Simulator Limitations
- Single-instrument discrete-step CLOB without hidden/iceberg liquidity or stochastic co-location jitter.
- Queue-position metrics (`src/orderbook/queue-position.ts`) are documented as deterministic FIFO approximations.
- Persistence is intentionally in-memory with signed JSON replay/audit exports rather than an external database, avoiding unnecessary infrastructure complexity while preserving deterministic reproducibility.

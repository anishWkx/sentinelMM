# Risk Model & Independent Risk Guardian

## 1. Separation of Authority, Clock & Private Capability Boundary
Strategies (`src/strategy/`) and HTTP/API handlers never access `OrderBook` or `MatchingEngine` directly. `RiskGuardian` (`src/risk/risk-guardian.ts`) encapsulates authorization grants (`#activeGrants`), reservations (`#reservationsById`), an indexed min-heap expiry queue (`#issuedHeap`), and an unexported `GuardianBoundExecutionEngine` implementation guarded by `GUARDIAN_CONSTRUCT_CAP`; **no public `ExecutionEngine` constructor, gate interface, `createAuthorizationGate`, `ExecutionAuthority`, `issueAuthorization`, `releaseReservation`, or `syncOrderState` API exists anywhere in `src/`**.

- **Mandatory Trusted Clock:** `RiskGuardian` requires an explicit monotonic `Clock` at construction (`SystemClock` in `EngineRuntime`; `SimulatedClock` in simulator and Failure Lab). Clock failures, invalid timestamps, rollbacks, and caller-supplied issuance/execution timestamps differing from trusted time fail closed. `submitAuthorizedOrder()` never falls back to `auth.issuedAt`, and token expiry is evaluated strictly (`trustedNowMs > expiresAt` expired; `=== expiresAt` valid).
- `RiskGuardian.createExecutionEngine(ownerId, venue, hooks)` is the sole construction path capable of producing an executable `ExecutionEngine`, wiring ES-private guardian capabilities directly.
- `RiskGuardian.validateAndReserve(...)` cleans up expired unused `ISSUED` grants in bounded batches before checking exposure, atomically reserves exposure, and mints single-use `ExecutionAuthorization` handles only when all pre-trade checks and trusted-clock checks pass.
- **Explicit Finite-State Lifecycle:**
  - `ISSUED -> CLAIMED -> SUBMITTED -> ACCEPTED | REJECTED | TERMINAL | UNCERTAIN`
  - `ISSUED -> EXPIRED` (expired unused token during consumption or bounded `pruneExpiredAuthorizations`)
  - `ISSUED | CLAIMED -> FAILED_BEFORE_SUBMISSION` (consumption binding/clock mismatch or pre-submission exception D1–D3 before `venue.submitOrder` is called)
- **Definite Rejection vs. Ambiguous Failure & 3-State Reconciliation:**
  - Pre-submission failures (`FAILED_BEFORE_SUBMISSION`) and definite venue rejections (`MatchOutcome { status: 'REJECTED' }` or `VenueDefiniteRejectionError`) release only that single reservation.
  - Ambiguous venue timeouts/errors or post-acceptance local sync failures transition the grant to `UNCERTAIN`, **retain exposure**, and trip `executionConsistent = false` fail-closed.
  - `ExecutionEngine.reconcileOrder()` queries `VenueAdapter.reconcileOrder()`: `UNKNOWN` keeps `UNCERTAIN` and full exposure; `AUTHORITATIVELY_NOT_FOUND` rejects unaccepted `PENDING_NEW` orders and releases exposure; `FOUND` reconciles status/fills/remaining exposure idempotently.
- Simulated external participants (`ExternalVenueParticipant`) submit directly through `VenueAdapter` without holding any `RiskGuardian` privileges.

## 2. Pre-Trade Controls & Atomic Reservations
Every `OrderIntent` undergoes synchronous pre-trade verification (`runPreTradeChecks`):
1. **Fail-Closed Health:** Rejects if `guardianHealthy === false` or `executionConsistent === false`.
2. **Kill Switch:** Rejects immediately if `KillSwitch.isActive()`.
3. **Market Integrity & Freshness:** Rejects if `freshness !== 'FRESH'`, unsafe `bookHealth`, or `nowMs - marketState.timestamp > maxMarketDataStaleMs`.
4. **Precision & Size Bounds:** Positive safe integer ticks/lots within `InstrumentSpec` and `maxOrderQtyLots`, notional $\le \text{maxOrderNotionalTickLots}$.
5. **Atomic Worst-Case Exposure:** Computes `worstCaseLong = inventory + reservedBidLots + proposedQty` and `worstCaseShort = inventory - reservedAskLots - proposedQty` against `±maxInventoryLots`, plus `openOrderCount + activeReservations <= maxOutstandingOrders`. Exposure-reducing orders remain permitted when at limit, while exposure-increasing orders are blocked.
6. **Rate, Loss & Drawdown Limits:** Rolling `orderRateWindowMs` ceiling (`maxOrdersPerWindow`), session loss floor (`-maxSessionLossLedgerUnits`), and peak-to-trough drawdown ceiling (`maxDrawdownLedgerUnits`). Breaching session loss or drawdown automatically activates the Kill Switch.

Rejected requests mutate **zero** reservation or rate-window state. Approved requests atomically allocate a `RiskReservation` synchronized via `ExecutionHooks.onOrderTerminalOrPartial`.

## 3. Fail-Safe Matrix
- Risk Guardian unavailable -> Reject new orders.
- Stale/crossed/locked/empty market data -> Strategy suppresses quotes & Risk Guardian rejects orders.
- Strategy exception -> Caught by simulation/runtime loop; resting quotes cancelled; Risk Guardian untouched.
- Kill switch activated -> Live simulation stops, new orders blocked, active orders cancelled; reset requires `Administrator` role + `CONFIRM_KILL_SWITCH_RESET`.

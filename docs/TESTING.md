# Testing Strategy & Verification Matrix

## Test Suites
- **`tests/unit/`:** Precision & safe arithmetic (`fast-check` properties), deterministic clock & `SeededRandom`, config/logger/error sanitization, order book & price-time priority, order lifecycle & idempotent fills, pre/post-venue failure semantics (`D1–D6`), `SimulatedVenueAdapter` client-ID idempotency & `FOUND`/`AUTHORITATIVELY_NOT_FOUND`/`UNKNOWN` reconciliation, market intelligence & toxicity hysteresis, baseline & SentinelMM strategies, and frontend bundle splitting.
- **`tests/invariant/`:**
  - `orderbook_execution.invariant.test.ts`: Closed-market inventory conservation (`sum(inventory) === 0`), exact integer FIFO accounting identity across random multi-party fills, `filledQty <= submittedQty`, `remainingQty >= 0`, `bestBid < bestAsk`.
  - `risk_guardian.invariant.test.ts`: Concurrent order burst atomic reservations (count + BID/ASK lots), bounded expiry cleanup idempotency and clock boundary/regression checks without premature live/uncertain release, exposure-reducing allowance at hard limit, fail-closed guardian outage, stale data rejection, loss-limit auto-kill-switch, RBAC on risk config & kill-switch reset.
- **`tests/adversarial/`:**
  - `simulation_scenarios.test.ts`: Bit-identical deterministic replay & HMAC tampering detection; all 9 stress scenarios (`NORMAL_LIQUIDITY`, `MOMENTUM_PRESSURE`, `SUDDEN_LIQUIDITY_WITHDRAWAL`, `INFORMED_FLOW`, `LARGE_DIRECTIONAL_PRESSURE`, `EXTREME_VOLATILITY`, `SPOOFING_PRESSURE`, `FEED_INTERRUPTION`, `OUT_OF_ORDER_DUPLICATE_EVENTS`).
- **`tests/security/`:**
  - `sentinel_shield.test.ts`: Argon2id hashing, brute-force lockout, idle/TTL expiry, logout revocation, RBAC least privilege, HMAC audit chain tampering detection, replay integrity verification.
  - `authorization_lifecycle_security.test.ts`: Guardian-owned engine construction boundary (blocks fabricated gates & `new engine.constructor`), cross-guardian/cross-engine isolation, trusted clock enforcement (blocks omitted-timestamp `issuedAt` fallback, forged old/future timestamps, clock failure & rollback), forged-token protection over live reservations, and `UNKNOWN` vs `AUTHORITATIVELY_NOT_FOUND` vs `FOUND` eventually consistent reconciliation.
  - `failure_lab.test.ts`: Executable 11-case Security & Risk Failure Lab verifying state consistency & audit logging.
- **`tests/performance/`:**
  - `benchmark.test.ts`: Multi-seed 4-strategy comparison, Sharpe zero-variance & min-sample edge cases, wall-clock latency & throughput assertions.
- **`tests/integration/`:**
  - `api_security.test.ts`: Real Express + Socket.IO integration tests via `supertest` and `socket.io-client` verifying cookies, CSRF, parameter pollution, payload size caps, RBAC enforcement, Failure Lab endpoint, and WS authentication/RBAC. (Requires loopback socket binding.)

## Commands
- `npm run typecheck` — Strict TypeScript verification (`tsconfig.json` + `frontend/tsconfig.json`).
- `npm run lint` — ESLint (`src`, `tests`, `frontend/src`) forbidding `any`.
- `npm test` — Runs full Jest test suite.
- `npm run sim:benchmark` — Runs warm-up + in-sample/out-of-sample benchmarks + Failure Lab CLI summary.

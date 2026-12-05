# SENTINELMM — Technical Submission

- **Candidate:** Anish Bhaktula | **Institution:** VIT-AP
- **Roll Number:** `[VERIFY BEFORE SUBMISSION]`
- **Repository URL:** https://github.com/anishWkx/sentinelMM
- **Frozen Commit SHA:** `64b15c86daf0c2ad9ebb5164b0e605bb5273d2de`

---

## 1. Problem Definition
Automated market makers earn bid-ask spread while absorbing inventory and adverse-selection risk from informed flow, momentum bursts, and liquidity withdrawals. Naïve agents over-quote into toxic flow, accumulate unhedged inventory, or rely on floating-point accounting and bypassable execution paths. SentinelMM unifies quantitative resilience with institutional execution security in a deterministic engine.

## 2. Solution Approach & Use Case
SentinelMM evaluates five continuous questions: fair value (microprice + depth OBI + signed trade flow), quote placement (calibrated Avellaneda–Stoikov reservation price + volatility/toxicity spread scaling), flow toxicity (causal detector with hysteresis and post-fill markout), carried risk (atomic worst-case exposure), and halt/suppression decisions. Under informed flow or extreme volatility, SentinelMM widens spreads, cuts quote size, quotes one-sided to unwind inventory, or cancels resting orders when feeds turn stale, books cross, or toxicity spikes.

## 3. User Interface Design
The React + Vite workstation applies a **Burgundy & Champagne** (`#201719` / `#392329` / `#D5BD96`) editorial aesthetic with tabular `IBM Plex Mono` telemetry across 11 live views (Market Overview, Live Order Book, Strategy Intelligence, Inventory & Risk, Execution Monitor, Adversarial Lab, Backtesting, Performance Analytics, Event Replay, Security & Integrity, System Configuration). Precision 2D SVGs plot equity, price, drawdown, and inventory; Three.js renders an interactive 3D price-depth liquidity landscape; GSAP drives restrained transitions; and Lenis handles long-form analytics scrolling while respecting `prefers-reduced-motion`. All views consume real backend REST and Socket.IO state.

## 4. System Architecture & Technical Approach
An acyclic architecture (`core -> orderbook -> market -> intelligence -> strategy -> risk -> execution -> simulation/metrics -> security -> api -> frontend`) decouples the trading engine from Express, Socket.IO, and React. Prices use integer `PriceTicks`, quantities use `QtyLots`, and cash/fees use `LedgerUnits` (`1 tick-lot = 10,000` units) with FIFO lot matching. `VenueAdapter` isolates simulated matching without assuming undocumented external tournament APIs. **Sentinel Shield** enforces Argon2id (`node:crypto`), SHA-256 hashed opaque `HttpOnly; SameSite=Strict` cookies, CSRF headers, 4-role RBAC, Zod `.strict()` schemas, rate limits, Socket.IO auth/RBAC, `MarketDataValidator` quarantine rules, and an HMAC-SHA256 chained `AuditLog`.

## 5. Invariants, Concurrency & Edge Conditions
Automated unit, property-based (`fast-check`), adversarial, security, and integration tests verify:
- **Exact Accounting:** `cash + inventory * markPrice * 10,000 === realizedPnl + unrealizedPnl - totalFees` across arbitrary multi-party fills and flips.
- **Atomic Reservations & Capability Gate:** Strategies cannot access `MatchingEngine` directly; only `RiskGuardian` (requiring an injected monotonic `Clock`) constructs unexported `ExecutionEngine` instances and manages `#activeGrants`/`#reservationsById` internally (zero public engine constructors, gates, or release APIs). Pre-venue failures and definite rejections release exposure; ambiguous venue outcomes fail closed (`executionConsistent = false`) and retain exposure until `FOUND` or `AUTHORITATIVELY_NOT_FOUND` reconciliation (`UNKNOWN` holds exposure).
- **Lifecycle & Integrity:** Terminal states (`FILLED`, `CANCELLED`, `REJECTED`) are immutable; duplicate `execId` reports are ignored idempotently; empty/locked/crossed/stale books suppress quoting and fail closed; tampered replay bundles fail `timingSafeEqual` HMAC verification.

## 6. Empirical Benchmarks & Performance Metrics
Measured directly via `npm run sim:benchmark` (Node `v24.21.0`, `n = 5`, `300` steps/run, 1 warm-up run, all `accountingVerified = true`):
- **Historical Seeds (`101..505`, post-Stage 2A):** In `EXTREME_VOLATILITY`, `baseline-fixed-spread` averaged `-1120.47` PnL (`-3993.41` worst-case, `3791.94` DD), `baseline-vol-adaptive` averaged `+1040.09` (`-4201.86` worst-case), while `sentinel-mm-v1` achieved **`+1358.54` mean PnL (`+395.35` worst-case), lowest DD (`557.37`), and lowest adverse selection (`9167.2`)** (up from historical `+322.07`). In `INFORMED_FLOW`, `sentinel-mm-v1` averaged **`+1338.24` PnL** (`54,217` dec/sec, `0.030 ms` p95).
- **Fresh Validation (`701..705`, 7 scenarios):** Only strategy profitable across all 5 seeds in `LARGE_DIRECTIONAL_PRESSURE` (`+1142.51` mean, `+103.81` worst-case vs `-125.59` to `-2508.06`), with lowest `StdDev` in 5/7 scenarios (`13.4%–28.8%` fill rates).
- **Failure Lab & Memory:** `11 / 11` failure-injection cases passed (valid HMAC audit chain); RSS `320.3 MB`.

## 7. Trade-Off Analysis & Scalability Limits
- **Selectivity vs Mean PnL:** Calibrated spreads cut tail risk, while `baseline-vol-adaptive` leads gross mean PnL in `INFORMED_FLOW`, `MOMENTUM_PRESSURE`, and `SPOOFING_PRESSURE` with `-10,660` extreme-volatility tail losses.
- **In-Memory Determinism:** Fast reproducible simulations (`<= 20,000` steps/run); production deployment requires durable storage and WORM audit sinks.
- **Verification Scope:** `docker` unavailable locally; `npm audit --omit=dev` verified 0 vulnerabilities.

## 8. AI Assistance Audit Log
AI coding assistance produced initial module scaffolds and tests under engineering review. **Genuine defects caught and fixed:**
1. During Phase 4 (`tests/unit/market_intelligence.test.ts`), `ToxicityDetector` failed to de-escalate to `NORMAL` after 12 calm steps following a `-4` tick adverse fill because `rawScore` applied an un-decayed historical markout penalty (`1.5`), pinning `smoothedScore` above `exitCaution` (`0.98`). Adding exponential step-age decay (`exp(-ageSteps / 10)`) while preserving exact analytics markouts fixed recovery and passed the regression test.
2. During Phase 8 benchmarking, temporary empty books caused `ExecutionEngine.getAccountSnapshot()` to pass `null` mark price, creating `395k` tick-lot cash spikes; caching the last-known mark price resolved the artifact.

# SENTINELMM — Adversarial Market-Making & Risk-Aware Execution Engine

**SentinelMM** (`QUANTITATIVE SYSTEMS`) is a deterministic, risk-gated, security-hardened market-making engine and quantitative workstation built in strict TypeScript, Node.js, Express, Socket.IO, React, Vite, and Three.js.

## Key Capabilities
- **Exact Financial Precision:** Integer `PriceTicks`, `QtyLots`, and `LedgerUnits` (`1 tick-lot = 10,000` units) with `BigInt` overflow protection and exact FIFO lot reconciliation.
- **Deterministic CLOB & Execution:** Price-time priority `OrderBook`, `MatchingEngine` with self-trade prevention, immutable order lifecycle, idempotent execution deduplication, and `VenueAdapter` protocol boundary.
- **Causal Market Intelligence & Quoting:** Microprice + OBI fair value, volume-damped `OrderFlowTracker`, EWMA volatility with warm-up floor, regime classification, Avellaneda–Stoikov inventory skew, non-overlapping bounded spread control (`<= 2.25x` vol spread + cost-aware fee floor), and `ToxicityDetector` with dual-threshold hysteresis + post-fill markouts.
- **Independent Risk Guardian & Private Capability Boundary:** Atomic pre-trade exposure reservations, fail-closed checks, protected Administrator-only risk limits, independent Kill Switch, and a private `#activeGrants` `WeakMap` capability store issuing single-use, expiring, engine-bound `ExecutionAuthorization` handles (no public minting API).
- **Sentinel Shield Security:** Native Argon2id auth, opaque `HttpOnly; SameSite=Strict` sessions, CSRF validation, 4-role RBAC (`Administrator`, `Operator`, `Analyst`, `Viewer`), Helmet CSP, rate limits, Socket.IO auth/RBAC, HMAC-chained `AuditLog`, signed replay verification, and an executable **Security & Risk Failure Lab**.
- **Burgundy & Champagne Workstation:** 11 lazy-loaded live views (`17.80 kB` entry JS / `5.96 kB` gzipped), interactive crosshair 2D SVG charts, and a lazy-loaded Three.js 3D order-book liquidity landscape.

## Quick Start (One-Command Run)

```bash
npm install
npm run start:all
```

In development (`NODE_ENV=development` without `.env` bootstrap passwords), the server prints one-time CSPRNG credentials for `admin`, `operator`, `analyst`, and `viewer` to stdout at startup, and serves the built UI at `http://127.0.0.1:4000` (or Vite dev proxy at `http://localhost:5173` via `npm run dev` + `npm run dev:frontend`).

For production, copy `.env.example` to `.env` and provide strong `SESSION_SECRET`, `AUDIT_HMAC_KEY`, and `BOOTSTRAP_ADMIN_PASSWORD` values.

### Docker Reviewer Access

For Docker Compose, also configure `BOOTSTRAP_VIEWER_USERNAME=reviewer` and a strong `BOOTSTRAP_VIEWER_PASSWORD` (at least 12 characters) in `.env`. Compose bootstraps this account with the `Viewer` role, allowing reviewers to explore the simulation without Administrator privileges.

Start the application with `docker compose up --build` and open `http://localhost:4000`. Sign in with the reviewer credentials configured in your local `.env`. Never commit `.env` or publish its passwords.

## Testing & Benchmarking

```bash
npm run typecheck      # Strict TypeScript check (backend + frontend)
npm run lint           # ESLint (forbids explicit any)
npm test               # Full Jest suite (unit, invariant, adversarial, security, performance, integration)
npm run sim:benchmark  # Historical [101..505] + fresh validation [701..705] benchmarks + Failure Lab
```

## Documentation
- [Architecture](file:///Users/ani/SentinelMM/docs/ARCHITECTURE.md)
- [Quantitative Model](file:///Users/ani/SentinelMM/docs/QUANTITATIVE_MODEL.md)
- [Risk Model](file:///Users/ani/SentinelMM/docs/RISK_MODEL.md)
- [Security Architecture](file:///Users/ani/SentinelMM/docs/SECURITY.md)
- [Threat Model (STRIDE)](file:///Users/ani/SentinelMM/docs/THREAT_MODEL.md)
- [Testing Matrix](file:///Users/ani/SentinelMM/docs/TESTING.md)
- [Empirical Benchmarks](file:///Users/ani/SentinelMM/docs/BENCHMARKS.md)
- [Engineering Audit](file:///Users/ani/SentinelMM/docs/ENGINEERING_AUDIT.md)

## Known Limitations
- Simulates a single-instrument deterministic CLOB without hidden liquidity or stochastic network jitter.
- External tournament API wire specifications are not assumed (`VenueAdapter` isolates the simulation venue).
- Docker validation: Successfully built the multi-stage production image and launched SentinelMM with Docker Compose on ARM64. Verified the healthy container, HTTP 200 response from `/api/health`, and hardened runtime configuration (non-root user, read-only filesystem, dropped capabilities, and resource limits).

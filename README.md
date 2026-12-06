# SENTINELMM — Adversarial Market-Making & Risk-Aware Execution Engine

**SentinelMM** is a deterministic, risk-gated market-making engine and quantitative workstation built with strict TypeScript, Node.js, Express, Socket.IO, React, Vite, and Three.js.

## Key Capabilities

- **Exact Financial Precision:** Integer `PriceTicks`, `QtyLots`, and `LedgerUnits` (`1 tick-lot = 10,000` units), BigInt overflow protection, and exact FIFO lot reconciliation.
- **Deterministic CLOB & Execution:** Price-time priority order book, self-trade prevention, immutable order lifecycle, idempotent execution deduplication, and a `VenueAdapter` protocol boundary.
- **Market Intelligence & Quoting:** Microprice and order-book imbalance fair value, volume-damped order-flow tracking, EWMA volatility, regime classification, inventory skew, bounded spread control, and toxicity detection.
- **Independent Risk Guardian:** Atomic pre-trade exposure reservations, fail-closed checks, protected risk limits, independent kill switch, and single-use, expiring, engine-bound execution authorization handles.
- **Sentinel Shield Security:** Argon2id authentication, opaque HttpOnly sessions, CSRF validation, four-role RBAC, Helmet CSP, rate limits, Socket.IO authorization, HMAC-chained audit logging, signed replay verification, and an executable Security & Risk Failure Lab.
- **Quantitative Workstation:** Lazy-loaded live views, interactive 2D charts, and a Three.js 3D order-book liquidity landscape.

## Public Reviewer Demo

**Live Application:** https://sentinelmm-yubi.onrender.com

**Health Check:** https://sentinelmm-yubi.onrender.com/api/health

SentinelMM is publicly hosted on Render. Evaluators can access the application directly through the live URL using a modern web browser.

No local installation, GitHub authentication, or Render account is required.

### Reviewer Credentials

| Field | Details |
|---|---|
| Username | `reviewer` |
| Password | cd57ea5cea89bd8d38915091e91644c270e977589f2e3f88 |
| Role | Viewer (read-only) |

The dedicated Viewer account allows evaluators to inspect the workstation and available analytics without administrative or trading-control permissions.

Reviewer credentials are intentionally not published in this public repository. The password should be provided to the evaluation team through a private submission channel.

**Hosting note:** The application uses Render's free instance. It may spin down after inactivity, so the first request can take additional time while the service starts.

## Local Quick Start

Requirements: Node.js 24.7+ and npm 10+.

```bash
npm ci
npm run start:all
```

The workstation is served at `http://127.0.0.1:4000`.

In development, run `npm run dev` and `npm run dev:frontend` in separate terminals for backend and frontend development.

For production, copy `.env.example` to `.env` and provide strong values for:

- `SESSION_SECRET`
- `AUDIT_HMAC_KEY`
- `BOOTSTRAP_ADMIN_PASSWORD`

## Local Docker Setup

Set the required environment variables in your local `.env` file, including:

- `SESSION_SECRET`
- `AUDIT_HMAC_KEY`
- `BOOTSTRAP_ADMIN_PASSWORD`
- `BOOTSTRAP_VIEWER_USERNAME`
- `BOOTSTRAP_VIEWER_PASSWORD`

Use a strong password of at least 12 characters.

Start the application:

```bash
docker compose up --build -d
```

Open `http://localhost:4000` and sign in using the locally configured reviewer credentials.

Never commit `.env` or publish passwords, API keys, or production secrets.

## Evaluation & Benchmarks

Run the full clean-install, production-build, and sample-evaluation workflow:

```bash
npm ci && npm run build && npm run sim:benchmark
```

On the development Mac used for this submission, this complete command took **27.12 seconds** wall-clock time. This is a local measurement, not a guarantee for other hardware or environments.

The benchmark harness reports historical seeds `101, 202, 303, 404, 505` and fresh out-of-sample validation seeds `701, 702, 703, 704, 705`, with 300 simulation steps per run and one warm-up run.

In the recorded run, the Security & Risk Failure Lab passed **11/11 cases**, with zero failures and a valid audit chain. Accounting verification passed for every reported strategy result.

SentinelMM is compared with fixed-spread, volatility-adaptive, and inventory-aware baselines. Results vary by scenario; SentinelMM does **not** claim universal mean-PnL superiority.

Review the full results and limitations in [Empirical Benchmarks](docs/BENCHMARKS.md).

## Tests

```bash
npm run typecheck
npm run lint
npm test
npm run sim:benchmark
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Quantitative Model](docs/QUANTITATIVE_MODEL.md)
- [Risk Model](docs/RISK_MODEL.md)
- [Security Architecture](docs/SECURITY.md)
- [Threat Model (STRIDE)](docs/THREAT_MODEL.md)
- [Testing Matrix](docs/TESTING.md)
- [Empirical Benchmarks](docs/BENCHMARKS.md)
- [Engineering Audit](docs/ENGINEERING_AUDIT.md)
- [Assignment Submission](SUBMISSION.md)

## Known Limitations & Verification Scope

- The simulator models a single-instrument deterministic CLOB; it does not model hidden liquidity or stochastic network jitter.
- External tournament wire specifications are not assumed; the `VenueAdapter` isolates the simulated venue.
- Docker validation on the development Mac: the production image built successfully, the Compose container reached healthy status, and `/api/health` returned HTTP 200. Reviewer login and read-only engine overview access were also verified. A full trading benchmark executed inside the Docker container was **not** verified.
- The Three.js vendor chunk is larger than the initial application bundle, but it is lazy-loaded only for the 3D order-book view.

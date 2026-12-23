# SENTINELMM — Adversarial Market-Making & Risk-Aware Execution Engine

**SentinelMM** is a deterministic, risk-gated market-making engine and quantitative workstation built with strict TypeScript, Node.js, Express, Socket.IO, React, Vite, and Three.js.

**[🚀 Live Demo](https://sentinelmm-yubi.onrender.com)** · **[API Health](https://sentinelmm-yubi.onrender.com/api/health)** · **[GitHub Repository](https://github.com/anishWkx/sentinelMM)**

## Key Capabilities

- **Exact Financial Precision:** Integer `PriceTicks`, `QtyLots`, and `LedgerUnits` (`1 tick-lot = 10,000` units), BigInt overflow protection, and exact FIFO lot reconciliation.
- **Deterministic CLOB & Execution:** Price-time priority order book, self-trade prevention, immutable order lifecycle, idempotent execution deduplication, and a `VenueAdapter` protocol boundary.
- **Market Intelligence & Quoting:** Microprice and order-book imbalance fair value, volume-damped order-flow tracking, EWMA volatility, regime classification, inventory skew, bounded spread control, and toxicity detection.
- **Independent Risk Guardian:** Atomic pre-trade exposure reservations, fail-closed checks, protected risk limits, independent kill switch, and single-use, expiring, engine-bound execution authorization handles.
- **Sentinel Shield Security:** Argon2id authentication, opaque HttpOnly sessions, CSRF validation, four-role RBAC, Helmet CSP, rate limits, Socket.IO authorization, HMAC-chained audit logging, signed replay verification, and an executable Security & Risk Failure Lab.
- **Quantitative Workstation:** Lazy-loaded live views, interactive 2D charts, and a Three.js 3D order-book liquidity landscape.

## Public Reviewer Demo

The application is publicly hosted on Render with a read-only guest experience. Evaluators can open the live demo directly in a modern web browser; no account or local installation is required for guest access.

### Reviewer Access

| Field | Details |
|---|---|
| Username | `reviewer` |
| Role | Viewer (read-only) |
| Password | Shared privately with evaluators |

The dedicated Viewer account allows evaluators to inspect the workstation and available analytics without administrative or trading-control permissions.

**Security:** Reviewer credentials are not published in this repository. The password must be shared privately through the designated evaluation or submission channel.

**Hosting note:** The application uses Render's free instance. It may spin down after inactivity, so the first request can take additional time while the service starts.

## Local Quick Start

**Requirements:** Node.js 24.7+ and npm 10+.

Install dependencies and start the application:

```bash
npm ci
npm run start:all
```

The workstation is served at:

```text
http://127.0.0.1:4000
```

For development, run the backend and frontend separately:

```bash
npm run dev
npm run dev:frontend
```

For production, copy `.env.example` to `.env` and provide strong values for:

- `SESSION_SECRET`
- `AUDIT_HMAC_KEY`
- `BOOTSTRAP_ADMIN_PASSWORD`

Configure any additional bootstrap account credentials required by your environment.

## Local Docker Setup

Configure the required environment variables in your local `.env` file, including:

- `SESSION_SECRET`
- `AUDIT_HMAC_KEY`
- `BOOTSTRAP_ADMIN_PASSWORD`
- `BOOTSTRAP_VIEWER_USERNAME`
- `BOOTSTRAP_VIEWER_PASSWORD`

Use strong passwords of at least 12 characters.

Build and start the application:

```bash
docker compose up --build -d
```

Open `http://localhost:4000` and sign in using the locally configured reviewer credentials.

Never commit `.env` files or publish passwords, API keys, session secrets, or production credentials.

## Evaluation & Benchmarks

Run the clean-install, production-build, and benchmark workflow:

```bash
npm ci && npm run build && npm run sim:benchmark
```

On the development Mac used for this submission, this complete command took **27.12 seconds** wall-clock time. This is a local measurement, not a guarantee for other hardware or environments.

The benchmark harness reports:

- Historical seeds: `101, 202, 303, 404, 505`
- Fresh out-of-sample validation seeds: `701, 702, 703, 704, 705`
- 300 simulation steps per run
- One warm-up run

In the recorded run, the Security & Risk Failure Lab passed **11/11 cases**, with zero failures and a valid audit chain. Accounting verification passed for every reported strategy result.

SentinelMM is compared with fixed-spread, volatility-adaptive, and inventory-aware baselines. Results vary by scenario; SentinelMM does **not** claim universal mean-PnL superiority.

See [Empirical Benchmarks](docs/BENCHMARKS.md) for the detailed results and limitations.

## Tests

Run the available validation commands:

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

## Known Limitations & Verification Scope

- The simulator models a single-instrument deterministic CLOB; it does not model hidden liquidity or stochastic network jitter.
- External tournament wire specifications are not assumed; the `VenueAdapter` isolates the simulated venue.
- **Docker verification:** The production image built successfully on the development Mac. The Compose container reached healthy status, and `/api/health` returned HTTP 200. Reviewer authentication and read-only engine overview access were also verified. A full trading benchmark inside the Docker container was not verified.
- The Three.js vendor chunk is larger than the initial application bundle, but it is lazy-loaded only for the 3D order-book view.

---

**Author:** Anish Bhaktula  
**Institution:** VIT-AP  
**Registration Number:** 23BCB7080  
**Email:** anish.23bcb7080@vitapstudent.ac.in
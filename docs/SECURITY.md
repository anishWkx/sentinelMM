# Sentinel Shield — Security Architecture

## 1. Authentication & Sessions
- **Password Hashing:** Native Node.js `crypto.argon2Sync('argon2id', ...)` (`m=65536` KiB, `t=3`, `p=1`, 16-byte CSPRNG salt, `timingSafeEqual` verification). Unknown usernames execute a dummy Argon2id check to mitigate timing enumeration.
- **Opaque Server-Side Sessions:** 256-bit CSPRNG tokens (`sentinel_sid` cookie: `HttpOnly`, `SameSite=Strict`, `Secure` in production). Only SHA-256 hashes are stored server-side. Supports absolute TTL, idle timeout, and instant revocation. No tokens are stored in `localStorage`.
- **CSRF Protection:** All authenticated state-changing HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`) require `x-csrf-token` matching the session's CSPRNG CSRF token via `timingSafeEqual`.
- **Brute-Force Protection:** Per-username + IP progressive failure counter enforcing temporary lockout (`AUTH_MAX_FAILED_ATTEMPTS`, `AUTH_LOCKOUT_SECONDS`).

## 2. Backend-Enforced RBAC
| Role | Permitted Actions |
|---|---|
| `Viewer` | `system:read`, `analytics:read` |
| `Analyst` | `Viewer` + `security:read` |
| `Operator` | `Viewer` + `strategy:configure`, `simulation:control`, `killswitch:activate`, `failurelab:run` |
| `Administrator` | All permissions (`risk:configure`, `killswitch:reset`, `users:manage`, `security:read`) |

## 3. Execution Authorization, Construction & Reconciliation Boundary
- **Guardian-Owned Construction Boundary:** `ExecutionEngine` (`src/execution/execution-engine.ts`) is strictly a public TypeScript interface exposing zero concrete class constructors and zero gate-injection interfaces (`ExecutionAuthorizationGate`, `ExecutionReservationLifecycleGate`, `VerifiedExecutionGrant` do not exist publicly). Only `RiskGuardian.createExecutionEngine()` (`src/risk/risk-guardian.ts`) can instantiate the non-exported `GuardianBoundExecutionEngine`, guarded by an unexported module-private `Symbol` (`GUARDIAN_CONSTRUCT_CAP`) and ES private capabilities (`#caps`). `package.json` `"exports"` additionally restricts Node subpath imports to barrel entrypoints (`./core`, `./risk`, `./execution`, etc.).
- **No Unrestricted Runtime Control APIs:** Public `ExecutionAuthority`, `issueAuthorization`, `createAuthorizationGate`, `releaseReservation`, and `syncOrderState` do not exist anywhere in `src/`. No HTTP route exposes reservation release or engine construction.
- **Trusted Authoritative Clock:** Every `RiskGuardian` requires an injected monotonic `Clock` at construction (`SystemClock` in `EngineRuntime`; `SimulatedClock` in simulator and Failure Lab). `validateAndReserve()`, token consumption (`#consumeAuthorization`), expiry sweeps (`pruneExpiredAuthorizations`), and reconciliation always read and enforce trusted time against rollbacks/failures (`> expiresAt` expired; `=== expiresAt` valid). `submitAuthorizedOrder()` never falls back to `auth.issuedAt`, and mismatched future/backdated caller timestamps fail closed.
- **Explicit Finite-State Lifecycle & WeakMap Capability:** Grants live in `RiskGuardian.#activeGrants` (`WeakMap` by object identity), enforced as strict single-use along `ISSUED -> CLAIMED -> SUBMITTED -> ACCEPTED | REJECTED | TERMINAL | UNCERTAIN` (plus `EXPIRED` and `FAILED_BEFORE_SUBMISSION`). Forged tokens cannot match `#activeGrants` or release active exposure. Bounded expiry pruning operates strictly on abandoned `ISSUED` grants.
- **Three-State Venue Reconciliation:** `VenueAdapter.reconcileOrder()` returns `FOUND`, `AUTHORITATIVELY_NOT_FOUND`, or `UNKNOWN`. Only `AUTHORITATIVELY_NOT_FOUND` (e.g., `SimulatedVenueAdapter` owning the synchronous CLOB state) may reject an uncertain `PENDING_NEW` order and release exposure; `UNKNOWN` (or eventually consistent / degraded lookups) preserves `UNCERTAIN`, `executionConsistent = false`, and full reservation exposure.
- **Honest Same-Process & Venue Limitations:** Within a single Node.js V8 heap, unexported module scope, `#` private fields, and package `"exports"` block normal application bypasses, but malicious code or native debuggers already running inside the same Node.js V8 process are outside an in-process TypeScript/JS capability boundary and require OS/process isolation. External venues that cannot prove authoritative absence must conservatively return `UNKNOWN` and rely on operator/out-of-band reconciliation.

## 4. API, WebSocket & Market-Data Protection
- **HTTP Hardening:** Helmet CSP (`frame-ancestors 'none'`, `object-src 'none'`), strict allowlist CORS (`getAllowedOrigins(config)` covering configured `FRONTEND_ORIGIN` plus server same-origin asset tags), `64kb` global body cap (with a route-scoped `5mb` cap exclusively on `/api/engine/replay/verify` bounded by `MAX_REPLAY_EVENTS` and HMAC check), `10s` request timeout, duplicate query parameter rejection, sliding-window rate limits, Zod `.strict()` schema validation, and sanitized public error payloads (`toPublicError`).
- **WebSocket (`Socket.IO`):** Handshake cookie session validation, connection cap (`100`), per-socket sliding-window rate limit (`60` msgs / `10s`), `16kb` payload limit, Zod message validation, and RBAC permission checks on `simulation:command`.
- **Market Data Integrity (`MarketDataValidator`):** Rejects/quarantines malformed schemas, off-tick/off-lot values, stale timestamps, duplicate `tradeId`/sequence, out-of-order sequences, abnormal price jumps, and locked/crossed books.

## 5. Audit Logging, Replay Integrity & Supply Chain
- **HMAC-Chained Audit Log (`AuditLog`):** Application-level append-only ring buffer (`maxEntries = 10,000`) chaining `HMAC-SHA256(AUDIT_HMAC_KEY, record + prevHash)` with automatic secret key redaction. Explicitly noted as application-level tamper-evidence (not WORM hardware storage).
- **Signed Replay Bundles:** `signReplayPayload` / `verifyReplayPayload` authenticate replay envelopes with `HMAC-SHA256` and `timingSafeEqual`.
- **Production Dependencies:** `npm audit --omit=dev` verified **0 production vulnerabilities** (`ws@8.23.1` override applied). Remaining 18 moderate advisories exist solely in Jest `30.5.2` dev-only `glob`/`minimatch` dependencies.

# Threat Model (STRIDE)

## Trust Boundaries
1. **Browser / Network Edge -> Sentinel Shield API & Socket.IO**
2. **Market Data Feed -> `MarketDataValidator` Gate**
3. **Strategy (`src/strategy`) -> Independent `RiskGuardian` Boundary**
4. **Execution Engine -> `OrderBook` / `FillHandler` Ledger**

## STRIDE Analysis & Mitigations

| Threat Category | Threat Scenario | Control & Verification |
|---|---|---|
| **Spoofing** | Forged session cookie, brute-force password guessing, forged `ExecutionAuthorization`, forged `ExecutionEngine` / gate injection | CSPRNG opaque tokens (SHA-256 hashed), Argon2id + progressive lockout, unexported `GuardianBoundExecutionEngine` guarded by `GUARDIAN_CONSTRUCT_CAP` `Symbol`, `WeakMap`-backed `#activeGrants` capability tokens (`sentinel_shield.test.ts`, `execution.test.ts`, `authorization_lifecycle_security.test.ts`). |
| **Tampering** | Modified replay bundle, mutated audit logs, strategy modifying protected risk limits, caller timestamp backdating/future-dating, parameter pollution | HMAC-SHA256 replay verification (`replay-integrity.ts`), HMAC-chained `AuditLog.verifyChain()`, Admin-only deep-frozen `ProtectedRiskConfig`, mandatory monotonic trusted `Clock` inside `RiskGuardian`, `rejectParameterPollution` (`api_security.test.ts`, `authorization_lifecycle_security.test.ts`). |
| **Repudiation** | Unattributed risk limit change, kill switch reset, or failed login burst | Correlation IDs + structured `AuditLog` entries recording actor, role, action, resource, result, reason, and chained HMAC hash. |
| **Information Disclosure** | Stack traces, file paths, or secrets leaked in API responses/logs/frontend bundle | `toPublicError` strips internal messages/stacks; `redactSensitiveData` masks keys matching `password|secret|token|cookie|hmacKey`; zero secrets in `frontend/` (`config_logger_errors.test.ts`). |
| **Denial of Service** | Oversized JSON/WS payloads, unbounded event queues, unlimited concurrent/long simulations, API floods | `REQUEST_BODY_LIMIT=64kb`, `maxHttpBufferSize=16kb`, `EventEngine` hard cap, `MAX_CONCURRENT_SIMULATIONS`, `SimulationConfigSchema` max `20,000` steps, HTTP + WS sliding-window rate limits (`failure_lab.test.ts`, `api_security.test.ts`). |
| **Elevation of Privilege** | `Viewer`/`Operator` invoking Admin risk config or kill-switch reset; concurrent order burst bypassing inventory ceiling | Backend RBAC `requirePermission` on every REST & Socket.IO handler; synchronous atomic reservations inside `RiskGuardian` (`risk_guardian.invariant.test.ts`, `api_security.test.ts`). |

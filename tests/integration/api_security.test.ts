import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient } from 'socket.io-client';
import { StructuredLogger, parseAppConfig } from '../../src/core';
import { AuditLog, AuthService, configureSocketSecurity } from '../../src/security';
import { EngineRuntime, createSentinelServer } from '../../src/api';
import { KILL_SWITCH_RESET_CONFIRMATION } from '../../src/risk';

describe('API & WebSocket Security + Public Demo Integration', () => {
  const config = parseAppConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    REQUEST_BODY_LIMIT: '16kb',
    BOOTSTRAP_ADMIN_PASSWORD: 'AdminPassword!1234',
    BOOTSTRAP_OPERATOR_PASSWORD: 'OperatorPassword!1234',
    BOOTSTRAP_ANALYST_PASSWORD: 'AnalystPassword!1234',
    BOOTSTRAP_VIEWER_PASSWORD: 'ViewerPassword!1234',
  });

  function createTestApp() {
    const logger = new StructuredLogger('test-api', 'silent');
    const auditLog = new AuditLog(config.auditHmacKey);
    const authService = new AuthService(config, auditLog);
    const runtime = new EngineRuntime(config, logger, auditLog, authService);
    const server = createSentinelServer(runtime);
    return { runtime, auditLog, authService, server };
  }

  async function loginAs(
    app: ReturnType<typeof createTestApp>['server']['app'],
    username: string,
    password: string,
  ) {
    const res = await request(app).post('/api/auth/login').send({ username, password });
    expect(res.status).toBe(200);
    const rawCookies = res.headers['set-cookie'];
    const cookieHeader = Array.isArray(rawCookies) ? rawCookies[0]! : String(rawCookies ?? '');
    const cookiePair = cookieHeader.split(';')[0]!;
    return {
      cookie: cookiePair,
      rawSetCookie: cookieHeader,
      csrfToken: res.body.csrfToken as string,
      user: res.body.user as { userId: string; username: string; role: string },
    };
  }

  test('enforces public read-only allowlist, redacts sensitive data, and blocks unauthenticated protected/mutating routes', async () => {
    const { server } = createTestApp();
    try {
      // Public health works without revealing secrets
      const health = await request(server.app).get('/api/health');
      expect(health.status).toBe(200);
      expect(health.body.mode).toBe('SIMULATION');

      // Same-origin CORS header allowed; untrusted origin rejected
      const sameOrigin = await request(server.app)
        .get('/api/health')
        .set('Origin', `http://127.0.0.1:${config.port}`);
      expect(sameOrigin.status).toBe(200);

      const evilOrigin = await request(server.app)
        .get('/api/health')
        .set('Origin', 'https://evil-attacker.example');
      expect(evilOrigin.status).toBe(403);

      // Approved public read-only GET endpoints return strictly allowlisted payloads without authentication
      const pubOverview = await request(server.app).get('/api/engine/overview');
      expect(pubOverview.status).toBe(200);
      expect(pubOverview.body.visibility).toBe('PUBLIC');
      expect(pubOverview.body.mode).toBe('SIMULATION');
      expect(pubOverview.body.strategyConfig).toBeUndefined();
      expect(pubOverview.body.riskConfig).toBeUndefined();
      expect(pubOverview.body.activeSimulationsCount).toBeUndefined();
      expect(pubOverview.body.liveStepCursor).toBeUndefined();
      expect(pubOverview.body.strategySummary).toEqual({ strategyId: 'sentinel-mm-v1' });
      expect(Object.keys(pubOverview.body.instrument).sort()).toEqual(['symbol', 'tickSize']);
      expect(Object.keys(pubOverview.body.killSwitch).sort()).toEqual(['active', 'reason']);
      expect(pubOverview.body.killSwitch).toEqual({ active: false, reason: null });
      expect(Object.keys(pubOverview.body.result.config).sort()).toEqual([
        'scenario',
        'steps',
        'strategy',
      ]);
      expect(pubOverview.body.result.simulationId).toBe('sim-NORMAL_LIQUIDITY-sentinel-mm-v1');
      expect(pubOverview.body.result.riskStatus.protectedConfig).toBeUndefined();
      expect(pubOverview.body.result.riskStatus.recentRejections).toBeUndefined();
      expect(pubOverview.body.result.riskStatus.activeReservationsCount).toBeUndefined();
      expect(pubOverview.body.result.riskStatus.uncertainReservationsCount).toBeUndefined();
      expect(pubOverview.body.result.riskStatus.peakEquityLedgerUnits).toBeUndefined();
      expect(typeof pubOverview.body.result.riskStatus.rejectionCount).toBe('number');
      expect(Object.keys(pubOverview.body.result.riskStatus.killSwitch).sort()).toEqual([
        'active',
        'reason',
      ]);
      expect(pubOverview.body.result.signedReplay).toBeUndefined();
      expect(pubOverview.body.result.latency.totalWallTimeMs).toBeUndefined();
      expect(pubOverview.body.result.latestMarketState.sequence).toBeUndefined();
      expect(pubOverview.body.result.latestMarketState.lastTrade).toBeUndefined();
      if (pubOverview.body.result.orders.length > 0) {
        const firstOrder = pubOverview.body.result.orders[0] as Record<string, unknown>;
        expect(Object.keys(firstOrder).sort()).toEqual([
          'filledQty',
          'orderId',
          'orderType',
          'priceTicks',
          'remainingQty',
          'side',
          'status',
          'submittedQty',
          'timeInForce',
        ]);
        expect(String(firstOrder['orderId'])).toMatch(/^ORD-\d{4,}$/);
      }
      if (pubOverview.body.result.recentDecisions.length > 0) {
        const firstDec = pubOverview.body.result.recentDecisions[0] as Record<string, unknown>;
        expect(String(firstDec['decisionId'])).toMatch(/^DEC-\d{4,}$/);
        expect(firstDec['sequence']).toBeUndefined();
        expect(firstDec['timestamp']).toBeUndefined();
        expect(firstDec['strategyId']).toBeUndefined();
        for (const ro of firstDec['riskOutcomes'] as Array<Record<string, unknown>>) {
          expect(Object.keys(ro)).toEqual(['approved']);
        }
      }

      const serializedPubOverview = JSON.stringify(pubOverview.body);
      for (const forbidden of [
        'csrfToken',
        'passwordHash',
        'sessionId',
        'signedReplay',
        'hmacSha256',
        'strategyConfig',
        'riskConfig',
        'protectedConfig',
        'recentRejections',
        'activatedAt',
        'activatedBy',
        'resetAt',
        'resetBy',
        'activationCount',
        'clientOrderId',
        'ownerId',
        'reservationId',
        'maxInventoryLots',
        'maxOrderNotionalTickLots',
        'baseHalfSpreadTicks',
        'riskAversionGamma',
        'makerFeeBps',
        'takerFeeBps',
        'totalWallTimeMs',
        'mm-1',
        config.auditHmacKey,
        config.sessionSecret,
      ]) {
        expect(serializedPubOverview).not.toContain(forbidden);
      }

      const pubOrders = await request(server.app).get('/api/engine/orders');
      expect(pubOrders.status).toBe(200);
      expect(Array.isArray(pubOrders.body.orders)).toBe(true);
      expect(pubOrders.body.fillMetrics).toBeDefined();
      const serializedPubOrders = JSON.stringify(pubOrders.body.orders);
      expect(serializedPubOrders).not.toContain('ownerId');
      expect(serializedPubOrders).not.toContain('clientOrderId');
      expect(serializedPubOrders).not.toContain('decisionId');
      expect(serializedPubOrders).not.toContain('sequence');
      expect(serializedPubOrders).not.toContain('mm-1');

      const pubDecisions = await request(server.app).get('/api/engine/decisions');
      expect(pubDecisions.status).toBe(200);
      expect(Array.isArray(pubDecisions.body.decisions)).toBe(true);
      const serializedPubDecisions = JSON.stringify(pubDecisions.body.decisions);
      expect(serializedPubDecisions).not.toContain('reservationId');
      expect(serializedPubDecisions).not.toContain('checkedAt');
      expect(serializedPubDecisions).not.toContain('sequence');
      expect(serializedPubDecisions).not.toContain('timestamp');
      expect(serializedPubDecisions).not.toContain('strategyId');

      const pubBenchmark = await request(server.app).get('/api/benchmarks/latest');
      expect(pubBenchmark.status).toBe(200);
      expect(pubBenchmark.body).toHaveProperty('report');

      // Protected GET endpoints MUST deny unauthenticated requests
      for (const path of [
        '/api/auth/me',
        '/api/engine/replay',
        '/api/security/status',
        '/api/security/users',
      ]) {
        const res = await request(server.app).get(path);
        expect(res.status).toBe(401);
      }

      // Every state-changing endpoint MUST deny unauthenticated requests
      const mutatingChecks: Array<{
        method: 'post' | 'put' | 'patch';
        path: string;
        body?: Record<string, unknown>;
      }> = [
        { method: 'post', path: '/api/auth/logout' },
        { method: 'post', path: '/api/engine/replay/verify', body: {} },
        { method: 'post', path: '/api/simulation/run', body: { steps: 40 } },
        { method: 'post', path: '/api/simulation/start', body: { steps: 40 } },
        { method: 'post', path: '/api/simulation/stop' },
        { method: 'post', path: '/api/simulation/reset' },
        { method: 'post', path: '/api/benchmarks/run', body: { stepsPerRun: 50 } },
        { method: 'put', path: '/api/config/strategy', body: {} },
        { method: 'put', path: '/api/config/risk', body: {} },
        { method: 'post', path: '/api/risk/kill-switch/activate', body: { reason: 'Attempt' } },
        {
          method: 'post',
          path: '/api/risk/kill-switch/reset',
          body: { confirmation: KILL_SWITCH_RESET_CONFIRMATION },
        },
        { method: 'post', path: '/api/security/failure-lab/run' },
        { method: 'patch', path: '/api/security/users/fake-id/role', body: { role: 'Viewer' } },
        { method: 'post', path: '/api/security/sessions/fake-session/revoke' },
      ];
      for (const check of mutatingChecks) {
        const req = request(server.app)[check.method](check.path);
        const res = check.body !== undefined ? await req.send(check.body) : await req;
        expect(res.status).toBe(401);
      }

      // Parameter pollution rejected on public endpoint too
      const polluted = await request(server.app).get('/api/engine/overview?foo=1&foo=2');
      expect(polluted.status).toBe(400);

      // Expired / bogus session cookie on public overview still serves sanitized public data, NOT 401
      const staleOverview = await request(server.app)
        .get('/api/engine/overview')
        .set('Cookie', 'sentinel_sid=bogus-invalid-session-token-1234');
      expect(staleOverview.status).toBe(200);
      expect(staleOverview.body.visibility).toBe('PUBLIC');
      expect(staleOverview.body.strategyConfig).toBeUndefined();
      expect(staleOverview.body.riskConfig).toBeUndefined();
      expect(staleOverview.body.killSwitch).toEqual({ active: false, reason: null });

      // Login sets HttpOnly + SameSite=Strict
      const op = await loginAs(server.app, 'operator', 'OperatorPassword!1234');
      expect(op.rawSetCookie).toContain('HttpOnly');
      expect(op.rawSetCookie).toContain('SameSite=Strict');

      // Missing CSRF header rejected on POST
      const noCsrf = await request(server.app)
        .post('/api/simulation/run')
        .set('Cookie', op.cookie)
        .send({ steps: 40 });
      expect(noCsrf.status).toBe(403);

      // Oversized payload rejected cleanly without stack trace
      const huge = await request(server.app)
        .post('/api/simulation/run')
        .set('Cookie', op.cookie)
        .set('x-csrf-token', op.csrfToken)
        .send({ padding: 'x'.repeat(25_000) });
      expect(huge.status).toBe(413);
      expect(JSON.stringify(huge.body)).not.toContain('at ');

      // Replay verification allows valid multi-frame bundles (> 16kb) while enforcing HMAC integrity
      const replayFetch = await request(server.app)
        .get('/api/engine/replay')
        .set('Cookie', op.cookie);
      expect(replayFetch.status).toBe(200);
      const bundle = replayFetch.body.signedReplay;
      expect(Buffer.byteLength(JSON.stringify(bundle), 'utf8')).toBeGreaterThan(16_384);

      const replayVerify = await request(server.app)
        .post('/api/engine/replay/verify')
        .set('Cookie', op.cookie)
        .set('x-csrf-token', op.csrfToken)
        .send(bundle);
      expect(replayVerify.status).toBe(200);
      expect(replayVerify.body.signatureValid).toBe(true);
      expect(replayVerify.body.bitIdentical).toBe(true);

      // Logout revokes session so protected endpoints immediately deny it
      const out = await request(server.app)
        .post('/api/auth/logout')
        .set('Cookie', op.cookie)
        .set('x-csrf-token', op.csrfToken);
      expect(out.status).toBe(200);

      const postLogoutMe = await request(server.app)
        .get('/api/auth/me')
        .set('Cookie', op.cookie);
      expect(postLogoutMe.status).toBe(401);

      const postLogoutReplay = await request(server.app)
        .get('/api/engine/replay')
        .set('Cookie', op.cookie);
      expect(postLogoutReplay.status).toBe(401);
    } finally {
      await server.close();
    }
  });

  test('enforces backend RBAC across Viewer, Operator, and Administrator and redacts actor metadata from public overview', async () => {
    const { server } = createTestApp();
    try {
      const viewer = await loginAs(server.app, 'viewer', 'ViewerPassword!1234');
      const operator = await loginAs(server.app, 'operator', 'OperatorPassword!1234');
      const admin = await loginAs(server.app, 'admin', 'AdminPassword!1234');

      // Viewer retains full read access for overview, orders, decisions, replay; denied security status, user management, and mutating controls
      const viewerOverview = await request(server.app)
        .get('/api/engine/overview')
        .set('Cookie', viewer.cookie);
      expect(viewerOverview.status).toBe(200);
      expect(viewerOverview.body.strategyConfig).toBeDefined();
      expect(viewerOverview.body.riskConfig).toBeDefined();
      expect(viewerOverview.body.result.signedReplay).toBeDefined();
      const viewerOrders = await request(server.app)
        .get('/api/engine/orders')
        .set('Cookie', viewer.cookie);
      expect(viewerOrders.status).toBe(200);
      if (viewerOrders.body.orders.length > 0) {
        expect(viewerOrders.body.orders[0].ownerId).toBe('mm-1');
        expect(viewerOrders.body.orders[0].clientOrderId).toBeDefined();
      }
      const viewerDecisions = await request(server.app)
        .get('/api/engine/decisions')
        .set('Cookie', viewer.cookie);
      expect(viewerDecisions.status).toBe(200);
      if (viewerDecisions.body.decisions.length > 0) {
        expect(viewerDecisions.body.decisions[0].sequence).toBeDefined();
      }
      expect(
        (await request(server.app).get('/api/engine/replay').set('Cookie', viewer.cookie)).status,
      ).toBe(200);
      expect(
        (await request(server.app).get('/api/security/status').set('Cookie', viewer.cookie)).status,
      ).toBe(403);
      expect(
        (await request(server.app).get('/api/security/users').set('Cookie', viewer.cookie)).status,
      ).toBe(403);
      expect(
        (
          await request(server.app)
            .post('/api/simulation/run')
            .set('Cookie', viewer.cookie)
            .set('x-csrf-token', viewer.csrfToken)
            .send({ steps: 50 })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(server.app)
            .put('/api/config/risk')
            .set('Cookie', viewer.cookie)
            .set('x-csrf-token', viewer.csrfToken)
            .send({})
        ).status,
      ).toBe(403);
      expect(
        (
          await request(server.app)
            .post('/api/risk/kill-switch/reset')
            .set('Cookie', viewer.cookie)
            .set('x-csrf-token', viewer.csrfToken)
            .send({ confirmation: KILL_SWITCH_RESET_CONFIRMATION })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(server.app)
            .post('/api/security/sessions/some-session/revoke')
            .set('Cookie', viewer.cookie)
            .set('x-csrf-token', viewer.csrfToken)
        ).status,
      ).toBe(403);

      // Operator runs simulation, benchmark, and Failure Lab, cannot edit protected risk limits
      const benchRes = await request(server.app)
        .post('/api/benchmarks/run')
        .set('Cookie', operator.cookie)
        .set('x-csrf-token', operator.csrfToken)
        .send({ scenario: 'INFORMED_FLOW', stepsPerRun: 50, sampleSplit: 'IN_SAMPLE' });
      expect(benchRes.status).toBe(200);
      expect(Array.isArray(benchRes.body.report.seeds)).toBe(true);

      const pubBenchAfter = await request(server.app).get('/api/benchmarks/latest');
      expect(pubBenchAfter.status).toBe(200);
      expect(pubBenchAfter.body.report.visibility).toBe('PUBLIC');
      expect(pubBenchAfter.body.report.seeds).toBeUndefined();
      expect(pubBenchAfter.body.report.stepsPerRun).toBeUndefined();
      expect(pubBenchAfter.body.report.warmupRuns).toBeUndefined();
      expect(pubBenchAfter.body.report.strategies[0].meanDecisionsPerSec).toBeUndefined();
      expect(pubBenchAfter.body.report.strategies[0].meanP95LatencyMs).toBeUndefined();
      expect(pubBenchAfter.body.report.strategies[0].allAccountingVerified).toBe(true);
      const pubBenchJson = JSON.stringify(pubBenchAfter.body);
      expect(pubBenchJson).not.toContain('seeds');
      expect(pubBenchJson).not.toContain('stepsPerRun');
      expect(pubBenchJson).not.toContain('warmupRuns');

      const viewerBenchAfter = await request(server.app)
        .get('/api/benchmarks/latest')
        .set('Cookie', viewer.cookie);
      expect(viewerBenchAfter.status).toBe(200);
      expect(Array.isArray(viewerBenchAfter.body.report.seeds)).toBe(true);
      expect(viewerBenchAfter.body.report.stepsPerRun).toBe(50);
      expect(typeof viewerBenchAfter.body.report.warmupRuns).toBe('number');
      expect(typeof viewerBenchAfter.body.report.strategies[0].meanDecisionsPerSec).toBe('number');
      expect(typeof viewerBenchAfter.body.report.strategies[0].meanP95LatencyMs).toBe('number');

      const simRes = await request(server.app)
        .post('/api/simulation/run')
        .set('Cookie', operator.cookie)
        .set('x-csrf-token', operator.csrfToken)
        .send({ scenario: 'INFORMED_FLOW', strategy: 'sentinel-mm-v1', steps: 60, seed: 77 });
      expect(simRes.status).toBe(200);
      expect(simRes.body.result.accountingVerified).toBe(true);
      expect(simRes.body.result.signedReplay).toBeDefined();

      const labRes = await request(server.app)
        .post('/api/security/failure-lab/run')
        .set('Cookie', operator.cookie)
        .set('x-csrf-token', operator.csrfToken);
      expect(labRes.status).toBe(200);
      expect(labRes.body.report.passedCases).toBe(11);

      const riskAttemptByOp = await request(server.app)
        .put('/api/config/risk')
        .set('Cookie', operator.cookie)
        .set('x-csrf-token', operator.csrfToken)
        .send({
          maxInventoryLots: 100,
          maxOrderQtyLots: 20,
          maxOrderNotionalTickLots: 500000,
          maxOutstandingOrders: 8,
          maxSessionLossLedgerUnits: 50000000,
          maxDrawdownLedgerUnits: 50000000,
          maxOrdersPerWindow: 40,
          orderRateWindowMs: 1000,
          maxMarketDataStaleMs: 5000,
        });
      expect(riskAttemptByOp.status).toBe(403);

      // Operator activates kill switch with an internal reason; public overview redacts actor & reason
      const internalReason = 'Internal drill ticket SEC-9942';
      const ksAct = await request(server.app)
        .post('/api/risk/kill-switch/activate')
        .set('Cookie', operator.cookie)
        .set('x-csrf-token', operator.csrfToken)
        .send({ reason: internalReason });
      expect(ksAct.status).toBe(200);
      expect(ksAct.body.killSwitch.active).toBe(true);

      const publicOverviewAfterKs = await request(server.app).get('/api/engine/overview');
      expect(publicOverviewAfterKs.status).toBe(200);
      expect(publicOverviewAfterKs.body.visibility).toBe('PUBLIC');
      expect(publicOverviewAfterKs.body.killSwitch).toEqual({
        active: true,
        reason: 'Emergency halt active',
      });
      expect(publicOverviewAfterKs.body.result.riskStatus.killSwitch).toEqual({
        active: true,
        reason: 'Emergency halt active',
      });
      expect(JSON.stringify(publicOverviewAfterKs.body)).not.toContain(internalReason);
      expect(JSON.stringify(publicOverviewAfterKs.body)).not.toContain(operator.user.userId);
      expect(JSON.stringify(publicOverviewAfterKs.body)).not.toContain('activatedAt');
      expect(JSON.stringify(publicOverviewAfterKs.body)).not.toContain('activatedBy');
      expect(JSON.stringify(publicOverviewAfterKs.body)).not.toContain('resetBy');

      // Authenticated overview still shows full internal reason and actor ID
      const authOverviewAfterKs = await request(server.app)
        .get('/api/engine/overview')
        .set('Cookie', operator.cookie);
      expect(authOverviewAfterKs.status).toBe(200);
      expect(authOverviewAfterKs.body.killSwitch.reason).toBe(internalReason);
      expect(authOverviewAfterKs.body.killSwitch.activatedBy).toBe(operator.user.userId);

      // Admin resets kill switch; Operator cannot
      const ksResetOp = await request(server.app)
        .post('/api/risk/kill-switch/reset')
        .set('Cookie', operator.cookie)
        .set('x-csrf-token', operator.csrfToken)
        .send({ confirmation: KILL_SWITCH_RESET_CONFIRMATION });
      expect(ksResetOp.status).toBe(403);

      const ksResetAdmin = await request(server.app)
        .post('/api/risk/kill-switch/reset')
        .set('Cookie', admin.cookie)
        .set('x-csrf-token', admin.csrfToken)
        .send({ confirmation: KILL_SWITCH_RESET_CONFIRMATION });
      expect(ksResetAdmin.status).toBe(200);
      expect(ksResetAdmin.body.killSwitch.active).toBe(false);

      const secStatus = await request(server.app)
        .get('/api/security/status')
        .set('Cookie', admin.cookie);
      expect(secStatus.status).toBe(200);
      expect(secStatus.body.auditChainVerification.valid).toBe(true);
    } finally {
      await server.close();
    }
  });

  test('Socket.IO supports sanitized read-only guest telemetry while blocking privileged events and forged cookies', async () => {
    const { server } = createTestApp();
    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const operator = await loginAs(server.app, 'operator', 'OperatorPassword!1234');
      await request(server.app)
        .post('/api/risk/kill-switch/activate')
        .set('Cookie', operator.cookie)
        .set('x-csrf-token', operator.csrfToken)
        .send({ reason: 'Private operator WS test reason' });

      // 1. Guest socket (no cookie) receives sanitized engine:state and cannot invoke simulation:command
      const guestOutcome = await new Promise<{
        state: Record<string, unknown>;
        ack: { ok: boolean; error?: { code: string } };
      }>((resolve) => {
        const sock = ioClient(baseUrl, { transports: ['websocket'], reconnection: false });
        sock.on('engine:state', (payload: Record<string, unknown>) => {
          sock.emit(
            'simulation:command',
            { action: 'RESET' },
            (ack: { ok: boolean; error?: { code: string } }) => {
              sock.close();
              resolve({ state: payload, ack });
            },
          );
        });
      });
      expect(guestOutcome.ack.ok).toBe(false);
      expect(guestOutcome.ack.error?.code).toBe('AUTHENTICATION_FAILED');
      expect(guestOutcome.state['visibility']).toBe('PUBLIC');
      expect(guestOutcome.state['strategyConfig']).toBeUndefined();
      expect(guestOutcome.state['riskConfig']).toBeUndefined();
      expect(guestOutcome.state['killSwitch']).toEqual({
        active: true,
        reason: 'Emergency halt active',
      });
      const guestWsJson = JSON.stringify(guestOutcome.state);
      expect(guestWsJson).not.toContain('Private operator WS test reason');
      expect(guestWsJson).not.toContain(operator.user.userId);
      expect(guestWsJson).not.toContain('signedReplay');
      expect(guestWsJson).not.toContain('protectedConfig');
      expect(guestWsJson).not.toContain('recentRejections');
      expect(guestWsJson).not.toContain('activatedAt');
      expect(guestWsJson).not.toContain('clientOrderId');
      expect(guestWsJson).not.toContain('ownerId');
      expect(guestWsJson).not.toContain('reservationId');

      // 2. Forged/invalid session cookie WITHOUT explicit guest mode MUST be rejected
      const forgedErr = await new Promise<string>((resolve) => {
        const sock = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          extraHeaders: { Cookie: 'sentinel_sid=forged-invalid-cookie-value' },
        });
        sock.on('connect_error', (err) => {
          sock.close();
          resolve(err.message);
        });
      });
      expect(forgedErr).toContain('WebSocket session invalid or expired');

      // 3. Stale cookie WITH explicit guest mode connects strictly as read-only guest with ZERO privileges
      const staleGuestAck = await new Promise<{ ok: boolean; error?: { code: string } }>((resolve) => {
        const sock = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          auth: { mode: 'guest' },
          extraHeaders: { Cookie: 'sentinel_sid=expired-cookie-value' },
        });
        sock.on('engine:state', () => {
          sock.emit(
            'simulation:command',
            { action: 'STOP' },
            (ack: { ok: boolean; error?: { code: string } }) => {
              sock.close();
              resolve(ack);
            },
          );
        });
      });
      expect(staleGuestAck.ok).toBe(false);
      expect(staleGuestAck.error?.code).toBe('AUTHENTICATION_FAILED');

      // 4. Authenticated Viewer receives FORBIDDEN on simulation:command
      const viewer = await loginAs(server.app, 'viewer', 'ViewerPassword!1234');
      const viewerAck = await new Promise<{ ok: boolean; error?: { code: string } }>((resolve) => {
        const sock = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          extraHeaders: { Cookie: viewer.cookie },
        });
        sock.on('engine:state', () => {
          sock.emit(
            'simulation:command',
            { action: 'STOP' },
            (ack: { ok: boolean; error?: { code: string } }) => {
              sock.close();
              resolve(ack);
            },
          );
        });
      });
      expect(viewerAck.ok).toBe(false);
      expect(viewerAck.error?.code).toBe('FORBIDDEN');

      // 5. Authenticated Operator retains full WS simulation:command access and receives unredacted killSwitch reason;
      //    meanwhile a connected guest receives only the redacted broadcast update.
      const guestWatch = ioClient(baseUrl, {
        transports: ['websocket'],
        reconnection: false,
        auth: { mode: 'guest' },
      });
      const broadcastPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
        let sawInitial = false;
        guestWatch.on('connect_error', reject);
        guestWatch.on('engine:state', (payload: Record<string, unknown>) => {
          if (!sawInitial) {
            sawInitial = true;
            return;
          }
          resolve(payload);
        });
      });
      let guestBroadcast: Record<string, unknown>;
      let opOutcome: { state: Record<string, unknown>; ack: { ok: boolean } };
      try {
        await new Promise<void>((resolve, reject) => {
          guestWatch.once('engine:state', () => resolve());
          guestWatch.once('connect_error', reject);
        });

        opOutcome = await new Promise<{
          state: Record<string, unknown>;
          ack: { ok: boolean };
        }>((resolve) => {
          const sock = ioClient(baseUrl, {
            transports: ['websocket'],
            reconnection: false,
            extraHeaders: { Cookie: operator.cookie },
          });
          sock.on('engine:state', (payload: Record<string, unknown>) => {
            sock.emit('simulation:command', { action: 'STOP' }, (ack: { ok: boolean }) => {
              sock.close();
              resolve({ state: payload, ack });
            });
          });
        });
        guestBroadcast = await broadcastPromise;
      } finally {
        guestWatch.close();
      }

      expect(opOutcome.ack.ok).toBe(true);
      expect((opOutcome.state['killSwitch'] as Record<string, unknown>)['reason']).toBe(
        'Private operator WS test reason',
      );
      expect(guestBroadcast['visibility']).toBe('PUBLIC');
      expect(guestBroadcast['strategyConfig']).toBeUndefined();
      expect(guestBroadcast['riskConfig']).toBeUndefined();
      expect(guestBroadcast['killSwitch']).toEqual({
        active: true,
        reason: 'Emergency halt active',
      });
      expect(JSON.stringify(guestBroadcast)).not.toContain('Private operator WS test reason');
      expect(JSON.stringify(guestBroadcast)).not.toContain(operator.user.userId);
      expect(JSON.stringify(guestBroadcast)).not.toContain('protectedConfig');
      expect(JSON.stringify(guestBroadcast)).not.toContain('recentRejections');
      expect(JSON.stringify(guestBroadcast)).not.toContain('activatedAt');
    } finally {
      await server.close();
    }
  });

  test('guest WebSocket reservation handles simultaneous bursts, disconnect release, failed handshakes, and reserved auth capacity', async () => {
    const httpServer = http.createServer();
    const io = new SocketIOServer(httpServer);
    const auditLog = new AuditLog(config.auditHmacKey);
    const authService = new AuthService(config, auditLog);
    let rejectNextDownstream = false;
    configureSocketSecurity(io, authService, auditLog, {
      allowGuest: true,
      maxConnections: 12,
      maxGuestConnections: 2,
    });
    // Simulate a downstream middleware failure after guest reservation was acquired.
    io.use((_socket, next) => {
      if (rejectNextDownstream) {
        rejectNextDownstream = false;
        next(new Error('downstream handshake rejected'));
        return;
      }
      next();
    });
    io.on('connection', (sock) => {
      if (sock.data.isGuest === true) {
        void sock.join('telemetry:guest');
      }
    });

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const attemptGuest = () =>
      new Promise<{ ok: boolean; socket?: ReturnType<typeof ioClient>; error?: string }>((resolve) => {
        const sock = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          auth: { mode: 'guest' },
        });
        sock.once('connect', () => resolve({ ok: true, socket: sock }));
        sock.once('connect_error', (err) => {
          sock.close();
          resolve({ ok: false, error: err.message });
        });
      });

    const waitClose = (sock: ReturnType<typeof ioClient>) =>
      new Promise<void>((resolve) => {
        if (sock.disconnected) {
          resolve();
          return;
        }
        sock.once('disconnect', () => resolve());
        sock.close();
      });

    const openSockets: Array<ReturnType<typeof ioClient>> = [];
    try {
      // 1. Downstream handshake failure must NOT leak a guest reservation.
      rejectNextDownstream = true;
      const failedAttempt = await attemptGuest();
      expect(failedAttempt.ok).toBe(false);
      expect(failedAttempt.error).toContain('downstream handshake rejected');

      // 2. Simultaneous burst of 8 guest connections with maxGuestConnections=2 -> strictly 2 admitted.
      const burst = await Promise.all(Array.from({ length: 8 }, () => attemptGuest()));
      const admitted = burst.filter((r) => r.ok && r.socket !== undefined);
      const rejected = burst.filter((r) => !r.ok);
      for (const r of admitted) {
        openSockets.push(r.socket!);
      }
      expect(admitted).toHaveLength(2);
      expect(rejected).toHaveLength(6);
      for (const r of rejected) {
        expect(r.error).toContain('Guest WebSocket connection capacity reached');
      }

      // 3. Authenticated operator still connects using reserved capacity while guest cap is full.
      const created = authService.login({
        username: 'operator',
        password: 'OperatorPassword!1234',
        ip: '127.0.0.1',
        correlationId: 'ws-cap-test',
      });
      const authSock = ioClient(baseUrl, {
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: { Cookie: `sentinel_sid=${created.rawToken}` },
      });
      await new Promise<void>((resolve, reject) => {
        authSock.once('connect', () => resolve());
        authSock.once('connect_error', (err) => reject(err));
      });
      await waitClose(authSock);

      // Auth disconnect must NOT have freed a guest slot.
      const stillFull = await attemptGuest();
      expect(stillFull.ok).toBe(false);
      expect(stillFull.error).toContain('Guest WebSocket connection capacity reached');

      // 4. Disconnecting both guests releases both reservations (allow tick for server-side close).
      await Promise.all(openSockets.map((s) => waitClose(s)));
      openSockets.length = 0;
      await new Promise((resolve) => setTimeout(resolve, 30));

      const afterRelease = await Promise.all(Array.from({ length: 3 }, () => attemptGuest()));
      const reAdmitted = afterRelease.filter((r) => r.ok && r.socket !== undefined);
      const reRejected = afterRelease.filter((r) => !r.ok);
      for (const r of reAdmitted) {
        openSockets.push(r.socket!);
      }
      expect(reAdmitted).toHaveLength(2);
      expect(reRejected).toHaveLength(1);
      expect(reRejected[0]?.error).toContain('Guest WebSocket connection capacity reached');
    } finally {
      for (const s of openSockets) {
        s.close();
      }
      await new Promise<void>((resolve) => {
        io.close(() => httpServer.close(() => resolve()));
      });
    }
  });
});

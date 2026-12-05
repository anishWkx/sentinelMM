import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { io as ioClient } from 'socket.io-client';
import { StructuredLogger, parseAppConfig } from '../../src/core';
import { AuditLog, AuthService } from '../../src/security';
import { EngineRuntime, createSentinelServer } from '../../src/api';
import { KILL_SWITCH_RESET_CONFIRMATION } from '../../src/risk';

describe('API & WebSocket Security + Integration', () => {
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
    return { runtime, server };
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

  test('enforces auth, HttpOnly cookie flags, CSRF protection, parameter pollution, and payload limits', async () => {
    const { server } = createTestApp();
    try {
      // Public health works without revealing secrets
      const health = await request(server.app).get('/api/health');
      expect(health.status).toBe(200);
      expect(health.body.mode).toBe('SIMULATION');

      // Same-origin CORS header (e.g. Vite modulepreload/crossorigin assets) allowed; untrusted origin rejected
      const sameOrigin = await request(server.app)
        .get('/api/health')
        .set('Origin', `http://127.0.0.1:${config.port}`);
      expect(sameOrigin.status).toBe(200);

      const evilOrigin = await request(server.app)
        .get('/api/health')
        .set('Origin', 'https://evil-attacker.example');
      expect(evilOrigin.status).toBe(403);

      // Protected route denies anonymous requests
      const unauth = await request(server.app).get('/api/engine/overview');
      expect(unauth.status).toBe(401);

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

      // Parameter pollution rejected
      const polluted = await request(server.app)
        .get('/api/engine/overview?foo=1&foo=2')
        .set('Cookie', op.cookie);
      expect(polluted.status).toBe(400);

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

      // Logout revokes session
      const out = await request(server.app)
        .post('/api/auth/logout')
        .set('Cookie', op.cookie)
        .set('x-csrf-token', op.csrfToken);
      expect(out.status).toBe(200);

      const postLogout = await request(server.app)
        .get('/api/engine/overview')
        .set('Cookie', op.cookie);
      expect(postLogout.status).toBe(401);
    } finally {
      await server.close();
    }
  });

  test('enforces backend RBAC across Viewer, Operator, and Administrator and executes real engine actions', async () => {
    const { server } = createTestApp();
    try {
      const viewer = await loginAs(server.app, 'viewer', 'ViewerPassword!1234');
      const operator = await loginAs(server.app, 'operator', 'OperatorPassword!1234');
      const admin = await loginAs(server.app, 'admin', 'AdminPassword!1234');

      // Viewer reads overview, denied security status & simulation run
      expect(
        (await request(server.app).get('/api/engine/overview').set('Cookie', viewer.cookie)).status,
      ).toBe(200);
      expect(
        (await request(server.app).get('/api/security/status').set('Cookie', viewer.cookie)).status,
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

      // Operator runs simulation and Failure Lab, cannot edit protected risk limits
      const simRes = await request(server.app)
        .post('/api/simulation/run')
        .set('Cookie', operator.cookie)
        .set('x-csrf-token', operator.csrfToken)
        .send({ scenario: 'INFORMED_FLOW', strategy: 'sentinel-mm-v1', steps: 60, seed: 77 });
      expect(simRes.status).toBe(200);
      expect(simRes.body.result.accountingVerified).toBe(true);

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

      // Operator activates kill switch; Admin resets it
      const ksAct = await request(server.app)
        .post('/api/risk/kill-switch/activate')
        .set('Cookie', operator.cookie)
        .set('x-csrf-token', operator.csrfToken)
        .send({ reason: 'Integration drill' });
      expect(ksAct.status).toBe(200);
      expect(ksAct.body.killSwitch.active).toBe(true);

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

  test('Socket.IO rejects unauthenticated connections and enforces RBAC on simulation commands', async () => {
    const { server } = createTestApp();
    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Unauthenticated WS rejected
      const unauthResult = await new Promise<string>((resolve) => {
        const sock = ioClient(baseUrl, { transports: ['websocket'], reconnection: false });
        sock.on('connect_error', (err) => {
          sock.close();
          resolve(err.message);
        });
      });
      expect(unauthResult).toContain('WebSocket authentication required');

      // Authenticated Viewer connects, receives initial engine:state, but simulation:command fails RBAC
      const viewer = await loginAs(server.app, 'viewer', 'ViewerPassword!1234');
      const wsAck = await new Promise<{ ok: boolean; error?: { code: string } }>((resolve) => {
        const sock = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          extraHeaders: { Cookie: viewer.cookie },
        });
        sock.on('engine:state', () => {
          sock.emit('simulation:command', { action: 'STOP' }, (ack: { ok: boolean; error?: { code: string } }) => {
            sock.close();
            resolve(ack);
          });
        });
      });
      expect(wsAck.ok).toBe(false);
      expect(wsAck.error?.code).toBe('FORBIDDEN');
    } finally {
      await server.close();
    }
  });
});

import {
  AuthenticationError,
  RateLimitError,
  ValidationError,
  parseAppConfig,
} from '../../src/core';
import {
  AuditLog,
  AuthService,
  assertPermission,
  hasPermission,
  hashPasswordArgon2id,
  signReplayPayload,
  verifyPasswordArgon2id,
  verifyReplayPayload,
} from '../../src/security';

describe('Sentinel Shield Security Controls', () => {
  const testConfig = parseAppConfig({
    NODE_ENV: 'test',
    AUTH_MAX_FAILED_ATTEMPTS: '3',
    AUTH_LOCKOUT_SECONDS: '120',
    SESSION_TTL_SECONDS: '600',
    SESSION_IDLE_TIMEOUT_SECONDS: '120',
    BOOTSTRAP_ADMIN_PASSWORD: 'AdminPassword!1234',
    BOOTSTRAP_OPERATOR_PASSWORD: 'OperatorPassword!1234',
    BOOTSTRAP_ANALYST_PASSWORD: 'AnalystPassword!1234',
    BOOTSTRAP_VIEWER_PASSWORD: 'ViewerPassword!1234',
  });

  test('Argon2id hashes passwords with unique salts and verifies accurately', () => {
    const h1 = hashPasswordArgon2id('MyStrongPassphrase!99');
    const h2 = hashPasswordArgon2id('MyStrongPassphrase!99');
    expect(h1).toMatch(/^\$argon2id\$/);
    expect(h1).not.toBe(h2);
    expect(verifyPasswordArgon2id('MyStrongPassphrase!99', h1)).toBe(true);
    expect(verifyPasswordArgon2id('WrongPassword!99', h1)).toBe(false);
  });

  test('AuthService enforces brute-force lockout, session expiry, idle timeout, and revocation', () => {
    const audit = new AuditLog(testConfig.auditHmacKey);
    const auth = new AuthService(testConfig, audit);

    // 3 failed attempts trigger temporary lockout
    for (let i = 0; i < 3; i += 1) {
      expect(() =>
        auth.login({
          username: 'operator',
          password: 'wrong-password',
          ip: '127.0.0.1',
          correlationId: `fail-${i}`,
          nowMs: 10_000 + i * 100,
        }),
      ).toThrow(AuthenticationError);
    }

    expect(() =>
      auth.login({
        username: 'operator',
        password: 'OperatorPassword!1234',
        ip: '127.0.0.1',
        correlationId: 'blocked',
        nowMs: 10_500,
      }),
    ).toThrow(RateLimitError);

    // Different IP or post-lockout succeeds
    const created = auth.login({
      username: 'operator',
      password: 'OperatorPassword!1234',
      ip: '10.0.0.2',
      correlationId: 'ok-1',
      nowMs: 20_000,
    });
    expect(auth.authenticateToken(created.rawToken, 20_500)?.username).toBe('operator');

    // Idle timeout invalidates session after 120s inactivity
    expect(auth.authenticateToken(created.rawToken, 20_500 + 121_000)).toBeNull();

    // Explicit logout revokes session immediately
    const created2 = auth.login({
      username: 'viewer',
      password: 'ViewerPassword!1234',
      ip: '10.0.0.2',
      correlationId: 'ok-2',
      nowMs: 30_000,
    });
    expect(auth.logout(created2.rawToken, 'logout-1')).toBe(true);
    expect(auth.authenticateToken(created2.rawToken, 30_010)).toBeNull();
    expect(audit.verifyChain().valid).toBe(true);
  });

  test('RBAC matrix enforces strict least privilege across all four roles', () => {
    expect(hasPermission('Viewer', 'system:read')).toBe(true);
    expect(hasPermission('Viewer', 'security:read')).toBe(false);
    expect(hasPermission('Viewer', 'simulation:control')).toBe(false);

    expect(hasPermission('Analyst', 'security:read')).toBe(true);
    expect(hasPermission('Analyst', 'strategy:configure')).toBe(false);

    expect(hasPermission('Operator', 'simulation:control')).toBe(true);
    expect(hasPermission('Operator', 'killswitch:activate')).toBe(true);
    expect(hasPermission('Operator', 'risk:configure')).toBe(false);
    expect(hasPermission('Operator', 'killswitch:reset')).toBe(false);

    expect(() => assertPermission('Operator', 'risk:configure')).toThrow();
    expect(() => assertPermission('Administrator', 'risk:configure')).not.toThrow();
  });

  test('AuditLog detects tampering and redacts secrets', () => {
    const audit = new AuditLog(testConfig.auditHmacKey);
    const rec = audit.record({
      actorId: 'admin',
      actorRole: 'Administrator',
      action: 'TEST_ACTION',
      resource: 'config',
      result: 'ALLOW',
      reason: 'ok',
      correlationId: 'c1',
      metadata: { password: 'should-be-redacted', safe: 123 },
    });

    expect(rec.metadata?.['password']).toBe('[REDACTED]');
    expect(rec.metadata?.['safe']).toBe(123);
    expect(audit.verifyChain().valid).toBe(true);

    // Mutating internal frozen copy via type cast simulates tampering
    const entries = (audit as unknown as { entries: Array<{ reason: string }> }).entries;
    entries[0] = { ...entries[0]!, reason: 'tampered-reason' };
    expect(audit.verifyChain()).toEqual({ valid: false, brokenAtSeq: 1 });
  });

  test('Replay integrity verification detects payload tampering', () => {
    const signed = signReplayPayload({ seed: 42, events: [1, 2, 3] }, testConfig.auditHmacKey);
    expect(verifyReplayPayload(signed, testConfig.auditHmacKey)).toEqual({
      seed: 42,
      events: [1, 2, 3],
    });

    const tampered = {
      ...signed,
      payload: { seed: 42, events: [1, 999, 3] },
    };
    expect(() => verifyReplayPayload(tampered, testConfig.auditHmacKey)).toThrow(ValidationError);
  });
});

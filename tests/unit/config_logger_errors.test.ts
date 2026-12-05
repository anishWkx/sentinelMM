import {
  ConfigurationError,
  ProtectedRiskConfigSchema,
  StrategyConfigSchema,
  StructuredLogger,
  ValidationError,
  createDefaultRiskConfig,
  createDefaultStrategyConfig,
  parseAppConfig,
  toPublicError,
  type LogRecord,
} from '../../src/core';

describe('Config, StructuredLogger & Error Handling', () => {
  test('production config fails closed on missing or placeholder secrets', () => {
    expect(() =>
      parseAppConfig({
        NODE_ENV: 'production',
        SESSION_SECRET: 'REPLACE_WITH_64_CHAR_HEX_SESSION_SECRET',
        AUDIT_HMAC_KEY: 'a'.repeat(64),
        BOOTSTRAP_ADMIN_PASSWORD: 'StrongPassword!1234',
      }),
    ).toThrow(ConfigurationError);

    expect(() =>
      parseAppConfig({
        NODE_ENV: 'production',
        SESSION_SECRET: 'a'.repeat(64),
        AUDIT_HMAC_KEY: 'b'.repeat(64),
        BOOTSTRAP_ADMIN_PASSWORD: 'short',
      }),
    ).toThrow(ConfigurationError);

    const validProd = parseAppConfig({
      NODE_ENV: 'production',
      SESSION_SECRET: 'a'.repeat(64),
      AUDIT_HMAC_KEY: 'b'.repeat(64),
      BOOTSTRAP_ADMIN_PASSWORD: 'StrongPassword!1234',
    });
    expect(validProd.ephemeralSecretsGenerated).toBe(false);
    expect(validProd.nodeEnv).toBe('production');
  });

  test('non-production config generates unique CSPRNG ephemeral secrets when omitted', () => {
    const cfg1 = parseAppConfig({ NODE_ENV: 'test' });
    const cfg2 = parseAppConfig({ NODE_ENV: 'test' });
    expect(cfg1.ephemeralSecretsGenerated).toBe(true);
    expect(cfg1.sessionSecret.length).toBeGreaterThanOrEqual(64);
    expect(cfg1.sessionSecret).not.toBe(cfg2.sessionSecret);
    expect(cfg1.auditHmacKey).not.toBe(cfg2.auditHmacKey);
  });

  test('strategy and protected risk schemas reject unknown fields and invalid thresholds', () => {
    const baseStrategy = createDefaultStrategyConfig();
    expect(() =>
      StrategyConfigSchema.parse({ ...baseStrategy, maxInventoryLots: 999 }),
    ).toThrow();
    expect(() =>
      StrategyConfigSchema.parse({ ...baseStrategy, minSpreadTicks: 20, maxSpreadTicks: 10 }),
    ).toThrow();

    const baseRisk = createDefaultRiskConfig();
    expect(Object.isFrozen(baseRisk)).toBe(true);
    expect(() =>
      ProtectedRiskConfigSchema.parse({ ...baseRisk, extraField: true }),
    ).toThrow();
  });

  test('StructuredLogger redacts sensitive fields recursively and respects log levels', () => {
    const captured: LogRecord[] = [];
    const logger = new StructuredLogger('auth', 'info', (rec) => captured.push(rec));

    logger.debug('should be filtered out');
    logger.info('login attempt', {
      correlationId: 'corr-1',
      username: 'admin',
      password: 'super-secret-password',
      nested: {
        sessionToken: 'tok-12345',
        safeMetric: 42,
      },
    });

    expect(captured).toHaveLength(1);
    const rec = captured[0]!;
    expect(rec.correlationId).toBe('corr-1');
    expect(rec.meta?.['username']).toBe('admin');
    expect(rec.meta?.['password']).toBe('[REDACTED]');
    expect((rec.meta?.['nested'] as Record<string, unknown>)['sessionToken']).toBe('[REDACTED]');
    expect((rec.meta?.['nested'] as Record<string, unknown>)['safeMetric']).toBe(42);
  });

  test('toPublicError sanitizes unexpected errors and preserves structured SentinelError fields', () => {
    const unknownErr = new Error('SQLite path /internal/secret/db failed with token xyz');
    const sanitized = toPublicError(unknownErr, 'corr-99');
    expect(sanitized.httpStatus).toBe(500);
    expect(sanitized.error.code).toBe('INTERNAL_ERROR');
    expect(sanitized.error.message).not.toContain('/internal/secret/db');
    expect(sanitized.error.correlationId).toBe('corr-99');

    const domainErr = new ValidationError('Invalid tick size', { field: 'tickSize' }, 'corr-42');
    const pub = toPublicError(domainErr);
    expect(pub.httpStatus).toBe(400);
    expect(pub.error.code).toBe('VALIDATION_ERROR');
    expect(pub.error.correlationId).toBe('corr-42');
  });
});

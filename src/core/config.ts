import crypto from 'node:crypto';
import { z } from 'zod';
import { ConfigurationError } from './errors';
import type { LogLevel } from './logger';
import { asPriceTicks, asQtyLots } from './precision';
import type { InstrumentSpec } from './types';

const PLACEHOLDER_PREFIX = 'REPLACE_WITH_';

function isValidSecret(value: string | undefined): value is string {
  return typeof value === 'string' && value.length >= 32 && !value.startsWith(PLACEHOLDER_PREFIX);
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().min(1).default('127.0.0.1'),
  FRONTEND_ORIGIN: z.string().url().default('http://localhost:5173'),
  SESSION_SECRET: z.string().optional(),
  AUDIT_HMAC_KEY: z.string().optional(),
  BOOTSTRAP_ADMIN_USERNAME: z.string().min(3).max(64).default('admin'),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional(),
  BOOTSTRAP_OPERATOR_USERNAME: z.string().min(3).max(64).default('operator'),
  BOOTSTRAP_OPERATOR_PASSWORD: z.string().optional(),
  BOOTSTRAP_ANALYST_USERNAME: z.string().min(3).max(64).default('analyst'),
  BOOTSTRAP_ANALYST_PASSWORD: z.string().optional(),
  BOOTSTRAP_VIEWER_USERNAME: z.string().min(3).max(64).default('viewer'),
  BOOTSTRAP_VIEWER_PASSWORD: z.string().optional(),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),
  SESSION_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().min(60).max(43200).default(900),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(10).max(10000).default(120),
  AUTH_MAX_FAILED_ATTEMPTS: z.coerce.number().int().min(3).max(20).default(5),
  AUTH_LOCKOUT_SECONDS: z.coerce.number().int().min(30).max(86400).default(300),
  MAX_SIMULATION_EVENTS: z.coerce.number().int().min(100).max(1_000_000).default(250_000),
  MAX_SIMULATION_DURATION_MS: z.coerce.number().int().min(500).max(180_000).default(30_000),
  MAX_CONCURRENT_SIMULATIONS: z.coerce.number().int().min(1).max(8).default(2),
  MAX_REPLAY_EVENTS: z.coerce.number().int().min(100).max(1_000_000).default(250_000),
  REQUEST_BODY_LIMIT: z.string().regex(/^\d+(kb|mb)$/i).default('64kb'),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(10_000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
});

export interface AppConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly port: number;
  readonly host: string;
  readonly frontendOrigin: string;
  readonly sessionSecret: string;
  readonly auditHmacKey: string;
  readonly ephemeralSecretsGenerated: boolean;
  readonly bootstrapUsers: {
    readonly adminUsername: string;
    readonly adminPassword: string | undefined;
    readonly operatorUsername: string;
    readonly operatorPassword: string | undefined;
    readonly analystUsername: string;
    readonly analystPassword: string | undefined;
    readonly viewerUsername: string;
    readonly viewerPassword: string | undefined;
  };
  readonly sessionTtlSeconds: number;
  readonly sessionIdleTimeoutSeconds: number;
  readonly rateLimitWindowMs: number;
  readonly rateLimitMaxRequests: number;
  readonly authMaxFailedAttempts: number;
  readonly authLockoutSeconds: number;
  readonly maxSimulationEvents: number;
  readonly maxSimulationDurationMs: number;
  readonly maxConcurrentSimulations: number;
  readonly maxReplayEvents: number;
  readonly requestBodyLimit: string;
  readonly requestTimeoutMs: number;
  readonly logLevel: LogLevel;
}

/**
 * Validates environment configuration. Fails closed in production if secrets or
 * bootstrap passwords are missing or still set to placeholders. In non-production,
 * generates ephemeral per-process CSPRNG secrets when unset (never hardcoded).
 */
export function parseAppConfig(rawEnv: Record<string, string | undefined>): AppConfig {
  const parsed = EnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    throw new ConfigurationError('Invalid environment configuration', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }

  const env = parsed.data;
  const isProd = env.NODE_ENV === 'production';
  let ephemeralSecretsGenerated = false;

  let sessionSecret: string;
  if (isValidSecret(env.SESSION_SECRET)) {
    sessionSecret = env.SESSION_SECRET;
  } else {
    if (isProd) {
      throw new ConfigurationError(
        'SESSION_SECRET must be set to a non-placeholder secret of at least 32 characters in production',
      );
    }
    sessionSecret = crypto.randomBytes(32).toString('hex');
    ephemeralSecretsGenerated = true;
  }

  let auditHmacKey: string;
  if (isValidSecret(env.AUDIT_HMAC_KEY)) {
    auditHmacKey = env.AUDIT_HMAC_KEY;
  } else {
    if (isProd) {
      throw new ConfigurationError(
        'AUDIT_HMAC_KEY must be set to a non-placeholder secret of at least 32 characters in production',
      );
    }
    auditHmacKey = crypto.randomBytes(32).toString('hex');
    ephemeralSecretsGenerated = true;
  }

  const sanitizePassword = (pwd: string | undefined, roleName: string): string | undefined => {
    if (pwd === undefined || pwd.length === 0 || pwd.startsWith(PLACEHOLDER_PREFIX)) {
      if (isProd && roleName === 'admin') {
        throw new ConfigurationError(
          'BOOTSTRAP_ADMIN_PASSWORD must be explicitly configured in production',
        );
      }
      return undefined;
    }
    if (pwd.length < 12) {
      throw new ConfigurationError(`Bootstrap password for ${roleName} must be >= 12 characters`);
    }
    return pwd;
  };

  if (env.SESSION_IDLE_TIMEOUT_SECONDS > env.SESSION_TTL_SECONDS) {
    throw new ConfigurationError('SESSION_IDLE_TIMEOUT_SECONDS cannot exceed SESSION_TTL_SECONDS');
  }

  return Object.freeze({
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    host: env.HOST,
    frontendOrigin: env.FRONTEND_ORIGIN,
    sessionSecret,
    auditHmacKey,
    ephemeralSecretsGenerated,
    bootstrapUsers: Object.freeze({
      adminUsername: env.BOOTSTRAP_ADMIN_USERNAME,
      adminPassword: sanitizePassword(env.BOOTSTRAP_ADMIN_PASSWORD, 'admin'),
      operatorUsername: env.BOOTSTRAP_OPERATOR_USERNAME,
      operatorPassword: sanitizePassword(env.BOOTSTRAP_OPERATOR_PASSWORD, 'operator'),
      analystUsername: env.BOOTSTRAP_ANALYST_USERNAME,
      analystPassword: sanitizePassword(env.BOOTSTRAP_ANALYST_PASSWORD, 'analyst'),
      viewerUsername: env.BOOTSTRAP_VIEWER_USERNAME,
      viewerPassword: sanitizePassword(env.BOOTSTRAP_VIEWER_PASSWORD, 'viewer'),
    }),
    sessionTtlSeconds: env.SESSION_TTL_SECONDS,
    sessionIdleTimeoutSeconds: env.SESSION_IDLE_TIMEOUT_SECONDS,
    rateLimitWindowMs: env.RATE_LIMIT_WINDOW_MS,
    rateLimitMaxRequests: env.RATE_LIMIT_MAX_REQUESTS,
    authMaxFailedAttempts: env.AUTH_MAX_FAILED_ATTEMPTS,
    authLockoutSeconds: env.AUTH_LOCKOUT_SECONDS,
    maxSimulationEvents: env.MAX_SIMULATION_EVENTS,
    maxSimulationDurationMs: env.MAX_SIMULATION_DURATION_MS,
    maxConcurrentSimulations: env.MAX_CONCURRENT_SIMULATIONS,
    maxReplayEvents: env.MAX_REPLAY_EVENTS,
    requestBodyLimit: env.REQUEST_BODY_LIMIT,
    requestTimeoutMs: env.REQUEST_TIMEOUT_MS,
    logLevel: env.LOG_LEVEL,
  });
}

export const StrategyConfigSchema = z
  .object({
    strategyId: z.string().min(1).max(64),
    baseHalfSpreadTicks: z.number().int().min(1).max(500),
    minSpreadTicks: z.number().int().min(1).max(500),
    maxSpreadTicks: z.number().int().min(2).max(2000),
    defaultQuoteSizeLots: z.number().int().min(1).max(10_000),
    riskAversionGamma: z.number().finite().min(0).max(10),
    timeHorizonSteps: z.number().finite().positive().max(10_000),
    volatilitySpreadMultiplier: z.number().finite().min(0).max(20),
    imbalanceWeight: z.number().finite().min(0).max(5),
    toxicityCautionThreshold: z.number().finite().min(0.1).max(10),
    toxicityDefensiveThreshold: z.number().finite().min(0.2).max(20),
    toxicityHysteresisExitRatio: z.number().finite().min(0.2).max(0.95),
  })
  .strict()
  .refine((v) => v.minSpreadTicks <= v.maxSpreadTicks, {
    message: 'minSpreadTicks must be <= maxSpreadTicks',
  })
  .refine((v) => v.toxicityCautionThreshold < v.toxicityDefensiveThreshold, {
    message: 'toxicityCautionThreshold must be < toxicityDefensiveThreshold',
  });

export type StrategyConfig = z.infer<typeof StrategyConfigSchema>;

export const ProtectedRiskConfigSchema = z
  .object({
    maxInventoryLots: z.number().int().min(1).max(1_000_000),
    maxOrderQtyLots: z.number().int().min(1).max(100_000),
    maxOrderNotionalTickLots: z.number().int().min(1).max(1_000_000_000),
    maxOutstandingOrders: z.number().int().min(1).max(100),
    maxSessionLossLedgerUnits: z.number().int().min(1),
    maxDrawdownLedgerUnits: z.number().int().min(1),
    maxOrdersPerWindow: z.number().int().min(1).max(10_000),
    orderRateWindowMs: z.number().int().min(100).max(60_000),
    maxMarketDataStaleMs: z.number().int().min(50).max(60_000),
  })
  .strict();

export type ProtectedRiskConfig = z.infer<typeof ProtectedRiskConfigSchema>;

export function createDefaultInstrument(): InstrumentSpec {
  return Object.freeze({
    symbol: 'SENT-USD',
    tickSize: 0.01,
    lotSize: 1,
    priceDecimals: 2,
    qtyDecimals: 0,
    makerFeeBps: -1,
    takerFeeBps: 2,
    maxPriceTicks: asPriceTicks(10_000_000),
    maxQtyLots: asQtyLots(100_000),
  });
}

export function createDefaultStrategyConfig(): StrategyConfig {
  return Object.freeze(
    StrategyConfigSchema.parse({
      strategyId: 'sentinel-mm-v1',
      baseHalfSpreadTicks: 2,
      minSpreadTicks: 2,
      maxSpreadTicks: 100,
      defaultQuoteSizeLots: 5,
      riskAversionGamma: 0.004,
      timeHorizonSteps: 10,
      volatilitySpreadMultiplier: 1.5,
      imbalanceWeight: 0.5,
      toxicityCautionThreshold: 1.5,
      toxicityDefensiveThreshold: 2.5,
      toxicityHysteresisExitRatio: 0.7,
    }),
  );
}

export function createDefaultRiskConfig(): ProtectedRiskConfig {
  return Object.freeze(
    ProtectedRiskConfigSchema.parse({
      maxInventoryLots: 50,
      maxOrderQtyLots: 20,
      maxOrderNotionalTickLots: 500_000,
      maxOutstandingOrders: 8,
      maxSessionLossLedgerUnits: 50_000_000,
      maxDrawdownLedgerUnits: 50_000_000,
      maxOrdersPerWindow: 40,
      orderRateWindowMs: 1000,
      maxMarketDataStaleMs: 5000,
    }),
  );
}

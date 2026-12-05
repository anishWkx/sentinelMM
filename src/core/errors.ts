export type ErrorCategory =
  | 'VALIDATION'
  | 'PRECISION'
  | 'CONFIG'
  | 'AUTH'
  | 'AUTHORIZATION'
  | 'RATE_LIMIT'
  | 'RISK'
  | 'MARKET_DATA'
  | 'EXECUTION'
  | 'RESOURCE_LIMIT'
  | 'INTERNAL';

export interface SentinelErrorOptions {
  code: string;
  category: ErrorCategory;
  httpStatus: number;
  message: string;
  correlationId?: string;
  retryable?: boolean;
  details?: Record<string, unknown>;
  cause?: unknown;
}

export interface PublicErrorPayload {
  error: {
    code: string;
    category: ErrorCategory;
    message: string;
    correlationId?: string;
    retryable: boolean;
    details?: Record<string, unknown>;
  };
}

/**
 * Base structured error for SentinelMM. Never exposes stack traces,
 * internal file paths, or secrets in serialized public responses.
 */
export class SentinelError extends Error {
  public readonly code: string;
  public readonly category: ErrorCategory;
  public readonly httpStatus: number;
  public readonly correlationId: string | undefined;
  public readonly retryable: boolean;
  public readonly details: Readonly<Record<string, unknown>> | undefined;

  public constructor(options: SentinelErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code;
    this.category = options.category;
    this.httpStatus = options.httpStatus;
    this.correlationId = options.correlationId;
    this.retryable = options.retryable ?? false;
    this.details = options.details !== undefined ? Object.freeze({ ...options.details }) : undefined;
  }

  public toPublicJSON(): PublicErrorPayload {
    const errorObj: PublicErrorPayload['error'] = {
      code: this.code,
      category: this.category,
      message: this.message,
      retryable: this.retryable,
    };
    if (this.correlationId !== undefined) {
      errorObj.correlationId = this.correlationId;
    }
    if (this.details !== undefined) {
      errorObj.details = { ...this.details };
    }
    return { error: errorObj };
  }
}

export class ValidationError extends SentinelError {
  public constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super({
      code: 'VALIDATION_ERROR',
      category: 'VALIDATION',
      httpStatus: 400,
      message,
      ...(details !== undefined ? { details } : {}),
      ...(correlationId !== undefined ? { correlationId } : {}),
    });
  }
}

export class PrecisionError extends SentinelError {
  public constructor(message: string, details?: Record<string, unknown>) {
    super({
      code: 'PRECISION_ERROR',
      category: 'PRECISION',
      httpStatus: 400,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class ConfigurationError extends SentinelError {
  public constructor(message: string, details?: Record<string, unknown>) {
    super({
      code: 'CONFIGURATION_ERROR',
      category: 'CONFIG',
      httpStatus: 500,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class AuthenticationError extends SentinelError {
  public constructor(message = 'Authentication required', correlationId?: string) {
    super({
      code: 'AUTHENTICATION_FAILED',
      category: 'AUTH',
      httpStatus: 401,
      message,
      ...(correlationId !== undefined ? { correlationId } : {}),
    });
  }
}

export class AuthorizationError extends SentinelError {
  public constructor(message = 'Insufficient permissions', correlationId?: string) {
    super({
      code: 'FORBIDDEN',
      category: 'AUTHORIZATION',
      httpStatus: 403,
      message,
      ...(correlationId !== undefined ? { correlationId } : {}),
    });
  }
}

export class RateLimitError extends SentinelError {
  public constructor(message = 'Rate limit exceeded', details?: Record<string, unknown>, correlationId?: string) {
    super({
      code: 'RATE_LIMITED',
      category: 'RATE_LIMIT',
      httpStatus: 429,
      message,
      retryable: true,
      ...(details !== undefined ? { details } : {}),
      ...(correlationId !== undefined ? { correlationId } : {}),
    });
  }
}

export class RiskRejectionError extends SentinelError {
  public constructor(code: string, message: string, details?: Record<string, unknown>) {
    super({
      code,
      category: 'RISK',
      httpStatus: 422,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class KillSwitchActiveError extends SentinelError {
  public constructor(reason: string) {
    super({
      code: 'KILL_SWITCH_ACTIVE',
      category: 'RISK',
      httpStatus: 423,
      message: `Trading halted: kill switch active (${reason})`,
      details: { reason },
    });
  }
}

export class MarketDataIntegrityError extends SentinelError {
  public constructor(code: string, message: string, details?: Record<string, unknown>) {
    super({
      code,
      category: 'MARKET_DATA',
      httpStatus: 422,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class ExecutionError extends SentinelError {
  public constructor(code: string, message: string, details?: Record<string, unknown>) {
    super({
      code,
      category: 'EXECUTION',
      httpStatus: 409,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class ResourceLimitError extends SentinelError {
  public constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super({
      code: 'RESOURCE_LIMIT_EXCEEDED',
      category: 'RESOURCE_LIMIT',
      httpStatus: 429,
      message,
      retryable: true,
      ...(details !== undefined ? { details } : {}),
      ...(correlationId !== undefined ? { correlationId } : {}),
    });
  }
}

export function toPublicError(err: unknown, correlationId?: string): PublicErrorPayload & { httpStatus: number } {
  if (err instanceof SentinelError) {
    const payload = err.toPublicJSON();
    if (correlationId !== undefined && payload.error.correlationId === undefined) {
      payload.error.correlationId = correlationId;
    }
    return { ...payload, httpStatus: err.httpStatus };
  }
  const errorObj: PublicErrorPayload['error'] = {
    code: 'INTERNAL_ERROR',
    category: 'INTERNAL',
    message: 'An unexpected internal error occurred',
    retryable: false,
  };
  if (correlationId !== undefined) {
    errorObj.correlationId = correlationId;
  }
  return { error: errorObj, httpStatus: 500 };
}

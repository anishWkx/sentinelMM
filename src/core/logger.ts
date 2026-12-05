export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SENSITIVE_KEY_PATTERN =
  /(password|passphrase|secret|token|cookie|authorization|apikey|api_key|hmackey|hmac_key|privatekey|private_key|sessionid|session_id|csrf)/i;

export interface LogRecord {
  readonly timestamp: string;
  readonly level: Exclude<LogLevel, 'silent'>;
  readonly component: string;
  readonly message: string;
  readonly correlationId?: string;
  readonly simulationId?: string;
  readonly decisionId?: string;
  readonly orderId?: string;
  readonly meta?: Record<string, unknown>;
}

export type LogSink = (record: LogRecord) => void;

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 8) {
    return '[TRUNCATED]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export interface LogContext {
  readonly correlationId?: string;
  readonly simulationId?: string;
  readonly decisionId?: string;
  readonly orderId?: string;
  readonly [key: string]: unknown;
}

export class StructuredLogger {
  private readonly component: string;
  private level: LogLevel;
  private readonly sink: LogSink;

  public constructor(
    component: string,
    level: LogLevel = 'info',
    sink?: LogSink,
  ) {
    this.component = component;
    this.level = level;
    this.sink =
      sink ??
      ((record: LogRecord): void => {
        const line = JSON.stringify(record);
        if (record.level === 'error') {
          console.error(line);
        } else if (record.level === 'warn') {
          console.warn(line);
        } else {
          process.stdout.write(`${line}\n`);
        }
      });
  }

  public setLevel(level: LogLevel): void {
    this.level = level;
  }

  public child(subComponent: string): StructuredLogger {
    return new StructuredLogger(`${this.component}:${subComponent}`, this.level, this.sink);
  }

  public debug(message: string, context?: LogContext): void {
    this.emit('debug', message, context);
  }

  public info(message: string, context?: LogContext): void {
    this.emit('info', message, context);
  }

  public warn(message: string, context?: LogContext): void {
    this.emit('warn', message, context);
  }

  public error(message: string, context?: LogContext): void {
    this.emit('error', message, context);
  }

  private emit(level: Exclude<LogLevel, 'silent'>, message: string, context?: LogContext): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) {
      return;
    }

    const { correlationId, simulationId, decisionId, orderId, ...rest } = context ?? {};
    const redactedMeta =
      Object.keys(rest).length > 0
        ? (redactSensitiveData(rest) as Record<string, unknown>)
        : undefined;

    const record: LogRecord = {
      timestamp: new Date().toISOString(),
      level,
      component: this.component,
      message,
      ...(typeof correlationId === 'string' ? { correlationId } : {}),
      ...(typeof simulationId === 'string' ? { simulationId } : {}),
      ...(typeof decisionId === 'string' ? { decisionId } : {}),
      ...(typeof orderId === 'string' ? { orderId } : {}),
      ...(redactedMeta !== undefined ? { meta: redactedMeta } : {}),
    };
    this.sink(record);
  }
}

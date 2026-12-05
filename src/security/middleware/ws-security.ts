import type { Server, Socket } from 'socket.io';
import type { ZodType } from 'zod';
import { AuthenticationError, AuthorizationError, RateLimitError, ValidationError } from '../../core/errors';
import type { Permission } from '../../core/types';
import type { AuthService } from '../auth/auth-service';
import type { SessionRecord } from '../auth/session-store';
import type { AuditLog } from '../monitoring/audit-log';
import { hasPermission } from '../policies/rbac';
import { SESSION_COOKIE_NAME } from './http-security';

export interface AuthenticatedSocket extends Socket {
  data: {
    session?: SessionRecord;
    rawToken?: string;
    msgTimestamps?: number[];
  };
}

export function parseCookiesHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (cookieHeader === undefined || cookieHeader.length === 0) {
    return out;
  }
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = part.slice(0, eqIdx).trim();
    const val = decodeURIComponent(part.slice(eqIdx + 1).trim());
    out[key] = val;
  }
  return out;
}

export interface WsSecurityOptions {
  readonly maxConnections: number;
  readonly maxMessagesPerWindow: number;
  readonly rateWindowMs: number;
  readonly maxPayloadBytes: number;
}

/**
 * Attaches Sentinel Shield authentication, connection ceilings, and
 * idle/rate guards to Socket.IO.
 */
export function configureSocketSecurity(
  io: Server,
  authService: AuthService,
  auditLog: AuditLog,
  options: Partial<WsSecurityOptions> = {},
): WsSecurityOptions {
  const opts: WsSecurityOptions = {
    maxConnections: options.maxConnections ?? 100,
    maxMessagesPerWindow: options.maxMessagesPerWindow ?? 60,
    rateWindowMs: options.rateWindowMs ?? 10_000,
    maxPayloadBytes: options.maxPayloadBytes ?? 16_384,
  };

  io.use((socket, next) => {
    if (io.engine.clientsCount >= opts.maxConnections) {
      next(new RateLimitError('WebSocket connection capacity reached'));
      return;
    }

    const cookies = parseCookiesHeader(socket.handshake.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken === undefined) {
      auditLog.record({
        actorId: 'anonymous',
        actorRole: 'SYSTEM',
        action: 'WS_CONNECT',
        resource: 'socket.io',
        result: 'DENY',
        reason: 'Missing session cookie on WebSocket handshake',
        correlationId: socket.id,
      });
      next(new AuthenticationError('WebSocket authentication required'));
      return;
    }

    const session = authService.authenticateToken(rawToken);
    if (session === null) {
      auditLog.record({
        actorId: 'anonymous',
        actorRole: 'SYSTEM',
        action: 'WS_CONNECT',
        resource: 'socket.io',
        result: 'DENY',
        reason: 'Invalid or revoked session on WebSocket handshake',
        correlationId: socket.id,
      });
      next(new AuthenticationError('WebSocket session invalid or expired'));
      return;
    }

    const authSock = socket as AuthenticatedSocket;
    authSock.data.session = session;
    authSock.data.rawToken = rawToken;
    authSock.data.msgTimestamps = [];

    auditLog.record({
      actorId: session.userId,
      actorRole: session.role,
      action: 'WS_CONNECT',
      resource: 'socket.io',
      result: 'ALLOW',
      reason: 'Authenticated WebSocket connection',
      correlationId: socket.id,
    });

    next();
  });

  return opts;
}

export function validateSocketAction<T>(params: {
  socket: AuthenticatedSocket;
  authService: AuthService;
  auditLog: AuditLog;
  permission: Permission;
  payload: unknown;
  schema: ZodType<T>;
  wsOptions: WsSecurityOptions;
  actionName: string;
}): T {
  const { socket, authService, auditLog, permission, payload, schema, wsOptions, actionName } = params;

  const rawToken = socket.data.rawToken;
  const liveSession = rawToken !== undefined ? authService.authenticateToken(rawToken) : null;
  if (liveSession === null) {
    auditLog.record({
      actorId: socket.data.session?.userId ?? 'unknown',
      actorRole: socket.data.session?.role ?? 'SYSTEM',
      action: `WS_${actionName}`,
      resource: 'socket.io',
      result: 'DENY',
      reason: 'Session expired or revoked mid-connection',
      correlationId: socket.id,
    });
    throw new AuthenticationError('Session expired or revoked');
  }

  // Per-socket sliding-window rate limit
  const now = Date.now();
  const stamps = socket.data.msgTimestamps ?? [];
  while (stamps.length > 0 && now - stamps[0]! > wsOptions.rateWindowMs) {
    stamps.shift();
  }
  if (stamps.length >= wsOptions.maxMessagesPerWindow) {
    throw new RateLimitError('WebSocket message rate limit exceeded');
  }
  stamps.push(now);
  socket.data.msgTimestamps = stamps;

  // Payload byte size guard
  const encodedLen = Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8');
  if (encodedLen > wsOptions.maxPayloadBytes) {
    throw new ValidationError('WebSocket message exceeds max payload size');
  }

  if (!hasPermission(liveSession.role, permission)) {
    auditLog.record({
      actorId: liveSession.userId,
      actorRole: liveSession.role,
      action: `WS_${actionName}`,
      resource: 'socket.io',
      result: 'DENY',
      reason: `Role ${liveSession.role} denied WS permission ${permission}`,
      correlationId: socket.id,
    });
    throw new AuthorizationError(`Role ${liveSession.role} lacks permission ${permission}`);
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ValidationError('Invalid WebSocket payload schema');
  }

  return parsed.data;
}

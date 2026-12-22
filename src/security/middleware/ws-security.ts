import type { Server, Socket } from 'socket.io';
import type { ZodType } from 'zod';
import { AuthenticationError, AuthorizationError, RateLimitError, ValidationError } from '../../core/errors';
import type { Permission } from '../../core/types';
import type { AuthService } from '../auth/auth-service';
import type { SessionRecord } from '../auth/session-store';
import type { AuditLog } from '../monitoring/audit-log';
import { hasPermission } from '../policies/rbac';
import { SESSION_COOKIE_NAME } from './http-security';

export const AUTH_TELEMETRY_ROOM = 'telemetry:auth';
export const GUEST_TELEMETRY_ROOM = 'telemetry:guest';

export interface AuthenticatedSocket extends Socket {
  data: {
    session?: SessionRecord;
    rawToken?: string;
    isGuest?: boolean;
    msgTimestamps?: number[];
  };
}

function isGuestHandshake(auth: unknown): boolean {
  return (
    typeof auth === 'object' &&
    auth !== null &&
    (auth as Record<string, unknown>)['mode'] === 'guest'
  );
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
  readonly maxGuestConnections: number;
  readonly maxMessagesPerWindow: number;
  readonly rateWindowMs: number;
  readonly maxPayloadBytes: number;
  readonly allowGuest: boolean;
}

/**
 * Attaches Sentinel Shield authentication, optional read-only guest telemetry
 * mode, connection ceilings, and idle/rate guards to Socket.IO.
 */
export function configureSocketSecurity(
  io: Server,
  authService: AuthService,
  auditLog: AuditLog,
  options: Partial<WsSecurityOptions> = {},
): WsSecurityOptions {
  const maxConnections = options.maxConnections ?? 100;
  const opts: WsSecurityOptions = {
    maxConnections,
    maxGuestConnections: Math.min(maxConnections, Math.max(0, options.maxGuestConnections ?? 60)),
    maxMessagesPerWindow: options.maxMessagesPerWindow ?? 60,
    rateWindowMs: options.rateWindowMs ?? 10_000,
    maxPayloadBytes: options.maxPayloadBytes ?? 16_384,
    allowGuest: options.allowGuest ?? false,
  };

  // Synchronous reservation counter including pending guest handshakes so
  // concurrent connection bursts cannot exceed `maxGuestConnections`.
  let activeGuestReservations = 0;

  const reserveGuestSlot = (socket: AuthenticatedSocket): (() => void) => {
    let released = false;
    activeGuestReservations += 1;

    const cleanupTarget = socket as unknown as { _cleanup?: () => void };
    const originalCleanup =
      typeof cleanupTarget._cleanup === 'function'
        ? cleanupTarget._cleanup.bind(socket)
        : undefined;

    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      activeGuestReservations = Math.max(0, activeGuestReservations - 1);
      socket.removeListener('disconnect', release);
      if (socket.conn !== undefined && typeof socket.conn.removeListener === 'function') {
        socket.conn.removeListener('close', release);
      }
      if (originalCleanup !== undefined && cleanupTarget._cleanup === wrappedCleanup) {
        cleanupTarget._cleanup = originalCleanup;
      }
    };

    const wrappedCleanup = (): void => {
      release();
      originalCleanup?.();
    };

    socket.once('disconnect', release);
    if (socket.conn !== undefined && typeof socket.conn.once === 'function') {
      socket.conn.once('close', release);
    }
    // Also release if Socket.IO aborts the pre-connect socket via `_cleanup()`
    // (e.g. a later middleware rejects or the transport closes before `_doConnect`,
    // neither of which emits `connection` or `disconnect`).
    if (originalCleanup !== undefined) {
      cleanupTarget._cleanup = wrappedCleanup;
    }

    return release;
  };

  const acceptGuest = (socket: AuthenticatedSocket, next: (err?: Error) => void): void => {
    if (activeGuestReservations >= opts.maxGuestConnections) {
      auditLog.record({
        actorId: 'guest',
        actorRole: 'SYSTEM',
        action: 'WS_CONNECT',
        resource: 'socket.io',
        result: 'DENY',
        reason: 'Guest WebSocket connection capacity reached',
        correlationId: socket.id,
      });
      next(new RateLimitError('Guest WebSocket connection capacity reached'));
      return;
    }

    const releaseReservation = reserveGuestSlot(socket);
    socket.data.isGuest = true;
    delete socket.data.session;
    delete socket.data.rawToken;
    socket.data.msgTimestamps = [];

    try {
      auditLog.record({
        actorId: 'guest',
        actorRole: 'SYSTEM',
        action: 'WS_CONNECT',
        resource: 'socket.io',
        result: 'INFO',
        reason: 'Read-only guest WebSocket connection',
        correlationId: socket.id,
      });
      next();
    } catch (err) {
      releaseReservation();
      throw err;
    }
  };

  io.use((socket, next) => {
    if (io.engine.clientsCount >= opts.maxConnections) {
      next(new RateLimitError('WebSocket connection capacity reached'));
      return;
    }

    const authSock = socket as AuthenticatedSocket;

    // Explicit guest telemetry handshake ignores any stale cookie and grants zero privileges.
    if (opts.allowGuest && isGuestHandshake(socket.handshake.auth)) {
      acceptGuest(authSock, next);
      return;
    }

    const cookies = parseCookiesHeader(socket.handshake.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken === undefined) {
      if (opts.allowGuest) {
        acceptGuest(authSock, next);
        return;
      }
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

    authSock.data.isGuest = false;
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

  // Per-socket sliding-window rate limit (applied to both guest and authenticated sockets)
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

  if (socket.data.isGuest === true || socket.data.rawToken === undefined) {
    auditLog.record({
      actorId: 'guest',
      actorRole: 'SYSTEM',
      action: `WS_${actionName}`,
      resource: 'socket.io',
      result: 'DENY',
      reason: 'Guest socket attempted privileged action',
      correlationId: socket.id,
    });
    throw new AuthenticationError('Authentication required for privileged WebSocket commands');
  }

  const rawToken = socket.data.rawToken;
  const liveSession = authService.authenticateToken(rawToken);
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

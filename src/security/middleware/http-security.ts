import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import cors from 'cors';
import type { ZodType } from 'zod';
import type { AppConfig } from '../../core/config';
import {
  AuthenticationError,
  AuthorizationError,
  RateLimitError,
  ValidationError,
  toPublicError,
} from '../../core/errors';
import type { Permission } from '../../core/types';
import type { AuthService } from '../auth/auth-service';
import type { SessionRecord } from '../auth/session-store';
import type { AuditLog } from '../monitoring/audit-log';
import { hasPermission } from '../policies/rbac';

export const SESSION_COOKIE_NAME = 'sentinel_sid';

export interface AuthenticatedRequest extends Request {
  correlationId: string;
  session?: SessionRecord;
}

export function extractCorrelationId(req: Request): string {
  const existing = (req as AuthenticatedRequest).correlationId;
  if (typeof existing === 'string' && existing.length > 0) {
    return existing;
  }
  const headerVal = req.header('x-correlation-id');
  if (typeof headerVal === 'string' && /^[a-zA-Z0-9._-]{8,64}$/.test(headerVal)) {
    return headerVal;
  }
  return crypto.randomUUID();
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const cid = extractCorrelationId(req);
  (req as AuthenticatedRequest).correlationId = cid;
  res.setHeader('x-correlation-id', cid);
  next();
}

export function createHelmetMiddleware() {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });
}

export function getAllowedOrigins(config: AppConfig): ReadonlySet<string> {
  const allowedOrigins = new Set<string>([
    config.frontendOrigin,
    `http://${config.host}:${config.port}`,
  ]);
  if (config.host === '127.0.0.1' || config.host === '0.0.0.0' || config.host === 'localhost') {
    allowedOrigins.add(`http://127.0.0.1:${config.port}`);
    allowedOrigins.add(`http://localhost:${config.port}`);
  }
  return allowedOrigins;
}

export function createCorsMiddleware(config: AppConfig) {
  const allowedOrigins = getAllowedOrigins(config);

  return cors({
    origin: (origin, callback) => {
      // Allow non-browser / same-origin requests without Origin header, plus allowlisted origins
      if (origin === undefined || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(new AuthorizationError('CORS origin not allowed'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'x-csrf-token', 'x-correlation-id', 'x-idempotency-key'],
  });
}

export function createApiRateLimiter(config: AppConfig) {
  return rateLimit({
    windowMs: config.rateLimitWindowMs,
    limit: config.rateLimitMaxRequests,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => {
      const cid = extractCorrelationId(req);
      const err = new RateLimitError('API rate limit exceeded', undefined, cid);
      const pub = toPublicError(err, cid);
      res.status(pub.httpStatus).json(pub);
    },
  });
}

export function rejectParameterPollution(req: Request, _res: Response, next: NextFunction): void {
  const cid = extractCorrelationId(req);
  for (const [key, val] of Object.entries(req.query)) {
    if (Array.isArray(val)) {
      next(new ValidationError(`Duplicate query parameter not allowed: ${key}`, undefined, cid));
      return;
    }
  }
  next();
}

export function optionalAuth(authService: AuthService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const authReq = req as AuthenticatedRequest;
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const rawToken = typeof cookies?.[SESSION_COOKIE_NAME] === 'string'
      ? (cookies[SESSION_COOKIE_NAME] as string)
      : undefined;

    if (rawToken !== undefined) {
      const session = authService.authenticateToken(rawToken);
      if (session !== null) {
        authReq.session = session;
      }
    }
    next();
  };
}

export function requireAuth(authService: AuthService, auditLog: AuditLog) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const authReq = req as AuthenticatedRequest;
    const cid = extractCorrelationId(req);
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const rawToken = typeof cookies?.[SESSION_COOKIE_NAME] === 'string'
      ? (cookies[SESSION_COOKIE_NAME] as string)
      : undefined;

    if (rawToken === undefined) {
      auditLog.record({
        actorId: 'anonymous',
        actorRole: 'SYSTEM',
        action: 'AUTH_REQUIRED',
        resource: req.originalUrl,
        result: 'DENY',
        reason: 'Missing session cookie',
        correlationId: cid,
      });
      next(new AuthenticationError('Authentication required', cid));
      return;
    }

    const session = authService.authenticateToken(rawToken);
    if (session === null) {
      auditLog.record({
        actorId: 'anonymous',
        actorRole: 'SYSTEM',
        action: 'AUTH_REQUIRED',
        resource: req.originalUrl,
        result: 'DENY',
        reason: 'Invalid, expired, or revoked session',
        correlationId: cid,
      });
      next(new AuthenticationError('Session invalid or expired', cid));
      return;
    }

    // Enforce CSRF token header on state-changing requests
    const method = req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const csrfHeader = req.header('x-csrf-token');
      if (typeof csrfHeader !== 'string' || csrfHeader.length === 0) {
        auditLog.record({
          actorId: session.userId,
          actorRole: session.role,
          action: 'CSRF_CHECK',
          resource: req.originalUrl,
          result: 'DENY',
          reason: 'Missing x-csrf-token header',
          correlationId: cid,
        });
        next(new AuthorizationError('CSRF validation failed', cid));
        return;
      }
      const actualBuf = Buffer.from(csrfHeader);
      const expectedBuf = Buffer.from(session.csrfToken);
      if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
        auditLog.record({
          actorId: session.userId,
          actorRole: session.role,
          action: 'CSRF_CHECK',
          resource: req.originalUrl,
          result: 'DENY',
          reason: 'Mismatched x-csrf-token header',
          correlationId: cid,
        });
        next(new AuthorizationError('CSRF validation failed', cid));
        return;
      }
    }

    authReq.session = session;
    next();
  };
}

export function requirePermission(permission: Permission, auditLog: AuditLog) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const authReq = req as AuthenticatedRequest;
    const cid = extractCorrelationId(req);
    const session = authReq.session;

    if (session === undefined) {
      next(new AuthenticationError('Authentication required', cid));
      return;
    }

    if (!hasPermission(session.role, permission)) {
      auditLog.record({
        actorId: session.userId,
        actorRole: session.role,
        action: 'RBAC_CHECK',
        resource: `${req.method} ${req.originalUrl}`,
        result: 'DENY',
        reason: `Role ${session.role} denied permission ${permission}`,
        correlationId: cid,
      });
      next(new AuthorizationError(`Insufficient permissions for ${permission}`, cid));
      return;
    }

    next();
  };
}

export function validateBody<T>(schema: ZodType<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const cid = extractCorrelationId(req);
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      next(
        new ValidationError(
          'Request body validation failed',
          {
            issues: parsed.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
          },
          cid,
        ),
      );
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function sanitizedErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const cid = extractCorrelationId(req);

  if (typeof err === 'object' && err !== null) {
    const rec = err as { type?: string; status?: number };
    if (rec.type === 'entity.too.large') {
      res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          category: 'VALIDATION',
          message: 'Request payload exceeds configured size limit',
          correlationId: cid,
          retryable: false,
        },
      });
      return;
    }
    if (rec.type === 'entity.parse.failed') {
      res.status(400).json({
        error: {
          code: 'MALFORMED_JSON',
          category: 'VALIDATION',
          message: 'Malformed JSON request body',
          correlationId: cid,
          retryable: false,
        },
      });
      return;
    }
  }

  const pub = toPublicError(err, cid);
  res.status(pub.httpStatus).json({ error: pub.error });
}

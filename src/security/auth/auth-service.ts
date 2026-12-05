import crypto from 'node:crypto';
import type { AppConfig } from '../../core/config';
import {
  AuthenticationError,
  AuthorizationError,
  RateLimitError,
  ValidationError,
} from '../../core/errors';
import type { UserRole } from '../../core/types';
import type { AuditLog } from '../monitoring/audit-log';
import { DUMMY_ARGON2_HASH, hashPasswordArgon2id, verifyPasswordArgon2id } from './password';
import { SessionStore, type CreatedSession, type PublicSessionView, type SessionRecord } from './session-store';

interface StoredUser {
  readonly userId: string;
  readonly username: string;
  role: UserRole;
  passwordHash: string;
  disabled: boolean;
}

export interface PublicUserView {
  readonly userId: string;
  readonly username: string;
  readonly role: UserRole;
  readonly disabled: boolean;
}

interface LockoutTracker {
  failures: number;
  lockedUntilMs: number;
}

/**
 * Sentinel Shield Authentication Service:
 * - Argon2id password hashing (never stores plaintext).
 * - Progressive brute-force lockout per username and IP.
 * - Constant-time dummy check against user enumeration.
 * - Server-side opaque sessions with instant revocation.
 */
export class AuthService {
  private readonly usersByUsername = new Map<string, StoredUser>();
  private readonly usersById = new Map<string, StoredUser>();
  private readonly lockouts = new Map<string, LockoutTracker>();
  private readonly sessions: SessionStore;
  private readonly auditLog: AuditLog;
  private readonly maxFailedAttempts: number;
  private readonly lockoutMs: number;
  private failedLoginCount = 0;

  public constructor(config: AppConfig, auditLog: AuditLog) {
    this.sessions = new SessionStore(config.sessionTtlSeconds, config.sessionIdleTimeoutSeconds);
    this.auditLog = auditLog;
    this.maxFailedAttempts = config.authMaxFailedAttempts;
    this.lockoutMs = config.authLockoutSeconds * 1000;

    this.bootstrapFromConfig(config);
  }

  public createUser(
    username: string,
    password: string,
    role: UserRole,
    actor: { actorId: string; actorRole: UserRole | 'SYSTEM'; correlationId: string },
  ): PublicUserView {
    if (actor.actorRole !== 'SYSTEM' && actor.actorRole !== 'Administrator') {
      throw new AuthorizationError('Only Administrators can create users', actor.correlationId);
    }
    const cleanName = username.trim().toLowerCase();
    if (cleanName.length < 3 || cleanName.length > 64) {
      throw new ValidationError('Username must be 3..64 characters', undefined, actor.correlationId);
    }
    if (password.length < 12) {
      throw new ValidationError('Password must be at least 12 characters', undefined, actor.correlationId);
    }
    if (this.usersByUsername.has(cleanName)) {
      throw new ValidationError('Username already exists', undefined, actor.correlationId);
    }

    const user: StoredUser = {
      userId: crypto.randomUUID(),
      username: cleanName,
      role,
      passwordHash: hashPasswordArgon2id(password),
      disabled: false,
    };
    this.usersByUsername.set(cleanName, user);
    this.usersById.set(user.userId, user);

    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'USER_CREATE',
      resource: `user:${user.username}`,
      result: 'ALLOW',
      reason: `Created user with role ${role}`,
      correlationId: actor.correlationId,
    });

    return this.toPublicUser(user);
  }

  public login(params: {
    username: string;
    password: string;
    ip: string;
    correlationId: string;
    nowMs?: number;
  }): CreatedSession {
    const nowMs = params.nowMs ?? Date.now();
    const cleanName = params.username.trim().toLowerCase();
    const lockKey = `${cleanName}|${params.ip}`;

    const tracker = this.lockouts.get(lockKey);
    if (tracker !== undefined && nowMs < tracker.lockedUntilMs) {
      this.auditLog.record({
        actorId: cleanName || 'unknown',
        actorRole: 'SYSTEM',
        action: 'AUTH_LOGIN',
        resource: 'session',
        result: 'DENY',
        reason: 'Account/IP temporarily locked due to brute-force attempts',
        correlationId: params.correlationId,
        metadata: { ip: params.ip },
      });
      throw new RateLimitError(
        'Too many failed login attempts; account temporarily locked',
        { retryAfterSeconds: Math.ceil((tracker.lockedUntilMs - nowMs) / 1000) },
        params.correlationId,
      );
    }

    const user = this.usersByUsername.get(cleanName);
    const hashToCheck = user !== undefined ? user.passwordHash : DUMMY_ARGON2_HASH;
    const validPwd = verifyPasswordArgon2id(params.password, hashToCheck);

    if (user === undefined || user.disabled || !validPwd) {
      this.failedLoginCount += 1;
      const nextFailures = (tracker?.failures ?? 0) + 1;
      const lockedUntilMs =
        nextFailures >= this.maxFailedAttempts ? nowMs + this.lockoutMs : 0;
      this.lockouts.set(lockKey, { failures: nextFailures, lockedUntilMs });

      this.auditLog.record({
        actorId: cleanName || 'unknown',
        actorRole: 'SYSTEM',
        action: 'AUTH_LOGIN',
        resource: 'session',
        result: 'DENY',
        reason: user?.disabled ? 'User disabled' : 'Invalid credentials',
        correlationId: params.correlationId,
        metadata: { ip: params.ip, consecutiveFailures: nextFailures },
      });

      throw new AuthenticationError('Invalid username or password', params.correlationId);
    }

    this.lockouts.delete(lockKey);
    const created = this.sessions.createSession(
      { userId: user.userId, username: user.username, role: user.role },
      nowMs,
    );

    this.auditLog.record({
      actorId: user.userId,
      actorRole: user.role,
      action: 'AUTH_LOGIN',
      resource: `session:${created.session.sessionId}`,
      result: 'ALLOW',
      reason: 'Authenticated via Argon2id',
      correlationId: params.correlationId,
      metadata: { ip: params.ip },
    });

    return created;
  }

  public authenticateToken(rawToken: string, nowMs = Date.now()): SessionRecord | null {
    return this.sessions.validateSession(rawToken, nowMs);
  }

  public logout(rawToken: string, correlationId: string): boolean {
    const existing = this.sessions.validateSession(rawToken, Date.now());
    const revoked = this.sessions.revokeByToken(rawToken);
    if (revoked) {
      this.auditLog.record({
        actorId: existing?.userId ?? 'unknown',
        actorRole: existing?.role ?? 'SYSTEM',
        action: 'AUTH_LOGOUT',
        resource: `session:${existing?.sessionId ?? 'unknown'}`,
        result: 'INFO',
        reason: 'User logged out and session revoked',
        correlationId,
      });
    }
    return revoked;
  }

  public revokeSessionById(
    sessionId: string,
    actor: { actorId: string; actorRole: UserRole; correlationId: string },
  ): boolean {
    if (actor.actorRole !== 'Administrator') {
      throw new AuthorizationError('Only Administrators may revoke sessions', actor.correlationId);
    }
    const revoked = this.sessions.revokeById(sessionId);
    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'SESSION_REVOKE',
      resource: `session:${sessionId}`,
      result: revoked ? 'ALLOW' : 'INFO',
      reason: revoked ? 'Session revoked by Administrator' : 'Session not found',
      correlationId: actor.correlationId,
    });
    return revoked;
  }

  public updateUserRole(
    userId: string,
    newRole: UserRole,
    actor: { actorId: string; actorRole: UserRole; correlationId: string },
  ): PublicUserView {
    if (actor.actorRole !== 'Administrator') {
      throw new AuthorizationError('Only Administrators may change user roles', actor.correlationId);
    }
    const user = this.usersById.get(userId);
    if (user === undefined) {
      throw new ValidationError('User not found', undefined, actor.correlationId);
    }
    const oldRole = user.role;
    user.role = newRole;
    this.sessions.revokeAllForUser(userId);

    this.auditLog.record({
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'ROLE_CHANGE',
      resource: `user:${user.username}`,
      result: 'ALLOW',
      reason: `Changed role ${oldRole} -> ${newRole}; active sessions revoked`,
      correlationId: actor.correlationId,
    });

    return this.toPublicUser(user);
  }

  public listUsers(): PublicUserView[] {
    return Array.from(this.usersById.values()).map((u) => this.toPublicUser(u));
  }

  public listActiveSessions(nowMs = Date.now()): PublicSessionView[] {
    return this.sessions.listActiveSessions(nowMs);
  }

  public getFailedLoginCount(): number {
    return this.failedLoginCount;
  }

  private bootstrapFromConfig(config: AppConfig): void {
    const sysActor = { actorId: 'SYSTEM', actorRole: 'SYSTEM' as const, correlationId: 'bootstrap' };
    const entries: Array<{ username: string; password: string | undefined; role: UserRole }> = [
      { username: config.bootstrapUsers.adminUsername, password: config.bootstrapUsers.adminPassword, role: 'Administrator' },
      { username: config.bootstrapUsers.operatorUsername, password: config.bootstrapUsers.operatorPassword, role: 'Operator' },
      { username: config.bootstrapUsers.analystUsername, password: config.bootstrapUsers.analystPassword, role: 'Analyst' },
      { username: config.bootstrapUsers.viewerUsername, password: config.bootstrapUsers.viewerPassword, role: 'Viewer' },
    ];
    for (const entry of entries) {
      if (entry.password !== undefined) {
        this.createUser(entry.username, entry.password, entry.role, sysActor);
      }
    }
  }

  private toPublicUser(user: StoredUser): PublicUserView {
    return {
      userId: user.userId,
      username: user.username,
      role: user.role,
      disabled: user.disabled,
    };
  }
}

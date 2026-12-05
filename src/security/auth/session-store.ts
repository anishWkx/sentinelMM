import crypto from 'node:crypto';
import type { UserRole } from '../../core/types';

export interface SessionRecord {
  readonly sessionId: string;
  readonly tokenHash: string;
  readonly csrfToken: string;
  readonly userId: string;
  readonly username: string;
  readonly role: UserRole;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  lastActivityAtMs: number;
  revoked: boolean;
}

export interface PublicSessionView {
  readonly sessionId: string;
  readonly userId: string;
  readonly username: string;
  readonly role: UserRole;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly lastActivityAtMs: number;
  readonly revoked: boolean;
}

export interface CreatedSession {
  readonly rawToken: string;
  readonly csrfToken: string;
  readonly session: PublicSessionView;
}

/**
 * Server-side opaque CSPRNG session store. Raw session tokens are never stored
 * directly (only SHA-256 hashes), supporting immediate revocation and idle expiry.
 */
export class SessionStore {
  private readonly sessionsByHash = new Map<string, SessionRecord>();
  private readonly sessionHashById = new Map<string, string>();
  private readonly ttlMs: number;
  private readonly idleTimeoutMs: number;

  public constructor(ttlSeconds: number, idleTimeoutSeconds: number) {
    this.ttlMs = ttlSeconds * 1000;
    this.idleTimeoutMs = idleTimeoutSeconds * 1000;
  }

  public createSession(
    user: { userId: string; username: string; role: UserRole },
    nowMs: number,
  ): CreatedSession {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = this.hashToken(rawToken);
    const csrfToken = crypto.randomBytes(24).toString('base64url');
    const sessionId = crypto.randomUUID();

    const record: SessionRecord = {
      sessionId,
      tokenHash,
      csrfToken,
      userId: user.userId,
      username: user.username,
      role: user.role,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
      lastActivityAtMs: nowMs,
      revoked: false,
    };

    this.sessionsByHash.set(tokenHash, record);
    this.sessionHashById.set(sessionId, tokenHash);

    return {
      rawToken,
      csrfToken,
      session: this.toPublicView(record),
    };
  }

  public validateSession(rawToken: string, nowMs: number): SessionRecord | null {
    if (typeof rawToken !== 'string' || rawToken.length < 16) {
      return null;
    }
    const tokenHash = this.hashToken(rawToken);
    const record = this.sessionsByHash.get(tokenHash);
    if (record === undefined) {
      return null;
    }
    if (record.revoked) {
      return null;
    }
    if (nowMs >= record.expiresAtMs || nowMs - record.lastActivityAtMs >= this.idleTimeoutMs) {
      record.revoked = true;
      return null;
    }
    record.lastActivityAtMs = nowMs;
    return record;
  }

  public revokeByToken(rawToken: string): boolean {
    const tokenHash = this.hashToken(rawToken);
    const record = this.sessionsByHash.get(tokenHash);
    if (record === undefined) {
      return false;
    }
    record.revoked = true;
    return true;
  }

  public revokeById(sessionId: string): boolean {
    const tokenHash = this.sessionHashById.get(sessionId);
    if (tokenHash === undefined) {
      return false;
    }
    const record = this.sessionsByHash.get(tokenHash);
    if (record === undefined) {
      return false;
    }
    record.revoked = true;
    return true;
  }

  public revokeAllForUser(userId: string): number {
    let count = 0;
    for (const record of this.sessionsByHash.values()) {
      if (record.userId === userId && !record.revoked) {
        record.revoked = true;
        count += 1;
      }
    }
    return count;
  }

  public listActiveSessions(nowMs: number): PublicSessionView[] {
    const active: PublicSessionView[] = [];
    for (const record of this.sessionsByHash.values()) {
      if (
        !record.revoked &&
        nowMs < record.expiresAtMs &&
        nowMs - record.lastActivityAtMs < this.idleTimeoutMs
      ) {
        active.push(this.toPublicView(record));
      }
    }
    return active;
  }

  public purgeExpired(nowMs: number): number {
    let purged = 0;
    for (const [hash, record] of this.sessionsByHash.entries()) {
      if (
        record.revoked ||
        nowMs >= record.expiresAtMs ||
        nowMs - record.lastActivityAtMs >= this.idleTimeoutMs
      ) {
        this.sessionsByHash.delete(hash);
        this.sessionHashById.delete(record.sessionId);
        purged += 1;
      }
    }
    return purged;
  }

  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  private toPublicView(record: SessionRecord): PublicSessionView {
    return {
      sessionId: record.sessionId,
      userId: record.userId,
      username: record.username,
      role: record.role,
      createdAtMs: record.createdAtMs,
      expiresAtMs: record.expiresAtMs,
      lastActivityAtMs: record.lastActivityAtMs,
      revoked: record.revoked,
    };
  }
}

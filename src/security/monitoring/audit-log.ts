import crypto from 'node:crypto';
import { redactSensitiveData } from '../../core/logger';
import type { AuditEvent, UserRole } from '../../core/types';

export interface RecordAuditInput {
  readonly actorId: string;
  readonly actorRole: UserRole | 'SYSTEM';
  readonly action: string;
  readonly resource: string;
  readonly result: 'ALLOW' | 'DENY' | 'INFO' | 'ERROR';
  readonly reason: string;
  readonly correlationId: string;
  readonly metadata?: Record<string, unknown>;
}

const GENESIS_HASH = '0'.repeat(64);

/**
 * Application-level append-only, HMAC-SHA256 hash-chained audit ledger.
 * Note: Provides tamper-evidence within the application memory/export lifecycle;
 * not a hardware WORM or external immutable storage guarantee.
 */
export class AuditLog {
  private readonly hmacKey: string;
  private readonly maxEntries: number;
  private readonly entries: AuditEvent[] = [];
  private seq = 0;
  private headHash = GENESIS_HASH;
  private anchorHash = GENESIS_HASH;

  public constructor(hmacKey: string, maxEntries = 10_000) {
    this.hmacKey = hmacKey;
    this.maxEntries = Math.max(100, maxEntries);
  }

  public record(input: RecordAuditInput): AuditEvent {
    this.seq += 1;
    const timestamp = new Date().toISOString();
    const safeMeta =
      input.metadata !== undefined
        ? (redactSensitiveData(input.metadata) as Record<string, unknown>)
        : undefined;

    const prevHash = this.headHash;
    const payloadToSign = JSON.stringify({
      seq: this.seq,
      timestamp,
      actorId: input.actorId,
      actorRole: input.actorRole,
      action: input.action,
      resource: input.resource,
      result: input.result,
      reason: input.reason,
      correlationId: input.correlationId,
      metadata: safeMeta ?? null,
      prevHash,
    });

    const hash = crypto
      .createHmac('sha256', this.hmacKey)
      .update(payloadToSign)
      .digest('hex');

    const event: AuditEvent = Object.freeze({
      seq: this.seq,
      timestamp,
      actorId: input.actorId,
      actorRole: input.actorRole,
      action: input.action,
      resource: input.resource,
      result: input.result,
      reason: input.reason,
      correlationId: input.correlationId,
      ...(safeMeta !== undefined ? { metadata: Object.freeze(safeMeta) } : {}),
      prevHash,
      hash,
    });

    this.headHash = hash;
    this.entries.push(event);

    if (this.entries.length > this.maxEntries) {
      const evicted = this.entries.shift();
      if (evicted !== undefined) {
        this.anchorHash = evicted.hash;
      }
    }

    return event;
  }

  public getRecent(limit = 100): readonly AuditEvent[] {
    const safeLimit = Math.max(1, Math.min(1000, limit));
    return this.entries.slice(-safeLimit).reverse();
  }

  public getCount(): number {
    return this.entries.length;
  }

  public verifyChain(): { valid: boolean; brokenAtSeq?: number } {
    let expectedPrev = this.anchorHash;
    for (const entry of this.entries) {
      if (entry.prevHash !== expectedPrev) {
        return { valid: false, brokenAtSeq: entry.seq };
      }
      const payloadToSign = JSON.stringify({
        seq: entry.seq,
        timestamp: entry.timestamp,
        actorId: entry.actorId,
        actorRole: entry.actorRole,
        action: entry.action,
        resource: entry.resource,
        result: entry.result,
        reason: entry.reason,
        correlationId: entry.correlationId,
        metadata: entry.metadata ?? null,
        prevHash: entry.prevHash,
      });
      const expectedHash = crypto
        .createHmac('sha256', this.hmacKey)
        .update(payloadToSign)
        .digest('hex');
      if (entry.hash !== expectedHash) {
        return { valid: false, brokenAtSeq: entry.seq };
      }
      expectedPrev = entry.hash;
    }
    return { valid: true };
  }
}

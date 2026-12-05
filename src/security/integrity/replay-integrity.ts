import crypto from 'node:crypto';
import { ValidationError } from '../../core/errors';

export interface SignedReplayEnvelope<T> {
  readonly schemaVersion: 1;
  readonly payload: T;
  readonly hmacSha256: string;
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

export function signReplayPayload<T>(payload: T, hmacKey: string): SignedReplayEnvelope<T> {
  const canonical = canonicalStringify(payload);
  const hmacSha256 = crypto.createHmac('sha256', hmacKey).update(canonical).digest('hex');
  return {
    schemaVersion: 1,
    payload,
    hmacSha256,
  };
}

export function verifyReplayPayload<T>(
  envelope: SignedReplayEnvelope<T>,
  hmacKey: string,
): T {
  if (
    typeof envelope !== 'object' ||
    envelope === null ||
    envelope.schemaVersion !== 1 ||
    typeof envelope.hmacSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(envelope.hmacSha256)
  ) {
    throw new ValidationError('Invalid signed replay envelope structure');
  }

  const canonical = canonicalStringify(envelope.payload);
  const expected = crypto.createHmac('sha256', hmacKey).update(canonical).digest('hex');

  const actualBuf = Buffer.from(envelope.hmacSha256, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    throw new ValidationError('Replay integrity check failed: signature mismatch');
  }

  return envelope.payload;
}

import crypto from 'node:crypto';

const ARGON2_MEMORY_KIB = 65_536;
const ARGON2_PASSES = 3;
const ARGON2_PARALLELISM = 1;
const ARGON2_TAG_LENGTH = 32;

/**
 * Hashes a plaintext password using Node 24 native Argon2id with a 16-byte CSPRNG salt.
 */
export function hashPasswordArgon2id(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.argon2Sync('argon2id', {
    message: password,
    nonce: salt,
    parallelism: ARGON2_PARALLELISM,
    tagLength: ARGON2_TAG_LENGTH,
    memory: ARGON2_MEMORY_KIB,
    passes: ARGON2_PASSES,
  });
  return `$argon2id$m=${ARGON2_MEMORY_KIB},t=${ARGON2_PASSES},p=${ARGON2_PARALLELISM}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function verifyPasswordArgon2id(password: string, encodedHash: string): boolean {
  const parts = encodedHash.split('$');
  if (parts.length !== 5 || parts[1] !== 'argon2id') {
    return false;
  }
  const paramStr = parts[2];
  const saltB64 = parts[3];
  const hashB64 = parts[4];
  if (paramStr === undefined || saltB64 === undefined || hashB64 === undefined) {
    return false;
  }

  const mMatch = /m=(\d+)/.exec(paramStr);
  const tMatch = /t=(\d+)/.exec(paramStr);
  const pMatch = /p=(\d+)/.exec(paramStr);
  if (mMatch === null || tMatch === null || pMatch === null) {
    return false;
  }

  const memory = Number(mMatch[1]);
  const passes = Number(tMatch[1]);
  const parallelism = Number(pMatch[1]);

  if (!Number.isSafeInteger(memory) || !Number.isSafeInteger(passes) || !Number.isSafeInteger(parallelism)) {
    return false;
  }

  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(hashB64, 'base64');
  if (expected.length === 0) {
    return false;
  }

  const actual = crypto.argon2Sync('argon2id', {
    message: password,
    nonce: salt,
    parallelism,
    tagLength: expected.length,
    memory,
    passes,
  });

  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Precomputed dummy hash to equalize timing when a login username does not exist.
export const DUMMY_ARGON2_HASH = hashPasswordArgon2id('sentinel-dummy-constant-time-pad');

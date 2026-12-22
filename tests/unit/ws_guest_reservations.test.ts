import { EventEmitter } from 'node:events';
import type { Server, Socket } from 'socket.io';
import { parseAppConfig } from '../../src/core';
import { AuditLog, AuthService, configureSocketSecurity } from '../../src/security';

type MiddlewareFn = (socket: Socket, next: (err?: Error) => void) => void;

class MockSocket extends EventEmitter {
  public readonly id: string;
  public readonly conn = new EventEmitter();
  public readonly handshake: {
    auth: Record<string, unknown>;
    headers: { cookie?: string };
  };
  public readonly data: Record<string, unknown> = {};
  public cleanupCalls = 0;

  public constructor(id: string, opts: { cookie?: string; auth?: Record<string, unknown> } = {}) {
    super();
    this.id = id;
    this.handshake = {
      auth: opts.auth ?? {},
      headers: opts.cookie !== undefined ? { cookie: opts.cookie } : {},
    };
  }

  public _cleanup(): void {
    this.cleanupCalls += 1;
  }
}

function createHarness(maxConnections: number, maxGuestConnections: number) {
  const config = parseAppConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    BOOTSTRAP_OPERATOR_PASSWORD: 'OperatorPassword!1234',
  });
  const auditLog = new AuditLog(config.auditHmacKey);
  const authService = new AuthService(config, auditLog);
  const middlewares: MiddlewareFn[] = [];
  const ioMock = {
    engine: { clientsCount: 0 },
    use: (fn: MiddlewareFn) => {
      middlewares.push(fn);
    },
  } as unknown as Server;

  configureSocketSecurity(ioMock, authService, auditLog, {
    allowGuest: true,
    maxConnections,
    maxGuestConnections,
  });

  const runHandshake = (sock: MockSocket): Error | undefined => {
    let errResult: Error | undefined;
    middlewares[0]!(sock as unknown as Socket, (err?: Error) => {
      errResult = err;
    });
    return errResult;
  };

  return { authService, ioMock, runHandshake };
}

describe('WebSocket guest reservation lifecycle', () => {
  test('reserves synchronously across pending handshakes before connection/room join', () => {
    const { runHandshake } = createHarness(10, 3);
    const sockets = Array.from({ length: 10 }, (_, i) => new MockSocket(`g-${i}`, { auth: { mode: 'guest' } }));
    const results = sockets.map((s) => runHandshake(s));

    const admitted = results.filter((e) => e === undefined);
    const rejected = results.filter((e) => e !== undefined);
    expect(admitted).toHaveLength(3);
    expect(rejected).toHaveLength(7);
    for (const err of rejected) {
      expect(err?.message).toContain('Guest WebSocket connection capacity reached');
    }

    // Releasing via pre-connect `_cleanup()` (no disconnect emitted) frees the slot.
    sockets[0]!._cleanup();
    expect(runHandshake(new MockSocket('g-replacement', { auth: { mode: 'guest' } }))).toBeUndefined();
    expect(runHandshake(new MockSocket('g-over', { auth: { mode: 'guest' } }))?.message).toContain(
      'Guest WebSocket connection capacity reached',
    );
  });

  test('repeated cleanup/disconnect/close events never double-decrement or underflow', () => {
    const { runHandshake } = createHarness(10, 2);
    const first = new MockSocket('g-1', { auth: { mode: 'guest' } });
    expect(runHandshake(first)).toBeUndefined();

    // Trigger every cleanup path multiple times on the same socket.
    first.emit('disconnect', 'client namespace disconnect');
    first.emit('disconnect', 'transport close');
    first.conn.emit('close');
    first.conn.emit('close');
    first._cleanup();
    first._cleanup();

    // Capacity MUST remain strictly 2 (never 3 or higher from underflow).
    expect(runHandshake(new MockSocket('g-2', { auth: { mode: 'guest' } }))).toBeUndefined();
    expect(runHandshake(new MockSocket('g-3', { auth: { mode: 'guest' } }))).toBeUndefined();
    expect(runHandshake(new MockSocket('g-4', { auth: { mode: 'guest' } }))?.message).toContain(
      'Guest WebSocket connection capacity reached',
    );
  });

  test('authenticated connect/disconnect does not affect guest reservation count and works when guest cap is full', () => {
    const { authService, runHandshake } = createHarness(4, 1);
    const guest1 = new MockSocket('g-1', { auth: { mode: 'guest' } });
    expect(runHandshake(guest1)).toBeUndefined();

    // Guest cap is full -> second guest rejected.
    expect(runHandshake(new MockSocket('g-2', { auth: { mode: 'guest' } }))?.message).toContain(
      'Guest WebSocket connection capacity reached',
    );

    // Authenticated socket still admitted and disconnecting it does NOT release guest capacity.
    const session = authService.login({
      username: 'operator',
      password: 'OperatorPassword!1234',
      ip: '127.0.0.1',
      correlationId: 'ws-resv-auth',
    });
    const authSock = new MockSocket('a-1', { cookie: `sentinel_sid=${session.rawToken}` });
    expect(runHandshake(authSock)).toBeUndefined();
    authSock.emit('disconnect', 'client namespace disconnect');
    authSock.conn.emit('close');
    authSock._cleanup();

    expect(runHandshake(new MockSocket('g-3', { auth: { mode: 'guest' } }))?.message).toContain(
      'Guest WebSocket connection capacity reached',
    );
  });

  test('releases reservation when downstream next() throws synchronously', () => {
    const config = parseAppConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    const auditLog = new AuditLog(config.auditHmacKey);
    const authService = new AuthService(config, auditLog);
    const middlewares: MiddlewareFn[] = [];
    const ioMock = {
      engine: { clientsCount: 0 },
      use: (fn: MiddlewareFn) => {
        middlewares.push(fn);
      },
    } as unknown as Server;

    configureSocketSecurity(ioMock, authService, auditLog, {
      allowGuest: true,
      maxConnections: 3,
      maxGuestConnections: 1,
    });

    const failing = new MockSocket('g-throw', { auth: { mode: 'guest' } });
    expect(() =>
      middlewares[0]!(failing as unknown as Socket, () => {
        throw new Error('sync next failure');
      }),
    ).toThrow('sync next failure');

    // Reservation must have been released on throw.
    let nextErr: Error | undefined = new Error('not called');
    middlewares[0]!(
      new MockSocket('g-after', { auth: { mode: 'guest' } }) as unknown as Socket,
      (err?: Error) => {
        nextErr = err;
      },
    );
    expect(nextErr).toBeUndefined();
  });
});

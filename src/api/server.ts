import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import {
  ProtectedRiskConfigSchema,
  StrategyConfigSchema,
} from '../core/config';
import { toPublicError } from '../core/errors';
import { getPermissionsForRole, hasPermission } from '../security/policies/rbac';
import {
  SESSION_COOKIE_NAME,
  correlationMiddleware,
  createApiRateLimiter,
  createCorsMiddleware,
  createHelmetMiddleware,
  getAllowedOrigins,
  optionalAuth,
  rejectParameterPollution,
  requireAuth,
  requirePermission,
  sanitizedErrorHandler,
  validateBody,
  type AuthenticatedRequest,
} from '../security/middleware/http-security';
import {
  AUTH_TELEMETRY_ROOM,
  GUEST_TELEMETRY_ROOM,
  configureSocketSecurity,
  validateSocketAction,
  type AuthenticatedSocket,
} from '../security/middleware/ws-security';
import { ScenarioTypeSchema, SimulationConfigSchema } from '../simulation/scenarios';
import type { EngineRuntime } from './engine-runtime';

const LoginBodySchema = z
  .object({
    username: z.string().min(1).max(64),
    password: z.string().min(1).max(256),
  })
  .strict();

const KillSwitchActivateSchema = z
  .object({
    reason: z.string().min(3).max(200),
  })
  .strict();

const KillSwitchResetSchema = z
  .object({
    confirmation: z.string().min(1).max(64),
  })
  .strict();

const BenchmarkRunSchema = z
  .object({
    scenario: ScenarioTypeSchema.optional(),
    stepsPerRun: z.number().int().min(50).max(500).optional(),
    sampleSplit: z.enum(['IN_SAMPLE', 'OUT_OF_SAMPLE']).optional(),
  })
  .strict();

const RoleUpdateSchema = z
  .object({
    role: z.enum(['Administrator', 'Operator', 'Analyst', 'Viewer']),
  })
  .strict();

const WsSimActionSchema = z
  .object({
    action: z.enum(['START', 'STOP', 'RESET']),
    config: SimulationConfigSchema.partial().optional(),
  })
  .strict();

export interface CreatedServer {
  readonly app: Express;
  readonly httpServer: http.Server;
  readonly io: SocketIOServer;
  close(): Promise<void>;
}

export function createSentinelServer(runtime: EngineRuntime): CreatedServer {
  const { config, authService, auditLog } = runtime;
  const app = express();

  app.disable('x-powered-by');
  app.use(correlationMiddleware);
  app.use(createHelmetMiddleware());
  app.use(createCorsMiddleware(config));
  app.use(cookieParser());
  const defaultJsonParser = express.json({ limit: config.requestBodyLimit });
  const replayJsonParser = express.json({ limit: '5mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/engine/replay/verify') {
      replayJsonParser(req, res, next);
      return;
    }
    defaultJsonParser(req, res, next);
  });
  app.use(rejectParameterPollution);
  app.use('/api', createApiRateLimiter(config));

  const cookieOptions = {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: config.nodeEnv === 'production',
    path: '/',
    maxAge: config.sessionTtlSeconds * 1000,
  };

  // Public health endpoint (non-sensitive operational metadata only)
  app.get('/api/health', (_req, res) => {
    const overview = runtime.getOverviewPayload();
    res.json({
      status: 'OK',
      service: 'sentinel-mm',
      version: '0.1.0',
      mode: overview.mode,
      runStatus: overview.runStatus,
      killSwitchActive: overview.killSwitch.active,
      timestamp: new Date().toISOString(),
    });
  });

  // Authentication endpoints
  app.post('/api/auth/login', validateBody(LoginBodySchema), (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const body = req.body as z.infer<typeof LoginBodySchema>;
      const created = authService.login({
        username: body.username,
        password: body.password,
        ip: req.ip ?? 'unknown',
        correlationId: authReq.correlationId,
      });

      res.cookie(SESSION_COOKIE_NAME, created.rawToken, cookieOptions);
      res.json({
        user: {
          userId: created.session.userId,
          username: created.session.username,
          role: created.session.role,
        },
        permissions: getPermissionsForRole(created.session.role),
        csrfToken: created.csrfToken,
        expiresAtMs: created.session.expiresAtMs,
      });
    } catch (err) {
      next(err);
    }
  });

  const authGate = requireAuth(authService, auditLog);

  app.post('/api/auth/logout', authGate, (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const rawToken = typeof cookies?.[SESSION_COOKIE_NAME] === 'string'
      ? (cookies[SESSION_COOKIE_NAME] as string)
      : '';
    authService.logout(rawToken, authReq.correlationId);
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/auth/me', authGate, (req, res) => {
    const session = (req as AuthenticatedRequest).session!;
    res.json({
      user: {
        userId: session.userId,
        username: session.username,
        role: session.role,
      },
      permissions: getPermissionsForRole(session.role),
      csrfToken: session.csrfToken,
      expiresAtMs: session.expiresAtMs,
    });
  });

  // Public read-only demo engine endpoints (sanitized, explicitly allowlisted payloads).
  // Protected replay, audit, security, user, and all state-changing endpoints stay behind authGate.
  app.get('/api/engine/overview', optionalAuth(authService), (req, res) => {
    const session = (req as AuthenticatedRequest).session;
    if (session !== undefined && hasPermission(session.role, 'system:read')) {
      res.json(runtime.getOverviewPayload());
      return;
    }
    res.json(runtime.getPublicOverviewPayload());
  });

  app.get('/api/engine/orders', optionalAuth(authService), (req, res) => {
    const session = (req as AuthenticatedRequest).session;
    if (session !== undefined && hasPermission(session.role, 'system:read')) {
      const full = runtime.getFullLatestResult();
      res.json({
        orders: full.orders,
        fillMetrics: full.fillMetrics,
      });
      return;
    }
    res.json(runtime.getPublicOrdersPayload());
  });

  app.get('/api/engine/decisions', optionalAuth(authService), (req, res) => {
    const session = (req as AuthenticatedRequest).session;
    if (session !== undefined && hasPermission(session.role, 'analytics:read')) {
      const full = runtime.getFullLatestResult();
      res.json({
        decisions: full.recentDecisions,
      });
      return;
    }
    res.json(runtime.getPublicDecisionsPayload());
  });

  // Protected replay endpoints (signed bundle includes latent fundamental path & HMAC signature)
  app.get('/api/engine/replay', authGate, requirePermission('analytics:read', auditLog), (_req, res) => {
    const full = runtime.getFullLatestResult();
    res.json({
      signedReplay: full.signedReplay ?? null,
    });
  });

  app.post('/api/engine/replay/verify', authGate, requirePermission('analytics:read', auditLog), (req, res, next) => {
    try {
      const report = runtime.verifyReplay(req.body);
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  // Simulation controls
  app.post(
    '/api/simulation/run',
    authGate,
    requirePermission('simulation:control', auditLog),
    validateBody(SimulationConfigSchema.partial()),
    (req, res, next) => {
      try {
        const authReq = req as AuthenticatedRequest;
        const session = authReq.session!;
        const result = runtime.runBatchSimulation(req.body, {
          actorId: session.userId,
          actorRole: session.role,
          correlationId: authReq.correlationId,
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/simulation/start',
    authGate,
    requirePermission('simulation:control', auditLog),
    validateBody(SimulationConfigSchema.partial()),
    (req, res, next) => {
      try {
        const authReq = req as AuthenticatedRequest;
        const session = authReq.session!;
        const result = runtime.startLivePlayback(req.body, {
          actorId: session.userId,
          actorRole: session.role,
          correlationId: authReq.correlationId,
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  app.post('/api/simulation/stop', authGate, requirePermission('simulation:control', auditLog), (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const session = authReq.session!;
    res.json(
      runtime.stopLivePlayback({
        actorId: session.userId,
        actorRole: session.role,
        correlationId: authReq.correlationId,
      }),
    );
  });

  app.post('/api/simulation/reset', authGate, requirePermission('simulation:control', auditLog), (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const session = authReq.session!;
    res.json(
      runtime.resetSimulation({
        actorId: session.userId,
        actorRole: session.role,
        correlationId: authReq.correlationId,
      }),
    );
  });

  // Benchmarks (latest aggregate stats are sanitized for guests; authenticated analytics:read keeps full report)
  app.get('/api/benchmarks/latest', optionalAuth(authService), (req, res) => {
    const session = (req as AuthenticatedRequest).session;
    if (session !== undefined && hasPermission(session.role, 'analytics:read')) {
      res.json({ report: runtime.getLatestBenchmark() });
      return;
    }
    res.json({ report: runtime.getPublicLatestBenchmark() });
  });

  app.post(
    '/api/benchmarks/run',
    authGate,
    requirePermission('simulation:control', auditLog),
    validateBody(BenchmarkRunSchema),
    (req, res, next) => {
      try {
        const authReq = req as AuthenticatedRequest;
        const session = authReq.session!;
        const body = req.body as z.infer<typeof BenchmarkRunSchema>;
        const report = runtime.runBenchmarks(
          {
            ...(body.scenario !== undefined ? { scenario: body.scenario } : {}),
            ...(body.stepsPerRun !== undefined ? { stepsPerRun: body.stepsPerRun } : {}),
            ...(body.sampleSplit !== undefined ? { sampleSplit: body.sampleSplit } : {}),
          },
          {
            actorId: session.userId,
            actorRole: session.role,
            correlationId: authReq.correlationId,
          },
        );
        res.json({ report });
      } catch (err) {
        next(err);
      }
    },
  );

  // Configuration endpoints (strictly separated strategy vs protected risk)
  app.put(
    '/api/config/strategy',
    authGate,
    requirePermission('strategy:configure', auditLog),
    validateBody(StrategyConfigSchema),
    (req, res) => {
      const authReq = req as AuthenticatedRequest;
      const session = authReq.session!;
      const updated = runtime.updateStrategyConfig(req.body, {
        actorId: session.userId,
        actorRole: session.role,
        correlationId: authReq.correlationId,
      });
      res.json({ strategyConfig: updated });
    },
  );

  app.put(
    '/api/config/risk',
    authGate,
    requirePermission('risk:configure', auditLog),
    validateBody(ProtectedRiskConfigSchema),
    (req, res, next) => {
      try {
        const authReq = req as AuthenticatedRequest;
        const session = authReq.session!;
        const updated = runtime.updateRiskConfig(req.body, {
          actorId: session.userId,
          actorRole: session.role,
          correlationId: authReq.correlationId,
        });
        res.json({ riskConfig: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  // Kill switch endpoints
  app.post(
    '/api/risk/kill-switch/activate',
    authGate,
    requirePermission('killswitch:activate', auditLog),
    validateBody(KillSwitchActivateSchema),
    (req, res) => {
      const authReq = req as AuthenticatedRequest;
      const session = authReq.session!;
      const body = req.body as z.infer<typeof KillSwitchActivateSchema>;
      const snap = runtime.activateKillSwitch(body.reason, {
        actorId: session.userId,
        actorRole: session.role,
        correlationId: authReq.correlationId,
      });
      res.json({ killSwitch: snap });
    },
  );

  app.post(
    '/api/risk/kill-switch/reset',
    authGate,
    requirePermission('killswitch:reset', auditLog),
    validateBody(KillSwitchResetSchema),
    (req, res, next) => {
      try {
        const authReq = req as AuthenticatedRequest;
        const session = authReq.session!;
        const body = req.body as z.infer<typeof KillSwitchResetSchema>;
        const snap = runtime.resetKillSwitch(body.confirmation, {
          actorId: session.userId,
          actorRole: session.role,
          correlationId: authReq.correlationId,
        });
        res.json({ killSwitch: snap });
      } catch (err) {
        next(err);
      }
    },
  );

  // Security & Failure Lab endpoints
  app.get('/api/security/status', authGate, requirePermission('security:read', auditLog), (_req, res) => {
    const overview = runtime.getOverviewPayload();
    res.json({
      authHealth: 'OPERATIONAL',
      failedLoginAttempts: authService.getFailedLoginCount(),
      activeSessions: authService.listActiveSessions(),
      auditChainVerification: auditLog.verifyChain(),
      auditCount: auditLog.getCount(),
      recentAuditEvents: auditLog.getRecent(60),
      killSwitch: overview.killSwitch,
      riskGuardianHealthy: overview.result.riskStatus.healthy,
      latestFailureLab: runtime.getLatestFailureLab(),
    });
  });

  app.post('/api/security/failure-lab/run', authGate, requirePermission('failurelab:run', auditLog), (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const session = authReq.session!;
    const report = runtime.runFailureLab({
      actorId: session.userId,
      actorRole: session.role,
      correlationId: authReq.correlationId,
    });
    res.json({ report });
  });

  app.get('/api/security/users', authGate, requirePermission('users:manage', auditLog), (_req, res) => {
    res.json({ users: authService.listUsers() });
  });

  app.patch(
    '/api/security/users/:userId/role',
    authGate,
    requirePermission('users:manage', auditLog),
    validateBody(RoleUpdateSchema),
    (req, res, next) => {
      try {
        const authReq = req as AuthenticatedRequest;
        const session = authReq.session!;
        const body = req.body as z.infer<typeof RoleUpdateSchema>;
        const userId = String(req.params['userId'] ?? '');
        const updated = authService.updateUserRole(userId, body.role, {
          actorId: session.userId,
          actorRole: session.role,
          correlationId: authReq.correlationId,
        });
        res.json({ user: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/security/sessions/:sessionId/revoke',
    authGate,
    requirePermission('users:manage', auditLog),
    (req, res) => {
      const authReq = req as AuthenticatedRequest;
      const session = authReq.session!;
      const sessionId = String(req.params['sessionId'] ?? '');
      const revoked = authService.revokeSessionById(sessionId, {
        actorId: session.userId,
        actorRole: session.role,
        correlationId: authReq.correlationId,
      });
      res.json({ revoked });
    },
  );

  // Serve built frontend bundle when available (production / single-command mode)
  const frontendDist = path.resolve(process.cwd(), 'frontend', 'dist');
  if (fs.existsSync(path.join(frontendDist, 'index.html'))) {
    app.use(express.static(frontendDist));
    app.get(/^\/(?!api\/|socket\.io\/).*/, (_req, res) => {
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use(sanitizedErrorHandler);

  const httpServer = http.createServer(app);
  httpServer.requestTimeout = config.requestTimeoutMs;

  const allowedOrigins = Array.from(getAllowedOrigins(config));
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
    maxHttpBufferSize: 16_384,
  });

  const wsOpts = configureSocketSecurity(io, authService, auditLog, { allowGuest: true });

  const unsubscribe = runtime.onStateChange((payload) => {
    io.to(AUTH_TELEMETRY_ROOM).emit('engine:state', payload);
    io.to(GUEST_TELEMETRY_ROOM).emit('engine:state', runtime.toPublicOverviewPayload(payload));
  });

  io.on('connection', (socket) => {
    const authSock = socket as AuthenticatedSocket;
    if (authSock.data.isGuest === true) {
      void socket.join(GUEST_TELEMETRY_ROOM);
      socket.emit('engine:state', runtime.getPublicOverviewPayload());
    } else {
      void socket.join(AUTH_TELEMETRY_ROOM);
      socket.emit('engine:state', runtime.getOverviewPayload());
    }

    socket.on('simulation:command', (payload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const cmd = validateSocketAction({
          socket: authSock,
          authService,
          auditLog,
          permission: 'simulation:control',
          payload,
          schema: WsSimActionSchema,
          wsOptions: wsOpts,
          actionName: 'SIM_COMMAND',
        });
        const sess = authSock.data.session!;
        const actor = {
          actorId: sess.userId,
          actorRole: sess.role,
          correlationId: socket.id,
        };
        if (cmd.action === 'START') {
          runtime.startLivePlayback(cmd.config ?? {}, actor);
        } else if (cmd.action === 'STOP') {
          runtime.stopLivePlayback(actor);
        } else {
          runtime.resetSimulation(actor);
        }
        ack?.({ ok: true });
      } catch (err) {
        const pub = toPublicError(err, socket.id);
        ack?.({ ok: false, error: pub.error });
      }
    });
  });

  return {
    app,
    httpServer,
    io,
    close: async () => {
      unsubscribe();
      runtime.shutdown();
      await new Promise<void>((resolve) => {
        io.close(() => {
          httpServer.close(() => resolve());
        });
      });
    },
  };
}

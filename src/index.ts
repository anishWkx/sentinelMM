import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { StructuredLogger, parseAppConfig } from './core';
import { AuditLog, AuthService } from './security';
import { EngineRuntime, createSentinelServer } from './api';

dotenv.config({ quiet: true });

function bootstrapServer(): void {
  const rawEnv = { ...process.env };
  const config = parseAppConfig(rawEnv);
  const logger = new StructuredLogger('sentinel-mm', config.logLevel);
  const auditLog = new AuditLog(config.auditHmacKey);
  const authService = new AuthService(config, auditLog);

  // In non-production mode without configured bootstrap passwords, create one-time
  // CSPRNG demo credentials per process (never hardcoded constants) so operators
  // can sign in immediately after launching the one-command runner.
  if (config.nodeEnv !== 'production' && authService.listUsers().length === 0) {
    const devPasswords = {
      admin: crypto.randomBytes(12).toString('base64url'),
      operator: crypto.randomBytes(12).toString('base64url'),
      analyst: crypto.randomBytes(12).toString('base64url'),
      viewer: crypto.randomBytes(12).toString('base64url'),
    };
    const sys = { actorId: 'SYSTEM', actorRole: 'SYSTEM' as const, correlationId: 'dev-bootstrap' };
    authService.createUser('admin', devPasswords.admin, 'Administrator', sys);
    authService.createUser('operator', devPasswords.operator, 'Operator', sys);
    authService.createUser('analyst', devPasswords.analyst, 'Analyst', sys);
    authService.createUser('viewer', devPasswords.viewer, 'Viewer', sys);

    process.stdout.write(
      `[SentinelMM DEV] Ephemeral bootstrap credentials generated for this session:\n` +
        `  admin    : ${devPasswords.admin}\n` +
        `  operator : ${devPasswords.operator}\n` +
        `  analyst  : ${devPasswords.analyst}\n` +
        `  viewer   : ${devPasswords.viewer}\n`,
    );
  }

  const runtime = new EngineRuntime(config, logger, auditLog, authService);
  const server = createSentinelServer(runtime);

  server.httpServer.listen(config.port, config.host, () => {
    logger.info('SentinelMM server listening', {
      host: config.host,
      port: config.port,
      nodeEnv: config.nodeEnv,
      ephemeralSecrets: config.ephemeralSecretsGenerated,
    });
  });

  const gracefulShutdown = (signal: string): void => {
    logger.info('Shutting down gracefully', { signal });
    void server.close().then(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

if (require.main === module) {
  bootstrapServer();
}

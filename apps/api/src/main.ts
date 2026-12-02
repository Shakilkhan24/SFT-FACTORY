#!/usr/bin/env node
// The access-point API process.
//
//   FACTORY_APP_DATABASE_URL=postgresql://… FACTORY_ALLOWED_LOGINS=alice \
//     node apps/api/dist/main.js
//
// Configuration is read once and checked before anything starts. SIGTERM and
// SIGINT stop accepting connections, let in-flight requests finish within
// FACTORY_SHUTDOWN_GRACE_MS, then close the pool.
import { buildApp } from './app.js';
import { LOG_REDACT_PATHS, readConfig } from './config.js';
import { createPostgresApi } from './postgres/deps.js';

/** sysexits(3) EX_CONFIG: the process was started with a bad configuration. */
const EXIT_CONFIG = 78;

const loaded = readConfig(process.env);
if (!loaded.ok) {
  process.stderr.write(`api: invalid configuration\n${loaded.problems.map((p) => `  - ${p}`).join('\n')}\n`);
  process.exit(EXIT_CONFIG);
}
const config = loaded.config;

const postgres = createPostgresApi(config);
const app = await buildApp(postgres.deps, {
  logger: {
    level: config.logLevel,
    redact: { paths: [...LOG_REDACT_PATHS], censor: '[REDACTED]' },
  },
});

let stopping = false;
const stop = async (signal: string): Promise<void> => {
  if (stopping) {
    return;
  }
  stopping = true;
  app.log.info({ signal }, 'shutting down');
  const deadline = setTimeout(() => {
    app.log.error({ graceMs: config.shutdownGraceMs }, 'shutdown grace period exceeded; exiting');
    process.exit(1);
  }, config.shutdownGraceMs);
  deadline.unref();
  try {
    await app.close();
    await postgres.close();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, 'shutdown failed');
    process.exit(1);
  }
};

process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
process.on('unhandledRejection', (reason) => {
  app.log.fatal({ err: reason }, 'unhandled rejection');
  process.exit(1);
});

if (!(await postgres.ping())) {
  // Start anyway: /readyz reports 503 until the database answers, and an
  // orchestrator restarting the process would not make Postgres come back.
  app.log.warn('the database is not reachable yet; /readyz will report 503 until it is');
}

await app.listen({ host: config.host, port: config.port });

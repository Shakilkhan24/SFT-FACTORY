#!/usr/bin/env node
// The worker process.
//
//   FACTORY_APP_DATABASE_URL=postgresql://… FACTORY_PROJECTOR_DATABASE_URL=postgresql://… \
//     node apps/worker/dist/main.js
//
// SIGTERM and SIGINT stop scheduling new ticks, wait for the ticks in flight
// within FACTORY_SHUTDOWN_GRACE_MS, then close the pools.
import { hostname } from 'node:os';

import { systemClock } from '@factory/orchestrator';
import { createDatabase, destroyDatabase } from '@factory/store';
import { pino } from 'pino';

import { readWorkerConfig } from './config.js';
import { createHealthServer } from './health.js';
import { createWorker } from './worker.js';

/** sysexits(3) EX_CONFIG: the process was started with a bad configuration. */
const EXIT_CONFIG = 78;

const loaded = readWorkerConfig(process.env, `${hostname()}-${String(process.pid)}`);
if (!loaded.ok) {
  process.stderr.write(`worker: invalid configuration\n${loaded.problems.map((p) => `  - ${p}`).join('\n')}\n`);
  process.exit(EXIT_CONFIG);
}
const config = loaded.config;

const log = pino({
  level: config.logLevel,
  base: { service: 'worker', workerId: config.workerId },
  redact: { paths: ['*.password', '*.token', '*.secret', '*.authorization'], censor: '[REDACTED]' },
});

const projectorDb = createDatabase({
  connectionString: config.projectorDatabaseUrl,
  role: 'factory_projector',
  mode: config.roleMode,
  max: config.poolMax,
});
const appDb = createDatabase({
  connectionString: config.appDatabaseUrl,
  role: 'factory_app',
  mode: config.roleMode,
  max: config.poolMax,
});

const worker = createWorker({
  projectorDb,
  appDb,
  clock: systemClock,
  log,
  workerId: config.workerId,
  projectorIntervalMs: config.projectorIntervalMs,
  reaperIntervalMs: config.reaperIntervalMs,
});
const health = createHealthServer(worker);

let stopping = false;
const stop = async (signal: string): Promise<void> => {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'shutting down');
  const deadline = setTimeout(() => {
    log.error({ graceMs: config.shutdownGraceMs }, 'shutdown grace period exceeded; exiting');
    process.exit(1);
  }, config.shutdownGraceMs);
  deadline.unref();
  try {
    health.close();
    await worker.stop();
    await Promise.all([destroyDatabase(projectorDb), destroyDatabase(appDb)]);
    log.info('stopped');
    process.exit(0);
  } catch (error) {
    log.error({ err: error }, 'shutdown failed');
    process.exit(1);
  }
};

process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
process.on('unhandledRejection', (reason) => {
  log.fatal({ err: reason }, 'unhandled rejection');
  process.exit(1);
});

health.listen(config.healthPort, config.healthHost, () => {
  log.info({ host: config.healthHost, port: config.healthPort }, 'health endpoint listening');
});
worker.start();

// The worker process's configuration, read once from the environment at start.
// As with the API, a bad configuration stops the process with every problem
// named, before it touches the database.
import { z } from 'zod';

const integer = (fallback: number, minimum = 0) =>
  z
    .string()
    .regex(/^\d+$/, 'must be a non-negative integer')
    .transform(Number)
    .refine((value) => value >= minimum, `must be at least ${String(minimum)}`)
    .optional()
    .transform((value) => value ?? fallback);

const Environment = z
  .object({
    FACTORY_APP_DATABASE_URL: z.string().url('must be a postgresql:// URL'),
    // The projector writes projections as `factory_projector`, a role the app
    // role cannot assume. In `direct` mode that is a separate login, so it
    // needs its own URL; in `assume` mode one login switches role per pool.
    FACTORY_PROJECTOR_DATABASE_URL: z.string().url('must be a postgresql:// URL').optional(),
    FACTORY_DB_ROLE_MODE: z.enum(['direct', 'assume']).default('direct'),
    FACTORY_DB_POOL_MAX: integer(4, 1),
    FACTORY_WORKER_ID: z.string().min(1).optional(),
    FACTORY_PROJECTOR_INTERVAL_MS: integer(1_000, 50),
    FACTORY_REAPER_INTERVAL_MS: integer(5_000, 50),
    FACTORY_WORKER_HEALTH_HOST: z.string().default('127.0.0.1'),
    FACTORY_WORKER_HEALTH_PORT: integer(3002),
    FACTORY_SHUTDOWN_GRACE_MS: integer(10_000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  })
  .superRefine((env, context) => {
    if (env.FACTORY_DB_ROLE_MODE === 'direct' && env.FACTORY_PROJECTOR_DATABASE_URL === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['FACTORY_PROJECTOR_DATABASE_URL'],
        message: 'is required when FACTORY_DB_ROLE_MODE=direct (the projector logs in as factory_projector)',
      });
    }
  });

export interface WorkerConfig {
  readonly appDatabaseUrl: string;
  readonly projectorDatabaseUrl: string;
  readonly roleMode: 'direct' | 'assume';
  readonly poolMax: number;
  readonly workerId: string;
  readonly projectorIntervalMs: number;
  readonly reaperIntervalMs: number;
  readonly healthHost: string;
  readonly healthPort: number;
  readonly shutdownGraceMs: number;
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
}

export type WorkerConfigResult =
  | { readonly ok: true; readonly config: WorkerConfig }
  | { readonly ok: false; readonly problems: readonly string[] };

/**
 * Read the configuration. `defaultWorkerId` is injected so this stays a pure
 * function of its inputs; main passes the host name and process id.
 */
export const readWorkerConfig = (
  environment: NodeJS.ProcessEnv,
  defaultWorkerId: string,
): WorkerConfigResult => {
  const parsed = Environment.safeParse(environment);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    };
  }
  const env = parsed.data;
  return {
    ok: true,
    config: {
      appDatabaseUrl: env.FACTORY_APP_DATABASE_URL,
      projectorDatabaseUrl: env.FACTORY_PROJECTOR_DATABASE_URL ?? env.FACTORY_APP_DATABASE_URL,
      roleMode: env.FACTORY_DB_ROLE_MODE,
      poolMax: env.FACTORY_DB_POOL_MAX,
      workerId: env.FACTORY_WORKER_ID ?? defaultWorkerId,
      projectorIntervalMs: env.FACTORY_PROJECTOR_INTERVAL_MS,
      reaperIntervalMs: env.FACTORY_REAPER_INTERVAL_MS,
      healthHost: env.FACTORY_WORKER_HEALTH_HOST,
      healthPort: env.FACTORY_WORKER_HEALTH_PORT,
      shutdownGraceMs: env.FACTORY_SHUTDOWN_GRACE_MS,
      logLevel: env.LOG_LEVEL,
    },
  };
};

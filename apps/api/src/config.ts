// The API process's configuration, read once from the environment at start.
// Anything missing or malformed stops the process before it listens, with
// every problem named, rather than surfacing as a fault on some later request.
import { z } from 'zod';

const integer = (fallback: number) =>
  z
    .string()
    .regex(/^\d+$/, 'must be a non-negative integer')
    .transform(Number)
    .optional()
    .transform((value) => value ?? fallback);

const logins = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((login) => login.trim())
      .filter((login) => login.length > 0),
  )
  .refine((list) => list.length > 0, 'must name at least one GitHub login');

const Environment = z.object({
  FACTORY_APP_DATABASE_URL: z.string().url('must be a postgresql:// URL'),
  FACTORY_DB_ROLE_MODE: z.enum(['direct', 'assume']).default('direct'),
  FACTORY_DB_POOL_MAX: integer(10),
  FACTORY_API_HOST: z.string().default('127.0.0.1'),
  FACTORY_API_PORT: integer(3001),
  FACTORY_ALLOWED_LOGINS: logins,
  FACTORY_DEFAULT_WORKFLOW: z.string().min(1).default('feature'),
  FACTORY_DEFAULT_TASK_BUDGET_USD_MICROS: integer(5_000_000),
  FACTORY_MAX_TASK_BUDGET_USD_MICROS: integer(50_000_000),
  FACTORY_SHUTDOWN_GRACE_MS: integer(10_000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export interface ApiConfig {
  readonly databaseUrl: string;
  readonly roleMode: 'direct' | 'assume';
  readonly poolMax: number;
  readonly host: string;
  readonly port: number;
  readonly allowedLogins: readonly string[];
  readonly defaultWorkflow: string;
  readonly defaultTaskBudgetUsdMicros: number;
  readonly maxTaskBudgetUsdMicros: number;
  readonly shutdownGraceMs: number;
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
}

export type ConfigResult =
  | { readonly ok: true; readonly config: ApiConfig }
  | { readonly ok: false; readonly problems: readonly string[] };

export const readConfig = (environment: NodeJS.ProcessEnv): ConfigResult => {
  const parsed = Environment.safeParse(environment);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    };
  }
  const env = parsed.data;
  if (env.FACTORY_DEFAULT_TASK_BUDGET_USD_MICROS > env.FACTORY_MAX_TASK_BUDGET_USD_MICROS) {
    return {
      ok: false,
      problems: [
        'FACTORY_DEFAULT_TASK_BUDGET_USD_MICROS: must not exceed FACTORY_MAX_TASK_BUDGET_USD_MICROS',
      ],
    };
  }
  return {
    ok: true,
    config: {
      databaseUrl: env.FACTORY_APP_DATABASE_URL,
      roleMode: env.FACTORY_DB_ROLE_MODE,
      poolMax: env.FACTORY_DB_POOL_MAX,
      host: env.FACTORY_API_HOST,
      port: env.FACTORY_API_PORT,
      allowedLogins: env.FACTORY_ALLOWED_LOGINS,
      defaultWorkflow: env.FACTORY_DEFAULT_WORKFLOW,
      defaultTaskBudgetUsdMicros: env.FACTORY_DEFAULT_TASK_BUDGET_USD_MICROS,
      maxTaskBudgetUsdMicros: env.FACTORY_MAX_TASK_BUDGET_USD_MICROS,
      shutdownGraceMs: env.FACTORY_SHUTDOWN_GRACE_MS,
      logLevel: env.LOG_LEVEL,
    },
  };
};

/**
 * What the logger must never write. Paths are pino redact paths; the values
 * are replaced, not dropped, so a reader can see that something was there.
 */
export const LOG_REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.secret',
  'err.config.headers.authorization',
];

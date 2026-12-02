// Mutation testing for the trust-bearing modules: the policy engine and state
// machines (domain), the event log, and the tool/credential broker. A mutant
// that survives is a behaviour change no test notices.
//
// `inPlace` because pnpm links workspace packages by symlink: in Stryker's
// sandbox copy, `@factory/*` imports would still resolve to the unmutated
// originals and mutants would survive falsely.

// Choose what to mutate with STRYKER_SCOPE=domain|eventlog|broker (default:
// all three). Each scope must stay above `thresholds.break` on its own.
const SCOPES = {
  domain: ['packages/domain/src/**/*.ts'],
  eventlog: ['packages/store/src/eventlog/**/*.ts'],
  broker: ['packages/broker/src/**/*.ts'],
};
SCOPES.all = [...SCOPES.domain, ...SCOPES.eventlog, ...SCOPES.broker];
const EXCLUDE = ['!packages/**/index.ts', '!packages/**/testing.ts', '!packages/**/fakes/**'];
const scope = process.env.STRYKER_SCOPE ?? 'all';

// The score below which a scope fails. The broker's bar is a ratchet at its
// first measured score (60.15% in CI, 2026-12-02): its CLI and HTTP adapters
// are almost untested (~2%) and are rebuilt against the real systems in RV-4,
// which must bring it to 80%. `all` mixes scopes, so it only reports.
const BREAK = { domain: 80, eventlog: 80, broker: 60, all: null };
const fail = (name) => {
  throw new Error(`unknown STRYKER_SCOPE "${name}"; use one of ${Object.keys(SCOPES).join(', ')}`);
};

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.mutation.config.ts', related: false },
  plugins: ['@stryker-mutator/vitest-runner'],
  inPlace: true,
  coverageAnalysis: 'perTest',
  ignoreStatic: true,
  mutate: [...(SCOPES[scope] ?? fail(scope)), ...EXCLUDE],
  thresholds: { high: 90, low: 80, break: BREAK[scope] ?? null },
  reporters: ['clear-text', 'progress', 'html', 'json'],
  htmlReporter: { fileName: `reports/mutation/${scope}/index.html` },
  jsonReporter: { fileName: `reports/mutation/${scope}/mutation.json` },
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
  concurrency: 4,
  timeoutMS: 30000,
};

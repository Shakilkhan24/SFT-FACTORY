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

// The score below which a scope fails: about two points under the lowest
// score measured so far, because some mutants are timing-sensitive and
// identical runs differ by up to ~1.5 points. The target for every scope is
// 80% (`low`).
//   domain   81.3–81.6%  -> 79
//   eventlog 79.0–80.6%  -> 77
//   broker   59.8–60.2%  -> 57   CLI and HTTP adapters ~2%; RV-4 must reach 80.
// `all` mixes scopes, so it only reports. Raise a bar whenever a scope's
// floor rises; never lower one to get a PR through.
const BREAK = { domain: 79, eventlog: 77, broker: 57, all: null };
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

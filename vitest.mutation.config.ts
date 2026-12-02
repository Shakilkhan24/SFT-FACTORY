// Vitest configuration for mutation testing (Stryker). Only the unit suite:
// the mutated modules are pure or have in-memory doubles, and the DB-backed
// suites are too slow to run once per mutant.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/acceptance/**/*.test.ts', 'tests/invariants/**/*.test.ts', 'tests/redteam/**/*.test.ts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      // These run ESLint, dependency-cruiser or tsc over the real tree. They
      // test the tooling, and instrumented source is not lintable.
      'tests/unit/broker-lint-rule.test.ts',
      'tests/unit/deps-rule-negative.test.ts',
      'tests/unit/gateway-provider-boundary.test.ts',
      'tests/unit/policy-purity.test.ts',
      'tests/invariants/inv-9-provider-failover.test.ts',
    ],
  },
});

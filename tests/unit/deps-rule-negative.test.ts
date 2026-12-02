/**
 * T-0.02 oracle — the NEGATIVE deps-rule test.
 *
 * "Oracle: `pnpm ci` green on the empty scaffold; a *negative* test proves a
 * pure package importing `node:fs` fails the deps rule."
 *
 * A dependency rule that has never been shown to fail is not a rule
 * (checklist 01 trap 6). This test proves the rule bites, in two ways:
 *
 *  1. by running the REAL dependency-cruiser over a scratch workspace that
 *     contains the violation — so the actual rule, not a copy of it, is what
 *     rejects the code; and
 *  2. by running the same rule over the same scratch tree WITHOUT the
 *     violation, to prove the rule is not simply failing on everything.
 *
 * Each scratch tree is a real npm workspace: a root `package.json` with
 * `workspaces`, a `package.json` per member, and the `node_modules/@factory/*`
 * symlinks that make a cross-package import resolve. Without those links
 * dependency-cruiser cannot resolve the import target and the rule never sees
 * it — which would make the negative test pass for the wrong reason.
 *
 * The test id follows the identifier rule from A1 §3: the display name
 * carries the id verbatim, the function name carries it in identifier-safe
 * form (`A0.1` → `A0_1`).
 */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const repoRoot = resolve(import.meta.dirname, '..', '..');
const depcruiseConfig = join(repoRoot, '.dependency-cruiser.json');
const depcruiseBin = join(repoRoot, 'node_modules', '.bin', 'depcruise');

interface CruiseResult {
  readonly exitCode: number;
  readonly output: string;
}

/**
 * Run dependency-cruiser with the repository's own config and report what
 * happened. Never throws on a non-zero exit — a violation IS the expected
 * outcome in the negative case.
 *
 * The cruise runs with `cwd` set to the scratch root and the target `.`:
 * dependency-cruiser resolves the `from`/`to` path patterns relative to its
 * working directory, so a tree elsewhere would not match `^packages/...`.
 */
const cruise = async (root: string): Promise<CruiseResult> => {
  try {
    const { stdout, stderr } = await execFileAsync(
      depcruiseBin,
      ['--config', depcruiseConfig, '.'],
      { cwd: root },
    );
    return { exitCode: 0, output: `${stdout}${stderr}` };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      exitCode: failure.code ?? 1,
      output: `${failure.stdout ?? ''}${failure.stderr ?? ''}`,
    };
  }
};

interface WorkspaceMember {
  /** The package directory relative to the workspace root, e.g. `packages/contracts/src/core`. */
  readonly dir: string;
  /** The published package name, e.g. `@factory/contracts`. */
  readonly name: string;
  /** The contents of `src/index.ts`. */
  readonly source: string;
  /** Further files under src/, keyed by path relative to src/. */
  readonly files?: Readonly<Record<string, string>>;
}

const pkgJson = (name: string): string =>
  JSON.stringify(
    {
      name,
      version: '0.0.0',
      private: true,
      type: 'module',
      main: './src/index.ts',
      types: './src/index.ts',
      exports: { '.': './src/index.ts' },
    },
    null,
    2,
  );

/**
 * Build a real npm workspace on disk, with the `node_modules/@factory/*`
 * symlinks that make cross-package imports resolvable.
 */
const scaffold = async (
  root: string,
  members: readonly WorkspaceMember[],
): Promise<void> => {
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'scratch-workspace',
        private: true,
        type: 'module',
        workspaces: ['packages/*', 'apps/*'],
      },
      null,
      2,
    ),
    'utf8',
  );

  await writeFile(
    join(root, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2023',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noEmit: true,
        },
        include: ['packages/**/*.ts', 'apps/**/*.ts'],
      },
      null,
      2,
    ),
    'utf8',
  );

  for (const member of members) {
    const dir = join(root, member.dir);
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'package.json'), pkgJson(member.name), 'utf8');
    await writeFile(join(dir, 'src', 'index.ts'), member.source, 'utf8');
    for (const [rel, text] of Object.entries(member.files ?? {})) {
      await mkdir(join(dir, 'src', rel, '..'), { recursive: true });
      await writeFile(join(dir, 'src', rel), text, 'utf8');
    }
  }

  // The workspace link farm: node_modules/@factory/<pkg> -> <dir>.
  const scopeDir = join(root, 'node_modules', '@factory');
  await mkdir(scopeDir, { recursive: true });
  for (const member of members) {
    const linkPath = join(scopeDir, member.name.replace('@factory/', ''));
    await symlink(join(root, member.dir), linkPath, 'dir');
  }
};

const scratch = async (): Promise<string> =>
  mkdtemp(join(tmpdir(), 'factory-deps-'));

const withScratch = async (
  members: readonly WorkspaceMember[],
  body: (root: string) => Promise<void>,
): Promise<void> => {
  const root = await scratch();
  try {
    await scaffold(root, members);
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

describe('T-0.02 — dependency rules bite', () => {
  it('A0.1 — a pure package importing node:fs FAILS the deps rule', async () => {
    await withScratch(
      [
        {
          dir: 'packages/domain',
          name: '@factory/domain',
          source: [
            "import { readFileSync } from 'node:fs';",
            '',
            'export const read = (p: string): string => readFileSync(p, "utf8");',
            '',
          ].join('\n'),
        },
      ],
      async (root) => {
        const result = await cruise(root);

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain('pure-packages-have-no-io');
      },
    );
  }, 120_000);

  it('A0.2 — the same tree WITHOUT the violation PASSES the deps rule', async () => {
    await withScratch(
      [
        {
          dir: 'packages/domain',
          name: '@factory/domain',
          source: ['export const read = (p: string): string => p;', ''].join('\n'),
        },
      ],
      async (root) => {
        const result = await cruise(root);

        expect(result.output).not.toContain('pure-packages-have-no-io');
        expect(result.exitCode).toBe(0);
      },
    );
  }, 120_000);

  it('A0.3 — a pure package importing the db package FAILS the deps rule', async () => {
    await withScratch(
      [
        {
          dir: 'packages/domain',
          name: '@factory/domain',
          source: [
            "import { repo } from '@factory/store';",
            '',
            'export const r = repo;',
            '',
          ].join('\n'),
        },
        {
          dir: 'packages/store',
          name: '@factory/store',
          source: ['export const repo = (): string => "repo";', ''].join('\n'),
        },
      ],
      async (root) => {
        const result = await cruise(root);

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain('pure-packages-have-no-db-client');
      },
    );
  }, 120_000);

  it('A0.4 — a package importing apps/ FAILS the deps rule', async () => {
    await withScratch(
      [
        {
          dir: 'packages/domain',
          name: '@factory/domain',
          source: [
            "import { appName } from '@factory/api';",
            '',
            'export const n = appName;',
            '',
          ].join('\n'),
        },
        {
          dir: 'apps/api',
          name: '@factory/api',
          source: ['export const appName = "api";', ''].join('\n'),
        },
      ],
      async (root) => {
        const result = await cruise(root);

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain('packages-never-import-apps');
      },
    );
  }, 120_000);

  it('A0.5 — a package importing another app FAILS the deps rule', async () => {
    await withScratch(
      [
        {
          dir: 'apps/api',
          name: '@factory/api',
          source: [
            "import { appName } from '@factory/worker';",
            '',
            'export const n = appName;',
            '',
          ].join('\n'),
        },
        {
          dir: 'apps/worker',
          name: '@factory/worker',
          source: ['export const appName = "worker";', ''].join('\n'),
        },
      ],
      async (root) => {
        const result = await cruise(root);

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain('apps-never-import-apps');
      },
    );
  }, 120_000);

  it('A0.5 — an app importing its OWN module PASSES the deps rule', async () => {
    // The other half of the app-to-app rule. Without this, a rule that
    // rejects everything is indistinguishable from a correct rule — and the
    // factory's own CLI would be unbuildable, because an app is made of
    // modules that import each other.
    await withScratch(
      [
        {
          dir: 'apps/cli',
          name: '@factory/cli',
          source: [
            "import { helper } from './helper.js';",
            '',
            'export const n = helper;',
            '',
          ].join('\n'),
        },
        {
          dir: 'apps/cli/helper.ts',
          name: '@factory/cli/helper',
          source: ['export const helper = "helper";', ''].join('\n'),
        },
      ],
      async (root) => {
        const result = await cruise(root);

        expect(result.output).not.toContain('apps-never-import-apps');
      },
    );
  }, 120_000);
});

describe('RV-2 — the layering rules bite', () => {
  const contracts: WorkspaceMember = {
    dir: 'packages/contracts',
    name: '@factory/contracts',
    source: 'export const id = 1;\n',
  };

  it('a lower layer importing a higher one FAILS (store -> domain)', async () => {
    await withScratch(
      [
        contracts,
        { dir: 'packages/domain', name: '@factory/domain', source: 'export const rule = 1;\n' },
        {
          dir: 'packages/store',
          name: '@factory/store',
          source: "import { rule } from '@factory/domain';\nexport const x = rule;\n",
        },
      ],
      async (root) => {
        const result = await cruise(root);
        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain('store-layer');
      },
    );
  }, 120_000);

  it('an allowed edge PASSES (store -> contracts)', async () => {
    await withScratch(
      [
        contracts,
        {
          dir: 'packages/store',
          name: '@factory/store',
          source: "import { id } from '@factory/contracts';\nexport const x = id;\n",
        },
      ],
      async (root) => {
        const result = await cruise(root);
        expect(result.output).not.toContain('store-layer');
        expect(result.exitCode).toBe(0);
      },
    );
  }, 120_000);

  it('an import cycle FAILS', async () => {
    await withScratch(
      [
        {
          dir: 'apps/cli',
          name: '@factory/cli',
          source: "import { b } from './b.js';\nexport const a = () => b;\n",
          files: { 'b.ts': "import { a } from './index.js';\nexport const b = () => a;\n" },
        },
      ],
      async (root) => {
        const result = await cruise(root);
        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain('no-circular');
      },
    );
  }, 120_000);

  it('production code importing a testing entrypoint FAILS', async () => {
    await withScratch(
      [
        contracts,
        {
          dir: 'packages/store',
          name: '@factory/store',
          source: 'export const real = 1;\n',
          files: { 'testing.ts': 'export const fake = 1;\n' },
        },
        {
          dir: 'apps/api',
          name: '@factory/api',
          source: "import { fake } from '../../../packages/store/src/testing.js';\nexport const x = fake;\n",
        },
      ],
      async (root) => {
        const result = await cruise(root);
        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain('production-never-imports-test-doubles');
      },
    );
  }, 120_000);

  it('importing another package\'s internals FAILS', async () => {
    await withScratch(
      [
        contracts,
        {
          dir: 'packages/store',
          name: '@factory/store',
          source: 'export const real = 1;\n',
          files: { 'internal.ts': 'export const secret = 1;\n' },
        },
        {
          dir: 'apps/api',
          name: '@factory/api',
          source: "import { secret } from '../../../packages/store/src/internal.js';\nexport const x = secret;\n",
        },
      ],
      async (root) => {
        const result = await cruise(root);
        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain('no-deep-imports-across-packages');
      },
    );
  }, 120_000);
});

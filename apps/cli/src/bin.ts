#!/usr/bin/env node
// The `factory` executable. Workspace packages resolve to their compiled
// dist/ through each package's `default` export condition.
const { main } = await import('./index.js');

await main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`factory: ${message}`);
  process.exitCode = 1;
});

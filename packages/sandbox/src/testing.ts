// Test doubles for @factory/sandbox. Import them from '@factory/sandbox/testing'.
//
// Production code may not import this module (dependency rule
// `production-never-imports-test-doubles`); the main barrel does not
// re-export anything from here.

export { InMemorySnapshotRegistry } from './t1/fakes/in-memory-registry.js';
export { InMemoryWorkspaceStore } from './t1/fakes/in-memory-store.js';
export { SpySpawn, type SpyCall, type SpySpawnOptions } from './t1/fakes/spy-spawn.js';
export { buildTar, type TarEntry } from './t1/fakes/tar-builder.js';

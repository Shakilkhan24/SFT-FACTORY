// Test doubles for @factory/artefacts. Import them from '@factory/artefacts/testing'.
//
// Production code may not import this module (dependency rule
// `production-never-imports-test-doubles`); the main barrel does not
// re-export anything from here.

export {
  InMemoryObjectStore,
  type InMemoryObjectStoreOptions,
} from './fakes/in-memory-object-store.js';
export { InMemoryRunRecordStore } from './fakes/in-memory-run-record-store.js';

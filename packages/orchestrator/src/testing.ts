// Test doubles for @factory/orchestrator. Import them from '@factory/orchestrator/testing'.
//
// Production code may not import this module (dependency rule
// `production-never-imports-test-doubles`); the main barrel does not
// re-export anything from here.

export {
  InMemoryJobQueue,
  type RecordingJobQueue,
} from './scheduler/fakes/in-memory-job-queue.js';
export { InMemoryRunStore } from './runtime/fakes/in-memory-run-store.js';
export { InMemoryLeaseStore } from './runtime/fakes/in-memory-lease-store.js';
export {
  FakeExecutor,
  FakeHarnessAdapter,
} from './runtime/fakes/fake-executor.js';
export {
  FakeCredentialReclaimer,
  FakeEnvironmentRegistry,
  FakeStateSink,
} from './runtime/fakes/fake-reclaimers.js';

// Test doubles for @factory/broker. Import them from '@factory/broker/testing'.
//
// Production code may not import this module (dependency rule
// `production-never-imports-test-doubles`); the main barrel does not
// re-export anything from here.

export {
  InMemoryInvocationStore,
  type StoredInvocation,
} from './fakes/in-memory-invocation-store.js';
export {
  FakeCredentialProvider,
  type FakeCredentialProviderOptions,
} from './credentials/fakes/fake-credential-provider.js';
export { InMemoryCredentialLeaseStore } from './credentials/fakes/in-memory-lease-store.js';

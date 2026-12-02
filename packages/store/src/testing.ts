// Test doubles for @factory/store. Import them from '@factory/store/testing'.
//
// Production code may not import this module (dependency rule
// `production-never-imports-test-doubles`); the main barrel does not
// re-export anything from here.

export {
  InMemoryCursorStore,
  InMemoryEventSource,
  ReplayingEventSource,
  envelopeOf,
} from './projections/fakes/index.js';

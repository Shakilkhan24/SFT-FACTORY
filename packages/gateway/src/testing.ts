// Test doubles for @factory/gateway. Import them from '@factory/gateway/testing'.
//
// Production code may not import this module (dependency rule
// `production-never-imports-test-doubles`); the main barrel does not
// re-export anything from here.

import { brandAdapter, type ConstructedAdapter } from './providers/factory.js';
import { FakeProvider } from './fakes/fake-provider.js';

export { InMemoryModelCallStore } from './fakes/in-memory-model-call-store.js';
export {
  FakeBudgetLedger,
  type FakeBudgetLedgerOptions,
} from './fakes/fake-budget-ledger.js';
export {
  FakeProvider,
  type FakeCall,
  type FakeProviderOptions,
} from './fakes/fake-provider.js';

/**
 * The options for the fake adapter.
 */
export interface FakeAdapterOptions {
  /**
   * The model ids the fake offers.
   *
   * Optional: a test that does not care about the catalogue gets the
   * **default** list, which is the corpus's example ids. A test that
   * *does* care — the models check, say — names its own, and the
   * gateway then refuses the models the fake does not offer.
   */
  readonly models?: readonly string[];
  readonly usage?: {
    readonly tokensIn: number;
    readonly tokensOut: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
  };
  readonly error?: Error;
  readonly nativeStructuredOutput?: boolean;
  readonly structuredAnswer?: unknown;
  readonly health?: 'healthy' | 'degraded' | 'unavailable';
}

/**
 * The model ids the fake offers when a test does not name any.
 *
 * These are the corpus's **example** ids — they are test fixtures, not
 * real models, and they live here because the fake is the test's
 * adapter. The gateway's own source names no model id (INV-9).
 */
export const DEFAULT_FAKE_MODELS: readonly string[] = [
  'test-model-small',
  'test-model-large',
];

/**
 * Construct a fake adapter the gateway will accept.
 *
 * The production factory (`createAdapter`) has no `fake` kind, so a routing
 * policy cannot select a fake model in a deployed factory. Tests and local
 * tools build one here.
 */
export const createFakeAdapter = (
  id: string,
  options: FakeAdapterOptions = {},
): ConstructedAdapter =>
  brandAdapter(
    new FakeProvider({
      id,
      models: options.models ?? DEFAULT_FAKE_MODELS,
      ...(options.usage === undefined ? {} : { usage: options.usage }),
      ...(options.error === undefined ? {} : { error: options.error }),
      ...(options.nativeStructuredOutput === undefined
        ? {}
        : { nativeStructuredOutput: options.nativeStructuredOutput }),
      ...(options.structuredAnswer === undefined
        ? {}
        : { structuredAnswer: options.structuredAnswer }),
      ...(options.health === undefined ? {} : { health: options.health }),
    }),
  );

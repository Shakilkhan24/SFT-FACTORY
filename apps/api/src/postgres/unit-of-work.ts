// A request-scoped database transaction.
//
// A mutating request performs a port action, appends its access-point event
// and records its idempotency result. All three must commit together: a task
// with no `intent.recorded` event, or an action whose Idempotency-Key was not
// recorded (so a retry acts twice), are both corruptions. `run` opens one
// transaction for the request; every Postgres port asks `executor()` for the
// connection to use, and gets that transaction while one is open.
import { AsyncLocalStorage } from 'node:async_hooks';

import type { FactoryDatabase, Kysely, Transaction } from '@factory/store';

export interface UnitOfWork {
  /** Run `work` in one transaction. A thrown error rolls everything back. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** The open transaction, or the pool when none is open. */
  executor(): Kysely<FactoryDatabase>;
  /** The open transaction, if any. */
  current(): Transaction<FactoryDatabase> | undefined;
}

export const createUnitOfWork = (db: Kysely<FactoryDatabase>): UnitOfWork => {
  const storage = new AsyncLocalStorage<Transaction<FactoryDatabase>>();
  return {
    run: async <T>(work: () => Promise<T>): Promise<T> => {
      const open = storage.getStore();
      if (open !== undefined) {
        // Already inside the request's transaction: join it.
        return work();
      }
      return db.transaction().execute(async (trx) => storage.run(trx, work));
    },
    executor: () => storage.getStore() ?? db,
    current: () => storage.getStore(),
  };
};

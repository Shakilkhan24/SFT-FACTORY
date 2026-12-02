// The API's view of the event log: an append-only sink for access-point
// events, and the stream source behind `GET /v1/stream`.
import type { NewEvent } from '@factory/contracts';
import type { PostgresEventLog } from '@factory/store';

import type { EventSink, StreamEvent, StreamSource } from '../ports.js';
import { classify } from '../stream.js';

import type { UnitOfWork } from './unit-of-work.js';

/** How many events one `subscribe` call yields at most. */
const STREAM_BATCH = 500;

export class PostgresEventSink implements EventSink {
  readonly #log: PostgresEventLog;
  readonly #uow: UnitOfWork;

  public constructor(log: PostgresEventLog, uow: UnitOfWork) {
    this.#log = log;
    this.#uow = uow;
  }

  public async append(event: NewEvent): Promise<void> {
    // Inside a request's transaction the event commits with the action it
    // records; outside one it is appended on its own.
    const trx = this.#uow.current();
    if (trx === undefined) {
      await this.#log.append([event]);
      return;
    }
    await this.#log.appendInTransaction(trx, [event]);
  }
}

export class PostgresStreamSource implements StreamSource {
  readonly #uow: UnitOfWork;

  public constructor(uow: UnitOfWork) {
    this.#uow = uow;
  }

  /**
   * Yield the classified events after `afterSeq`, one bounded batch, then
   * finish. The SSE handler calls this again with its new cursor, so the
   * stream is a poll over the log's gapless `seq`.
   */
  public async *subscribe(afterSeq: number): AsyncIterable<StreamEvent> {
    const rows = await this.#uow
      .executor()
      .selectFrom('events')
      .select(['seq', 'event_type', 'aggregate_kind', 'aggregate_id', 'occurred_at', 'payload'])
      .where('seq', '>', afterSeq)
      .orderBy('seq', 'asc')
      .limit(STREAM_BATCH)
      .execute();
    for (const row of rows) {
      const classified = classify({
        seq: Number(row.seq),
        eventType: row.event_type,
        aggregate: { kind: row.aggregate_kind, id: row.aggregate_id },
        occurredAt: new Date(row.occurred_at).toISOString(),
        payload: row.payload,
      });
      if (classified !== undefined) {
        yield classified;
      }
    }
  }
}

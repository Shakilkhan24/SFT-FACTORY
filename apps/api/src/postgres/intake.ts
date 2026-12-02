// Intake: an intent becomes a task row in DRAFT. The handler appends the
// `intent.recorded` event in the same transaction (see unit-of-work.ts), so
// a task never exists without the event that created it.
import { randomBytes } from 'node:crypto';

import { prefixedUlid, type Clock } from '@factory/contracts';

import type { IntentIntake, PortResult, RecordedIntent } from '../ports.js';
import { refusal } from '../problem.js';

import type { UnitOfWork } from './unit-of-work.js';

export interface IntakeDefaults {
  /** The workflow an intent runs when it names none. */
  readonly workflow: string;
  /** The budget an intent gets when it names none, in micro-USD. */
  readonly budgetUsdMicros: number;
  /** The largest budget an intent may ask for, in micro-USD. */
  readonly maxBudgetUsdMicros: number;
}

export class PostgresIntentIntake implements IntentIntake {
  readonly #uow: UnitOfWork;
  readonly #clock: Clock;
  readonly #defaults: IntakeDefaults;

  public constructor(uow: UnitOfWork, clock: Clock, defaults: IntakeDefaults) {
    this.#uow = uow;
    this.#clock = clock;
    this.#defaults = defaults;
  }

  public async record(intent: Parameters<IntentIntake['record']>[0]): Promise<PortResult<RecordedIntent>> {
    const db = this.#uow.executor();

    // A task pins the definition it runs under. With none applied the
    // factory has no policy, workflows or grants, so it accepts no work.
    const definition = await db
      .selectFrom('definition_versions')
      .select('sha')
      .where('active', '=', true)
      .executeTakeFirst();
    if (definition === undefined) {
      return {
        ok: false,
        refusal: refusal(
          'conflict',
          'no factory definition is applied, so the factory cannot accept work yet',
        ),
      };
    }

    const budgetUsdMicros = intent.budgetUsdMicros ?? this.#defaults.budgetUsdMicros;
    if (budgetUsdMicros > this.#defaults.maxBudgetUsdMicros) {
      return {
        ok: false,
        refusal: refusal(
          'validation',
          `the budget ${String(budgetUsdMicros)} exceeds the per-task cap of ${String(this.#defaults.maxBudgetUsdMicros)} micro-USD`,
        ),
      };
    }

    const workflow = intent.workflow ?? this.#defaults.workflow;
    const taskId = prefixedUlid('tsk', this.#clock.now().getTime(), (n) => randomBytes(n));
    const source =
      intent.source.kind === 'github-issue'
        ? { kind: 'github-issue', ref: intent.source.ref, authorLogin: intent.identity }
        : {
            kind: 'manual',
            title: intent.source.title,
            body: intent.source.body,
            authorLogin: intent.identity,
          };

    await db
      .insertInto('tasks')
      .values({
        id: taskId,
        repo: intent.repo,
        workflow,
        state: 'DRAFT',
        // The API never confers autonomy (INV-2). A task's level is set
        // when it is planned; until then it is the lowest there is.
        autonomy_level: 0,
        risk_tier: null,
        source: JSON.stringify(source),
        spec: null,
        spec_sha256: null,
        graph: null,
        graph_sha256: null,
        oracle_id: null,
        definition_sha: definition.sha,
        correlation_id: intent.correlationId,
        budget_usd_micros: budgetUsdMicros,
        escalation: null,
        created_by: intent.identity,
      })
      .execute();

    return { ok: true, value: { taskId, workflow, budgetUsdMicros } };
  }
}

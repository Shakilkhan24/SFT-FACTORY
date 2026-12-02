// Ports whose backing does not exist yet. They answer truthfully rather than
// pretend: there are no reviews until Workflow B produces them (revival plan
// RV-6), and a definition cannot be planned or applied over the API until the
// SCM adapter can confirm a SHA's provenance (RV-4). Use
// `factory definition plan` locally in the meantime.
import type { DefinitionPort, ReviewPort } from '../ports.js';
import { refusal } from '../problem.js';

export class NoReviewsYet implements ReviewPort {
  public list(): ReturnType<ReviewPort['list']> {
    return Promise.resolve([]);
  }

  public byTaskId(): ReturnType<ReviewPort['byTaskId']> {
    return Promise.resolve(undefined);
  }

  public decide(taskId: string): ReturnType<ReviewPort['decide']> {
    return Promise.resolve({
      ok: false,
      refusal: refusal('validation', `there is no review pending for task "${taskId}"`, 404),
    });
  }
}

const SCM_REQUIRED =
  'definition changes over the API need the SCM adapter to confirm the SHA is on the protected branch; it is not configured';

export class DefinitionNeedsScm implements DefinitionPort {
  public plan(): ReturnType<DefinitionPort['plan']> {
    return Promise.resolve({ ok: false, refusal: refusal('conflict', SCM_REQUIRED) });
  }

  public apply(): ReturnType<DefinitionPort['apply']> {
    return Promise.resolve({ ok: false, refusal: refusal('conflict', SCM_REQUIRED) });
  }
}

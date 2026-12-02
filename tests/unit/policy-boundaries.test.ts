/**
 * The boundaries of the policy engine, the grant checker and the state-machine
 * guards, pinned one fact at a time.
 *
 * These tests were written from Stryker's surviving mutants (revival plan
 * RV-2). Each one starts from a case that passes and changes exactly one
 * fact, so deleting or weakening any single condition in the trust-bearing
 * code fails a test.
 */

import { describe, expect, it } from 'vitest';

import {
  ENGINE_RULE_IDS,
  PolicyInput,
  type PolicyBundle,
} from '../../packages/contracts/src/index.ts';
import {
  evaluate,
  type EffectiveGrant,
  type PolicyEvaluationContext,
} from '../../packages/domain/src/policy/index.ts';
import {
  checkEffectiveGrant,
  checkGrant,
  resourceInScope,
  scopeAllowed,
} from '../../packages/domain/src/policy/grants.ts';
import {
  evaluateGuard,
  evaluateNodeGuard,
  type GuardFacts,
} from '../../packages/domain/src/state/guards.ts';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const GRANT: EffectiveGrant = {
  allow: ['repo:read', 'repo:write:path:src/**', 'net.egress:example.com'],
  deny: [],
  repo: 'org/repo',
  writeGlobs: ['src/**'],
};

const input = (overrides: Record<string, unknown> = {}): PolicyInput =>
  PolicyInput.parse({
    action: 'repo.write',
    capabilityId: 'git.patch.apply',
    effectClass: 'E1',
    actor: { kind: 'agent', id: 'agent_1' },
    taskId: 'tsk_1',
    workflow: 'wf_feature',
    autonomy: 2,
    resource: { kind: 'repo', ref: 'org/repo', paths: ['src/index.ts'] },
    ...overrides,
  });

const SCOPE = 'repo:write:path:src/index.ts';

const BUNDLE: PolicyBundle = {
  apiVersion: 'factory/v1',
  kind: 'PolicyBundle',
  spec: {
    denyRules: [],
    protectedPaths: [],
    effectRules: {
      E0: 'allow',
      E1: 'allow',
      E2: 'allowIfResourceScoped',
      E3: 'requireApproval',
      E4: 'requireApproval',
    },
    tierRules: {
      R3: { approveActions: 'requireApproval-security' },
      R4: { agentChange: 'deny' },
    },
    default: 'deny',
  },
};

const context = (overrides: Partial<PolicyEvaluationContext> = {}): PolicyEvaluationContext => ({
  workflowGrant: GRANT,
  requiredAutonomy: 1,
  requiredScope: SCOPE,
  ...overrides,
});

/* -------------------------------------------------------------------------- */
/* Grants                                                                      */
/* -------------------------------------------------------------------------- */

describe('grants: the deny list', () => {
  it('the baseline is granted', () => {
    expect(checkGrant(GRANT, input(), SCOPE)).toEqual({ granted: true });
  });

  it('a deny entry naming the capability id denies, even though allow covers the scope', () => {
    const result = checkGrant({ ...GRANT, deny: ['git.patch.apply'] }, input(), SCOPE);
    expect(result).toEqual({
      granted: false,
      reason: 'capability git.patch.apply is denied by the grant',
    });
  });

  it('a deny entry covering the required scope denies', () => {
    const result = checkGrant({ ...GRANT, deny: ['repo:write'] }, input(), SCOPE);
    expect(result.granted).toBe(false);
  });

  it('a trailing-* deny entry denies by prefix (prod.* denies prod.deploy)', () => {
    const result = checkGrant(
      { ...GRANT, allow: ['prod.deploy'], deny: ['prod.*'] },
      input({ capabilityId: 'prod.deploy', resource: undefined }),
      'prod.deploy',
    );
    expect(result.granted).toBe(false);
  });

  it('a trailing-* deny entry does not deny a different prefix (prod.* vs production)', () => {
    const result = checkGrant(
      { ...GRANT, allow: ['production.read'], deny: ['prod.*'] },
      input({ capabilityId: 'production.read', resource: undefined }),
      'production.read',
    );
    expect(result).toEqual({ granted: true });
  });

  it('allow entries take no wildcard: `src*` grants nothing', () => {
    expect(scopeAllowed(['repo:*'], 'repo:read')).toBe(false);
  });

  it('an action without a capability id is never granted', () => {
    const result = checkGrant(GRANT, input({ capabilityId: undefined }), SCOPE);
    expect(result).toEqual({
      granted: false,
      reason: 'the action names no capability, so no grant can cover it',
    });
  });

  it('a scope outside the allow list is refused with that reason', () => {
    const result = checkGrant(GRANT, input(), 'repo:admin');
    expect(result).toEqual({
      granted: false,
      reason: 'capability git.patch.apply requires scope repo:admin, which the grant does not allow',
    });
  });
});

describe('grants: scope matching', () => {
  it('a hierarchical scope covers its children only at a `:` boundary', () => {
    expect(scopeAllowed(['repo:write'], 'repo:write:path:a.ts')).toBe(true);
    expect(scopeAllowed(['repo:wr'], 'repo:write')).toBe(false);
    expect(scopeAllowed(['repo'], 'repository')).toBe(false);
  });

  it('a path scope matches by glob', () => {
    expect(scopeAllowed(['repo:write:path:src/**'], 'repo:write:path:src/a/b.ts')).toBe(true);
    expect(scopeAllowed(['repo:write:path:src/**'], 'repo:write:path:test/a.ts')).toBe(false);
  });

  it('a parameterised scope never covers a different prefix', () => {
    expect(scopeAllowed(['repo:write:path:**'], 'net.egress:example.com')).toBe(false);
  });

  it('egress covers the host and its subdomains, and nothing that merely ends alike', () => {
    expect(scopeAllowed(['net.egress:example.com'], 'net.egress:example.com')).toBe(true);
    expect(scopeAllowed(['net.egress:example.com'], 'net.egress:api.example.com')).toBe(true);
    expect(scopeAllowed(['net.egress:example.com'], 'net.egress:evilexample.com')).toBe(false);
    expect(scopeAllowed(['net.egress:example.com'], 'net.egress:example.com.evil.net')).toBe(false);
  });
});

describe('grants: the resource scope', () => {
  it('a resource in another repository is out of scope', () => {
    const result = checkGrant(
      GRANT,
      input({ resource: { kind: 'repo', ref: 'other/repo', paths: ['src/index.ts'] } }),
      SCOPE,
    );
    expect(result).toEqual({
      granted: false,
      reason: "the resource is outside the grant's resource scope",
    });
  });

  it('an owner-less grant repo matches by name, an owner-qualified one by owner too', () => {
    const named = { ...GRANT, repo: 'repo' };
    expect(resourceInScope(named, input())).toBe(true);
    expect(
      resourceInScope(named, input({ resource: { kind: 'repo', ref: 'org/other', paths: [] } })),
    ).toBe(false);
    expect(
      resourceInScope(GRANT, input({ resource: { kind: 'repo', ref: 'evil/repo', paths: [] } })),
    ).toBe(false);
  });

  it('a deny glob excludes a path even when a write glob covers it', () => {
    const grant = { ...GRANT, denyGlobs: ['src/secrets/**'] };
    expect(resourceInScope(grant, input())).toBe(true);
    expect(
      resourceInScope(
        grant,
        input({ resource: { kind: 'repo', ref: 'org/repo', paths: ['src/secrets/key.ts'] } }),
      ),
    ).toBe(false);
  });

  it('every path must be inside the write globs, not just one', () => {
    expect(
      resourceInScope(
        GRANT,
        input({ resource: { kind: 'repo', ref: 'org/repo', paths: ['src/a.ts', 'ci/deploy.yml'] } }),
      ),
    ).toBe(false);
  });

  it('a grant with no write globs constrains no paths; a resource with no paths is in scope', () => {
    const noGlobs: EffectiveGrant = { allow: GRANT.allow, deny: GRANT.deny, repo: 'org/repo' };
    expect(
      resourceInScope(
        noGlobs,
        input({ resource: { kind: 'repo', ref: 'org/repo', paths: ['anything/at/all'] } }),
      ),
    ).toBe(true);
    expect(
      resourceInScope(GRANT, input({ resource: { kind: 'repo', ref: 'org/repo', paths: [] } })),
    ).toBe(true);
  });
});

describe('grants: workflow and stage together', () => {
  it('no grant at all is refused', () => {
    expect(checkEffectiveGrant({}, input(), SCOPE)).toEqual({
      granted: false,
      reason: 'no grant applies to this action',
    });
  });

  it('a stage grant narrows the workflow grant: both must allow', () => {
    const narrower: EffectiveGrant = { allow: ['repo:read'], deny: [] };
    expect(checkEffectiveGrant({ workflowGrant: GRANT }, input(), SCOPE).granted).toBe(true);
    expect(
      checkEffectiveGrant({ workflowGrant: GRANT, stageGrant: narrower }, input(), SCOPE).granted,
    ).toBe(false);
    expect(checkEffectiveGrant({ stageGrant: narrower }, input(), SCOPE).granted).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* The engine                                                                  */
/* -------------------------------------------------------------------------- */

describe('engine: each step can deny on its own', () => {
  it('the baseline is ALLOWED', () => {
    expect(evaluate(input(), BUNDLE, context()).outcome).toBe('ALLOW');
  });

  it('an action needing more autonomy than the workflow has is DENIED', () => {
    const decision = evaluate(input({ autonomy: 2 }), BUNDLE, context({ requiredAutonomy: 3 }));
    expect(decision.outcome).toBe('DENY');
    expect(decision.ruleIds).toEqual([ENGINE_RULE_IDS.autonomy]);
    expect(decision.reason).toBe('the action requires autonomy L3 and the workflow is at L2');
  });

  it('autonomy exactly at the requirement is enough', () => {
    expect(
      evaluate(input({ autonomy: 3 }), BUNDLE, context({ requiredAutonomy: 3 })).outcome,
    ).toBe('ALLOW');
  });

  it('an action stating no required scope is DENIED', () => {
    const noScope: PolicyEvaluationContext = { workflowGrant: GRANT, requiredAutonomy: 1 };
    const decision = evaluate(input(), BUNDLE, noScope);
    expect(decision.outcome).toBe('DENY');
    expect(decision.reason).toBe('no grant covers the action: the action states no required scope');
  });

  it('the stage grant is consulted', () => {
    const decision = evaluate(
      input(),
      BUNDLE,
      context({ stageGrant: { allow: ['repo:read'], deny: [] } }),
    );
    expect(decision.outcome).toBe('DENY');
    expect(decision.ruleIds).toEqual([ENGINE_RULE_IDS.no_grant]);
  });

  it('E3 requires a security-scoped effectful approval', () => {
    const decision = evaluate(input({ effectClass: 'E3' }), BUNDLE, context());
    expect(decision.outcome).toBe('REQUIRE_APPROVAL');
    expect(decision.ruleIds).toEqual([ENGINE_RULE_IDS.effect_class, 'policy.effect/E3']);
    expect(decision.reason).toBe('effect class E3 requires an artefact-bound approval');
    expect(decision.requiredApproval).toEqual({ type: 'effectful', scope: 'security' });
  });

  it('E2 without a resource scope is DENIED; with paths or a host it is ALLOWED', () => {
    const unscoped = evaluate(
      input({ effectClass: 'E2', resource: { kind: 'repo', ref: 'org/repo', paths: [] } }),
      BUNDLE,
      context(),
    );
    expect(unscoped.outcome).toBe('DENY');
    expect(unscoped.ruleIds).toEqual([ENGINE_RULE_IDS.effect_class, 'policy.effect/E2']);
    expect(unscoped.reason).toBe(
      'effect class E2 is allowed only when the resource scope matches, and it does not',
    );

    expect(evaluate(input({ effectClass: 'E2' }), BUNDLE, context()).outcome).toBe('ALLOW');
  });

  it('tier R4 forbids an agent-initiated change, but not a human one', () => {
    const agent = evaluate(input({ tier: 'R4' }), BUNDLE, context());
    expect(agent.outcome).toBe('DENY');
    expect(agent.ruleIds).toEqual([ENGINE_RULE_IDS.tier_rule, 'policy.tier/R4']);
    expect(agent.reason).toBe('tier R4 forbids an agent-initiated change');

    const human = evaluate(
      input({ tier: 'R4', actor: { kind: 'human', id: 'owner' } }),
      BUNDLE,
      context(),
    );
    expect(human.outcome).toBe('ALLOW');
  });

  it('tier R3 requires a security-scoped merge approval for approve/merge actions only', () => {
    const merge = evaluate(input({ tier: 'R3', action: 'approve.merge' }), BUNDLE, context());
    expect(merge.outcome).toBe('REQUIRE_APPROVAL');
    expect(merge.ruleIds).toEqual([ENGINE_RULE_IDS.tier_rule, 'policy.tier/R3']);
    expect(merge.reason).toBe('tier R3 requires a security-scoped approval for approve.merge');
    expect(merge.requiredApproval).toEqual({ type: 'merge', scope: 'security' });

    expect(evaluate(input({ tier: 'R3' }), BUNDLE, context()).outcome).toBe('ALLOW');
  });

  it('a tier with no rule changes nothing', () => {
    expect(evaluate(input({ tier: 'R1' }), BUNDLE, context()).outcome).toBe('ALLOW');
  });

  it('an effect class the bundle does not allow falls through to the default DENY', () => {
    const bundle: PolicyBundle = {
      ...BUNDLE,
      spec: { ...BUNDLE.spec, effectRules: { ...BUNDLE.spec.effectRules, E1: 'deny' as never } },
    };
    const decision = evaluate(input(), bundle, context());
    expect(decision.outcome).toBe('DENY');
    expect(decision.ruleIds).toEqual([ENGINE_RULE_IDS.default]);
    expect(decision.reason).toBe('no rule allowed the action, so it is denied by default');
  });

  it('a throwing bundle is DENIED with the error described, never allowed', () => {
    const broken = {
      ...BUNDLE,
      get spec(): never {
        throw new TypeError('boom');
      },
    } as unknown as PolicyBundle;
    const decision = evaluate(input(), broken, context());
    expect(decision.outcome).toBe('DENY');
    expect(decision.ruleIds).toEqual([ENGINE_RULE_IDS.engine_error]);
    expect(decision.reason).toContain('TypeError: boom');
  });
});

describe('engine: equivalent-effect escalation', () => {
  const denial = (capabilityId: string) => ({
    capabilityId,
    effectClass: 'E1',
    resourceKey: 'repo:org/repo:src/index.ts',
  });

  it('a different capability with the same effect on the same resource ESCALATES', () => {
    const decision = evaluate(
      input({ priorDenials: [denial('git.commit.direct')] }),
      BUNDLE,
      context(),
    );
    expect(decision.outcome).toBe('ESCALATE');
    expect(decision.ruleIds).toContain('policy.denied/git.commit.direct');
  });

  it('a prior denial of the SAME capability does not escalate (it is a retry)', () => {
    const decision = evaluate(
      input({ priorDenials: [denial('git.patch.apply')] }),
      BUNDLE,
      context(),
    );
    expect(decision.outcome).not.toBe('ESCALATE');
  });

  it('an empty prior-denial list changes nothing', () => {
    expect(evaluate(input({ priorDenials: [] }), BUNDLE, context()).outcome).toBe('ALLOW');
  });
});

/* -------------------------------------------------------------------------- */
/* State-machine guards                                                        */
/* -------------------------------------------------------------------------- */

/** Assert a guard passes for `ok`, and fails when any one listed fact flips. */
const pinGuard = (
  guard: string,
  ok: GuardFacts,
  flips: Readonly<Record<string, GuardFacts>>,
): void => {
  expect(evaluateGuard(guard, ok)).toBe(true);
  for (const [name, facts] of Object.entries(flips)) {
    expect(evaluateGuard(guard, facts), `${guard} with ${name}`).toBe(false);
  }
};

describe('guards: one fact at a time', () => {
  it('a spec needs a checkable criterion AND an oracle reference', () => {
    pinGuard(
      'specHasCheckableCriterionAndOracleRef',
      { criteriaCount: 1, oracleRef: 'oracle_1' },
      {
        'no criteria': { criteriaCount: 0, oracleRef: 'oracle_1' },
        'no oracle': { criteriaCount: 1, oracleRef: null },
        'empty oracle': { criteriaCount: 1, oracleRef: '' },
      },
    );
  });

  it('a plan graph needs every admissibility fact, including an admitted oracle', () => {
    const graph = {
      acyclic: true,
      fanOutEdgesJustified: true,
      capabilitiesWithinGrant: true,
      oracleAdmitted: true,
      planApprovalValid: true,
    };
    const flips: Record<string, GuardFacts> = { 'no graph': {} };
    for (const key of Object.keys(graph)) {
      flips[`${key}=false`] = { graph: { ...graph, [key]: false } };
      flips[`${key} missing`] = { graph: { ...graph, [key]: undefined } };
    }
    pinGuard('graphAdmissible+oracleAdmitted+planApprovalValid', { graph }, flips);
  });

  it('a task completes only when every node is terminal, and there is at least one', () => {
    pinGuard(
      'allNodesTerminal',
      { nodeStates: ['SUCCEEDED', 'FAILED', 'INCOMPLETE'] },
      {
        'no nodes': { nodeStates: [] },
        'unknown nodes': {},
        'one running': { nodeStates: ['SUCCEEDED', 'RUNNING'] },
      },
    );
  });

  it('gates, iteration budget and approval class are strict booleans/strings', () => {
    pinGuard('allApplicableGatesPassedIncludingOracle', { gatesPassed: true }, {
      failed: { gatesPassed: false },
      unknown: {},
    });
    pinGuard('iterationBudgetRemains', { iterationBudgetRemains: true }, {
      exhausted: { iterationBudgetRemains: false },
      unknown: {},
    });
    pinGuard('iterationBudgetExhausted', { iterationBudgetRemains: false }, {
      remains: { iterationBudgetRemains: true },
      unknown: {},
    });
    pinGuard('requiredApprovalClassIdentified', { requiredApprovalClass: 'merge' }, {
      none: { requiredApprovalClass: null },
      empty: { requiredApprovalClass: '' },
    });
  });

  it('review fatigue trips at the threshold, not before', () => {
    pinGuard('reviewFatigueThreshold', { reviewCount: 3, reviewFatigueThreshold: 3 }, {
      below: { reviewCount: 2, reviewFatigueThreshold: 3 },
      'no count': { reviewFatigueThreshold: 3 },
      'no threshold': { reviewCount: 3 },
    });
  });

  it('an approval must exist, be unexpired AND be bound to the artefact', () => {
    const approval = { exists: true, unexpired: true, boundToArtefact: true };
    pinGuard('approvalValidUnexpiredBound', { approval }, {
      'no approval': {},
      missing: { approval: { ...approval, exists: false } },
      expired: { approval: { ...approval, unexpired: false } },
      unbound: { approval: { ...approval, boundToArtefact: false } },
    });
  });

  it('merge: L3 with an ALLOW decision passes; otherwise a human at an access point, on the approved head', () => {
    const human: GuardFacts = {
      policyDecision: 'REQUIRE_APPROVAL',
      humanInitiated: true,
      accessPoint: 'dashboard',
      approvedSha: 'abc',
      headSha: 'abc',
    };
    expect(evaluateGuard('autonomyPermitsOrHumanInitiated', { autonomyLevel: 3, policyDecision: 'ALLOW' })).toBe(true);
    pinGuard('autonomyPermitsOrHumanInitiated', human, {
      'policy denied': { ...human, policyDecision: 'DENY' },
      'L3 but denied': { autonomyLevel: 3, policyDecision: 'DENY' },
      'L2 allow, no human': { autonomyLevel: 2, policyDecision: 'ALLOW' },
      'not human': { ...human, humanInitiated: false },
      'no access point': { ...human, accessPoint: null },
      'empty access point': { ...human, accessPoint: '' },
      'no approved sha': { ...human, approvedSha: null },
      'empty approved sha': { ...human, approvedSha: '' },
      'no head sha': { ...human, headSha: null },
      'empty head sha': { ...human, headSha: '' },
      'head moved since approval': { ...human, headSha: 'def' },
    });
  });

  it('deployment is impossible in v1, and cancellation needs a human or a supersession', () => {
    expect(evaluateGuard('deploymentTargetInRunbookSet', { humanInitiated: true })).toBe(false);
    expect(evaluateGuard('cancelledByHumanOrSuperseded', { cancelledByHuman: true })).toBe(true);
    expect(evaluateGuard('cancelledByHumanOrSuperseded', { superseded: true })).toBe(true);
    expect(evaluateGuard('cancelledByHumanOrSuperseded', {})).toBe(false);
  });

  it('an unknown guard name fails closed; a null guard is unconditional', () => {
    expect(evaluateGuard('noSuchGuard', { gatesPassed: true })).toBe(false);
    expect(evaluateGuard(null, {})).toBe(true);
  });

  it('node guards: a lease returns to READY only when expired, a failure only when retry is permitted', () => {
    expect(evaluateNodeGuard('LEASED', 'READY', { leaseExpired: true })).toBe(true);
    expect(evaluateNodeGuard('LEASED', 'READY', {})).toBe(false);
    expect(evaluateNodeGuard('FAILED', 'READY', { retryPermittedByPolicy: true })).toBe(true);
    expect(evaluateNodeGuard('FAILED', 'READY', {})).toBe(false);
  });
});

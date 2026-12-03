import { describe, expect, it } from 'vitest';
import { decideFromPolicies, type MatchingPolicy } from '../../src/policy/authorize.js';

const p = (id: string, toolName: string, action: MatchingPolicy['action']): MatchingPolicy => ({
  id,
  toolName,
  action,
});

describe('decideFromPolicies (precedence)', () => {
  it('denies by default when nothing matches', () => {
    expect(decideFromPolicies([], 'get_customer')).toEqual({
      action: 'DENY',
      code: 'NO_MATCHING_POLICY',
      policy: null,
    });
    expect(decideFromPolicies([p('1', 'other_tool', 'ALLOW')], 'get_customer').code).toBe(
      'NO_MATCHING_POLICY',
    );
  });

  it.each([
    ['ALLOW', 'ALLOWED_BY_POLICY'],
    ['REQUIRE_APPROVAL', 'APPROVAL_REQUIRED_BY_POLICY'],
    ['DENY', 'DENIED_BY_POLICY'],
  ] as const)('applies a single exact %s policy', (action, code) => {
    const result = decideFromPolicies([p('1', 'get_customer', action)], 'get_customer');
    expect(result).toMatchObject({ action, code, policy: { id: '1' } });
  });

  it('applies a wildcard policy to any tool', () => {
    expect(decideFromPolicies([p('1', '*', 'ALLOW')], 'anything').action).toBe('ALLOW');
  });

  it.each([
    [[p('a', '*', 'ALLOW'), p('b', 'delete_customer', 'DENY')], 'DENY', 'b'],
    [[p('a', '*', 'DENY'), p('b', 'delete_customer', 'ALLOW')], 'DENY', 'a'],
    [
      [p('a', '*', 'ALLOW'), p('b', 'delete_customer', 'REQUIRE_APPROVAL')],
      'REQUIRE_APPROVAL',
      'b',
    ],
    [
      [p('a', '*', 'REQUIRE_APPROVAL'), p('b', 'delete_customer', 'ALLOW')],
      'REQUIRE_APPROVAL',
      'a',
    ],
    [[p('a', '*', 'REQUIRE_APPROVAL'), p('b', 'delete_customer', 'DENY')], 'DENY', 'b'],
    [[p('a', '*', 'DENY'), p('b', 'delete_customer', 'REQUIRE_APPROVAL')], 'DENY', 'a'],
  ] as const)(
    'resolves conflicts by restrictiveness, not specificity (%#)',
    (policies, action, id) => {
      const result = decideFromPolicies(policies, 'delete_customer');
      expect(result.action).toBe(action);
      expect(result.policy?.id).toBe(id);
      // Order of input never matters.
      expect(decideFromPolicies([...policies].reverse(), 'delete_customer').policy?.id).toBe(id);
    },
  );

  it('prefers the exact policy when equally restrictive', () => {
    const policies = [p('a', '*', 'ALLOW'), p('b', 'get_customer', 'ALLOW')];
    expect(decideFromPolicies(policies, 'get_customer').policy?.id).toBe('b');
    expect(decideFromPolicies([...policies].reverse(), 'get_customer').policy?.id).toBe('b');
  });

  it('matches tool names exactly and case-sensitively', () => {
    const policies = [p('1', 'get_customer', 'ALLOW')];
    for (const name of [
      'Get_Customer',
      'get_customer ',
      'get_customers',
      'get_custome',
      'get-customer',
    ]) {
      expect(decideFromPolicies(policies, name).code).toBe('NO_MATCHING_POLICY');
    }
  });

  it('ignores policies for other tools even if they look related', () => {
    const policies = [p('1', 'read_only_safe_tool', 'ALLOW'), p('2', 'get_*', 'ALLOW')];
    expect(decideFromPolicies(policies, 'get_customer').code).toBe('NO_MATCHING_POLICY');
  });
});

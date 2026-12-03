import { describe, expect, it } from 'vitest';
import { gatewayToolName, toolNameCandidates } from '../../src/gateway/toolNames.js';

describe('gateway tool names', () => {
  it('joins namespace and tool with "__"', () => {
    expect(gatewayToolName('crm', 'get_customer')).toBe('crm__get_customer');
  });

  it('splits a plain name into exactly one candidate', () => {
    expect(toolNameCandidates('crm__get_customer')).toEqual([
      { namespace: 'crm', toolName: 'get_customer' },
    ]);
    // A tool name may itself contain "__"; the namespace never does.
    expect(toolNameCandidates('crm__a__b')).toEqual([{ namespace: 'crm', toolName: 'a__b' }]);
  });

  it('reports every reading of an ambiguous name', () => {
    expect(toolNameCandidates('crm___x')).toEqual([
      { namespace: 'crm', toolName: '_x' },
      { namespace: 'crm_', toolName: 'x' },
    ]);
  });

  it('returns no candidate for malformed names', () => {
    for (const name of [
      '',
      'crm',
      '__tool',
      'crm__',
      'Crm__tool',
      '1crm__tool',
      'crm__to ol',
      'crm__*',
      'crm__tool/../x',
      `crm__${'a'.repeat(129)}`,
      `${'a'.repeat(33)}__tool`,
      'x'.repeat(10_000),
    ]) {
      expect(toolNameCandidates(name), name).toEqual([]);
    }
  });
});

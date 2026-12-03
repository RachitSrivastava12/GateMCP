import { describe, expect, it } from 'vitest';
import { canonicalJson, hashArguments, sha256Hex } from '../src/lib/canonicalJson.js';

describe('canonicalJson', () => {
  it('sorts object keys recursively and omits whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}',
    );
  });

  it('is independent of key insertion order', () => {
    expect(canonicalJson({ x: 1, y: 'two' })).toBe(canonicalJson({ y: 'two', x: 1 }));
  });

  it('preserves array order and string escaping', () => {
    expect(canonicalJson(['b', 'a', 'quote"\n'])).toBe('["b","a","quote\\"\\n"]');
  });

  it.each([
    ['undefined', { a: undefined }],
    ['NaN', { a: Number.NaN }],
    ['Infinity', [Number.POSITIVE_INFINITY]],
    ['bigint', { a: 1n }],
    ['function', { a: () => 1 }],
    ['Date', { a: new Date(0) }],
    ['Map', new Map()],
  ])('rejects %s instead of silently changing the value', (_label, value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError);
  });
});

describe('hashArguments', () => {
  it('produces the same digest for equivalent arguments', () => {
    expect(hashArguments({ id: 7, fields: { name: 'A' } })).toBe(
      hashArguments({ fields: { name: 'A' }, id: 7 }),
    );
  });

  it('produces different digests for different arguments', () => {
    expect(hashArguments({ id: 7 })).not.toBe(hashArguments({ id: 8 }));
    expect(hashArguments({ id: 7 })).not.toBe(hashArguments({ id: '7' }));
  });

  it('returns a 64-character lowercase hex SHA-256 digest', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(hashArguments({})).toMatch(/^[0-9a-f]{64}$/);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson, hashArguments, sha256Hex } from '../../src/lib/canonicalJson.js';
import { ARGUMENT_LIMITS, validateToolArguments } from '../../src/policy/toolArguments.js';

const CUSTOMER_SCHEMA = {
  type: 'object',
  properties: {
    customerId: { type: 'string', pattern: '^cus_[0-9]+$' },
    tier: { type: 'string', enum: ['bronze', 'silver', 'gold'] },
    limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
    notes: { type: 'string', maxLength: 50 },
  },
  required: ['customerId'],
  additionalProperties: false,
};

/** What the official SDK's McpServer emits for a Zod schema (draft-07). */
const SDK_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'email', pattern: '^[^@]+@[^@]+$' },
    n: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
  },
  required: ['id'],
  $schema: 'http://json-schema.org/draft-07/schema#',
};

afterEach(() => {
  vi.restoreAllMocks();
});

function expectInvalid(schema: unknown, args: unknown, code: string) {
  const result = validateToolArguments(schema, args);
  expect(result.valid).toBe(false);
  if (!result.valid) expect(result.code).toBe(code);
  return result;
}

describe('validateToolArguments: valid input', () => {
  it('accepts matching arguments and returns a frozen copy with its hash', () => {
    const args = { customerId: 'cus_42', tier: 'gold' };
    const result = validateToolArguments(CUSTOMER_SCHEMA, args);
    expect(result).toMatchObject({ valid: true, code: 'VALID' });
    if (!result.valid) return;
    expect(result.arguments).toEqual(args);
    expect(result.arguments).not.toBe(args);
    expect(Object.isFrozen(result.arguments)).toBe(true);
    expect(result.argumentsHash).toBe(hashArguments(args));
  });

  it('accepts the schemas the official SDK produces', () => {
    expect(validateToolArguments(SDK_SCHEMA, { id: 'a@b.co', n: 3 }).valid).toBe(true);
    expectInvalid(SDK_SCHEMA, { n: 3 }, 'INVALID_ARGUMENTS');
  });

  it('supports draft-07, 2019-09 and 2020-12 and local references', () => {
    const draft07 = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      definitions: { id: { type: 'string', minLength: 3 } },
      properties: {
        id: { $ref: '#/definitions/id' },
        pair: { type: 'array', items: [{ type: 'number' }, { type: 'string' }] },
      },
    };
    expect(validateToolArguments(draft07, { id: 'abc', pair: [1, 'x'] }).valid).toBe(true);
    expectInvalid(draft07, { id: 'ab' }, 'INVALID_ARGUMENTS');

    const v2019 = {
      $schema: 'https://json-schema.org/draft/2019-09/schema',
      type: 'object',
      properties: { a: { type: 'number' } },
    };
    expect(validateToolArguments(v2019, { a: 1 }).valid).toBe(true);

    const v2020 = {
      type: 'object',
      $defs: { id: { type: 'string' } },
      properties: {
        id: { $ref: '#/$defs/id' },
        pair: { type: 'array', prefixItems: [{ type: 'number' }] },
      },
    };
    expect(validateToolArguments(v2020, { id: 'x', pair: [1] }).valid).toBe(true);
    expectInvalid(v2020, { pair: ['x'] }, 'INVALID_ARGUMENTS');
  });

  it('treats unknown keywords and format as annotations', () => {
    const schema = {
      type: 'object',
      'x-vendor': { anything: true },
      properties: { email: { type: 'string', format: 'email', markdownDescription: '**hi**' } },
    };
    expect(validateToolArguments(schema, { email: 'not-an-email' }).valid).toBe(true);
  });

  it('accepts ordinary data in const/enum/default/examples', () => {
    const schema = {
      type: 'object',
      properties: {
        obj: { type: 'object', default: { id: 'x', ref: 'y' }, examples: [{ name: 'z' }] },
        kind: { enum: ['a', 'b'], const: 'a' },
      },
    };
    expect(validateToolArguments(schema, { obj: {}, kind: 'a' }).valid).toBe(true);
  });
});

describe('validateToolArguments: invalid arguments', () => {
  it.each([
    ['missing required', {}],
    ['wrong type', { customerId: 42 }],
    ['pattern mismatch', { customerId: 'cust-1' }],
    ['enum mismatch', { customerId: 'cus_1', tier: 'platinum' }],
    ['above maximum', { customerId: 'cus_1', limit: 1000 }],
    ['additional property', { customerId: 'cus_1', extra: true }],
  ])('rejects %s', (_label, args) => {
    const result = expectInvalid(CUSTOMER_SCHEMA, args, 'INVALID_ARGUMENTS');
    if (!result.valid) expect(result.issues.length).toBeGreaterThan(0);
  });

  it.each([
    ['array', []],
    ['null', null],
    ['string', 'cus_1'],
    ['number', 1],
    ['Date', new Date()],
    ['Map', new Map()],
  ])('rejects non-object arguments (%s)', (_label, args) => {
    expectInvalid(CUSTOMER_SCHEMA, args, 'INVALID_ARGUMENTS');
  });

  it.each([
    ['undefined value', { customerId: undefined }],
    ['NaN', { customerId: 'cus_1', limit: Number.NaN }],
    ['Infinity', { customerId: 'cus_1', limit: Infinity }],
    ['bigint', { customerId: 'cus_1', limit: 5n }],
    ['function', { customerId: 'cus_1', notes: () => 'x' }],
    ['class instance', { customerId: 'cus_1', notes: new Date() }],
  ])('rejects values that are not plain JSON (%s)', (_label, args) => {
    expectInvalid(CUSTOMER_SCHEMA, args, 'INVALID_ARGUMENTS');
  });

  it('never echoes argument values in errors', () => {
    const secret = 'sk_live_TOPSECRET_value_123';
    const result = expectInvalid(
      { type: 'object', properties: { token: { type: 'string', pattern: '^tok_' } } },
      { token: secret },
      'INVALID_ARGUMENTS',
    );
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain('TOPSECRET');
    // Enum errors do not list the received value either.
    const enumResult = expectInvalid(
      CUSTOMER_SCHEMA,
      { customerId: 'cus_1', tier: secret },
      'INVALID_ARGUMENTS',
    );
    expect(JSON.stringify(enumResult)).not.toContain(secret);
  });

  it('bounds argument size and depth', () => {
    const big = { customerId: 'cus_1', notes: 'x'.repeat(ARGUMENT_LIMITS.maxArgumentBytes) };
    expectInvalid({ type: 'object' }, big, 'ARGUMENTS_TOO_LARGE');
    let deep: Record<string, unknown> = {};
    const root = deep;
    for (let i = 0; i < ARGUMENT_LIMITS.maxArgumentDepth + 5; i++) {
      const next: Record<string, unknown> = {};
      deep.a = next;
      deep = next;
    }
    expectInvalid({ type: 'object' }, root, 'ARGUMENTS_TOO_LARGE');
  });
});

describe('validateToolArguments: no mutation or coercion', () => {
  it('does not apply defaults', () => {
    const result = validateToolArguments(CUSTOMER_SCHEMA, { customerId: 'cus_1' });
    expect(result.valid && result.arguments).toEqual({ customerId: 'cus_1' });
  });

  it('does not coerce types', () => {
    for (const args of [
      { customerId: 'cus_1', limit: '5' },
      { customerId: 'cus_1', limit: true },
    ]) {
      expectInvalid(CUSTOMER_SCHEMA, args, 'INVALID_ARGUMENTS');
    }
    expectInvalid(
      { type: 'object', properties: { s: { type: 'string' } } },
      { s: 5 },
      'INVALID_ARGUMENTS',
    );
  });

  it('does not remove additional properties', () => {
    const schema = {
      type: 'object',
      properties: { a: { type: 'string' } },
      additionalProperties: false,
    };
    expectInvalid(schema, { a: 'x', b: 'y' }, 'INVALID_ARGUMENTS');
  });

  it("leaves the caller's arguments and schema untouched, and isolates the returned copy", () => {
    const args = { customerId: 'cus_7', nested: { list: [1, 2, { k: 'v' }] } };
    const schema = structuredClone({ ...CUSTOMER_SCHEMA, additionalProperties: true });
    const argsBefore = structuredClone(args);
    const schemaBefore = structuredClone(schema);
    const result = validateToolArguments(schema, args);
    expect(args).toEqual(argsBefore);
    expect(schema).toEqual(schemaBefore);
    if (!result.valid) throw new Error('expected valid');

    // Later changes to the caller's object cannot alter what was validated.
    args.customerId = 'cus_999';
    args.nested.list.push(4);
    expect(result.arguments).toEqual(argsBefore);
    expect(result.argumentsHash).toBe(hashArguments(argsBefore));
    // And the validated copy itself cannot be changed.
    expect(() => {
      (result.arguments as Record<string, unknown>).customerId = 'cus_0';
    }).toThrow(TypeError);
    expect(() => {
      (result.arguments.nested as { list: unknown[] }).list.push(5);
    }).toThrow(TypeError);
  });

  it('keeps own "__proto__" keys as data without polluting prototypes', () => {
    const args = JSON.parse('{"customerId":"cus_1","__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >;
    const result = validateToolArguments({ type: 'object' }, args);
    expect(result.valid).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    if (result.valid) expect(Object.keys(result.arguments)).toContain('__proto__');
  });
});

describe('validateToolArguments: untrusted schemas', () => {
  it.each([
    ['not an object', 'string'],
    ['null', null],
    ['array', [{ type: 'object' }]],
    ['missing type', { properties: {} }],
    ['non-object type', { type: 'string' }],
    ['invalid type value', { type: 'object', properties: { a: { type: 42 } } }],
    ['invalid required', { type: 'object', required: 'a' }],
    ['invalid minimum', { type: 'object', properties: { a: { minimum: 'x' } } }],
    ['invalid regex', { type: 'object', properties: { a: { type: 'string', pattern: '(' } } }],
    [
      'dangling local ref',
      { type: 'object', properties: { a: { $ref: '#/definitions/missing' } } },
    ],
    ['unsupported dialect', { $schema: 'http://json-schema.org/draft-04/schema#', type: 'object' }],
    ['unknown dialect', { $schema: 'https://example.com/my-dialect', type: 'object' }],
    ['non-string $schema', { $schema: 7, type: 'object' }],
    [
      'nested $schema',
      { type: 'object', properties: { a: { $schema: 'http://json-schema.org/draft-07/schema#' } } },
    ],
    ['$id', { $id: 'https://example.com/s.json', type: 'object' }],
    ['$anchor', { type: 'object', properties: { a: { $anchor: 'x' } } }],
    ['$dynamicRef', { type: 'object', properties: { a: { $dynamicRef: '#x' } } }],
    ['$recursiveRef', { type: 'object', properties: { a: { $recursiveRef: '#' } } }],
    [
      'overlong pattern',
      { type: 'object', properties: { a: { type: 'string', pattern: 'a'.repeat(1001) } } },
    ],
  ])('rejects a malformed or unsupported schema (%s)', (_label, schema) => {
    expectInvalid(schema, {}, 'UNSUPPORTED_SCHEMA');
  });

  it.each([
    'https://example.com/schema.json',
    'http://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
    'other.json#/defs/a',
    '//example.com/schema',
    'urn:example:schema',
  ])('refuses the remote or relative reference %s without any network access', (ref) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const schema = { type: 'object', properties: { a: { $ref: ref } } };
    expectInvalid(schema, { a: 1 }, 'UNSUPPORTED_SCHEMA');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('bounds schema size, depth and node count', () => {
    const huge = { type: 'object', description: 'x'.repeat(ARGUMENT_LIMITS.maxSchemaBytes) };
    expectInvalid(huge, {}, 'UNSUPPORTED_SCHEMA');

    let deep: Record<string, unknown> = { type: 'object' };
    const root = deep;
    for (let i = 0; i < ARGUMENT_LIMITS.maxSchemaDepth; i++) {
      const next: Record<string, unknown> = { type: 'object' };
      deep.properties = { a: next };
      deep = next;
    }
    expectInvalid(root, {}, 'UNSUPPORTED_SCHEMA');

    const wide = {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: ARGUMENT_LIMITS.maxSchemaNodes }, (_, i) => [`p${i}`, {}]),
      ),
    };
    expectInvalid(wide, {}, 'UNSUPPORTED_SCHEMA');
  });

  it('stops catastrophic regular expressions with a CPU deadline', () => {
    const schema = { type: 'object', properties: { s: { type: 'string', pattern: '^(a+)+$' } } };
    const started = Date.now();
    expectInvalid(schema, { s: `${'a'.repeat(40)}!` }, 'VALIDATION_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(2000);
    // The same schema still works for benign input afterwards.
    expect(validateToolArguments(schema, { s: 'aaa' }).valid).toBe(true);
  });

  it('handles recursive schemas safely', () => {
    const schema = {
      type: 'object',
      properties: { node: { $ref: '#/$defs/node' } },
      $defs: { node: { type: 'object', properties: { child: { $ref: '#/$defs/node' } } } },
    };
    expect(validateToolArguments(schema, { node: { child: { child: {} } } }).valid).toBe(true);
    const selfRef = { type: 'object', properties: { a: { $ref: '#' } } };
    expect(validateToolArguments(selfRef, { a: { a: {} } }).valid).toBe(true);
  });

  it('does not let a schema from one tool affect another', () => {
    const strict = {
      type: 'object',
      properties: { a: { type: 'string' } },
      additionalProperties: false,
    };
    const loose = { type: 'object' };
    expectInvalid(strict, { b: 1 }, 'INVALID_ARGUMENTS');
    expect(validateToolArguments(loose, { b: 1 }).valid).toBe(true);
    expectInvalid(strict, { b: 1 }, 'INVALID_ARGUMENTS');
  });
});

describe('review regressions', () => {
  it('refuses $async schemas, which would make Ajv return a Promise', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      for (const schema of [
        { $async: true, type: 'object', required: ['must'] },
        { type: 'object', properties: { a: { $async: true, type: 'string' } } },
      ]) {
        const result = expectInvalid(schema, { wrong: 1 }, 'UNSUPPORTED_SCHEMA');
        expect(result.valid).toBe(false);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it.each([
    ['remote ref', { x: { $ref: 'https://example.com/s.json' } }],
    ['dynamic ref', { x: { $dynamicRef: '#meta' } }],
    ['$id', { x: { $id: 'https://example.com/s', type: 'string' } }],
    ['$async', { x: { $async: true } }],
  ])('checks data keywords that a local $ref can reach (%s)', (_label, hidden) => {
    for (const keyword of ['default', 'const', 'examples', 'enum']) {
      const container = keyword === 'examples' || keyword === 'enum' ? [hidden] : hidden;
      const pointer =
        keyword === 'examples' || keyword === 'enum' ? `#/${keyword}/0/x` : `#/${keyword}/x`;
      const schema = { type: 'object', [keyword]: container, properties: { a: { $ref: pointer } } };
      expectInvalid(schema, { a: 1 }, 'UNSUPPORTED_SCHEMA');
    }
  });

  it('applies the depth and node limits inside data keywords', () => {
    let deep: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 200; i++) deep = { properties: { a: deep } };
    expectInvalid(
      { type: 'object', default: { x: deep }, properties: { a: { $ref: '#/default/x' } } },
      { a: {} },
      'UNSUPPORTED_SCHEMA',
    );
    const many = Array.from({ length: ARGUMENT_LIMITS.maxSchemaNodes + 1 }, () => ({}));
    expectInvalid({ type: 'object', examples: many }, {}, 'UNSUPPORTED_SCHEMA');
  });

  it('bounds compilation with the deadline', () => {
    // A legitimate but large schema; with a 5 ms budget its compilation
    // (tens of milliseconds) must be cut off. Restored afterwards.
    const limits = ARGUMENT_LIMITS as { compileTimeoutMs: number };
    const original = limits.compileTimeoutMs;
    const schema = {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 500 }, (_, i) => [
          `p${i}`,
          { type: 'string', minLength: 1, pattern: '^[a-z]+$' },
        ]),
      ),
    };
    limits.compileTimeoutMs = 5;
    try {
      const result = expectInvalid(schema, { p0: 'abc' }, 'VALIDATION_TIMEOUT');
      if (!result.valid) expect(result.message).toMatch(/compile/);
    } finally {
      limits.compileTimeoutMs = original;
    }
    expect(validateToolArguments(schema, { p0: 'abc' }).valid).toBe(true);
  });

  it('fails safely on recursive local references', () => {
    // Infinite recursion without consuming input: stack exhaustion, fail closed.
    for (const schema of [
      { type: 'object', $ref: '#' },
      { type: 'object', allOf: [{ $ref: '#' }] },
      {
        type: 'object',
        $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/a' } },
        $ref: '#/$defs/a',
      },
    ]) {
      expectInvalid(schema, {}, 'UNSUPPORTED_SCHEMA');
    }
    // Exponential recursion over (depth-limited) input: stopped by the deadline.
    let data: Record<string, unknown> = {};
    const root = data;
    for (let i = 0; i < 60; i++) {
      const next: Record<string, unknown> = {};
      data.a = next;
      data = next;
    }
    const exponential = {
      type: 'object',
      properties: { a: { anyOf: [{ allOf: [{ $ref: '#' }, false] }, { $ref: '#' }] } },
    };
    const started = Date.now();
    const result = expectInvalid(exponential, root, 'VALIDATION_TIMEOUT');
    if (!result.valid) expect(result.message).toMatch(/Validating/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it.each([
    ['negative zero', '{"a":-0,"b":[-0.0,0]}'],
    [
      'lone surrogates and control characters',
      '{"s":"\\ud800x\\udfff","c":"\\u0000\\u001f\\u2028"}',
    ],
    ['integer-like and unicode keys', '{"10":1,"2":2,"é":3,"e\\u0301":4,"":5}'],
    ['exponent and large numbers', '{"x":1e21,"y":1.5e-7,"z":9007199254740993,"w":0.1}'],
    ['own __proto__ key', '{"__proto__":{"polluted":true},"k":[{},[],null,true]}'],
    ['nested structures', '{"a":{"b":{"c":[1,{"d":"e"}]}},"z":[]}'],
  ])('returns arguments whose canonical JSON is exactly what was hashed (%s)', (_label, json) => {
    const input = JSON.parse(json) as Record<string, unknown>;
    const result = validateToolArguments({ type: 'object' }, input);
    if (!result.valid) throw new Error(result.code);
    const encoded = canonicalJson(result.arguments);
    expect(encoded).toBe(canonicalJson(input));
    expect(result.argumentsHash).toBe(sha256Hex(encoded));
    expect(result.argumentsHash).toBe(hashArguments(result.arguments));
    expect(canonicalJson(JSON.parse(encoded))).toBe(encoded);
  });

  it('binds the result to a single read of arguments with changing getters', () => {
    let reads = 0;
    const args = {
      get token() {
        reads++;
        return reads === 1 ? 'first' : 'second';
      },
    };
    const result = validateToolArguments(
      { type: 'object', properties: { token: { const: 'first' } } },
      args,
    );
    if (!result.valid) throw new Error(result.code);
    expect(result.arguments).toEqual({ token: 'first' });
    expect(result.argumentsHash).toBe(hashArguments({ token: 'first' }));
    expect(reads).toBe(1);
  });
});

describe('validation issues never reveal argument keys or values', () => {
  const SENSITIVE_KEY = 'alice.smith@example.com';
  const SENSITIVE_VALUE = 'sk_live_9f8e7d';

  it.each([
    [
      'a wrong type under a sensitive key',
      {
        type: 'object',
        properties: { owners: { type: 'object', additionalProperties: { type: 'integer' } } },
      },
      { owners: { [SENSITIVE_KEY]: SENSITIVE_VALUE } },
    ],
    [
      'a forbidden additional property',
      { type: 'object', properties: {}, additionalProperties: false },
      { [SENSITIVE_KEY]: SENSITIVE_VALUE },
    ],
    [
      'a property name that fails propertyNames',
      { type: 'object', propertyNames: { maxLength: 3 } },
      { [SENSITIVE_KEY]: SENSITIVE_VALUE },
    ],
    [
      'a missing required property',
      { type: 'object', required: [SENSITIVE_KEY] },
      { other: SENSITIVE_VALUE },
    ],
  ])('%s', (_label, schema, args) => {
    const result = validateToolArguments(schema, args);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.issues.length).toBeGreaterThan(0);
    for (const issue of result.issues) {
      expect(Object.keys(issue).sort()).toEqual(['keyword', 'message']);
    }
    const text = JSON.stringify(result);
    expect(text).not.toContain(SENSITIVE_KEY);
    expect(text).not.toContain(SENSITIVE_VALUE);
    expect(text).not.toContain('alice');
  });

  it('does not echo an arbitrary keyword string from the schema', () => {
    // Custom keywords never produce errors in Ajv, so the keyword in an issue
    // is always a standard one; the sanitizer is a second line of defence.
    const result = validateToolArguments(
      { type: 'object', properties: { a: { type: 'string' } } },
      { a: 1 },
    );
    expect(result.valid).toBe(false);
    if (!result.valid)
      expect(result.issues).toEqual([
        { keyword: 'type', message: 'Argument does not satisfy the "type" constraint' },
      ]);
  });
});

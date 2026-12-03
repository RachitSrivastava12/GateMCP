import { createHash } from 'node:crypto';

/**
 * Serializes a JSON value deterministically: object keys are sorted
 * recursively and no insignificant whitespace is emitted. Values that JSON
 * cannot represent faithfully (undefined, functions, symbols, bigint,
 * non-finite numbers, non-plain objects) are rejected rather than silently
 * dropped, so two different inputs can never produce the same encoding.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('Non-finite numbers are not valid JSON');
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
      const proto = Object.getPrototypeOf(value) as unknown;
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError('Only plain objects are valid JSON objects');
      }
      const record = value as Record<string, unknown>;
      const entries = Object.keys(record)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
      return `{${entries.join(',')}}`;
    }
    default:
      throw new TypeError(`Values of type ${typeof value} are not valid JSON`);
  }
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** SHA-256 (hex) of the canonical JSON encoding; binds approvals to exact arguments. */
export function hashArguments(args: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(args));
}

import { createRequire } from 'node:module';
import vm from 'node:vm';
import type { ErrorObject, Options, ValidateFunction } from 'ajv';
import { canonicalJson, sha256Hex } from '../lib/canonicalJson.js';

// Ajv ships CommonJS classes; createRequire keeps their construct signatures intact.
const require = createRequire(import.meta.url);
type AjvClass = new (options: Options) => {
  compile(schema: object): ValidateFunction;
};
const { default: AjvDraft07 } = require('ajv') as { default: AjvClass };
const { default: Ajv2019 } = require('ajv/dist/2019') as { default: AjvClass };
const { default: Ajv2020 } = require('ajv/dist/2020') as { default: AjvClass };

/** Limits on untrusted upstream schemas and on agent-supplied arguments. */
export const ARGUMENT_LIMITS = {
  maxSchemaBytes: 64 * 1024,
  maxSchemaDepth: 32,
  maxSchemaNodes: 5_000,
  maxPatternLength: 1_000,
  maxArgumentBytes: 64 * 1024,
  maxArgumentDepth: 64,
  /**
   * Wall-clock budgets (Node vm timeouts) for compiling the schema and for
   * validating the arguments. Compilation runs no regular expressions and is
   * already bounded by the size, depth and node limits above; its budget only
   * stops pathological code generation, so it leaves room for a slow or
   * shared CPU. Validation is where ReDoS and exponential recursion happen.
   */
  compileTimeoutMs: 1_000,
  validateTimeoutMs: 250,
} as const;

/**
 * Dialects accepted in `$schema`. Without `$schema`, 2020-12 is assumed, as
 * the MCP specification prescribes. Anything else is refused.
 */
const DIALECTS: Record<string, AjvClass> = {
  'http://json-schema.org/draft-07/schema': AjvDraft07,
  'https://json-schema.org/draft/2019-09/schema': Ajv2019,
  'https://json-schema.org/draft/2020-12/schema': Ajv2020,
};

/**
 * Keywords that change base URIs, resolve dynamically or make validation
 * asynchronous; never needed for tool inputs.
 */
const FORBIDDEN_KEYWORDS = new Set([
  // Makes Ajv compile an asynchronous validator that returns a Promise.
  '$async',
  '$id',
  '$anchor',
  '$dynamicAnchor',
  '$dynamicRef',
  '$recursiveAnchor',
  '$recursiveRef',
]);

export type ArgumentValidationCode =
  | 'VALID'
  | 'INVALID_ARGUMENTS'
  | 'ARGUMENTS_TOO_LARGE'
  | 'UNSUPPORTED_SCHEMA'
  | 'VALIDATION_TIMEOUT';

/**
 * One validation failure. Deliberately carries no location: a JSON Pointer
 * into the arguments is built from their keys, and a key can itself be
 * sensitive (for example an email address used as a map key). Neither the
 * argument values nor the keys are ever reported.
 */
export interface ArgumentIssue {
  keyword: string;
  message: string;
}

export type ArgumentValidationResult =
  | {
      valid: true;
      code: 'VALID';
      /**
       * A deep-frozen copy of exactly what was validated. Execute this object
       * (or arguments matching argumentsHash), never the caller's original.
       */
      arguments: Readonly<Record<string, unknown>>;
      /** SHA-256 of the canonical JSON encoding of `arguments`. */
      argumentsHash: string;
    }
  | {
      valid: false;
      code: Exclude<ArgumentValidationCode, 'VALID'>;
      message: string;
      issues: ArgumentIssue[];
    };

class UnsupportedSchema extends Error {}
class TimedOut extends Error {}

function fail(
  code: Exclude<ArgumentValidationCode, 'VALID'>,
  message: string,
  issues: ArgumentIssue[] = [],
): ArgumentValidationResult {
  return { valid: false, code, message, issues };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * Structural checks on an untrusted schema before Ajv sees it: size, depth
 * and node limits; only local "#..." references (so nothing can point at a
 * remote document); no base-URI or dynamic-reference keywords; bounded
 * regular-expression sources. Every position is checked, including data
 * keywords. Conservative: a property literally named "$ref" or "$id" is also
 * refused.
 */
function checkSchemaShape(schema: unknown): void {
  let nodes = 0;
  const walk = (node: unknown, depth: number): void => {
    if (depth > ARGUMENT_LIMITS.maxSchemaDepth)
      throw new UnsupportedSchema('Schema is nested too deeply');
    if (Array.isArray(node)) {
      if (++nodes > ARGUMENT_LIMITS.maxSchemaNodes)
        throw new UnsupportedSchema('Schema is too large');
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    if (!isPlainObject(node)) throw new UnsupportedSchema('Schema is not plain JSON');
    if (++nodes > ARGUMENT_LIMITS.maxSchemaNodes)
      throw new UnsupportedSchema('Schema is too large');
    for (const [key, value] of Object.entries(node)) {
      if (FORBIDDEN_KEYWORDS.has(key)) {
        throw new UnsupportedSchema(`Schema keyword ${key} is not supported`);
      }
      if (key === '$ref' && (typeof value !== 'string' || !value.startsWith('#'))) {
        throw new UnsupportedSchema('Only local schema references (#...) are supported');
      }
      if (key === '$schema' && depth > 0) {
        throw new UnsupportedSchema('Nested $schema is not supported');
      }
      if (
        key === 'pattern' &&
        typeof value === 'string' &&
        value.length > ARGUMENT_LIMITS.maxPatternLength
      ) {
        throw new UnsupportedSchema('Schema pattern is too long');
      }
      if (key === 'patternProperties' && isPlainObject(value)) {
        for (const source of Object.keys(value)) {
          if (source.length > ARGUMENT_LIMITS.maxPatternLength) {
            throw new UnsupportedSchema('Schema pattern is too long');
          }
        }
      }
      // Values of data keywords (const, enum, default, examples) are walked
      // too: a local $ref can point into them, and Ajv then compiles what it
      // finds there as a schema. Conservative: keyword-like keys in data are
      // treated as keywords.
      walk(value, depth + 1);
    }
  };
  walk(schema, 0);
}

function checkArgumentDepth(value: unknown, depth = 0): boolean {
  if (depth > ARGUMENT_LIMITS.maxArgumentDepth) return false;
  if (typeof value !== 'object' || value === null) return true;
  const children = Array.isArray(value) ? value : Object.values(value);
  return children.every((child) => checkArgumentDepth(child, depth + 1));
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Runs `task` with a hard deadline. Node's vm timeout terminates synchronous
 * execution, including a catastrophically backtracking regular expression
 * inside Ajv's generated code.
 *
 * The vm context is used only as a watchdog, NOT as a security sandbox:
 * `task` and Ajv's generated code run in the main realm with full access.
 * Safety rests on the structural schema checks above and on Ajv being
 * configured without a schema loader, $data, or asynchronous validation.
 */
const sandbox = vm.createContext(Object.create(null) as object);
const runTask = new vm.Script('task()');
function withDeadline<T>(task: () => T, timeout: number): T {
  (sandbox as { task?: () => T }).task = task;
  try {
    return runTask.runInContext(sandbox, { timeout }) as T;
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new TimedOut();
    throw error;
  } finally {
    delete (sandbox as { task?: () => T }).task;
  }
}

const AJV_OPTIONS: Options = {
  // Unknown keywords are annotations; they must not make real schemas unusable.
  strict: false,
  // One error is enough to reject, and keeps the work bounded.
  allErrors: false,
  // `format` is treated as an annotation, as JSON Schema 2019-09+ specifies.
  validateFormats: false,
  validateSchema: true,
  // Never change the data: no defaults, no type coercion, nothing removed.
  useDefaults: false,
  coerceTypes: false,
  removeAdditional: false,
  // No $data references and no remote loading (loadSchema is not configured,
  // and compile() is synchronous). The schema registry is per instance, and
  // every call uses a fresh instance, so nothing is shared between tools; it
  // stays enabled because root references ("#") need it.
  $data: false,
  inlineRefs: true,
  messages: true,
  logger: false,
};

/**
 * Warm-up: the first compile per dialect pays one-time costs (meta-schema
 * setup, JIT) several times the steady-state cost. Paying them at startup,
 * outside any deadline, keeps the first real tool call from timing out.
 */
for (const dialect of Object.values(DIALECTS)) {
  const warm = new dialect(AJV_OPTIONS).compile({
    type: 'object',
    properties: { a: { type: 'string', pattern: '^a' } },
  });
  warm({ a: 'a' });
}

/**
 * Generic per-keyword messages; Ajv's own messages can quote schema values,
 * and its instancePath and params can name argument keys, so neither is used.
 * The keyword comes from the (untrusted) schema, so it is bounded and
 * restricted to identifier characters.
 */
function toIssue(error: ErrorObject): ArgumentIssue {
  const keyword = /^[A-Za-z$][A-Za-z0-9_$]{0,63}$/.test(error.keyword) ? error.keyword : 'unknown';
  return {
    keyword,
    message: `Argument does not satisfy the "${keyword}" constraint`,
  };
}

/**
 * Validates tool arguments against an upstream tool's input schema.
 *
 * Both are untrusted: the schema comes from the upstream server, the
 * arguments from an agent or a model. Nothing is coerced or removed. The
 * arguments are first copied through canonical JSON (rejecting anything that
 * is not plain JSON), the copy is validated and deep-frozen, and its hash is
 * returned with it. Callers must execute that copy, so what runs is exactly
 * what was validated.
 *
 * Every schema is compiled by a fresh Ajv instance with no network access,
 * so no state is shared between tools or servers.
 */
export function validateToolArguments(
  inputSchema: unknown,
  args: unknown,
): ArgumentValidationResult {
  // 1. The arguments: a plain JSON object of bounded size and depth.
  if (!isPlainObject(args)) {
    return fail('INVALID_ARGUMENTS', 'Arguments must be a JSON object');
  }
  let canonical: string;
  try {
    canonical = canonicalJson(args);
  } catch {
    return fail('INVALID_ARGUMENTS', 'Arguments must contain only JSON values');
  }
  if (Buffer.byteLength(canonical, 'utf8') > ARGUMENT_LIMITS.maxArgumentBytes) {
    return fail('ARGUMENTS_TOO_LARGE', 'Arguments exceed the size limit');
  }
  const copy = JSON.parse(canonical) as Record<string, unknown>;
  if (!checkArgumentDepth(copy)) {
    return fail('ARGUMENTS_TOO_LARGE', 'Arguments are nested too deeply');
  }

  // 2. The schema: bounded, local-only, of a supported dialect, top-level object.
  let validate: ValidateFunction;
  try {
    if (!isPlainObject(inputSchema)) throw new UnsupportedSchema('Schema must be an object');
    const serialized = JSON.stringify(inputSchema);
    if (Buffer.byteLength(serialized, 'utf8') > ARGUMENT_LIMITS.maxSchemaBytes) {
      throw new UnsupportedSchema('Schema is too large');
    }
    // Work on a private copy so the caller's schema object cannot change underneath.
    const schema = JSON.parse(serialized) as Record<string, unknown>;
    checkSchemaShape(schema);
    if (schema.type !== 'object') {
      throw new UnsupportedSchema('Tool input schemas must have type "object"');
    }
    const declared = schema.$schema;
    if (declared !== undefined && typeof declared !== 'string') {
      throw new UnsupportedSchema('Unsupported $schema');
    }
    const dialect =
      DIALECTS[(declared ?? 'https://json-schema.org/draft/2020-12/schema').replace(/#$/, '')];
    if (!dialect) throw new UnsupportedSchema('Unsupported $schema dialect');
    validate = withDeadline(
      () => new dialect(AJV_OPTIONS).compile(schema),
      ARGUMENT_LIMITS.compileTimeoutMs,
    );
  } catch (error) {
    if (error instanceof TimedOut) {
      return fail('VALIDATION_TIMEOUT', 'The tool schema is too complex to compile');
    }
    const message =
      error instanceof UnsupportedSchema
        ? error.message
        : 'The tool input schema is invalid or unsupported';
    return fail('UNSUPPORTED_SCHEMA', message);
  }

  // 3. Validate the frozen copy under the CPU deadline.
  const frozen = deepFreeze(copy);
  let outcome: unknown;
  try {
    outcome = withDeadline((): unknown => validate(frozen), ARGUMENT_LIMITS.validateTimeoutMs);
  } catch (error) {
    if (error instanceof TimedOut) {
      return fail('VALIDATION_TIMEOUT', 'Validating the arguments took too long');
    }
    // e.g. stack exhaustion from a recursive schema; fail closed.
    return fail('UNSUPPORTED_SCHEMA', 'The tool input schema could not be evaluated');
  }
  // Only a synchronous boolean counts. Anything else (e.g. a Promise from an
  // asynchronous validator) fails closed; a rejected Promise is observed so it
  // cannot surface as an unhandled rejection.
  if (outcome !== true && outcome !== false) {
    if (outcome instanceof Promise) outcome.catch(() => undefined);
    return fail('UNSUPPORTED_SCHEMA', 'The tool input schema could not be evaluated');
  }
  if (!outcome) {
    return fail(
      'INVALID_ARGUMENTS',
      'Arguments do not match the tool input schema',
      (validate.errors ?? []).slice(0, 10).map(toIssue),
    );
  }

  // 4. Defence in depth: the validated object must still encode identically.
  const after = canonicalJson(frozen);
  if (after !== canonical) {
    return fail('INVALID_ARGUMENTS', 'Arguments changed during validation');
  }
  return { valid: true, code: 'VALID', arguments: frozen, argumentsHash: sha256Hex(canonical) };
}

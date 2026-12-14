import { createHash } from 'node:crypto';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/client/validators/cf-worker';

/** A tool's description longer than this is refused: it would sit in every turn's prompt. */
export const MAX_DESCRIPTION_CHARS: number = 4_000;
/** An input schema longer than this, as JSON, is refused for the same reason. */
export const MAX_SCHEMA_CHARS: number = 16_000;
/** How deep a schema may nest for strict mode; deeper ones go best effort. */
const MAX_STRICT_DEPTH = 5;

/** Plain JSON objects only: what `JSON.parse` makes. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON with every object's keys sorted, so equal definitions read the same. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** What a fingerprint covers: what the model sees of the tool and whether it may write. */
export interface FingerprintedDefinition {
  readonly name: string;
  readonly description: string | undefined;
  readonly inputSchema: unknown;
  readonly readOnlyHint: boolean | undefined;
}

/**
 * A tool definition's fingerprint, `sha256:` and the first 32 hex digits (128 bits) of the
 * SHA-256 of its canonical JSON: short enough to pin in `allow`, too long to forge a match.
 */
export function fingerprint(definition: FingerprintedDefinition): string {
  const hash = createHash('sha256').update(canonical(definition)).digest('hex');
  return `sha256:${hash.slice(0, 32)}`;
}

export const FINGERPRINT: RegExp = /^sha256:[0-9a-f]{32}$/;

/**
 * Keywords strict mode is sure to accept, from the Structured Outputs guide's supported subset
 * (checked 2026-11-30); any other, `title` and `const` among them, sends the schema best effort.
 */
const STRICT_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'description',
  'anyOf',
  '$defs',
  '$ref',
]);

function strictCompatible(schema: unknown, depth: number): boolean {
  if (!isPlainObject(schema) || depth > MAX_STRICT_DEPTH) return false;
  for (const key of Object.keys(schema)) {
    if (!STRICT_KEYWORDS.has(key)) return false;
  }
  const ref = schema['$ref'];
  if (ref !== undefined && (typeof ref !== 'string' || !ref.startsWith('#/'))) return false;
  const defs = schema['$defs'];
  if (defs !== undefined) {
    if (!isPlainObject(defs)) return false;
    if (!Object.values(defs).every((each) => strictCompatible(each, depth + 1))) return false;
  }
  const anyOf = schema['anyOf'];
  if (anyOf !== undefined) {
    if (!Array.isArray(anyOf) || !anyOf.every((each) => strictCompatible(each, depth + 1))) {
      return false;
    }
  }
  const items = schema['items'];
  if (items !== undefined && !strictCompatible(items, depth + 1)) return false;
  const type = schema['type'];
  const types = Array.isArray(type) ? type : [type];
  const properties = schema['properties'];
  if (types.includes('object') || properties !== undefined) {
    if (!isPlainObject(properties)) return false;
    if (schema['additionalProperties'] !== false) return false;
    const required = schema['required'];
    const names = Object.keys(properties);
    if (!Array.isArray(required) || !names.every((name) => required.includes(name))) return false;
    if (!Object.values(properties).every((each) => strictCompatible(each, depth + 1))) {
      return false;
    }
  } else if (schema['additionalProperties'] !== undefined || schema['required'] !== undefined) {
    return false;
  }
  return true;
}

/**
 * Whether OpenAI's strict mode surely accepts the schema: every object closed
 * (`additionalProperties: false`) with all its properties required, and only keywords strict
 * mode supports. Strict mode refuses the whole request otherwise, so anything unsure goes best
 * effort (`strict: false`), checked by askdare before the call.
 */
export function isStrictCompatible(schema: Record<string, unknown>): boolean {
  return schema['type'] === 'object' && strictCompatible(schema, 0);
}

export type ArgumentCheck =
  | { readonly valid: true }
  | { readonly valid: false; readonly message: string };

const validator = new CfWorkerJsonSchemaValidator({ shortcircuit: false });

/**
 * A checker for a listed input schema, or why it can't be checked. `@cfworker/json-schema`
 * (bundled in the SDK) interprets the schema, so nothing in it is compiled to code; remote
 * `$ref`s are never fetched.
 */
export function argumentChecker(
  schema: unknown,
): ((args: unknown) => ArgumentCheck) | { readonly refused: string } {
  if (!isPlainObject(schema) || schema['type'] !== 'object') {
    return { refused: 'its input schema is not a JSON Schema object' };
  }
  let json: string;
  try {
    json = JSON.stringify(schema);
  } catch {
    return { refused: 'its input schema is not JSON' };
  }
  if (json.length > MAX_SCHEMA_CHARS) {
    return { refused: `its input schema is longer than ${MAX_SCHEMA_CHARS} characters` };
  }
  let check: (input: unknown) => { valid: boolean; errorMessage?: string | undefined };
  try {
    check = validator.getValidator(schema as never);
    // A schema that can't check the simplest arguments can't check any.
    check({});
  } catch {
    return { refused: 'its input schema could not be checked' };
  }
  return (args) => {
    try {
      const result = check(args);
      if (result.valid) return { valid: true };
      const message = (result.errorMessage ?? 'the arguments do not fit the schema').slice(0, 500);
      return { valid: false, message };
    } catch {
      return { valid: false, message: 'the arguments could not be checked' };
    }
  };
}

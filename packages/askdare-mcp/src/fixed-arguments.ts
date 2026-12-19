import { type ArgumentCheck, argumentChecker, isPlainObject } from './schema';

/** How deep a fixed value may nest, so a cyclic one is refused instead of overflowing the stack. */
const MAX_DEPTH = 32;

/**
 * Root keywords that combine schemas or constrain the properties as a whole: askdare can't
 * reliably take one property out of a schema that uses them.
 */
const WHOLE_SCHEMA_KEYWORDS: readonly string[] = [
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
  '$ref',
  '$dynamicRef',
  'dependentRequired',
  'dependentSchemas',
  'dependencies',
  'patternProperties',
  'propertyNames',
  'unevaluatedProperties',
  'minProperties',
  'maxProperties',
  'const',
  'enum',
  '$recursiveRef',
];

/** Keywords whose string value refers to another schema. */
const REFERENCE_KEYWORDS: ReadonlySet<string> = new Set(['$ref', '$dynamicRef', '$recursiveRef']);

/** An `allow` entry's fixed arguments by name: a JSON value, or a function of the call's context. */
export type FixedArguments = Readonly<Record<string, unknown>>;

/** Why a tool's fixed arguments don't fit its listed schema. Never holds a value. */
export interface FixedArgumentRefusal {
  readonly argument: string;
  readonly reason: string;
}

/** A tool's schema with its fixed arguments taken out, and the checker of the model's arguments. */
export interface FixedSchema {
  /** Still has `$schema`, for the validator. */
  readonly schema: Record<string, unknown>;
  readonly check: (args: unknown) => ArgumentCheck;
}

/** `Object.prototype` or `null`: what `isPlainObject` alone lets through includes a `Date`. */
function hasPlainPrototype(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function jsonValue(value: unknown, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((each) => jsonValue(each, depth + 1));
  return (
    typeof value === 'object' &&
    hasPlainPrototype(value) &&
    Object.values(value).every((each) => jsonValue(each, depth + 1))
  );
}

/**
 * A string, a finite number, a boolean, `null`, or arrays and plain objects of those, at most
 * 32 levels deep.
 */
export function isJsonValue(value: unknown): boolean {
  return jsonValue(value, 0);
}

/**
 * Checks an `allow` entry's `arguments` at startup. JSON values are copied, so a later change to
 * the app's object can't reach a call unchecked.
 */
export function parseFixedArguments(
  tool: string,
  value: unknown,
  problems: string[],
): FixedArguments | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value) || !hasPlainPrototype(value)) {
    problems.push(`arguments of "${tool}" must be an object of argument names and values`);
    return undefined;
  }
  const entries = Object.entries(value);
  if (entries.some(([name]) => name === '')) {
    problems.push(`arguments of "${tool}" must name each argument`);
  }
  if (!entries.every(([, each]) => typeof each === 'function' || isJsonValue(each))) {
    problems.push(`arguments of "${tool}" must be JSON values or functions`);
    // Copying a cyclic value would throw before mcpTools reports the problem.
    return undefined;
  }
  if (entries.length === 0) return undefined;
  return Object.fromEntries(
    entries.map(([name, each]) => [
      name,
      typeof each === 'function' ? each : JSON.parse(JSON.stringify(each)),
    ]),
  );
}

/**
 * Where a reference may lead once the fixed properties are gone: the fixed argument it points
 * into, `true` when askdare can't tell (the whole schema, an anchor, another document), or `false`
 * for a JSON pointer into `$defs`, `definitions` or a property that stays.
 */
function leadsInto(reference: string, fixedNames: ReadonlySet<string>): string | boolean {
  if (!reference.startsWith('#/')) return true;
  let pointer: string;
  try {
    pointer = decodeURIComponent(reference.slice(2));
  } catch {
    return true;
  }
  const [first, second] = pointer
    .split('/')
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
  if (second === undefined) return true;
  if (first === '$defs' || first === 'definitions') return false;
  if (first !== 'properties') return true;
  return fixedNames.has(second) ? second : false;
}

/**
 * The first reference in the schema the model keeps that may lead into a fixed property. The
 * validator follows a reference only when it checks an argument, so a dangling one would fail
 * every call instead of leaving the tool out. The fixed properties' own references leave with them.
 */
function reachingReference(
  schema: Record<string, unknown>,
  fixedNames: ReadonlySet<string>,
): string | true | undefined {
  const properties = schema['properties'];
  const pending: unknown[] = [schema];
  while (pending.length > 0) {
    const node = pending.pop();
    if (typeof node !== 'object' || node === null) continue;
    for (const [key, value] of Object.entries(node)) {
      if (node === properties && fixedNames.has(key)) continue;
      if (REFERENCE_KEYWORDS.has(key) && typeof value === 'string') {
        const target = leadsInto(value, fixedNames);
        if (target !== false) return target;
      }
      pending.push(value);
    }
  }
  return undefined;
}

/**
 * The listed input schema without the fixed arguments, or why they can't be fixed in it. Only
 * top-level properties can be fixed, each as a whole, and each static value must fit the schema.
 */
export function fixSchema(
  schema: Record<string, unknown>,
  fixed: FixedArguments,
): FixedSchema | { readonly refusal: FixedArgumentRefusal } {
  const names = Object.keys(fixed);
  // Every fixed argument, for a refusal that isn't about one of them.
  const all = names.join('", "');
  const keyword = WHOLE_SCHEMA_KEYWORDS.find((key) => schema[key] !== undefined);
  if (keyword !== undefined) {
    return {
      refusal: {
        argument: all,
        reason: `its input schema uses ${keyword} at the root, so one property can't be taken out of it`,
      },
    };
  }
  const properties = isPlainObject(schema['properties']) ? schema['properties'] : {};
  const missing = names.find((name) => !Object.hasOwn(properties, name));
  if (missing !== undefined) {
    return {
      refusal: { argument: missing, reason: "it isn't a top-level property of its input schema" },
    };
  }
  const fixedNames = new Set(names);
  const reference = reachingReference(schema, fixedNames);
  if (reference === true) {
    return {
      refusal: {
        argument: all,
        reason:
          "its input schema has a $ref outside $defs and its other properties, so one property can't be taken out of it",
      },
    };
  }
  if (reference !== undefined) {
    return {
      refusal: {
        argument: reference,
        reason: 'another part of its input schema refers to it with $ref',
      },
    };
  }
  for (const name of names) {
    const value = fixed[name];
    // A function's value is only known at the call, which checks it.
    if (typeof value === 'function') continue;
    // The whole schema, so `$ref`s into `$defs` still resolve. The validator's message may quote
    // the value, so only whether it fits is kept.
    const check = argumentChecker({ ...schema, required: [name] });
    if (typeof check !== 'function' || !check({ [name]: value }).valid) {
      return { refusal: { argument: name, reason: "its value doesn't fit the input schema" } };
    }
  }
  const reduced: Record<string, unknown> = {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(properties).filter(([name]) => !fixedNames.has(name)),
    ),
  };
  // Kept even when empty: strict mode needs `required`.
  const required = schema['required'];
  if (Array.isArray(required)) {
    reduced['required'] = required.filter((name) => !fixedNames.has(name));
  }
  const check = argumentChecker(reduced);
  if (typeof check !== 'function') {
    return { refusal: { argument: all, reason: check.refused } };
  }
  return {
    schema: reduced,
    check: (args) => {
      // Even where the schema allows extra properties.
      const set = isPlainObject(args) ? names.find((name) => Object.hasOwn(args, name)) : undefined;
      if (set !== undefined)
        return { valid: false, message: `${set} is set by the app. Leave it out.` };
      return check(args);
    },
  };
}

// A tsdown (Rolldown) plugin for the React build: drops marked's default instance and the
// `marked()` function from the bundled copy of marked, so the Parser, Renderer and the rest of
// what only `marked()` uses can be tree-shaken. askdare uses `Lexer` alone (src/react/markdown.tsx)
// and renders tokens itself. marked declares no `sideEffects`, and its module creates
// `new Marked()` and fills properties of `marked` when it loads, so a bundler keeps all of it.
//
// The bundled file is minified, so the cut is found by shape: from `var <v>=new <Marked>;` (the
// default instance, the first statement after the classes) to the module's `export{…}`. What is
// removed only builds `marked()` and its shortcuts; none of it runs code or changes the state that
// `Lexer` reads. The export list keeps every name declared before the cut. If marked changes this
// shape, the build fails here instead of silently shipping all of marked again.
//
// Then the rule sets askdare never turns on go too (`dropUnusedRules`): it lexes with `gfm` and
// neither `pedantic` nor `breaks`, so those tables point at the GFM rules, and the regular
// expressions only they used are cut from the module.
//
// Last, the options are folded into the code (`foldLexerOptions`). Their values are fixed because
// `Lexer.lex(text, { gfm: true })` in src/react/markdown.tsx is the only call in every build that
// uses this plugin. The Lexer and its Tokenizer then read `this.options` as `{ gfm: true }` plus
// the `tokenizer` the Lexer adds. So `gfm` reads become `true`, reads of `pedantic`, `breaks`,
// `silent`, `extensions` and `hooks` become `undefined`, and the build drops the code for other
// values. Another option at that call needs this list changed too.
import { parseAst } from 'vite';

const MARKED = /[\\/]node_modules[\\/]marked[\\/]lib[\\/]marked\.esm\.js$/;

/** Escapes every regular-expression metacharacter, so a minified name is matched literally. */
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Rewrites marked's ESM build so that only its classes and defaults are left, with askdare's
 * options folded in.
 */
export function lexerOnlyMarked(code: string): string {
  const exports = code.lastIndexOf('export{');
  const close = code.indexOf('};', exports);
  if (exports === -1 || close === -1) throw new Error('marked-lexer-only: no export list found');
  const names = new Map(
    code
      .slice(exports + 'export{'.length, close)
      .split(',')
      .map((entry) => {
        const [local = '', exported = local] = entry.trim().split(/\s+as\s+/);
        return [exported, local] as const;
      }),
  );
  const marked = names.get('Marked');
  const instance = marked
    ? new RegExp(`var [\\w$]+=new ${escapeRegExp(marked)};`).exec(code)
    : null;
  if (!instance) throw new Error('marked-lexer-only: no `new Marked()` instance found');
  const kept = code.slice(0, instance.index);
  const declared = (local: string): boolean => {
    const name = escapeRegExp(local);
    return new RegExp(`(?:var|let|const|function|class)\\s+${name}\\b|[,{]${name}=`).test(kept);
  };
  const list = [...names].filter(([, local]) => declared(local));
  if (!list.some(([exported]) => exported === 'Lexer')) {
    throw new Error('marked-lexer-only: Lexer is not declared before the cut');
  }
  return foldLexerOptions(
    dropUnusedRules(
      `${kept}export{${list.map(([exported, local]) => `${local} as ${exported}`).join(',')}};`,
    ),
  );
}

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

/** How often each identifier appears, the binding included: 1 means declared and never used. */
function identifiers(node: unknown, counts = new Map<string, number>()): Map<string, number> {
  if (Array.isArray(node)) {
    for (const child of node) identifiers(child, counts);
  } else if (typeof node === 'object' && node !== null) {
    const { type, name } = node as { type?: unknown; name?: unknown };
    if (type === 'Identifier' && typeof name === 'string') {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    for (const child of Object.values(node)) identifiers(child, counts);
  }
  return counts;
}

/** The module's top-level `var` declarations. */
function declarations(code: string): Node[] {
  return (parseAst(code).body as unknown as Node[]).filter(
    (statement) => statement.type === 'VariableDeclaration',
  );
}

/** Top-level variables nothing uses, by name. */
function unused(code: string): Set<string> {
  const counts = identifiers(parseAst(code));
  return new Set(
    declarations(code).flatMap((statement) =>
      (statement['declarations'] as Node[]).flatMap((declarator) => {
        const id = declarator['id'] as Node;
        const name = id['name'];
        return typeof name === 'string' && counts.get(name) === 1 ? [name] : [];
      }),
    ),
  );
}

/** Every object literal in the tree. */
function objects(node: unknown, found: Node[] = []): Node[] {
  if (Array.isArray(node)) {
    for (const child of node) objects(child, found);
  } else if (typeof node === 'object' && node !== null) {
    if ((node as Node).type === 'ObjectExpression') found.push(node as Node);
    for (const child of Object.values(node)) objects(child, found);
  }
  return found;
}

/**
 * Points every entry of marked's two rule tables (`{normal, gfm, pedantic}` for blocks, `{normal,
 * gfm, breaks, pedantic}` for inline text) at the GFM rules. The GFM rules spread the normal ones
 * (`{...normal, table: …}`), so the normal rules that GFM replaces are dropped from that base.
 * Then it cuts the variables that only the dropped rules used. Variables unused before stay, so
 * nothing else goes.
 */
export function dropUnusedRules(code: string): string {
  // A spread (`...rules`) has no key.
  const keyOf = (property: Node): unknown => {
    const key = property['key'] as Node | undefined;
    return key?.['name'] ?? key?.['value'];
  };
  const tables = objects(parseAst(code)).filter((object) => {
    const keys = (object['properties'] as Node[]).map(keyOf).join();
    return keys === 'normal,gfm,pedantic' || keys === 'normal,gfm,breaks,pedantic';
  });
  if (tables.length !== 2) throw new Error('marked-lexer-only: no rule tables found');
  const declarators = new Map(
    declarations(code).flatMap((statement) =>
      (statement['declarations'] as Node[]).map(
        (declarator) => [(declarator['id'] as Node)['name'], declarator['init'] as Node] as const,
      ),
    ),
  );
  const edits = tables.flatMap((table) => {
    const properties = table['properties'] as Node[];
    const gfm = properties.find((property) => keyOf(property) === 'gfm')?.['value'] as Node;
    // `gfm = {...normal, key: …}`: the keys it replaces in `normal`.
    const rules = declarators.get(gfm['name']);
    const [spread, ...own] = (rules?.['properties'] ?? []) as Node[];
    const base = declarators.get((spread?.['argument'] as Node | undefined)?.['name']);
    if (spread?.type !== 'SpreadElement' || base?.type !== 'ObjectExpression') {
      throw new Error('marked-lexer-only: the GFM rules no longer extend the normal ones');
    }
    const replaced = new Set(own.map(keyOf));
    const list = base['properties'] as Node[];
    return [
      ...properties
        .filter((property) => keyOf(property) !== 'gfm')
        .map((property) => ({
          node: property['value'] as Node,
          text: code.slice(gfm.start, gfm.end),
        })),
      ...list.flatMap((property, index) => {
        if (!replaced.has(keyOf(property))) return [];
        // Up to the next property, comma included; a trailing comma left behind is valid.
        const node = { start: property.start, end: list[index + 1]?.start ?? property.end };
        return [{ node, text: '' }];
      }),
    ];
  });
  const before = unused(code);
  let result = code;
  for (const { node, text } of edits.sort((a, b) => b.node.start - a.node.start)) {
    result = result.slice(0, node.start) + text + result.slice(node.end);
  }
  // A cut can leave more variables unused; one declarator per declaration each round.
  for (;;) {
    const now = unused(result);
    const cuts = declarations(result).flatMap((statement) => {
      const list = statement['declarations'] as Node[];
      const index = list.findIndex((declarator) => {
        const name = (declarator['id'] as Node)['name'];
        return typeof name === 'string' && now.has(name) && !before.has(name);
      });
      const declarator = list[index];
      if (!declarator) return [];
      if (list.length === 1) return [{ start: statement.start, end: statement.end }];
      const next = list[index + 1];
      return [
        next
          ? { start: declarator.start, end: next.start }
          : { start: (list[index - 1] as Node).end, end: declarator.end },
      ];
    });
    if (cuts.length === 0) return result;
    for (const { start, end } of cuts.sort((a, b) => b.start - a.start)) {
      result = result.slice(0, start) + result.slice(end);
    }
  }
}

/** The value of each option while askdare lexes, as code. */
const FIXED_OPTIONS: ReadonlyMap<string, string> = new Map([
  ['pedantic', '(void 0)'],
  ['breaks', '(void 0)'],
  ['silent', '(void 0)'],
  ['extensions', '(void 0)'],
  ['hooks', '(void 0)'],
  ['gfm', '(!0)'],
]);

interface OptionRead {
  readonly name: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

/** Every `this.options.<name>` that reads a fixed option, with its value. Writes are not reads. */
function optionReads(node: unknown, parent?: Node, found: OptionRead[] = []): OptionRead[] {
  if (Array.isArray(node)) {
    for (const child of node) optionReads(child, parent, found);
  } else if (typeof node === 'object' && node !== null) {
    const read = node as Node;
    const options = read['object'] as Node | undefined;
    const name = (read['property'] as Node | undefined)?.['name'];
    const value = typeof name === 'string' ? FIXED_OPTIONS.get(name) : undefined;
    const written =
      (parent?.type === 'AssignmentExpression' && parent['left'] === read) ||
      parent?.type === 'UpdateExpression';
    if (
      read.type === 'MemberExpression' &&
      !read['computed'] &&
      typeof name === 'string' &&
      value !== undefined &&
      options?.type === 'MemberExpression' &&
      !options['computed'] &&
      (options['object'] as Node).type === 'ThisExpression' &&
      (options['property'] as Node)['name'] === 'options' &&
      !written
    ) {
      found.push({ name, value, start: read.start, end: read.end });
    }
    for (const child of Object.values(read)) optionReads(child, read, found);
  }
  return found;
}

/**
 * Replaces each read of a fixed option with its value while askdare lexes, so the build drops the
 * code for other values, such as `pedantic` mode.
 */
export function foldLexerOptions(code: string): string {
  const reads = optionReads(parseAst(code));
  if (!reads.some((read) => read.name === 'pedantic')) {
    throw new Error('marked-lexer-only: no `this.options.pedantic` read found');
  }
  let result = code;
  for (const { value, start, end } of reads.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + value + result.slice(end);
  }
  return result;
}

/** A Rolldown plugin with a filtered transform hook, as tsdown takes it. */
interface TransformPlugin {
  readonly name: string;
  readonly transform: {
    readonly filter: { readonly id: RegExp };
    handler(code: string): string;
  };
}

/**
 * The plugin. src/marked-lexer-only.test.ts and src/marked-lexer-only.fold.test.ts test it with
 * marked's real build.
 */
export const markedLexerOnly: TransformPlugin = {
  name: 'askdare:marked-lexer-only',
  transform: {
    filter: { id: MARKED },
    handler(code: string): string {
      return lexerOnlyMarked(code);
    },
  },
};

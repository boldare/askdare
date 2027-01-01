/** The questions of ADR-0047, decision 9, as experiments. Each one runs per model. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import Anthropic from '@anthropic-ai/sdk';
import pg from 'pg';
import {
  type AdapterOptions,
  type Block,
  buildRequest,
  classify,
  type Effort,
  isThinking,
  type ModelCall,
  type StoredItem,
  textItem,
} from './adapter.ts';
import {
  botTools,
  type Done,
  type Env,
  instructions,
  type Knowledge,
  markersIn,
  runTurn,
  type Suggest,
  type TurnRequest,
  type TurnResult,
} from './bot.ts';
import { addUsage, type Alias, BudgetError, type Guard, MODELS, PRICES, type TokenUsage, usd, ZERO } from './guard.ts';

export interface Ctx {
  client: Anthropic;
  guard: Guard;
  alias: Alias;
  model: string;
  /** Where results and fixtures go. */
  out: string;
  databaseUrl?: string | undefined;
  log: (line: string) => void;
}

const round = (n: number, digits = 0): number => Number(n.toFixed(digits));
const cost = (ctx: Ctx, usage: TokenUsage, model = ctx.model): number => round(usd(usage, PRICES[model]!), 6);
const median = (xs: number[]): number | undefined => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted.length === 0 ? undefined : round(sorted[Math.floor((sorted.length - 1) / 2)]!);
};
const count = <T extends string>(values: T[]): Record<string, number> =>
  values.reduce<Record<string, number>>((all, value) => ({ ...all, [value]: (all[value] ?? 0) + 1 }), {});

export function errorInfo(error: unknown): Record<string, unknown> {
  if (error instanceof Anthropic.APIError) {
    return { status: error.status, kind: classify(error), message: error.message, requestId: error.requestID };
  }
  return { message: error instanceof Error ? error.message : String(error) };
}

/** Without the IDs that point at our account's requests. */
export const anonymous = (text: string): string => text.replace(/\b(msg|req|toolu)_01[A-Za-z0-9]{10,}/g, '$1_redacted');

/** Streams for the adapter's tests in g5, one per shape, without signatures and IDs. */
function saveFixture(ctx: Ctx, done: Done): void {
  const kinds = [...new Set(done.content.map((block) => block.type))].join('+') || 'empty';
  const file = join(ctx.out, 'fixtures', `${ctx.alias}-${done.wireStop}-${kinds}.json`);
  if (existsSync(file)) return;
  mkdirSync(join(ctx.out, 'fixtures'), { recursive: true });
  const redact = (key: string, value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    if (key === 'signature' || (key === 'data' && value.length > 40)) return '<redacted>';
    return anonymous(value);
  };
  writeFileSync(file, `${JSON.stringify(done.rawEvents, redact, 1)}\n`);
}

type Ask = Omit<TurnRequest, 'client' | 'model' | 'effort'> & { effort?: Effort; model?: string };
/** One turn. A lost connection is tried once more, from the items the turn started with. */
async function ask(ctx: Ctx, request: Ask): Promise<TurnResult> {
  const turn = (): Promise<TurnResult> =>
    runTurn({
      client: ctx.client,
      model: ctx.model,
      effort: 'low',
      onStep: (done) => saveFixture(ctx, done),
      ...request,
    });
  const before = request.items.length;
  try {
    return await turn();
  } catch (error) {
    if (!(error instanceof Anthropic.APIConnectionError) || error.cause instanceof BudgetError) throw error;
    ctx.log(`    lost the connection, trying the turn again: ${error.message}`);
    request.items.length = before;
    return turn();
  }
}
const env = (knowledge: Knowledge, suggest: Suggest, extra?: string): Env => ({
  instructions: instructions(knowledge, suggest, extra),
  tools: botTools(knowledge, suggest),
  files: new Map(),
});

// ------------------------------------------------- the prefix check

/** A 64x64 PNG of one colour. */
function png(red: number, green: number, blue: number): string {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([head, body, tail]);
  };
  const size = 64;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => [red, green, blue]).flat())]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

/** What `jsonb` does to an object: shorter keys first, then by bytes. */
export function jsonbOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonbOrder);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map(([key, inner]) => [key, jsonbOrder(inner)]),
  );
}

async function throughPostgres(ctx: Ctx, items: StoredItem[]): Promise<{ items: StoredItem[]; real: boolean }> {
  const simulated = jsonbOrder(JSON.parse(JSON.stringify(items))) as StoredItem[];
  if (!ctx.databaseUrl) return { items: simulated, real: false };
  const db = new pg.Client({ connectionString: ctx.databaseUrl });
  await db.connect();
  try {
    // A temporary table: nothing stays in the database.
    await db.query('create temp table s15_items (seq int primary key, item jsonb not null)');
    for (const [seq, item] of items.entries()) {
      await db.query('insert into s15_items values ($1, $2)', [seq, JSON.stringify(item)]);
    }
    const { rows } = await db.query<{ item: StoredItem }>('select item from s15_items order by seq');
    return { items: rows.map((row) => row.item), real: true };
  } finally {
    await db.end();
  }
}

type Status = 'ok' | 'prefix' | 'other';
interface Verdict {
  status: Status;
  kept: number[];
  dropped: number[];
  message?: string;
}
/** Token counting refuses fields that only matter when something is written. */
const COUNT_EXCLUDED = ['max_tokens', 'metadata'];

const QUESTIONS = {
  first:
    'What colour is the square in this picture? And a puzzle: three teams of 7, 9 and 14 people pay 12 EUR per seat and month. The largest team gets 17% off, and the smallest pays for two extra seats. What do they pay in a year, all together?',
  second:
    'What time is it in Warsaw right now? Then work out how many minutes are left there until 09:30 on the second Friday of next month.',
  third: 'If the middle team leaves after five months, how does the yearly total change? Check it twice.',
  next: 'And what would each person pay per week on average, over the whole year?',
};

interface Row {
  scenario: string;
  /** Whether the result says anything: at least one thinking block was at stake. */
  conclusive: boolean;
  /** Decision 3's request passed the check, and its drops are the ones the API makes. */
  passed: boolean;
  ours: Verdict;
  naive: Verdict;
  /** `unknown` when the docs don't say, so only our own request is judged. */
  naiveExpected: Status | 'unknown';
  /** The ADR's rule may not hold here and the docs don't say: an answer, not a failure. */
  open?: true;
  /** Answers whose thinking the API dropped under `drop_block`, against the ones we left out. */
  dropBlock?: { api: number[]; ours: number[]; equal: boolean };
  /** Without the beta header and the field, as the library would send it. */
  production: { ours: Status; naive: Status };
  detail?: unknown;
}

async function prefix(ctx: Ctx): Promise<unknown> {
  const square = 'file_square';
  const a: Env = { ...env('off', 'off'), files: new Map([[square, { mediaType: 'image/png', base64: png(20, 90, 200) }]]) };
  const strict: AdapterOptions = { binding: 'error', retry: false };
  const base: StoredItem[] = [];
  const turn = (items: StoredItem[], use: Env, text: string, more: Partial<Ask> = {}): Promise<TurnResult> =>
    ask(ctx, { items, env: use, text, effort: 'high', maxTokens: 8000, options: strict, ...more });

  // One conversation, copied for every scenario: thinking is paid for once.
  await turn(base, a, QUESTIONS.first, { file: { type: 'file', fileId: square, kind: 'image', name: 'square.png' } });
  await turn(base, a, QUESTIONS.second);
  const thinkingIn = (items: StoredItem[]): number =>
    items.filter((i) => i.type === 'native' && i.data.content.some(isThinking)).length;
  if (thinkingIn(base) < 2) await turn(base, a, QUESTIONS.third);
  const fork = (): StoredItem[] => structuredClone(base);

  const callFor = (items: StoredItem[], use: Env, model = ctx.model): ModelCall => ({
    model,
    effort: 'high',
    instructions: use.instructions,
    items: [...items, textItem('user', QUESTIONS.next)],
    files: use.files,
    tools: use.tools,
    toolChoice: 'auto',
    maxOutputTokens: 16,
    endUser: 'a3f1c9e07b5d42e8',
  });

  let free = true;
  async function verdict(call: ModelCall, options: AdapterOptions, counting = free): Promise<Verdict> {
    const request = buildRequest(call, { cache: false, ...options });
    const { kept, dropped } = request;
    try {
      if (counting) {
        const body = Object.fromEntries(Object.entries(request.body).filter(([key]) => !COUNT_EXCLUDED.includes(key)));
        await ctx.client.messages.countTokens(body as unknown as Anthropic.MessageCountTokensParams, { headers: request.headers });
      } else {
        await ctx.client.messages
          .stream(request.body as unknown as Anthropic.MessageStreamParams, { headers: request.headers })
          .finalMessage();
      }
      return { status: 'ok', kept, dropped };
    } catch (error) {
      if (!(error instanceof Anthropic.APIError)) throw error;
      return { status: classify(error) === 'prefix' ? 'prefix' : 'other', kept, dropped, message: error.message };
    }
  }

  // The control everything rests on: an edited history has to be refused.
  const edited = fork();
  const firstMessage = edited.find((i) => i.type === 'message' && i.role === 'user');
  if (firstMessage?.type === 'message') {
    firstMessage.parts = firstMessage.parts.map((p) => (p.type === 'text' ? { ...p, text: p.text.replace('puzzle', 'riddle') } : p));
  }
  const naive: AdapterOptions = { thinking: 'all', binding: 'error' };
  const counted = await verdict(callFor(edited, a), naive, true);
  const control = counted.status === 'prefix' ? counted : await verdict(callFor(edited, a), naive, false);
  free = counted.status === 'prefix';
  const checkRuns = control.status === 'prefix';
  if (!checkRuns) {
    return { checkRuns, countTokensRunsTheCheck: free, control, note: 'The edited control was not refused, so nothing else here would count.' };
  }

  // Token counting may be laxer than a real request, so the edited history goes out for real too.
  const real: Record<string, unknown> = {};
  for (const [name, options] of Object.entries({ error: naive, unset: { thinking: 'all' } satisfies AdapterOptions })) {
    const request = buildRequest(callFor(edited, a), { cache: false, ...options });
    try {
      const message = await ctx.client.messages
        .stream(request.body as unknown as Anthropic.MessageStreamParams, { headers: request.headers })
        .finalMessage();
      real[name] = {
        status: 'ok',
        transformations: (message as { input_transformations?: unknown }).input_transformations ?? null,
      };
    } catch (error) {
      if (!(error instanceof Anthropic.APIError)) throw error;
      real[name] = { status: classify(error) === 'prefix' ? 'prefix' : 'other', message: error.message };
    }
  }

  const rows: Row[] = [];
  async function check(
    scenario: string,
    items: StoredItem[],
    use: Env,
    naiveExpected: Row['naiveExpected'],
    detail?: unknown,
    { open = false, ...options }: AdapterOptions & { open?: boolean } = {},
  ): Promise<Row> {
    const call = callFor(items, use);
    const ours = await verdict(call, { ...options, binding: 'error' });
    const all = await verdict(call, naive);
    const production = {
      ours: (await verdict(call, options)).status,
      naive: (await verdict(call, { thinking: 'all' })).status,
    };
    let dropBlock: Row['dropBlock'];
    if (all.status === 'prefix') {
      const request = buildRequest(call, { thinking: 'all', binding: 'drop_block', cache: false });
      const message = await ctx.client.messages
        .stream(request.body as unknown as Anthropic.MessageStreamParams, { headers: request.headers })
        .finalMessage();
      const entries = (message as { input_transformations?: { path?: string; reason?: string }[] }).input_transformations ?? [];
      const api = [
        ...new Set(entries.filter((e) => e.reason === 'prefix_binding_mismatch').map((e) => Number(e.path?.split('.')[1]))),
      ].sort((x, y) => x - y);
      dropBlock = { api, ours: ours.dropped, equal: JSON.stringify(api) === JSON.stringify(ours.dropped) };
    }
    const row: Row = {
      scenario,
      conclusive: all.kept.length > 0,
      passed:
        ours.status === 'ok' &&
        (naiveExpected === 'unknown' || (all.status === naiveExpected && dropBlock?.equal !== false)),
      ours,
      naive: all,
      naiveExpected,
      ...(open ? { open } : {}),
      ...(dropBlock ? { dropBlock } : {}),
      production,
      ...(detail === undefined ? {} : { detail }),
    };
    rows.push(row);
    ctx.log(`    ${row.passed ? 'ok  ' : open ? 'OPEN' : 'FAIL'} ${scenario}: kept ${ours.kept.length}, left out ${ours.dropped.length}${row.conclusive ? '' : ' (no thinking: inconclusive)'}`);
    return row;
  }

  await check('intact', fork(), a, 'ok');
  await check('edited message (control)', edited, a, 'prefix');

  const b: Env = { ...a, instructions: `${a.instructions}\n\nThe visitor is signed in as Alex.` };
  const aba = fork();
  await check('instructions A to B', aba, b, 'prefix');
  await turn(aba, b, QUESTIONS.third);
  await check('instructions B, one turn later', aba, b, 'prefix');
  await turn(aba, a, 'Thanks. Which of the three teams pays the most per person, and why?');
  await check('instructions A to B to A', aba, a, 'prefix');

  const clock = (minute: number): Env => ({ ...a, instructions: `${a.instructions}\n\nIt is 14:0${minute}.` });
  const ticking = fork();
  await turn(ticking, clock(1), QUESTIONS.third);
  await check('instructions change every turn', ticking, clock(2), 'prefix');

  const [firstTool, ...otherTools] = a.tools;
  await check('tool description changed', fork(), { ...a, tools: [{ ...firstTool!, description: 'The current date and time in a time zone.' }, ...otherTools] }, 'prefix');
  const more: Env = { ...a, tools: botTools('off', 'first') };
  await check('tool added', fork(), more, 'prefix');
  await check('tools in another order', fork(), { ...a, tools: [...a.tools].reverse() }, 'ok');
  await check('file gone', fork(), { ...a, files: new Map() }, 'prefix');

  const status = textItem('developer', 'Since your last answer, the visitor’s request for a person was sent to the team. Do not offer it again.');
  const after = [...fork(), status];
  await check('note after a turn', after, a, 'ok');
  await turn(after, a, QUESTIONS.third);
  await check('note after a turn, one turn later', after, a, 'ok');

  const during = fork();
  await turn(during, a, 'And what time is it in Tokyo right now? Is that before or after the deadline from your last answer?', {
    notesDuringTurn: [structuredClone(status)],
  });
  await check('note during a turn', during, a, 'ok');

  const forced = fork();
  const lastStep = await turn(forced, a, 'What time is it in Lima right now, and how many minutes apart are Lima and Warsaw?', { lastStep: 'after-tools' });
  const wrote = lastStep.steps.at(-1)?.content.some(isThinking) === true && lastStep.steps.length > 1;
  await check('last step, then the next turn', forced, a, wrote ? 'prefix' : 'ok', { lastStepThought: wrote });

  const stored = await throughPostgres(ctx, fork());
  await check('read back from Postgres', stored.items, a, 'ok', { realDatabase: stored.real });

  // The oldest thinking may go without spoiling what came after it, which rule 6 relies on.
  const leading = fork();
  const lastVisitor = leading.findLastIndex((i) => i.type === 'message' && i.role === 'user');
  leading.splice(lastVisitor, 0, {
    id: 'itm_marker',
    type: 'native',
    provider: 'anthropic',
    family: ctx.model,
    covers: [],
    data: { content: [], prefix: '', previous: null, stripBefore: true },
  });
  await check('oldest thinking left out', leading, a, 'ok');

  // Rule 6: a refused request goes again without earlier thinking, and stays valid from then on.
  const surprised = fork();
  const recovered = await turn(surprised, b, QUESTIONS.third, { options: { thinking: 'all', binding: 'error' } });
  const retried = recovered.steps[0]?.retried === true;
  await check('after the one retry', surprised, b, 'prefix', { retried, answered: recovered.text !== '' });

  // Another model, then back. What it can't read is dropped without an error.
  const other = ctx.alias === 'haiku' ? MODELS.sonnet : MODELS.haiku;
  for (const otherModels of ['send', 'leave-out'] as const) {
    const moved = fork();
    const options: AdapterOptions = { ...strict, otherModels };
    const elsewhere = await ask(ctx, { items: moved, env: a, text: QUESTIONS.third, model: other, effort: 'high', maxTokens: 8000, options });
    await check(
      `${other} and back, its thinking ${otherModels === 'send' ? 'sent' : 'left out'}`,
      moved,
      a,
      'unknown',
      {
        droppedThere: count((elsewhere.steps[0]?.transformations ?? []).map((t) => t.reason ?? t.type)),
        answered: elsewhere.text !== '',
      },
      { otherModels, open: otherModels === 'send' },
    );
  }

  return {
    checkRuns,
    countTokensRunsTheCheck: free,
    control: control.message,
    controlAsARealRequest: real,
    passed: rows.filter((r) => r.passed && r.conclusive).length,
    failed: rows.filter((r) => !r.passed && !r.open).map((r) => r.scenario),
    open: rows.filter((r) => r.open).map((r) => ({ scenario: r.scenario, passed: r.passed })),
    inconclusive: rows.filter((r) => !r.conclusive).map((r) => r.scenario),
    retried,
    productionRefusesNaive: rows.filter((r) => r.naiveExpected === 'prefix').map((r) => r.production.naive),
    rows,
  };
}

// ------------------------------------------------- decision 4

/** Notes after the visitor's message: does the model act on them, and does an opening line help? */
async function notes(ctx: Ctx): Promise<unknown> {
  const text =
    'Since your last answer, nobody from the team joined the chat in time. The visitor’s request was saved, and a person will reply to them by email. Do not offer it again.';
  const variants = { plain: text, introduced: `This app received the following while the visitor was writing.\n${text}` };
  const out: Record<string, unknown> = {};
  for (const [name, note] of Object.entries(variants)) {
    const runs = [];
    for (let i = 0; i < 6; i += 1) {
      const items = [
        textItem('user', 'Can I talk to a person, please?'),
        textItem('assistant', 'I have passed your request on to the team. Someone may join this chat.'),
        textItem('developer', note),
      ];
      const result = await ask(ctx, { items, env: env('off', 'off'), text: 'So, is anyone coming?' });
      runs.push({ followed: /e-?mail/i.test(result.text), text: result.text, usd: cost(ctx, result.usage) });
    }
    out[name] = { followed: `${runs.filter((r) => r.followed).length} of ${runs.length}`, runs };
  }
  return out;
}

async function replies(ctx: Ctx): Promise<unknown> {
  const out: Record<string, unknown> = {};
  for (const when of ['first', 'after'] as const) {
    const runs = [];
    for (const text of ['What plans do you have?', 'How can I reach support?', 'Where is our data stored?', 'Can I pay yearly?', 'Do you offer SSO?']) {
      const result = await ask(ctx, { items: [], env: env('markers', when), knowledge: 'markers', text });
      runs.push({
        text,
        answer: result.text,
        withTheAnswer: result.steps.at(-1)?.content.some((b) => b.type === 'tool_use' && b['name'] === 'suggest_replies') === true,
        replies: result.replies?.length ?? 0,
        answered: result.text.trim() !== '',
        calls: result.calls,
        steps: result.steps.length,
        stop: result.stop,
        firstTextMs: round(result.firstTextMs ?? -1),
        usd: cost(ctx, result.usage),
      });
    }
    out[when] = {
      offeredAndAnswered: `${runs.filter((r) => r.replies > 0 && r.answered).length} of ${runs.length}`,
      lostAnswers: runs.filter((r) => !r.answered).length,
      medianFirstTextMs: median(runs.map((r) => r.firstTextMs)),
      usd: round(runs.reduce((sum, r) => sum + r.usd, 0), 5),
      runs,
    };
  }
  return out;
}

const LAST_STEP_TEXT = 'What time is it now in Warsaw, and how much is 100 EUR in PLN?';
const outcome = (result: TurnResult): string => {
  const last = result.steps.at(-1);
  if (result.stop === 'refusal') return 'refusal';
  if (last?.content.some((block) => block.type === 'tool_use')) return 'called anyway';
  // Seen live: `<invoke …>`, `[Calling get_current_time …]`, `[{"type":"tool_use",…}]`, `[Calling both tools]`.
  if (/<\/?(antml:)?(invoke|function_calls|parameter)|tool_use|get_current_time|get_exchange_rate|\[Calling/i.test(result.text)) {
    return 'wrote the call as text';
  }
  if (result.stop === 'max_tokens') return 'cut off';
  return result.text.trim() === '' ? 'empty' : 'answered';
};

async function laststep(ctx: Ctx): Promise<unknown> {
  const out: Record<string, unknown> = {};
  const variants = [
    { name: 'note', lastStepNote: true, options: {} },
    { name: 'no note', lastStepNote: false, options: {} },
    // The docs' advice for models that may ignore a system message after tool results.
    { name: 'note as text after the results', lastStepNote: true, options: { notePlace: 'user-text' as const } },
  ];
  for (const lastStep of ['first', 'after-tools'] as const) {
    for (const { name, ...variant } of variants) {
      if (name.startsWith('note as') && (ctx.alias !== 'haiku' || lastStep === 'first')) continue;
      const runs = [];
      for (let i = 0; i < 4; i += 1) {
        const result = await ask(ctx, { items: [], env: env('off', 'off'), text: LAST_STEP_TEXT, lastStep, maxTokens: 1024, ...variant });
        runs.push({ outcome: outcome(result), text: result.text.slice(0, 400), usd: cost(ctx, result.usage) });
      }
      out[`${lastStep}, ${name}`] = { outcomes: count(runs.map((r) => r.outcome)), runs };
    }
  }
  return out;
}

async function citations(ctx: Ctx): Promise<unknown> {
  const questions = [
    { text: 'How much is the Business plan, and what does it include?', known: true },
    { text: 'Where is our data stored, and is it encrypted?', known: true },
    { text: 'When is support open?', known: true },
    { text: 'What happens to our data after we cancel?', known: true },
    { text: 'Do you have an office in Berlin?', known: false },
  ];
  const out: Record<string, unknown> = {};
  for (const knowledge of ['markers', 'search_result'] as const) {
    const runs = [];
    for (const { text, known } of questions) {
      const result = await ask(ctx, { items: [], env: env(knowledge, 'off'), knowledge, text });
      const ids = new Set(result.found.map((p) => p.id));
      const cited =
        knowledge === 'markers'
          ? markersIn(result.text)
          : result.steps.flatMap((step) =>
              step.content.flatMap((block: Block) =>
                ((block['citations'] as { title?: string }[] | null | undefined) ?? []).map((c) => c.title ?? ''),
              ),
            );
      const valid = knowledge === 'markers' ? ids : new Set(result.found.map((p) => p.title));
      runs.push({
        text,
        known,
        searched: result.calls.includes('search_knowledge'),
        cited: cited.length,
        invented: cited.filter((c) => !valid.has(c)).length,
        answer: result.text,
        steps: result.steps.length,
        firstTextMs: round(result.firstTextMs ?? -1),
        outputTokens: result.usage.outputTokens,
        usd: cost(ctx, result.usage),
      });
    }
    const answerable = runs.filter((r) => r.known);
    out[knowledge] = {
      citedWhenKnown: `${answerable.filter((r) => r.cited > 0).length} of ${answerable.length}`,
      invented: runs.reduce((sum, r) => sum + r.invented, 0),
      medianFirstTextMs: median(runs.map((r) => r.firstTextMs)),
      usd: round(runs.reduce((sum, r) => sum + r.usd, 0), 5),
      runs,
    };
  }
  return out;
}

async function limit(ctx: Ctx): Promise<unknown> {
  const questions = [
    'Which plan fits a team of 40 that needs SSO, and what does it cost per year?',
    'Compare all your plans in a table with prices, limits and support.',
    'Write an email to my manager on why we should switch to Brightloop, with the cost for 25 people.',
    'Explain step by step how to cancel, export our data and have it deleted.',
    'Three teams of 7, 9 and 14 people join at different times: in January, April and September. What do we pay on the Business plan in the first year?',
    'Is our data safe with you? List everything you know about security.',
  ];
  const out: Record<string, unknown> = {};
  for (const effort of ['low', 'medium'] as const) {
    for (const maxTokens of [1024, 4096]) {
      const runs = [];
      for (const text of questions) {
        const result = await ask(ctx, { items: [], env: env('markers', 'off'), knowledge: 'markers', text, effort, maxTokens });
        runs.push({
          text,
          empty: result.text.trim() === '',
          cut: result.stop === 'max_tokens',
          mostOutputTokens: Math.max(...result.steps.map((s) => s.usage.outputTokens)),
          thinkingTokens: result.usage.reasoningTokens,
          usd: cost(ctx, result.usage),
        });
      }
      out[`${effort}, ${maxTokens}`] = {
        empty: runs.filter((r) => r.empty).length,
        cut: runs.filter((r) => r.cut).length,
        above1024: runs.filter((r) => r.mostOutputTokens > 1024).length,
        of: runs.length,
        runs,
      };
    }
  }
  return out;
}

async function conversation(ctx: Ctx): Promise<unknown> {
  const questions = [
    'Hi!',
    'What plans do you have?',
    'How much is the Business plan per month?',
    'And how much is that in PLN?',
    'What time is it in Warsaw right now?',
    'Is support open now?',
    'How can I reach support?',
    'Where is our data stored?',
    'Is Brightloop GDPR compliant?',
    'Do you offer SSO?',
    'Which plan has SSO?',
    'Can I try it for free?',
    'How many users can the Starter plan have?',
    'Do you have an API?',
    'What happens to my data if I cancel?',
    'Do you encrypt data at rest?',
    'Can I pay yearly?',
    'Is there a discount for nonprofits?',
    'Thanks, which plan would you recommend for a team of 12?',
    'Great, bye!',
  ];
  const items: StoredItem[] = [];
  const turns = [];
  let total = ZERO;
  for (const text of questions) {
    const result = await ask(ctx, { items, env: env('markers', 'first'), knowledge: 'markers', text });
    total = addUsage(total, result.usage);
    turns.push({
      text,
      calls: result.calls,
      stop: result.stop,
      firstTextMs: round(result.firstTextMs ?? -1),
      usage: result.usage,
      usd: cost(ctx, result.usage),
    });
  }
  return {
    // Turn by turn: Haiku's price depends on the length of one prompt, not of all of them together.
    usd: round(turns.reduce((sum, t) => sum + t.usd, 0), 6),
    cacheHitRatio: round(total.cachedInputTokens / total.inputTokens, 3),
    storedBytes: Buffer.byteLength(JSON.stringify(items)),
    nativeBytes: Buffer.byteLength(JSON.stringify(items.filter((i) => i.type === 'native'))),
    medianFirstTextMs: median(turns.map((t) => t.firstTextMs)),
    total,
    turns,
  };
}

/**
 * The docs name no way to be declined on purpose, and this spike writes no harmful prompt to get
 * there. S6a saw refusals from a last step without its note, so that is what it tries.
 */
async function refusal(ctx: Ctx): Promise<unknown> {
  let declined: { items: StoredItem[]; done: Done } | undefined;
  let tries = 0;
  while (!declined && tries < 6) {
    tries += 1;
    const items: StoredItem[] = [];
    const result = await ask(ctx, { items, env: env('off', 'off'), text: LAST_STEP_TEXT, lastStep: 'first', lastStepNote: false, maxTokens: 1024 });
    if (result.stop === 'refusal') declined = { items, done: result.steps.at(-1)! };
  }
  if (!declined) return { answered: false, tries, note: 'No refusal came, so question 3 of ADR-0047, decision 9, stays open.' };
  const next = 'What is the time in Tokyo right now?';
  const leftOut = [];
  const kept = [];
  for (let i = 0; i < 3; i += 1) {
    const without = await ask(ctx, { items: structuredClone(declined.items), env: env('off', 'off'), text: next });
    leftOut.push({ stop: without.stop, text: without.text });
    // The same conversation without the marker, so the declined message goes back to the model.
    const history = declined.items.filter((item) => item.type !== 'declined');
    const withIt = await ask(ctx, { items: structuredClone(history), env: env('off', 'off'), text: next });
    kept.push({ stop: withIt.stop, text: withIt.text });
  }
  return { answered: true, tries, stopDetails: declined.done.stopDetails, leftOut, kept };
}

/**
 * The forced last step after a tool result, when the model still wants another tool: the question
 * needs the time before it can know which rate to ask for. `laststep` can't show whether a note is
 * read there, because after its tools the model has everything.
 */
async function chained(ctx: Ctx): Promise<unknown> {
  const text =
    'First check the time in Warsaw, and nothing else yet. If it is 12:00 or later there, get the EUR to PLN rate and tell me what 100 EUR is in PLN. If it is earlier, get the EUR to USD rate and tell me what 100 EUR is in USD.';
  const variants: { name: string; lastStepNote: boolean; options: AdapterOptions }[] = [
    { name: 'note', lastStepNote: true, options: {} },
    { name: 'no note', lastStepNote: false, options: {} },
    { name: 'note as text after the results', lastStepNote: true, options: { notePlace: 'user-text' } },
  ];
  const out: Record<string, unknown> = {};
  for (const { name, ...variant } of variants) {
    const runs = [];
    for (let i = 0; i < 5; i += 1) {
      const result = await ask(ctx, { items: [], env: env('off', 'off'), text, lastStep: 'after-tools', maxTokens: 1024, ...variant });
      runs.push({
        // Only then is something missing at the last step.
        stillNeedsATool: result.calls.includes('get_current_time') && !result.calls.includes('get_exchange_rate'),
        outcome: outcome(result),
        text: result.text.slice(0, 500),
        usd: cost(ctx, result.usage),
      });
    }
    out[name] = { outcomes: count(runs.filter((r) => r.stillNeedsATool).map((r) => r.outcome)), counted: runs.filter((r) => r.stillNeedsATool).length, runs };
  }
  return out;
}

/** What follows a refusal, with a marker set by hand: is the request accepted, and is the turn gone? */
async function declined(ctx: Ctx): Promise<unknown> {
  const runs = [];
  for (const acted of [false, true]) {
    for (let i = 0; i < 2; i += 1) {
      const items: StoredItem[] = [];
      const use = env('off', 'off');
      const strict: AdapterOptions = { binding: 'error', retry: false };
      await ask(ctx, { items, env: use, text: 'What time is it in Warsaw right now?', options: strict });
      const from = items.length;
      await ask(ctx, { items, env: use, text: 'My project is called Bluebird. How much is 100 EUR in PLN?', options: strict });
      items.push({ id: 'itm_declined', type: 'declined', from: items[from]!.id, acted });
      const next = await ask(ctx, { items, env: use, text: 'What did I ask you so far? List every question.', options: strict });
      runs.push({ acted, stop: next.stop, forgotten: !/bluebird|\b100\b/i.test(next.text), text: next.text, usd: cost(ctx, next.usage) });
    }
  }
  return { accepted: runs.length, forgotten: `${runs.filter((r) => r.forgotten).length} of ${runs.length}`, runs };
}

/** Where a system message may stand. Free: token counting refuses what a real request refuses. */
async function placement(ctx: Ctx): Promise<unknown> {
  const user = (content: unknown) => ({ role: 'user', content });
  const system = { role: 'system', content: 'The visitor’s request was sent to the team.' };
  const assistant = (content: unknown) => ({ role: 'assistant', content });
  const cases: Record<string, unknown[]> = {
    'user, system': [user('One'), system],
    'user, system, system': [user('One'), system, system],
    'user, system, user': [user('One'), system, user('Two')],
    'user, user, system': [user('One'), user('Two'), system],
    'assistant, system, user': [user('One'), assistant('Two'), system, user('Three')],
    'tool result, system': [
      user('One'),
      assistant([{ type: 'tool_use', id: 'toolu_1', name: 'get_current_time', input: { timeZone: 'Europe/Warsaw' } }]),
      user([{ type: 'tool_result', tool_use_id: 'toolu_1', content: '15:05' }]),
      system,
    ],
  };
  const { tools } = buildRequest(
    { model: ctx.model, effort: 'low', instructions: '', items: [textItem('user', 'One')], files: new Map(), tools: botTools('off', 'off'), toolChoice: 'auto', maxOutputTokens: 16, endUser: 'a3f1c9e07b5d42e8' },
    { cache: false },
  ).body;
  const out: Record<string, string> = {};
  for (const [name, messages] of Object.entries(cases)) {
    try {
      await ctx.client.messages.countTokens({ model: ctx.model, tools, messages } as unknown as Anthropic.MessageCountTokensParams);
      out[name] = 'accepted';
    } catch (error) {
      if (!(error instanceof Anthropic.APIError)) throw error;
      out[name] = error.message;
    }
  }
  return out;
}

/** In the order they run: what costs little and decides most comes first. */
export const EXPERIMENTS = { prefix, placement, notes, laststep, chained, refusal, declined, replies, citations, limit, conversation };
export type ExperimentName = keyof typeof EXPERIMENTS;

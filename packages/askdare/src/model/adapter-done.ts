import { newItemId } from '../conversations/items';
import type { StoredItem, StoredPart } from '../conversations/port';
import { AskdareError } from '../errors';
import type { TokenUsage } from '../gateway';
import type { FunctionCall, PortStep } from '../turn/port';
import { addUsage, checkedUsage, modelName, type ReportedUsage, ZERO_USAGE } from '../usage';
import type { CheckedAdapter } from './model-provider';

/** What askdare keeps of a `done`, with an ID for each item that is unique within it. */
export interface KeptDone {
  readonly reason: PortStep['reason'];
  readonly items: readonly StoredItem[];
  readonly functionCalls: readonly FunctionCall[];
  readonly textItemId: string | undefined;
  readonly answerItemId: string | undefined;
  readonly usage: TokenUsage;
  readonly usageKnown: boolean;
  readonly model: string | undefined;
  readonly costUsd: number | undefined;
  /**
   * `usage` per model, in the order the attempts first name each, when the call ran on two models or
   * more. Its parts sum to `usage`.
   */
  readonly byModel?: PortStep['byModel'];
}

const REASONS: Readonly<Record<string, PortStep['reason']>> = {
  end: 'completed',
  tool_calls: 'completed',
  max_output_tokens: 'max_output_tokens',
  refusal: 'content_filter',
};

/** The longest call ID the protocol carries. */
const MAX_CALL_ID = 128;
/** The most attempts of one call askdare counts: more is a broken report. */
const MAX_ATTEMPTS = 8;
/** The most characters of JSON kept of one native item: every later call sends it again. */
const MAX_NATIVE_CHARS = 1_000_000;

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
const filled = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** An item of `done` with the adapter's ID, when it gave one. */
interface Candidate {
  readonly given: string | undefined;
  readonly item: StoredItem;
}

/** An assistant message's text and refusal parts, without the adapter's citations. */
function assistantParts(parts: unknown): StoredPart[] {
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((part: unknown): StoredPart[] =>
    isObject(part) && (part['type'] === 'text' || part['type'] === 'refusal')
      ? typeof part['text'] === 'string'
        ? [{ type: part['type'], text: part['text'] }]
        : []
      : [],
  );
}

/**
 * A native item's `data` as a store keeps it: a JSON copy, taken before the step's tools run. What
 * no store can write would fail the turn after them, and the next message would run them again.
 */
function jsonCopy(data: unknown): { readonly data: unknown } | undefined {
  try {
    const text = JSON.stringify(data) as string | undefined;
    if (text === undefined || text.length > MAX_NATIVE_CHARS) return undefined;
    return { data: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

/** One item of `done` as askdare may keep it, or nothing. Calls are checked for unique IDs later. */
function candidate(value: unknown, { id: provider, label }: CheckedAdapter): Candidate | undefined {
  if (!isObject(value)) return undefined;
  const given = filled(value['id']) ? value['id'] : undefined;
  const id = given ?? '';
  switch (value['type']) {
    case 'message': {
      if (value['role'] !== 'assistant') return undefined;
      const parts = assistantParts(value['parts']);
      if (parts.length === 0) return undefined;
      const phase = value['phase'];
      return {
        given,
        item: {
          id,
          type: 'message',
          role: 'assistant',
          ...(phase === 'commentary' || phase === 'final_answer' ? { phase } : {}),
          parts,
        },
      };
    }
    case 'call': {
      const { callId, name, arguments: args } = value;
      if (!filled(callId) || !filled(name) || typeof args !== 'string') return undefined;
      // The chat can't read an event with a longer one (`protocol/validate.ts`).
      if (callId.length > MAX_CALL_ID) return undefined;
      return { given, item: { id, type: 'call', callId, name, arguments: args } };
    }
    case 'native': {
      if (value['provider'] !== provider || value['kind'] !== undefined) return undefined;
      const { family, covers } = value;
      const copy = jsonCopy(value['data']);
      if (!copy) {
        console.warn(
          `[askdare] ${label} returned a native item whose data isn't JSON or is over ${MAX_NATIVE_CHARS} characters. It isn't stored.`,
        );
        return undefined;
      }
      return {
        given,
        item: {
          id,
          type: 'native',
          provider,
          ...(typeof family === 'string' ? { family } : {}),
          ...(covers === undefined ? {} : { covers: covers as readonly string[] }),
          data: copy.data,
        },
      };
    }
    default:
      return undefined;
  }
}

interface Attempt {
  readonly model: string;
  readonly usage: TokenUsage;
}

/**
 * The attempts of `done`, when they can be counted: 2 to 8 of them, each with a model name and
 * usage that can be true. Anything else is ignored, and `done.usage` counts as for one model.
 */
function attemptsOf(value: unknown): readonly Attempt[] | undefined {
  if (!Array.isArray(value) || value.length < 2 || value.length > MAX_ATTEMPTS) return undefined;
  const attempts: Attempt[] = [];
  for (const entry of value as readonly unknown[]) {
    if (!isObject(entry)) return undefined;
    const model = modelName(entry['model']);
    const usage = isObject(entry['usage']) ? checkedUsage(entry['usage']) : undefined;
    if (model === undefined || usage === undefined) return undefined;
    attempts.push({ model, usage });
  }
  return attempts;
}

/** The attempts' usage per model, first named first, or undefined when they name one model. */
function usageByModel(attempts: readonly Attempt[]): readonly Attempt[] | undefined {
  const byModel = new Map<string, TokenUsage>();
  for (const { model, usage } of attempts) {
    byModel.set(model, addUsage(byModel.get(model) ?? ZERO_USAGE, usage));
  }
  return byModel.size < 2 ? undefined : [...byModel].map(([model, usage]) => ({ model, usage }));
}

const textOf = (items: readonly Candidate[]): string =>
  items
    .flatMap(({ item }) =>
      item.type === 'message' ? item.parts.map((part) => ('text' in part ? part.text : '')) : [],
    )
    .join('');

/**
 * Only the text that was streamed: the visitor saw it, and the bot's output check read it (T51).
 * When the messages say anything else, one message with the streamed text takes their place, and
 * every native item goes, since its `data` may hold the other text.
 */
function asStreamed(
  items: readonly Candidate[],
  streamed: string,
  label: string,
): readonly Candidate[] {
  if (textOf(items) === streamed) return items;
  console.warn(
    `[askdare] ${label} returned other text than it streamed. Only the streamed text is stored.`,
  );
  const lastMessage = items.findLastIndex(({ item }) => item.type === 'message');
  const firstCall = items.findIndex(({ item }) => item.type === 'call');
  const at = lastMessage >= 0 ? lastMessage : firstCall >= 0 ? firstCall : items.length;
  const replacement: Candidate[] =
    streamed === ''
      ? []
      : [
          {
            given: lastMessage >= 0 ? items[lastMessage]?.given : undefined,
            item: {
              id: '',
              type: 'message',
              role: 'assistant',
              parts: [{ type: 'text', text: streamed }],
            },
          },
        ];
  const kept: Candidate[] = [];
  items.forEach((each, index) => {
    if (index === at) kept.push(...replacement);
    if (each.item.type === 'call') kept.push(each);
  });
  if (at === items.length) kept.push(...replacement);
  return kept;
}

/**
 * What askdare keeps of an adapter's `done`, which it treats as untrusted model output (T51):
 * assistant messages with text and refusals, calls with an ID unique in the `done` and only when the
 * call stopped for them, and the adapter's own native items whose `covers` name kept items of the
 * same `done`. Throws `upstream_error` for an unknown stop, for an `end` without streamed text, for
 * a `tool_calls` with neither a call to run nor text, and for a call ID `sent`, the items of the
 * call, already has.
 */
export function keptDone(
  checked: CheckedAdapter,
  done: Fields,
  streamed: string,
  sent: readonly StoredItem[],
): KeptDone {
  const { label } = checked;
  const stop = done['stop'];
  const reason =
    typeof stop === 'string' && Object.hasOwn(REASONS, stop) ? REASONS[stop] : undefined;
  if (reason === undefined) {
    throw new AskdareError('upstream_error', {
      cause: `${label} ended the call with an unknown stop reason.`,
    });
  }
  // An empty answer would show as an empty message (ADR-0047, decision 4).
  if (stop === 'end' && streamed.trim() === '') {
    throw new AskdareError('upstream_error', { cause: `${label} answered with no text.` });
  }
  const raw = Array.isArray(done['items']) ? (done['items'] as readonly unknown[]) : [];
  let items = raw.flatMap((value) => candidate(value, checked) ?? []);
  const callIds = new Map<string, number>();
  for (const { item } of items) {
    if (item.type === 'call') callIds.set(item.callId, (callIds.get(item.callId) ?? 0) + 1);
  }
  // A call cut off or refused may be broken, and only a model that stopped for its calls wants
  // them run (ADR-0047, decision 4).
  items = items.filter(
    ({ item }) => item.type !== 'call' || (stop === 'tool_calls' && callIds.get(item.callId) === 1),
  );
  const calls = items.flatMap(({ item }) => (item.type === 'call' ? [item.callId] : []));
  if (stop === 'tool_calls' && calls.length === 0 && streamed.trim() === '') {
    throw new AskdareError('upstream_error', {
      cause: `${label} stopped for tool calls without one that can run.`,
    });
  }
  // Approvals, forms, handoffs and outputs find their call by its ID, so a second one with it
  // would be taken for the first. Core can't rename it: native `data` may hold the ID too.
  const known = new Set(sent.flatMap((item) => (item.type === 'call' ? [item.callId] : [])));
  if (calls.some((callId) => known.has(callId))) {
    throw new AskdareError('upstream_error', {
      cause: `${label} used a call ID again that the conversation already has. Call IDs must be unique in a conversation.`,
    });
  }
  const natives = items.filter(({ item }) => item.type === 'native');
  const others = asStreamed(
    items.filter(({ item }) => item.type !== 'native'),
    streamed,
    label,
  );
  const honest = textOf(items) === streamed;
  // Each kept item's ID, unique within the `done`: the adapter's when no other item has it.
  const seen = new Map<string, number>();
  for (const { given } of [...others, ...(honest ? natives : [])]) {
    if (given !== undefined) seen.set(given, (seen.get(given) ?? 0) + 1);
  }
  const unique = (given: string | undefined): string =>
    given !== undefined && seen.get(given) === 1 ? given : newItemId();
  const neutral = others.map(({ given, item }): StoredItem => ({ ...item, id: unique(given) }));
  const addressable = new Set(neutral.map((item) => item.id));
  const kept: StoredItem[] = [...neutral];
  for (const { given, item } of honest ? natives : []) {
    if (item.type !== 'native') continue;
    const { covers } = item;
    if (
      covers !== undefined &&
      !(
        Array.isArray(covers) &&
        covers.every((id: unknown) => typeof id === 'string' && addressable.has(id)) &&
        new Set(covers).size === covers.length
      )
    ) {
      continue;
    }
    kept.push({
      ...item,
      id: unique(given),
      ...(covers === undefined ? {} : { covers: [...covers] }),
    });
  }
  const text = neutral.findLast((item) => item.type === 'message');
  const reported: ReportedUsage | undefined = isObject(done['usage']) ? done['usage'] : undefined;
  // Counted from the attempts, whatever `usage` says: each attempt is billed.
  const attempts = attemptsOf(done['attempts']);
  const counted = attempts
    ? attempts.reduce((sum, attempt) => addUsage(sum, attempt.usage), ZERO_USAGE)
    : checkedUsage(reported);
  // Zeros for a call that happened aren't counts: taken as they are, the bot's budget is free.
  const usage =
    counted?.inputTokens && (counted.outputTokens > 0 || (streamed === '' && calls.length === 0))
      ? counted
      : undefined;
  const cost = done['costUsd'];
  const byModel = usage && attempts ? usageByModel(attempts) : undefined;
  return {
    reason,
    items: kept,
    functionCalls: neutral.flatMap((item): FunctionCall[] =>
      item.type === 'call'
        ? [{ callId: item.callId, name: item.name, arguments: item.arguments }]
        : [],
    ),
    textItemId: text?.id,
    answerItemId: text?.type === 'message' && text.phase !== 'commentary' ? text.id : undefined,
    usage: usage ?? ZERO_USAGE,
    usageKnown: usage !== undefined,
    model: modelName(done['model']),
    costUsd: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined,
    ...(byModel ? { byModel } : {}),
  };
}

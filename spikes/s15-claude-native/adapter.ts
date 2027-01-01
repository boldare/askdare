/**
 * A throwaway Claude adapter behind the port of ADR-0047, decision 1: one model call in, events
 * out. It exists to test decision 3 (send thinking only where it is still valid) and decision 4.
 * Never import it from the library.
 */
import { createHash, randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { type TokenUsage, tokenUsage } from './guard.ts';

// ------------------------------------------------- neutral items (conversations/port.ts, cut down)

export type StoredPart =
  | { type: 'text'; text: string }
  | { type: 'file'; fileId: string; kind: 'image' | 'pdf'; name?: string };

export type StoredItem =
  | {
      id: string;
      type: 'message';
      role: 'user' | 'assistant' | 'developer';
      phase?: 'commentary' | 'final_answer';
      parts: StoredPart[];
    }
  | { id: string; type: 'call'; callId: string; name: string; arguments: string }
  | { id: string; type: 'call_output'; callId: string; output: string; blocks?: Block[] }
  /** Claude's own content, exactly as returned, for the items it `covers` (decision 2). */
  | { id: string; type: 'native'; provider: string; family: string; covers: string[]; data: NativeData }
  /** The turn that starts at `from` was declined: it stays in the history, never in a request. */
  | { id: string; type: 'declined'; from: string; acted: boolean };

export interface NativeData {
  content: Block[];
  /** Hash of what came before this answer as it was sent, thinking left out. */
  prefix: string;
  /** The last thinking block sent before it, by signature. */
  previous: string | null;
  /** Set after a 400 from the check: no thinking written before this item is sent again. */
  stripBefore?: true;
}

/** A content block on the wire. */
export type Block = { type: string; [key: string]: unknown };
export interface WireMessage {
  role: 'user' | 'assistant' | 'system';
  content: Block[];
}

export const newId = (): string => `itm_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
export const textItem = (role: 'user' | 'assistant' | 'developer', text: string): StoredItem => ({
  id: newId(),
  type: 'message',
  role,
  parts: [{ type: 'text', text }],
});

// ------------------------------------------------- the port

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface FileBytes {
  mediaType: string;
  base64: string;
}
export type Effort = 'low' | 'medium' | 'high';

export interface ModelCall {
  model: string;
  effort: Effort;
  instructions: string;
  /** Fixed text for this call only, such as "tools are unavailable now". Never stored. */
  note?: string | undefined;
  items: readonly StoredItem[];
  files: ReadonlyMap<string, FileBytes>;
  tools: readonly ToolSpec[];
  toolChoice: 'auto' | 'none';
  maxOutputTokens: number;
  endUser: string;
}

export type StopReason = 'completed' | 'tool_calls' | 'max_output_tokens' | 'refusal' | 'other';
export type ModelEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; state: 'started' | 'done' }
  | { type: 'call'; name: string }
  | {
      type: 'done';
      items: StoredItem[];
      stop: StopReason;
      wireStop: string | null;
      stopDetails: unknown;
      usage: TokenUsage;
      model: string;
      /** What the API says it dropped; only with the beta header. */
      transformations?: Transformation[];
      /** The first request failed the prefix check, so this one went without earlier thinking. */
      retried: boolean;
      /** Everything Claude returned, for the measurements. */
      content: Block[];
      rawEvents: unknown[];
    };
export interface Transformation {
  type: string;
  path?: string;
  reason?: string;
}

/** What the spike compares; an adapter in the library would have none of these. */
export interface AdapterOptions {
  /**
   * `hash` is decision 3. `all` replays every thinking block, as a naive adapter would. `current`
   * sends only the open turn's, `none` not even that.
   */
  thinking?: 'hash' | 'all' | 'current' | 'none';
  /** `thinking.block_binding.prefix_mismatch_behavior`, with its beta header. */
  binding?: 'error' | 'drop_block' | undefined;
  /** Sends the beta header without the field, which only reports. */
  report?: boolean;
  /** Where the note goes: a `system` message, or a text block after the last tool result. */
  notePlace?: 'system' | 'user-text';
  /**
   * Thinking of another Claude model: sent, for the API to drop what the model can't read (the
   * ADR's rule), or left out. They differ if a block remembers the one before it as read, not as
   * sent: then a block written after unreadable ones no longer fits once a model reads them all.
   */
  otherModels?: 'send' | 'leave-out';
  cache?: boolean;
  retry?: boolean;
}

export const BINDING_BETA = 'thinking-binding-controls-2026-08-01';
const PROVIDER = 'anthropic';
export const FILE_GONE = '[A file the visitor sent earlier is no longer available.]';
export const DECLINED_NOTE =
  'An earlier message of the visitor could not be answered and was left out of this conversation. If they refer to it, say that you could not help with that message.';
const DECLINED_ACTED_NOTE = `${DECLINED_NOTE} A tool had already acted for it, so do not repeat that action without asking.`;

// ------------------------------------------------- hashing

/** JSON with sorted keys: `jsonb` doesn't keep their order, and the check doesn't compare it. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
export const isThinking = (block: Block): boolean =>
  block.type === 'thinking' || block.type === 'redacted_thinking';
const signatureOf = (block: Block): string => String(block['signature'] ?? block['data'] ?? '');

// ------------------------------------------------- items -> request

export interface BuiltRequest {
  body: Record<string, unknown> & { messages: WireMessage[] };
  headers: Record<string, string>;
  prefix: string;
  previous: string | null;
  /** Indexes in `messages` of the answers that kept, or lost, their thinking. */
  kept: number[];
  dropped: number[];
}

function toolParams(tools: readonly ToolSpec[]): Record<string, unknown>[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
    strict: true,
  }));
}

export function buildRequest(call: ModelCall, options: AdapterOptions = {}): BuiltRequest {
  const mode = options.thinking ?? 'hash';
  const system: Block[] = [{ type: 'text', text: call.instructions }];
  const tools = toolParams(call.tools);

  // A declined turn is left out, and a note takes its place.
  const items: StoredItem[] = [];
  for (const item of call.items) {
    if (item.type !== 'declined') {
      items.push(item);
      continue;
    }
    const from = items.findIndex((i) => i.id === item.from);
    if (from >= 0) items.splice(from);
    items.push(textItem('developer', item.acted ? DECLINED_ACTED_NOTE : DECLINED_NOTE));
  }

  const covered = new Set(
    items.flatMap((i) => (i.type === 'native' && i.provider === PROVIDER ? i.covers : [])),
  );
  const lastMarker = items.findLastIndex((i) => i.type === 'native' && i.data.stripBefore === true);
  const lastVisitor = items.findLastIndex((i) => i.type === 'message' && i.role === 'user');

  const messages: WireMessage[] = [];
  let hash = sha(
    canonical([system, [...tools].sort((a, b) => (String(a['name']) < String(b['name']) ? -1 : 1))]),
  );
  const push = (message: WireMessage): void => {
    messages.push(message);
    // Thinking isn't part of the prefix; the chain to the previous block is compared apart.
    const content = message.content.filter((block) => !isThinking(block));
    hash = sha(`${hash}${canonical([message.role, content])}`);
  };

  const kept: number[] = [];
  const dropped: number[] = [];
  let previous: string | null = null;
  /** Developer notes not yet placed. */
  let notes: Block[] = [];
  /** The visitor's messages since the last answer, and the notes stored before the last of them. */
  let visitor: Block[] = [];
  let visitorNotes: Block[] = [];
  let results: Block[] = [];

  /** Ends the user's side before an answer or the end of the request. */
  const flush = (): void => {
    if (results.length > 0) push({ role: 'user', content: results });
    results = [];
    if (visitor.length === 0) return;
    push({ role: 'user', content: visitor });
    // Claude refuses a system message followed by a user turn, so the notes wait for the last of
    // several visitor messages in a row (a live chat, or a turn that failed).
    if (visitorNotes.length > 0) push({ role: 'system', content: visitorNotes });
    visitor = [];
    visitorNotes = [];
  };

  items.forEach((item, index) => {
    if (covered.has(item.id)) return;
    switch (item.type) {
      case 'message': {
        if (item.role === 'developer') {
          for (const part of item.parts) if (part.type === 'text') notes.push({ type: 'text', text: part.text });
          return;
        }
        if (item.role === 'user') {
          if (results.length > 0) flush();
          visitor.push(...item.parts.map((part) => userBlock(part, call.files)));
          visitorNotes.push(...notes);
          notes = [];
          return;
        }
        flush();
        push({
          role: 'assistant',
          content: item.parts.flatMap((p) => (p.type === 'text' ? [{ type: 'text', text: p.text }] : [])),
        });
        return;
      }
      case 'native': {
        if (item.provider !== PROVIDER || item.data.stripBefore) return;
        flush();
        const answer = item.data.content.filter((block) => !isThinking(block));
        // Cut off while thinking: nothing to replay, and an empty turn is refused.
        if (answer.length === 0) return;
        const thinking = item.data.content.filter(isThinking);
        const valid =
          item.data.prefix === hash && (previous === null || item.data.previous === previous);
        const keep =
          thinking.length > 0 &&
          (options.otherModels !== 'leave-out' || item.family === call.model) &&
          (mode === 'all' ||
            (mode === 'current' && index > lastVisitor) ||
            (mode === 'hash' && index > lastMarker && valid));
        if (thinking.length > 0) (keep ? kept : dropped).push(messages.length);
        push({ role: 'assistant', content: keep ? item.data.content : answer });
        if (keep) previous = signatureOf(thinking.at(-1)!);
        return;
      }
      case 'call':
        flush();
        push({
          role: 'assistant',
          content: [
            { type: 'tool_use', id: item.callId, name: item.name, input: JSON.parse(item.arguments || '{}') },
          ],
        });
        return;
      case 'call_output':
        // All results of one step go back in one message.
        results.push({
          type: 'tool_result',
          tool_use_id: item.callId,
          content: item.blocks ?? item.output,
          ...(item.output.startsWith('{"error"') ? { is_error: true } : {}),
        });
        return;
      default:
        return;
    }
  });
  flush();

  if (call.note !== undefined) {
    const last = messages.at(-1);
    if (options.notePlace === 'user-text' && last?.role === 'user') {
      messages.pop();
      // The hash of the message already covers its blocks, so it is built again from the start.
      return withUserNote(call, options, last, { messages, kept, dropped, previous, system, tools });
    }
    push({ role: 'system', content: [{ type: 'text', text: call.note }] });
  }
  return finish(call, options, { messages, kept, dropped, previous, system, tools, prefix: hash });
}

interface Parts {
  messages: WireMessage[];
  kept: number[];
  dropped: number[];
  previous: string | null;
  system: Block[];
  tools: Record<string, unknown>[];
}

/** A note in the user message. No later request holds it, so its prefix must never match again. */
function withUserNote(
  call: ModelCall,
  options: AdapterOptions,
  last: WireMessage,
  parts: Parts,
): BuiltRequest {
  const content = [...last.content, { type: 'text', text: call.note }];
  parts.messages.push({ role: 'user', content });
  return finish(call, options, { ...parts, prefix: sha(`user-text note:${canonical(content)}`) });
}

function finish(
  call: ModelCall,
  options: AdapterOptions,
  { messages, kept, dropped, previous, system, tools, prefix }: Parts & { prefix: string },
): BuiltRequest {
  const beta = options.binding !== undefined || options.report === true;
  return {
    body: {
      model: call.model,
      max_tokens: call.maxOutputTokens,
      system,
      messages,
      ...(tools.length > 0 ? { tools, tool_choice: { type: call.toolChoice } } : {}),
      output_config: { effort: call.effort },
      ...(options.binding
        ? { thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: options.binding } } }
        : {}),
      ...(options.cache === false ? {} : { cache_control: { type: 'ephemeral' } }),
      metadata: { user_id: call.endUser },
    },
    headers: beta ? { 'anthropic-beta': BINDING_BETA } : {},
    prefix,
    previous,
    kept,
    dropped,
  };
}

function userBlock(part: StoredPart, files: ReadonlyMap<string, FileBytes>): Block {
  if (part.type === 'text') return { type: 'text', text: part.text };
  const file = files.get(part.fileId);
  if (!file) return { type: 'text', text: FILE_GONE };
  return {
    type: part.kind === 'image' ? 'image' : 'document',
    source: { type: 'base64', media_type: file.mediaType, data: file.base64 },
  };
}

// ------------------------------------------------- one call

export type FailureKind = 'configuration' | 'too_long' | 'prefix' | 'temporary' | 'other';

/** ADR-0047's error table, plus the check's own 400. */
export function classify(error: unknown): FailureKind {
  if (!(error instanceof Anthropic.APIError)) return 'other';
  const { status, message } = error;
  if (status === undefined || status === 429 || status >= 500) {
    return message.includes('enforced_spend_limit_reached') ? 'configuration' : 'temporary';
  }
  if (status === 400 && message.includes('bound to a different conversation')) return 'prefix';
  if (status === 413 || message.includes('prompt is too long')) return 'too_long';
  return 'configuration';
}

const STOPS: Record<string, StopReason> = {
  end_turn: 'completed',
  tool_use: 'tool_calls',
  max_tokens: 'max_output_tokens',
  model_context_window_exceeded: 'max_output_tokens',
  refusal: 'refusal',
};

export async function* respond(
  client: Anthropic,
  call: ModelCall,
  options: AdapterOptions = {},
): AsyncGenerator<ModelEvent> {
  try {
    yield* attempt(client, call, options, false);
  } catch (error) {
    // Decision 3, rule 6. The check answers before any output, so nothing was shown yet.
    if (options.retry === false || classify(error) !== 'prefix') throw error;
    yield* attempt(client, call, { ...options, thinking: 'current' }, true);
  }
}

async function* attempt(
  client: Anthropic,
  call: ModelCall,
  options: AdapterOptions,
  retried: boolean,
): AsyncGenerator<ModelEvent> {
  const request = buildRequest(call, options);
  const stream = client.messages.stream(
    request.body as unknown as Anthropic.MessageStreamParams,
    { headers: request.headers },
  );
  const rawEvents: unknown[] = [];
  let transformations: Transformation[] | undefined;
  const thinkingBlocks = new Set<number>();
  for await (const event of stream) {
    rawEvents.push(structuredClone(event));
    if (event.type === 'message_start') {
      transformations = (event.message as { input_transformations?: Transformation[] }).input_transformations;
    } else if (event.type === 'content_block_start') {
      const block = event.content_block;
      if (isThinking(block as unknown as Block)) {
        thinkingBlocks.add(event.index);
        yield { type: 'reasoning', state: 'started' };
      } else if (block.type === 'tool_use') yield { type: 'call', name: block.name };
      else if (block.type === 'text' && block.text !== '') yield { type: 'text', delta: block.text };
    } else if (event.type === 'content_block_delta') {
      if (event.delta.type === 'text_delta' && event.delta.text !== '') {
        yield { type: 'text', delta: event.delta.text };
      }
    } else if (event.type === 'content_block_stop' && thinkingBlocks.has(event.index)) {
      yield { type: 'reasoning', state: 'done' };
    }
  }
  const message = await stream.finalMessage();
  const content = message.content as unknown as Block[];
  const stop = STOPS[message.stop_reason ?? ''] ?? 'other';
  yield {
    type: 'done',
    items: [
      ...(retried ? [marker(call.model)] : []),
      // Nothing of a declined answer is stored or run.
      ...(stop === 'refusal' ? [] : answerItems(call.model, content, stop, request)),
    ],
    stop,
    wireStop: message.stop_reason,
    stopDetails: (message as { stop_details?: unknown }).stop_details ?? null,
    usage: tokenUsage(message.usage),
    model: message.model,
    ...(transformations ? { transformations } : {}),
    retried,
    content,
    rawEvents,
  };
}

const marker = (family: string): StoredItem => ({
  id: newId(),
  type: 'native',
  provider: PROVIDER,
  family,
  covers: [],
  data: { content: [], prefix: '', previous: null, stripBefore: true },
});

/** The neutral items of an answer and the native one that covers them, to be appended together. */
function answerItems(
  family: string,
  content: Block[],
  stop: StopReason,
  request: BuiltRequest,
): StoredItem[] {
  // Tools run only when Claude stopped for them. A call without a result would be refused later,
  // and it comes after the thinking, so leaving it out keeps that valid.
  const runs = stop === 'tool_calls';
  const stored = content.filter((block) => runs || block.type !== 'tool_use');
  const text = stored
    .filter((block) => block.type === 'text')
    .map((block) => String(block['text']))
    .join('');
  const calls = stored.filter((block) => block.type === 'tool_use');
  const items: StoredItem[] = [
    ...(text
      ? [
          {
            id: newId(),
            type: 'message' as const,
            role: 'assistant' as const,
            phase: calls.length > 0 ? ('commentary' as const) : ('final_answer' as const),
            parts: [{ type: 'text' as const, text }],
          },
        ]
      : []),
    ...calls.map((block) => ({
      id: newId(),
      type: 'call' as const,
      callId: String(block['id']),
      name: String(block['name']),
      arguments: JSON.stringify(block['input']),
    })),
  ];
  return [
    {
      id: newId(),
      type: 'native',
      provider: PROVIDER,
      family,
      covers: items.map((item) => item.id),
      data: { content: stored, prefix: request.prefix, previous: request.previous },
    },
    ...items,
  ];
}

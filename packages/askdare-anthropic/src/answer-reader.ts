import { randomUUID } from 'node:crypto';
import type { ModelCall, ModelEvent, StoredItem } from '@boldare/askdare';
import { sha256 } from './canonical-json';
import { CutStreamError, UnexpectedStopError } from './errors';
import { type Block, isThinking, type NativeData } from './native-data';
import { type BuiltRequest, PROVIDER } from './request';

type Done = Extract<ModelEvent, { readonly type: 'done' }>;
type Fields = Readonly<Record<string, unknown>>;

const STOPS: Readonly<Record<string, Done['stop']>> = {
  end_turn: 'end',
  tool_use: 'tool_calls',
  max_tokens: 'max_output_tokens',
  refusal: 'refusal',
};

/** Stops that end the call with an error, named for `classify`. Any other is `unknown`. */
const FAILED_STOPS: ReadonlySet<string> = new Set([
  'model_context_window_exceeded',
  'stop_sequence',
  'pause_turn',
  'schema_enforcement_failed',
]);

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1_000;

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;

/** A content block as it streams in, with a `tool_use` block's input as JSON text so far. */
interface Streaming {
  readonly block: Record<string, unknown>;
  json: string;
}

/** A `tool_use` block's input: what streamed, parsed, else what its start gave. */
function toolInput(state: Streaming): { readonly input: unknown; readonly json: string } {
  if (state.json === '') {
    const given = state.block['input'] ?? {};
    return { input: given, json: JSON.stringify(given) };
  }
  try {
    return { input: JSON.parse(state.json), json: state.json };
  } catch {
    return { input: {}, json: state.json };
  }
}

/**
 * Reads one streamed answer (ADR-0047, decisions 4 and 8): `read` turns each stream event into the
 * port's events, and `done` gives the items to store once the stream ended.
 */
export class AnswerReader {
  #model: string | undefined;
  #usage: Record<string, unknown> = {};
  #stop: unknown;
  #stopped = false;
  #text = '';
  readonly #blocks: (Streaming | undefined)[] = [];

  /** The port's events for one event of the stream. `ping` and unknown events give none. */
  read(event: unknown): ModelEvent[] {
    if (!isObject(event)) return [];
    switch (event['type']) {
      case 'message_start': {
        const message = event['message'];
        if (isObject(message)) {
          if (typeof message['model'] === 'string') this.#model = message['model'];
          if (isObject(message['usage'])) this.#usage = { ...message['usage'] };
        }
        return [];
      }
      case 'content_block_start':
        return this.#started(event['index'], event['content_block']);
      case 'content_block_delta':
        return this.#delta(event['index'], event['delta']);
      case 'message_delta': {
        const delta = event['delta'];
        if (isObject(delta) && delta['stop_reason'] !== undefined)
          this.#stop = delta['stop_reason'];
        const usage = event['usage'];
        // Cumulative counts, left out when they don't apply.
        if (isObject(usage)) {
          for (const [name, value] of Object.entries(usage)) {
            if (value !== null && value !== undefined) this.#usage[name] = value;
          }
        }
        return [];
      }
      case 'message_stop':
        this.#stopped = true;
        return [];
      default:
        return [];
    }
  }

  #said(delta: string): ModelEvent {
    this.#text += delta;
    return { type: 'text', delta };
  }

  #started(index: unknown, start: unknown): ModelEvent[] {
    if (!isIndex(index) || !isObject(start) || typeof start['type'] !== 'string') return [];
    const block: Record<string, unknown> = { ...start };
    this.#blocks[index] = { block, json: '' };
    switch (block['type']) {
      case 'text': {
        const text = typeof block['text'] === 'string' ? block['text'] : '';
        block['text'] = text;
        return text === '' ? [] : [this.#said(text)];
      }
      case 'thinking':
        block['thinking'] = typeof block['thinking'] === 'string' ? block['thinking'] : '';
        return [];
      case 'redacted_thinking':
        return [{ type: 'reasoning', delta: '' }];
      case 'tool_use': {
        const { id, name } = block;
        return typeof id === 'string' && typeof name === 'string'
          ? [{ type: 'call', callId: id, name }]
          : [];
      }
      default:
        return [];
    }
  }

  #delta(index: unknown, delta: unknown): ModelEvent[] {
    const state = isIndex(index) ? this.#blocks[index] : undefined;
    if (state === undefined || !isObject(delta)) return [];
    const { block } = state;
    switch (delta['type']) {
      case 'text_delta': {
        const text = delta['text'];
        if (block['type'] !== 'text' || typeof text !== 'string' || text === '') return [];
        block['text'] = `${String(block['text'])}${text}`;
        return [this.#said(text)];
      }
      case 'thinking_delta': {
        const thinking = delta['thinking'];
        if (block['type'] !== 'thinking' || typeof thinking !== 'string') return [];
        block['thinking'] = `${String(block['thinking'])}${thinking}`;
        return [{ type: 'reasoning', delta: thinking }];
      }
      case 'signature_delta':
        if (block['type'] === 'thinking' && typeof delta['signature'] === 'string') {
          block['signature'] = delta['signature'];
        }
        return [];
      case 'input_json_delta':
        if (block['type'] === 'tool_use' && typeof delta['partial_json'] === 'string') {
          state.json += delta['partial_json'];
        }
        return [];
      case 'citations_delta':
        if (block['type'] === 'text') {
          const citations = Array.isArray(block['citations']) ? block['citations'] : [];
          block['citations'] = [...citations, delta['citation']];
        }
        return [];
      default:
        return [];
    }
  }

  /**
   * The answer's content as it can go back: thinking only with its signature, no blank text, and
   * `tool_use` blocks only when Claude stopped for them, since a call without a result is refused.
   */
  #content(runs: boolean): { readonly content: Block[]; readonly calls: StoredItem[] } {
    const content: Block[] = [];
    const calls: StoredItem[] = [];
    for (const state of this.#blocks) {
      if (state === undefined) continue;
      const block = state.block as Block;
      if (block.type === 'thinking') {
        if (typeof block['signature'] === 'string' && block['signature'] !== '')
          content.push(block);
      } else if (block.type === 'redacted_thinking') {
        if (typeof block['data'] === 'string' && block['data'] !== '') content.push(block);
      } else if (block.type === 'text') {
        if (String(block['text']).trim() !== '') content.push(block);
      } else if (block.type === 'tool_use') {
        if (!runs) continue;
        const { input, json } = toolInput(state);
        const parsed = isObject(input) ? input : {};
        content.push({ ...block, input: parsed });
        calls.push({
          id: '',
          type: 'call',
          callId: String(block['id']),
          name: String(block['name']),
          arguments: json,
        });
      } else {
        content.push(block);
      }
    }
    return { content, calls };
  }

  /**
   * The one `done` of the call, once the stream ended. Throws for a stream that ended early and
   * for a stop askdare can't answer with, for `classify`.
   */
  done(call: ModelCall, request: BuiltRequest, strip: boolean): Done {
    if (!this.#stopped) throw new CutStreamError();
    const reason = this.#stop;
    if (reason === 'schema_enforcement_failed' && call.outputSchema !== undefined) {
      // The answer broke the schema, and Anthropic says to discard it: core reports no grades.
      return {
        type: 'done',
        stop: 'end',
        items: [],
        usage: this.#usageCounts(),
        model: this.#model,
      };
    }
    const stop =
      typeof reason === 'string' && Object.hasOwn(STOPS, reason) ? STOPS[reason] : undefined;
    if (stop === undefined) {
      throw new UnexpectedStopError(
        typeof reason === 'string' && FAILED_STOPS.has(reason) ? reason : 'unknown',
      );
    }
    const text = this.#text;
    const base = `itm_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const message = (phase: 'commentary' | 'final_answer' | undefined): StoredItem => ({
      id: `${base}_message`,
      type: 'message',
      role: 'assistant',
      ...(phase === undefined ? {} : { phase }),
      parts: [{ type: 'text', text }],
    });
    const finished = { usage: this.#usageCounts(), model: this.#model };
    if (stop === 'refusal') {
      // Stored text equals streamed text. Core keeps none of it, and runs no call.
      return { type: 'done', stop, items: text === '' ? [] : [message(undefined)], ...finished };
    }
    const runs = stop === 'tool_calls';
    const { content, calls } = this.#content(runs);
    const items: StoredItem[] = [
      ...(text === '' ? [] : [message(runs ? 'commentary' : 'final_answer')]),
      ...calls.map((each, index) => ({ ...each, id: `${base}_call_${index}` })),
    ];
    if (items.length > 0 && !content.every(isThinking)) {
      const data: NativeData = {
        v: 1,
        content,
        prefix: request.prefix,
        previous: request.previous,
        system: sha256(call.instructions),
        ...(strip ? { strip: true as const } : {}),
      };
      items.push({
        id: `${base}_native`,
        type: 'native',
        provider: PROVIDER,
        family: call.model,
        covers: items.map((item) => item.id),
        data,
      });
    }
    return { type: 'done', stop, items, ...finished };
  }

  #usageCounts(): NonNullable<Done['usage']> {
    const usage = this.#usage;
    const details = usage['output_tokens_details'];
    const read = count(usage['cache_read_input_tokens']);
    const written = count(usage['cache_creation_input_tokens']);
    return {
      inputTokens: count(usage['input_tokens']) + read + written,
      cachedInputTokens: read,
      cacheWriteTokens: written,
      outputTokens: count(usage['output_tokens']),
      reasoningTokens: isObject(details) ? count(details['thinking_tokens']) : 0,
    };
  }
}

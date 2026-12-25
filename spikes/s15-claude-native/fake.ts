/**
 * A local stand-in for the Messages API: SSE, prompt caching, the placement rules and its own
 * prefix check, written apart from the adapter's hash so that one can disprove the other. It says
 * whether the spike's code works, never how Claude behaves.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

type Json = Record<string, any>;
const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const thinking = (b: Json): boolean => b.type === 'thinking' || b.type === 'redacted_thinking';

/** Which models' thinking a model reads, besides its own (the Opus and Sonnet 5.6 guide). */
const READS: Record<string, string[]> = {
  'claude-opus-5-6': ['claude-sonnet-5-6', 'claude-haiku-5-5'],
  'claude-sonnet-5-6': ['claude-haiku-5-5'],
  'claude-haiku-5-5': [],
};

function sorted(value: any): any {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => key !== 'cache_control')
      .sort()
      .map((key) => [key, sorted(value[key])]),
  );
}

class Refused extends Error {}

const blocks = (message: Json): Json[] =>
  typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;

/** The rules a request must meet before any model reads it. */
function validate(body: Json, beta: string): void {
  if (body.thinking?.block_binding && !beta.includes('thinking-binding-controls-2026-08-01')) {
    throw new Refused('thinking.adaptive.block_binding: Extra inputs are not permitted');
  }
  if (body.tool_choice && !['auto', 'none'].includes(body.tool_choice.type)) {
    throw new Refused('tool_choice: type "tool" and "any" are not supported for this model.');
  }
  const messages: Json[] = body.messages;
  if (messages[0]?.role !== 'user') throw new Refused('messages.0: the first message must be a user message');
  messages.forEach((message, i) => {
    const content = blocks(message);
    if (content.length === 0) throw new Refused(`messages.${i}: content must not be empty`);
    for (const b of content) {
      if (b.type === 'text' && !b.text) throw new Refused(`messages.${i}: text must not be empty`);
      if (b.type === 'tool_result' && Array.isArray(b.content)) {
        const results = b.content.filter((c: Json) => c.type === 'search_result').length;
        if (results > 0 && results < b.content.length) throw new Refused('tool_result: mixed search_result blocks');
      }
    }
    if (message.role === 'system') {
      let before = i - 1;
      while (messages[before]?.role === 'system') before -= 1;
      let after = i + 1;
      while (messages[after]?.role === 'system') after += 1;
      if (messages[before]?.role !== 'user') throw new Refused(`messages.${i}: system must follow a user turn`);
      if (messages[after] && messages[after]!.role !== 'assistant') {
        throw new Refused(`messages.${i}: system must precede an assistant turn or end the array`);
      }
    }
    if (message.role === 'assistant') {
      const calls = content.filter((b) => b.type === 'tool_use').map((b) => b.id);
      if (calls.length === 0) return;
      const answered = blocks(messages[i + 1] ?? { content: [] }).filter((b) => b.type === 'tool_result');
      if (calls.some((id) => !answered.some((b) => b.tool_use_id === id))) {
        throw new Refused(`messages.${i}: tool_use without a tool_result directly after it`);
      }
    }
  });
}

/** What the check compares: everything before a message, without thinking, as merged turns. */
function prefixOf(body: Json, upTo: number): string {
  const turns: { role: string; content: Json[] }[] = [];
  for (const message of body.messages.slice(0, upTo) as Json[]) {
    const content = blocks(message).filter((b) => !thinking(b));
    const last = turns.at(-1);
    if (last?.role === message.role) last!.content.push(...content);
    else turns.push({ role: message.role, content: [...content] });
  }
  const tools = [...(body.tools ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1));
  return sha(sorted([body.system, tools, turns]));
}

interface Checked {
  dropped: Json[];
  /** Hash of the last thinking block that reached the model. */
  previous: string | null;
}

/** The model check, then the prefix check with its chain from one thinking block to the next. */
function check(body: Json, beta: string, enforced: boolean): Checked {
  const dropped: Json[] = [];
  let previous: string | null = null;
  const behavior = body.thinking?.block_binding?.prefix_mismatch_behavior;
  (body.messages as Json[]).forEach((message, i) => {
    const group = blocks(message)
      .map((block, j) => ({ block, path: `messages.${i}.content.${j}` }))
      .filter(({ block }) => thinking(block));
    if (group.length === 0) return;
    let written: { model: string; prefix: string; previous: string | null };
    try {
      written = JSON.parse(Buffer.from(group[0]!.block.signature, 'base64url').toString());
    } catch {
      throw new Refused(`${group[0]!.path}: Invalid \`signature\` in \`thinking\` block.`);
    }
    const drop = (type: string, reason: string): void => {
      dropped.push(...group.map(({ path }) => ({ type, path, reason })));
    };
    if (written.model !== body.model && !READS[body.model]?.includes(written.model)) {
      drop('thinking_dropped', 'model_binding_mismatch');
      return;
    }
    const valid =
      written.prefix === prefixOf(body, i) && (previous === null || written.previous === previous);
    if (!valid && behavior === 'drop_block') {
      drop('thinking_dropped', 'prefix_binding_mismatch');
      return;
    }
    if (!valid && (behavior === 'error' || enforced)) {
      throw new Refused(
        `${group[0]!.path}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation. Remove the block, or set \`thinking.block_binding.prefix_mismatch_behavior\` to "drop_block".`,
      );
    }
    if (!valid) drop('thinking_mismatch_allowed', 'prefix_binding_mismatch');
    previous = sha(group.at(-1)!.block.signature);
  });
  return { dropped: beta.includes('thinking-binding-controls') ? dropped : [], previous };
}

export interface FakeOptions {
  /** Answers every check with success, to prove that the spike notices a check that isn't there. */
  noCheck?: boolean;
  /** The check runs only on real requests, not on token counting. */
  countWithoutCheck?: boolean;
}
export interface Fake {
  url: string;
  requests: Json[];
  close: () => Promise<void>;
}

export async function startFake(options: FakeOptions = {}): Promise<Fake> {
  const requests: Json[] = [];
  const cached = new Map<string, number>();
  const declined = new Set<string>();
  let bare = 0;
  let id = 0;
  const tokensOf = (value: unknown): number =>
    Math.ceil(JSON.stringify(value).replace(/"data":"[^"]{200,}"/g, '"data":""').length / 3.6);

  /** Tokens read from the cache and written to it, by the longest prefix seen before. */
  function usage(body: Json): Json {
    const parts = [[body.system, body.tools], ...body.messages].map((part) => tokensOf(part));
    const total = parts.reduce((a, b) => a + b, 0);
    if (!body.cache_control) return { input_tokens: total, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    let read = 0;
    for (let n = body.messages.length; n > 0 && read === 0; n -= 1) read = cached.get(body.model + prefixOf(body, n)) ?? 0;
    cached.set(body.model + prefixOf(body, body.messages.length), total);
    read = Math.min(read, total);
    return { input_tokens: 0, cache_read_input_tokens: read, cache_creation_input_tokens: total - read };
  }

  function answer(body: Json): { content: Json[]; stop: string } {
    const messages: Json[] = body.messages;
    const visitorAt = messages.findLastIndex((m) => m.role === 'user' && blocks(m).some((b) => b.type !== 'tool_result'));
    const text = blocks(messages[visitorAt] ?? { content: [] })
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    const refusal = { content: [], stop: 'refusal' };
    if (messages.slice(0, visitorAt).some((m) => m.role === 'user' && declined.has(sha(blocks(m))))) return refusal;

    const tools = new Map<string, Json>((body.tools ?? []).map((t: Json) => [t.name, t]));
    const called = messages.slice(visitorAt).flatMap((m) => blocks(m).filter((b) => b.type === 'tool_use').map((b) => b.name));
    const call = (name: string, input: Json): Json => ({ type: 'tool_use', id: `toolu_${(id += 1)}`, name, input });
    const say = (words: string): Json => ({ type: 'text', text: words });
    const noted = JSON.stringify(messages.slice(visitorAt)).includes('last step of the turn');

    if (body.tool_choice?.type === 'none') {
      if (!noted) {
        bare += 1;
        if (bare % 3 === 1) {
          declined.add(sha(blocks(messages[visitorAt]!)));
          return refusal;
        }
        if (bare % 3 === 2) return { content: [say('<invoke name="get_current_time">')], stop: 'end_turn' };
      }
      return { content: [say('I cannot check that right now, but you can ask me again.')], stop: 'end_turn' };
    }
    if (/what time|right now|open now/i.test(text) && !called.includes('get_current_time')) {
      return { content: [call('get_current_time', { timeZone: 'Europe/Warsaw' })], stop: 'tool_use' };
    }
    if (tools.has('search_knowledge') && !/^(hi|great|thanks for)/i.test(text) && !called.includes('search_knowledge')) {
      return { content: [call('search_knowledge', { query: text })], stop: 'tool_use' };
    }
    const suggest = tools.get('suggest_replies');
    const offer = call('suggest_replies', { items: ['Tell me more', 'What does it cost?'] });
    const offers = suggest !== undefined && called.includes('search_knowledge') && !called.includes('suggest_replies');
    if (offers && suggest.description.includes('before you write')) return { content: [offer], stop: 'tool_use' };
    const found = /\\"id\\":\\"(k[0-9a-f]{12})/.exec(JSON.stringify(messages.slice(visitorAt)))?.[1];
    const result = messages
      .slice(visitorAt)
      .flatMap((m) => blocks(m).flatMap((b) => (Array.isArray(b.content) ? b.content : [])))
      .find((b: Json) => b.type === 'search_result');
    const words = `Here is the answer to your question${found ? ` [${found}]` : ''}. ${'It holds for every plan. '.repeat(12)}`;
    const cited = result
      ? {
          citations: [
            {
              type: 'search_result_location',
              cited_text: result.content[0].text,
              source: result.source,
              title: result.title,
              search_result_index: 0,
              start_block_index: 0,
              end_block_index: 1,
            },
          ],
        }
      : {};
    return offers
      ? { content: [{ ...say(words), ...cited }, offer], stop: 'tool_use' }
      : { content: [{ ...say(words), ...cited }], stop: 'end_turn' };
  }

  const server = createServer(async (request, response) => {
    const send = (status: number, value: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json', 'request-id': `req_fake_${(id += 1)}` });
      response.end(JSON.stringify(value));
    };
    const model = /^\/v1\/models\/(.+)$/.exec(request.url ?? '')?.[1];
    if (request.method === 'GET' && model) {
      if (READS[model]) send(200, { type: 'model', id: model, max_input_tokens: 1_000_000, max_tokens: 128_000 });
      else send(404, { type: 'error', error: { type: 'not_found_error', message: `model: ${model}` } });
      return;
    }
    const body = JSON.parse(await read(request)) as Json;
    const beta = String(request.headers['anthropic-beta'] ?? '');
    const counting = request.url === '/v1/messages/count_tokens';
    requests.push({ url: request.url, beta, body });
    let checked: Checked = { dropped: [], previous: null };
    try {
      validate(body, beta);
      const skip = options.noCheck || (counting && options.countWithoutCheck);
      if (!skip) checked = check(body, beta, body.model !== 'claude-haiku-5-5');
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      send(400, { type: 'error', error: { type: 'invalid_request_error', message: error.message } });
      return;
    }
    if (counting) {
      send(200, { input_tokens: tokensOf([body.system, body.tools, body.messages]) });
      return;
    }
    const { content, stop } = answer(body);
    const greeting = /^(hi|great)/i.test(JSON.stringify(blocks(body.messages.at(-1))[0]?.text ?? '').slice(1));
    const thinks = !greeting && stop !== 'refusal';
    const signature = Buffer.from(
      JSON.stringify({ model: body.model, prefix: prefixOf(body, body.messages.length), previous: checked.previous, n: (id += 1) }),
    ).toString('base64url');
    let written: Json[] = [...(thinks ? [{ type: 'thinking', thinking: '', signature }] : []), ...content];
    // A small stand-in for real thinking: more of it at higher effort.
    const thought = !thinks ? 0 : ({ low: 60, medium: 250, high: 700 }[body.output_config?.effort as string] ?? 250);
    let output = thought + content.reduce((sum, block) => sum + tokensOf(block), 0);
    let stopReason = stop;
    if (output > body.max_tokens) {
      output = body.max_tokens;
      stopReason = 'max_tokens';
      if (thought >= body.max_tokens) written = written.slice(0, 1);
    }
    const counted = { ...usage(body), output_tokens: output, output_tokens_details: { thinking_tokens: Math.min(thought, output) } };
    response.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': `req_fake_${(id += 1)}` });
    const emit = (type: string, data: Json): void => {
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    };
    emit('message_start', {
      message: {
        id: `msg_${(id += 1)}`,
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { ...counted, output_tokens: 1 },
        ...(beta.includes('thinking-binding-controls') ? { input_transformations: checked.dropped } : {}),
      },
    });
    written.forEach((block, index) => {
      if (block.type === 'thinking') {
        emit('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } });
        emit('content_block_delta', { index, delta: { type: 'signature_delta', signature: block.signature } });
      } else if (block.type === 'text') {
        emit('content_block_start', { index, content_block: { type: 'text', text: '', ...(block.citations ? { citations: [] } : {}) } });
        emit('content_block_delta', { index, delta: { type: 'text_delta', text: block.text } });
        for (const citation of block.citations ?? []) emit('content_block_delta', { index, delta: { type: 'citations_delta', citation } });
      } else {
        emit('content_block_start', { index, content_block: { ...block, input: {} } });
        emit('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
      }
      emit('content_block_stop', { index });
    });
    emit('message_delta', {
      delta: {
        stop_reason: stopReason,
        stop_sequence: null,
        stop_details: stopReason === 'refusal' ? { type: 'refusal', category: null, explanation: null } : null,
      },
      usage: counted,
    });
    emit('message_stop', {});
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function read(request: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of request) text += String(chunk);
  return text;
}

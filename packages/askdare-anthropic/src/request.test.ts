import type { ModelCall, StoredItem } from '@boldare/askdare';
import { describe, expect, it } from 'vitest';
import { FAKE_BASE_URL, FAKE_MODEL } from './fake-anthropic';
import { useHostileEnvironment } from './hostile-environment';
import { buildRequest, FILE_PLACEHOLDER } from './request';
import {
  answeredItems,
  INSTRUCTIONS,
  jsonbOrder,
  modelCall,
  note,
  played,
  TOOLS,
  testAdapter,
  useFakeAnthropic,
  visitor,
} from './test-kit';

useHostileEnvironment();
const fake = useFakeAnthropic();

type Message = { readonly role: string; readonly content: readonly Record<string, unknown>[] };

const messagesOf = (items: readonly StoredItem[], fields = {}): Message[] =>
  buildRequest(modelCall({ items, ...fields })).body.messages as unknown as Message[];

const call = (callId: string, args = '{"city":"Oslo"}', name = 'get_weather'): StoredItem => ({
  id: `itm_${callId}`,
  type: 'call',
  callId,
  name,
  arguments: args,
});

const output = (callId: string): StoredItem => ({
  id: `itm_${callId}_output`,
  type: 'call_output',
  callId,
  output: '{"tempC":12}',
});

const answer = (id: string, text: string): StoredItem => ({
  id,
  type: 'message',
  role: 'assistant',
  parts: [{ type: 'text', text }],
});

/** A grader's schema of two criteria, as core builds one. */
const GRADES_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(
    ['correct', 'polite'].map((id) => [
      id,
      {
        type: 'object',
        properties: {
          id: { type: 'string', enum: [id] },
          reasoning: { type: 'string' },
          pass: { type: 'boolean' },
        },
        required: ['id', 'reasoning', 'pass'],
        additionalProperties: false,
      },
    ]),
  ),
  required: ['correct', 'polite'],
  additionalProperties: false,
};

describe('the request (ADR-0047, decisions 3 and 4)', () => {
  it('sends the model, the instructions as system, the pseudonym and a 5-minute cache', () => {
    const { body } = buildRequest(modelCall({ endUser: 'ab'.repeat(32) }));
    const { model, system, cache_control, metadata } = body;
    expect({ model, system, cache_control, metadata }).toEqual({
      model: FAKE_MODEL,
      system: [{ type: 'text', text: INSTRUCTIONS }],
      cache_control: { type: 'ephemeral' },
      metadata: { user_id: 'ab'.repeat(32) },
    });
    expect(Object.keys(body).sort()).toEqual([
      'cache_control',
      'max_tokens',
      'messages',
      'metadata',
      'model',
      'system',
      'tool_choice',
      'tools',
    ]);
  });

  it.each([
    ['4,096 without a limit of the bot', undefined, 4_096],
    ["askdare's 1,024 on a turn's last step", 1_024, 1_024],
    ["the bot's own limit", 512, 512],
  ])('sends max_tokens %s', (_, maxOutputTokens, sent) => {
    expect(buildRequest(modelCall({ maxOutputTokens })).body.max_tokens).toBe(sent);
  });

  it('declares as its default the max_tokens it sends without a limit, which budgets reserve', () => {
    const sent = buildRequest(modelCall({ maxOutputTokens: undefined })).body.max_tokens;
    expect(testAdapter().capabilities.defaultMaxOutputTokens).toBe(sent);
  });

  it('sends the tools in their order, without strict, and the tool choice', () => {
    const { body } = buildRequest(modelCall({ toolChoice: 'none' }));
    expect(body.tools).toEqual(
      TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      })),
    );
    expect(body.tool_choice).toEqual({ type: 'none' });
  });

  it('leaves tools and tool_choice out without tools', () => {
    const { body } = buildRequest(modelCall({ tools: [] }));
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
  });

  it('sends output_config only with an effort or an output schema', () => {
    expect(buildRequest(modelCall()).body).not.toHaveProperty('output_config');
    expect(
      buildRequest(modelCall({ settings: { reasoningEffort: 'xhigh' } })).body.output_config,
    ).toEqual({ effort: 'xhigh' });
  });

  it("sends an output schema as Claude's JSON schema format, beside the effort", () => {
    const outputSchema = { name: 'grades', schema: GRADES_SCHEMA };
    expect(buildRequest(modelCall({ outputSchema, tools: [] })).body.output_config).toEqual({
      format: { type: 'json_schema', schema: GRADES_SCHEMA },
    });
    expect(
      buildRequest(modelCall({ outputSchema, tools: [], settings: { reasoningEffort: 'low' } }))
        .body.output_config,
    ).toEqual({ effort: 'low', format: { type: 'json_schema', schema: GRADES_SCHEMA } });
    expect(
      buildRequest(modelCall({ outputSchema: undefined, settings: { reasoningEffort: 'low' } }))
        .body.output_config,
    ).toEqual({ effort: 'low' });
  });

  it('sends an output schema the fake takes as a JSON schema format', async () => {
    const { error } = await played(
      testAdapter(),
      modelCall({
        outputSchema: { name: 'grades', schema: GRADES_SCHEMA },
        tools: [],
        toolChoice: 'none',
        settings: { reasoningEffort: 'low' },
      }),
    );
    expect(error).toBeUndefined();
    const [sent] = fake().messages();
    expect(sent?.['output_config']).toEqual({
      effort: 'low',
      format: { type: 'json_schema', schema: GRADES_SCHEMA },
    });
    expect(sent).not.toHaveProperty('tools');
  });

  it('sends no thinking, stop sequences, temperature, region, tier or beta setting', () => {
    const { body } = buildRequest(modelCall({ settings: { reasoningEffort: 'low' } }));
    for (const field of [
      'thinking',
      'stop_sequences',
      'temperature',
      'inference_geo',
      'service_tier',
      'betas',
    ]) {
      expect(body).not.toHaveProperty(field);
    }
    expect(JSON.stringify(body)).not.toContain('prefix_mismatch_behavior');
  });

  it('sends no beta header', async () => {
    await played(testAdapter(), modelCall());
    const [sent] = fake().requests;
    expect(Object.keys(sent?.headers ?? {})).not.toContain('anthropic-beta');
  });

  it('sends a note as system after the last of several visitor messages', () => {
    expect(
      messagesOf([visitor('Hello?'), visitor('Anyone there?'), note('Nobody joined.')]),
    ).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Hello?' },
          { type: 'text', text: 'Anyone there?' },
        ],
      },
      { role: 'system', content: [{ type: 'text', text: 'Nobody joined.' }] },
    ]);
  });

  it('leaves out a note that a visitor message follows, or that follows an answer', () => {
    const messages = messagesOf([
      visitor('Hello?'),
      note('Before a visitor message.'),
      visitor('Anyone there?'),
      answer('itm_answer', 'Yes, I am here.'),
      note('After an answer.'),
      visitor('Good.'),
    ]);
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(JSON.stringify(messages)).not.toContain('Before a visitor message.');
    expect(JSON.stringify(messages)).not.toContain('After an answer.');
  });

  it("sends the last step's note last, after the tool results", () => {
    const messages = messagesOf([visitor('Weather in Oslo?'), call('toolu_1'), output('toolu_1')], {
      note: 'This is the last step of the turn.',
      toolChoice: 'none',
      maxOutputTokens: 1_024,
    });
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'system',
    ]);
    expect(messages.at(-1)).toEqual({
      role: 'system',
      content: [{ type: 'text', text: 'This is the last step of the turn.' }],
    });
  });

  it('sends the results of parallel calls in one message, right after the calls', () => {
    expect(
      messagesOf([
        visitor('Weather and time in Oslo?'),
        call('toolu_1'),
        call('toolu_2', '{"city":"Oslo"}', 'get_time'),
        output('toolu_1'),
        output('toolu_2'),
      ]),
    ).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Weather and time in Oslo?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Oslo' } },
          { type: 'tool_use', id: 'toolu_2', name: 'get_time', input: { city: 'Oslo' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"tempC":12}' },
          { type: 'tool_result', tool_use_id: 'toolu_2', content: '{"tempC":12}' },
        ],
      },
    ]);
  });

  it('merges consecutive messages of one role', () => {
    const messages = messagesOf([
      visitor('Hello?'),
      answer('itm_a', 'Hi.'),
      answer('itm_b', 'How can I help?'),
      visitor('Weather?'),
    ]);
    expect(messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Hello?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Hi.' },
          { type: 'text', text: 'How can I help?' },
        ],
      },
      { role: 'user', content: [{ type: 'text', text: 'Weather?' }] },
    ]);
  });

  it.each([
    ['text that is no JSON', 'city=Oslo'],
    ['a list', '["Oslo"]'],
    ['a string', '"Oslo"'],
    ['null', 'null'],
    ['empty', ''],
  ])('sends call arguments that are %s as exactly {}', (_, args) => {
    const messages = messagesOf([visitor('Weather?'), call('toolu_1', args), output('toolu_1')]);
    expect(messages[1]?.content).toEqual([
      { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: {} },
    ]);
  });

  it('sends a refusal as text, and a file as a fixed placeholder', () => {
    const messages = messagesOf([
      {
        id: 'itm_file',
        type: 'message',
        role: 'user',
        parts: [
          { type: 'text', text: 'What is on this?' },
          { type: 'file', fileId: 'file_1', kind: 'image', location: 'file-store' },
        ],
      },
      {
        id: 'itm_refused',
        type: 'message',
        role: 'assistant',
        parts: [{ type: 'refusal', text: "I can't help with that." }],
      },
      visitor('Fine.'),
    ]);
    expect(messages[0]?.content).toEqual([
      { type: 'text', text: 'What is on this?' },
      { type: 'text', text: FILE_PLACEHOLDER },
    ]);
    expect(messages[1]?.content).toEqual([{ type: 'text', text: "I can't help with that." }]);
  });

  it('is the same for the same call', () => {
    const call = modelCall({ items: [visitor('Hello?'), note('Nobody joined.')] });
    expect(buildRequest(call)).toEqual(buildRequest(call));
  });
});

describe('files, inline from the file store (ADR-0047, decision 4)', () => {
  type File = ModelCall['files'] extends ReadonlyMap<string, infer F> ? F : never;

  const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 7]);
  const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
  const file = (mime: string, filename = 'scan.bin', bytes = BYTES): File => ({
    bytes,
    mime,
    filename,
  });

  const filePart = (fileId: string, kind: 'image' | 'pdf' = 'image') =>
    ({ type: 'file', fileId, kind, name: `${fileId}.x`, location: 'file-store' }) as const;

  /** A visitor's message with these parts, and a call whose files are `files`. */
  const withFiles = (parts: readonly unknown[], files: Readonly<Record<string, File>>): ModelCall =>
    modelCall({
      items: [{ id: 'itm_files', type: 'message', role: 'user', parts } as StoredItem],
      files: new Map(Object.entries(files)),
    });

  const firstContent = (call: ModelCall) =>
    (buildRequest(call).body.messages as unknown as Message[])[0]?.content;

  it.each(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])(
    'sends %s as an image block with exactly its bytes',
    (mime) => {
      const content = firstContent(withFiles([filePart('f_1')], { f_1: file(mime) }));
      expect(content).toEqual([
        { type: 'image', source: { type: 'base64', media_type: mime, data: base64(BYTES) } },
      ]);
    },
  );

  it("sends a PDF as a document block with its bytes, titled with core's file name", () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n%%EOF');
    const content = firstContent(
      withFiles([filePart('f_pdf', 'pdf')], { f_pdf: file('application/pdf', 'offer.pdf', pdf) }),
    );
    expect(content).toEqual([
      {
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: base64(pdf) },
        title: 'offer.pdf',
      },
    ]);
  });

  it('sets no citations, context, cache_control or transformations on a file block', () => {
    const content = firstContent(
      withFiles([filePart('f_1'), filePart('f_2', 'pdf')], {
        f_1: file('image/webp'),
        f_2: file('application/pdf', 'a.pdf'),
      }),
    );
    for (const block of content ?? []) {
      for (const field of ['citations', 'context', 'cache_control', 'transformations']) {
        expect(block).not.toHaveProperty(field);
      }
    }
  });

  it('sends only the bytes of a view, not the rest of its buffer', () => {
    const buffer = new Uint8Array([1, 2, ...BYTES, 3, 4]);
    const view = buffer.subarray(2, 2 + BYTES.length);
    const content = firstContent(
      withFiles([filePart('f_1')], { f_1: file('image/png', 'a', view) }),
    );
    expect(content?.[0]).toMatchObject({ source: { data: base64(BYTES) } });
  });

  it('keeps the stored order of the parts', () => {
    const content = firstContent(
      withFiles(
        [filePart('f_pdf', 'pdf'), { type: 'text', text: 'What do these say?' }, filePart('f_png')],
        { f_png: file('image/png'), f_pdf: file('application/pdf', 'a.pdf') },
      ),
    );
    expect(content?.map((block) => block['type'])).toEqual(['document', 'text', 'image']);
  });

  it.each<[string, Readonly<Record<string, File>>]>([
    ['without bytes in the call', {}],
    ['with bytes of another file', { f_other: file('image/png') }],
    ['of another type', { f_1: file('image/svg+xml') }],
    ['of a type Claude reads only from text', { f_1: file('text/plain') }],
    ['of an animated type core never detects', { f_1: file('image/apng') }],
  ])('sends a file part %s as the placeholder, never as a block', (_, files) => {
    const content = firstContent(
      withFiles([{ type: 'text', text: 'Look.' }, filePart('f_1')], files),
    );
    expect(content).toEqual([
      { type: 'text', text: 'Look.' },
      { type: 'text', text: FILE_PLACEHOLDER },
    ]);
  });

  it('is the same for the same call, and for the same bytes in another array', () => {
    const files = { f_1: file('image/png'), f_2: file('application/pdf', 'a.pdf') };
    const parts = [filePart('f_1'), filePart('f_2', 'pdf')];
    const call = withFiles(parts, files);
    expect(buildRequest(call)).toEqual(buildRequest(call));
    const copied = withFiles(parts, {
      f_1: file('image/png', 'scan.bin', new Uint8Array(BYTES)),
      f_2: file('application/pdf', 'a.pdf', new Uint8Array(BYTES)),
    });
    expect(buildRequest(copied)).toEqual(buildRequest(call));
  });

  it('covers the bytes in the hash: other bytes or the placeholder change it', () => {
    const parts = [filePart('f_1')];
    const base = buildRequest(withFiles(parts, { f_1: file('image/png') })).prefix;
    const other = new Uint8Array(BYTES);
    other[9] = 254;
    expect(buildRequest(withFiles(parts, { f_1: file('image/png', 'a', other) })).prefix).not.toBe(
      base,
    );
    expect(buildRequest(withFiles(parts, {})).prefix).not.toBe(base);
  });

  it('sends files the fake takes, in a user message', async () => {
    const { error } = await played(
      testAdapter(),
      withFiles(
        [{ type: 'text', text: 'What is this?' }, filePart('f_1'), filePart('f_2', 'pdf')],
        {
          f_1: file('image/gif'),
          f_2: file('application/pdf', 'a.pdf'),
        },
      ),
    );
    expect(error).toBeUndefined();
  });
});

describe('a native item in place of what it covers', () => {
  async function conversation(): Promise<StoredItem[]> {
    fake().answerWith({ fixture: 'haiku-tool_use-thinking+text+tool_use' });
    const question = visitor('Is support open?');
    const first = await played(testAdapter(), modelCall({ items: [question] }));
    return [question, ...answeredItems(first.done)];
  }

  const changed = (items: readonly StoredItem[], data: (data: unknown) => unknown) =>
    items.map((item) => (item.type === 'native' ? { ...item, data: data(item.data) } : item));

  it('sends its content, thinking included, in place of the message and calls it covers', async () => {
    const items = await conversation();
    const [, assistant, results] = messagesOf(items);
    expect(assistant?.content.map((block) => block['type'])).toEqual([
      'thinking',
      'text',
      'tool_use',
    ]);
    expect(results?.content.map((block) => block['type'])).toEqual(['tool_result']);
  });

  it.each([
    ['of another version', (data: unknown) => ({ ...(data as object), v: 2 })],
    ['that is broken', () => ({ content: 'nothing' })],
  ])('gives way to the items it covers when its data is %s', async (_, data) => {
    const messages = messagesOf(changed(await conversation(), data));
    expect(messages[1]?.content.map((block) => block['type'])).toEqual(['text', 'tool_use']);
  });

  type Content = Record<string, unknown>[];

  /** A visitor's question and an answer of thinking and text, as core stores them. */
  async function textAnswer(): Promise<StoredItem[]> {
    fake().answerWith({ fixture: 'sonnet-end_turn-thinking+text' });
    const question = visitor('What is the square?');
    const first = await played(testAdapter(), modelCall({ items: [question] }));
    return [question, ...answeredItems(first.done)];
  }

  const nativeOf = (items: readonly StoredItem[]) => {
    const native = items.find((item) => item.type === 'native');
    if (native?.type !== 'native') throw new Error('The answer has no native item.');
    return { ...native, data: native.data as { readonly content: Content } };
  };

  /** The answer's message as sent when its native item gives way. */
  const ownMessage = (items: readonly StoredItem[]): Message => {
    const message = items.find((item) => item.type === 'message' && item.role === 'assistant');
    if (message?.type !== 'message') throw new Error('The answer has no message.');
    return { role: 'assistant', content: message.parts };
  };

  it.each<[string, (content: Content) => Content]>([
    [
      'a thinking block without a signature',
      (content) =>
        content.map((block) => {
          if (block['type'] !== 'thinking') return block;
          const { signature: _, ...unsigned } = block;
          return unsigned;
        }),
    ],
    [
      'a thinking block with an empty signature',
      (content) =>
        content.map((block) =>
          block['type'] === 'thinking' ? { ...block, signature: '' } : block,
        ),
    ],
    ['a blank text block', (content) => [...content, { type: 'text', text: ' \n' }]],
    ['a text block without text', (content) => [...content, { type: 'text' }]],
    ['nothing but thinking', (content) => content.filter((block) => block['type'] === 'thinking')],
  ])('gives way to the message it covers when its content has %s', async (_, edit) => {
    const items = await textAnswer();
    const edited = changed(items, (data) => ({
      ...(data as object),
      content: edit((data as { content: Content }).content),
    }));
    expect(messagesOf(edited)[1]).toEqual(ownMessage(items));
  });

  it('gives way to the message it covers when it names that message twice', async () => {
    const items = await textAnswer();
    const twice = items.map((item) =>
      item.type === 'native'
        ? { ...item, covers: [...(item.covers ?? []), ...(item.covers ?? [])] }
        : item,
    );
    expect(messagesOf(twice)[1]).toEqual(ownMessage(items));
  });

  it('sends the first of two native items that cover the same message', async () => {
    const items = await textAnswer();
    const first = nativeOf(items);
    const second: StoredItem = {
      ...first,
      id: 'itm_second_native',
      data: { ...first.data, content: [{ type: 'text', text: 'A second answer.' }] },
    };
    expect(messagesOf([...items, second])).toEqual(messagesOf(items));
    expect(messagesOf(items)[1]?.content.map((block) => block['type'])).toEqual([
      'thinking',
      'text',
    ]);
  });

  it.each([
    ['an empty list', []],
    ['no list', undefined],
  ])('sends nothing of a native item whose covers are %s', async (_, covers) => {
    const items = await textAnswer();
    const first = nativeOf(items);
    const coversNothing: StoredItem = {
      ...first,
      id: 'itm_covers_nothing',
      covers,
      data: { ...first.data, content: [{ type: 'text', text: 'Never sent.' }] },
    };
    expect(messagesOf([...items, coversNothing])).toEqual(messagesOf(items));
  });

  it('sends no thinking after another assistant message it is merged with', async () => {
    const [question, ...answered] = await textAnswer();
    if (question === undefined) throw new Error('No question.');
    const messages = messagesOf([question, answer('itm_greeting', 'Hello there.'), ...answered]);
    expect(messages[1]?.content.map((block) => block['type'])).toEqual(['text', 'text']);
    expect(messages[1]?.content[0]).toEqual({ type: 'text', text: 'Hello there.' });
  });

  it('gives way to the items it covers when its tool_use blocks name other calls', async () => {
    const items = changed(await conversation(), (data) => ({
      ...(data as object),
      content: (data as { content: Record<string, unknown>[] }).content.map((block) =>
        block['type'] === 'tool_use' ? { ...block, id: 'toolu_of_another_answer' } : block,
      ),
    }));
    const messages = messagesOf(items);
    expect(messages[1]?.content.map((block) => block['type'])).toEqual(['text', 'tool_use']);
    expect(JSON.stringify(messages)).not.toContain('toolu_of_another_answer');
  });

  it('gives way to the covered items that are there when one is missing', async () => {
    const items = await conversation();
    const withoutText = items.filter(
      (item) => !(item.type === 'message' && item.role === 'assistant'),
    );
    const messages = messagesOf(withoutText);
    expect(messages[1]?.content.map((block) => block['type'])).toEqual(['tool_use']);
    expect(JSON.stringify(messages)).not.toContain('"thinking"');
  });
});

describe('the hash of a request, which its answer stores (ADR-0047, decision 3)', () => {
  const prefixOf = (fields: Partial<ModelCall>, options = {}) =>
    buildRequest(modelCall(fields), options).prefix;

  /** A conversation whose first answer has thinking, and the visitor's next message. */
  async function answeredOnce(): Promise<StoredItem[]> {
    fake().answerWith({ fixture: 'sonnet-end_turn-thinking+text' });
    const question = visitor('What is the square?');
    const first = await played(testAdapter(), modelCall({ items: [question] }));
    return [question, ...answeredItems(first.done), visitor('And the price?')];
  }

  it('starts from the instructions and the tools, whatever their order', () => {
    const items = [visitor('Hello?')];
    const base = prefixOf({ items });
    expect(prefixOf({ items, tools: [...TOOLS].reverse() })).toBe(base);
    expect(prefixOf({ items, instructions: `${INSTRUCTIONS} Today is Monday.` })).not.toBe(base);
    expect(prefixOf({ items, tools: TOOLS.slice(1) })).not.toBe(base);
  });

  it("covers each message's role and content, and the note", () => {
    const base = prefixOf({ items: [visitor('Hello?')] });
    expect(prefixOf({ items: [answer('itm_same_text', 'Hello?')] })).not.toBe(base);
    expect(prefixOf({ items: [visitor('Hello!')] })).not.toBe(base);
    expect(prefixOf({ items: [visitor('Hello?')], note: 'This is the last step.' })).not.toBe(base);
  });

  it('leaves thinking out, so dropping it changes nothing', async () => {
    const items = await answeredOnce();
    const kept = buildRequest(modelCall({ items }));
    const dropped = buildRequest(modelCall({ items }), { stripEarlierTurns: true });
    expect(JSON.stringify(kept.body.messages)).toContain('"thinking"');
    expect(JSON.stringify(dropped.body.messages)).not.toContain('"thinking"');
    expect(dropped.prefix).toBe(kept.prefix);
  });

  it('is the same for items read back from Postgres jsonb, whose keys come in another order', async () => {
    const items = await answeredOnce();
    const readBack = JSON.parse(JSON.stringify(jsonbOrder(items))) as StoredItem[];
    expect(JSON.stringify(readBack)).not.toBe(JSON.stringify(items));
    expect(prefixOf({ items: readBack })).toBe(prefixOf({ items }));
  });
});

describe("the fake's checks of files and output formats, so the tests above mean something", () => {
  const PNG_SOURCE = { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' };

  /** What the fake answers a request with these messages and fields. */
  async function answered(messages: readonly unknown[], fields: Record<string, unknown> = {}) {
    const response = await fetch(`${FAKE_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: FAKE_MODEL, max_tokens: 100, messages, ...fields }),
    });
    const { status } = response;
    await response.body?.cancel();
    const refusals = fake().refusals.splice(0);
    return { status, refusals };
  }

  const asking = (...content: unknown[]) => [{ role: 'user', content }];

  it.each<[string, unknown[]]>([
    [
      'an image outside a user message',
      [
        { role: 'user', content: 'What is this?' },
        { role: 'assistant', content: [{ type: 'image', source: PNG_SOURCE }] },
      ],
    ],
    [
      'a source that is no base64',
      asking({ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }),
    ],
    [
      'an image type Claude lacks',
      asking({ type: 'image', source: { ...PNG_SOURCE, media_type: 'image/svg+xml' } }),
    ],
    ['a document that is no PDF', asking({ type: 'document', source: PNG_SOURCE })],
  ])('answers 400 for %s', async (_, messages) => {
    const { status, refusals } = await answered(messages);
    expect(status).toBe(400);
    expect(refusals).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ['a format of another type', { type: 'json_object' }],
    ['a format without a schema', { type: 'json_schema' }],
    ['a format with a name', { type: 'json_schema', name: 'grades', schema: { type: 'object' } }],
    ['a schema that is no object', { type: 'json_schema', schema: '{"type":"object"}' }],
  ])('answers 400 for %s', async (_, format) => {
    const { status, refusals } = await answered(asking('Grade it.'), {
      output_config: { format },
    });
    expect(status).toBe(400);
    expect(refusals).toEqual([
      'output_config.format: Input should be a valid json_schema output format',
    ]);
  });

  it('takes an image and a PDF in a user message, and a JSON schema format', async () => {
    const { status } = await answered(
      asking(
        { type: 'image', source: PNG_SOURCE },
        { type: 'document', source: { ...PNG_SOURCE, media_type: 'application/pdf' } },
        'What are these?',
      ),
      { output_config: { format: { type: 'json_schema', schema: { type: 'object' } } } },
    );
    expect(status).toBe(200);
  });
});

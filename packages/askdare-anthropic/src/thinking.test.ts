import type Anthropic from '@anthropic-ai/sdk';
import { APIError } from '@anthropic-ai/sdk';
import type { ModelAdapter, ModelCall, ModelEvent, StoredItem } from '@boldare/askdare';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { missingAttachmentText } from '../../askdare/src/attachments/missing';
import { classifyAnthropic } from './classify';
import { type Answer, FAKE_MODEL, fixture, PREFIX_ERROR, PREFIX_REFUSAL } from './fake-anthropic';
import { useHostileEnvironment } from './hostile-environment';
import { nativeData } from './native-data';
import { respond } from './respond';
import {
  answeredItems,
  INSTRUCTIONS,
  jsonbOrder,
  modelCall,
  type Played,
  played,
  TOOLS,
  testAdapter,
  useFakeAnthropic,
  visitor,
} from './test-kit';

/*
 * ADR-0047, decision 3: thinking goes back only where everything before it is what it was. The
 * fake checks each block's prefix with its own hash, so a block the adapter sends wrongly is a 400.
 */

useHostileEnvironment();
const fake = useFakeAnthropic();

let warned: MockInstance<typeof console.warn>;

beforeEach(() => {
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

type Body = {
  readonly messages: readonly {
    readonly role: string;
    readonly content: readonly { type: string }[];
  }[];
};

/** Whether each assistant message of a request carries thinking. */
const thinkingOf = (body: unknown): boolean[] =>
  (body as Body).messages
    .filter((message) => message.role === 'assistant')
    .map((message) => message.content.some((block) => block.type === 'thinking'));

const lastBody = (): unknown => fake().messages().at(-1);

/** A conversation as core keeps it: each answer's items, an output per call, a visitor's turn. */
class Conversation {
  items: StoredItem[] = [];
  readonly adapter: ModelAdapter;

  constructor(adapter: ModelAdapter = testAdapter()) {
    this.adapter = adapter;
  }

  async turn(text: string, fields: Partial<ModelCall> = {}, answer?: Answer): Promise<Played> {
    this.items.push(visitor(text));
    return this.step(fields, answer);
  }

  async step(fields: Partial<ModelCall> = {}, answer?: Answer): Promise<Played> {
    if (answer) fake().script('messages', answer);
    const result = await played(this.adapter, modelCall({ items: [...this.items], ...fields }));
    expect(result.error).toBeUndefined();
    this.items.push(...answeredItems(result.done));
    return result;
  }
}

describe('thinking that goes back (ADR-0047, decision 3)', () => {
  it('keeps all thinking of an unchanged conversation', async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    await chat.turn('And the price?');
    await chat.turn('Thanks. One more?');
    expect(thinkingOf(lastBody())).toEqual([true, true]);
  });

  it('drops the thinking before a change of instructions, and keeps the thinking after it', async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?', { instructions: 'Rules A.' });
    await chat.turn('And the price?', { instructions: 'Rules B.' });
    expect(thinkingOf(lastBody())).toEqual([false]);
    await chat.turn('Thanks. One more?', { instructions: 'Rules B.' });
    expect(thinkingOf(lastBody())).toEqual([false, true]);
  });

  it.each<[string, ModelCall['tools']]>([
    [
      'a changed tool',
      TOOLS.map((tool) =>
        tool.name === 'get_weather' ? { ...tool, description: 'The forecast for a city.' } : tool,
      ),
    ],
    [
      'an added tool',
      [
        ...TOOLS,
        { name: 'get_news', description: 'News of a city.', parameters: { type: 'object' } },
      ],
    ],
  ])('drops the thinking before %s', async (_, tools) => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    await chat.turn('And the price?', { tools });
    expect(thinkingOf(lastBody())).toEqual([false]);
    await chat.turn('Thanks.', { tools });
    expect(thinkingOf(lastBody())).toEqual([false, true]);
  });

  it('keeps the thinking when the tools come in another order', async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    await chat.turn('And the price?', { tools: [...TOOLS].reverse() });
    expect(thinkingOf(lastBody())).toEqual([true]);
  });

  it('keeps the thinking of items read back with their keys in another order', async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    await chat.turn('And the price?');
    // The second answer's prefix holds the first answer's blocks, whose keys `jsonb` reorders.
    chat.items = JSON.parse(JSON.stringify(jsonbOrder(chat.items))) as StoredItem[];
    await chat.turn('Thanks. One more?');
    expect(thinkingOf(lastBody())).toEqual([true, true]);
  });

  it("drops the thinking before a file that became core's placeholder, and keeps the rest", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const files: ModelCall['files'] = new Map([
      ['f_photo', { bytes: png, mime: 'image/png', filename: 'photo.png' }],
    ]);
    const chat = new Conversation();
    await chat.turn('What is the square?', { files });
    chat.items.push({
      id: 'itm_photo',
      type: 'message',
      role: 'user',
      parts: [
        { type: 'text', text: 'And what is on this photo?' },
        {
          type: 'file',
          fileId: 'f_photo',
          kind: 'image',
          name: 'photo.png',
          location: 'file-store',
        },
      ],
    });
    await chat.step({ files });
    await chat.turn('Thanks.', { files });
    expect(JSON.stringify(lastBody())).toContain('"type":"image"');
    expect(thinkingOf(lastBody())).toEqual([true, true]);
    // The store no longer has the file: core sends its placeholder text in its place.
    chat.items = chat.items.map((item) =>
      item.id === 'itm_photo' && item.type === 'message'
        ? {
            ...item,
            parts: [
              { type: 'text', text: 'And what is on this photo?' },
              { type: 'text', text: missingAttachmentText({ kind: 'image', name: 'photo.png' }) },
            ],
          }
        : item,
    );
    await chat.turn('One more?', { files: new Map() });
    expect(JSON.stringify(lastBody())).not.toContain('"type":"image"');
    expect(thinkingOf(lastBody())).toEqual([true, false, false]);
    await chat.turn('And the last one?', { files: new Map() });
    expect(thinkingOf(lastBody())).toEqual([true, false, false, true]);
  });

  it("drops the last step's thinking the turn after, and keeps the steps before it", async () => {
    const chat = new Conversation();
    await chat.turn('What time is it?', {}, { fixture: 'sonnet-tool_use-thinking+tool_use' });
    await chat.step({
      note: 'This is the last step of the turn. Answer with what you have.',
      toolChoice: 'none',
      maxOutputTokens: 1_024,
    });
    expect(thinkingOf(lastBody())).toEqual([true]);
    await chat.turn('Thanks.');
    expect(thinkingOf(lastBody())).toEqual([true, false]);
  });

  it('drops a block written while the block before it was left out', async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    await chat.turn('And the price?', {}, PREFIX_REFUSAL);
    // Without its marker, only the chain from one block to the next keeps the second one out.
    chat.items = chat.items.map((item) =>
      item.type === 'native'
        ? { ...item, data: { ...(item.data as object), strip: undefined } }
        : item,
    );
    await chat.turn('Thanks.');
    expect(thinkingOf(lastBody())).toEqual([true, false]);
  });

  it('drops a block that follows another block than the last one sent', async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    await chat.turn('And the price?');
    await chat.turn('Thanks. One more?');
    const natives = chat.items.filter((item) => item.type === 'native');
    const [, second, third] = natives.map((item) =>
      item.type === 'native' ? nativeData(item.data) : undefined,
    );
    // The second answer's `previous` names the first block, the third's names the second. Once the
    // second block is dropped, the third follows another block than the last one sent.
    expect(typeof second?.previous).toBe('string');
    expect(typeof third?.previous).toBe('string');
    expect(third?.previous).not.toBe(second?.previous);
    chat.items = chat.items.map((item) =>
      item === natives[1]
        ? { ...item, data: { ...(item.data as object), prefix: '0'.repeat(64) } }
        : item,
    );
    await chat.turn('Last one?');
    expect(thinkingOf(lastBody())).toEqual([true, false, false]);
  });

  it("sends another model's thinking, and keeps all of it after a switch back", async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?', { model: 'claude-sonnet-5-6' });
    // Haiku can't read Sonnet's thinking: the API drops it without an error.
    await chat.turn('And the price?', { model: 'claude-haiku-5-5' });
    expect(thinkingOf(lastBody())).toEqual([true]);
    await chat.turn('Thanks.', { model: 'claude-sonnet-5-6' });
    expect(thinkingOf(lastBody())).toEqual([true, true]);
  });
});

describe('a refusal of the prefix check (ADR-0047, decision 3, rule 6)', () => {
  it('sends the call once more without earlier thinking, and keeps that thinking out', async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    const retried = await chat.turn('And the price?', {}, PREFIX_REFUSAL);
    const [refused, again] = fake().messages().slice(-2);
    expect(thinkingOf(refused)).toEqual([true]);
    expect(thinkingOf(again)).toEqual([false]);
    const native = retried.done?.items.find((item) => item.type === 'native');
    expect(nativeData(native?.type === 'native' ? native.data : undefined)?.strip).toBe(true);
    await chat.turn('Thanks.');
    expect(thinkingOf(lastBody())).toEqual([false, true]);
    await chat.turn('One more?');
    expect(thinkingOf(lastBody())).toEqual([false, true, true]);
  });

  it('logs one line without content', async () => {
    const chat = new Conversation();
    await chat.turn('My order number is 4711. What is the square?');
    await chat.turn('And the price?', {}, PREFIX_REFUSAL);
    expect(warned).toHaveBeenCalledTimes(1);
    const [line] = warned.mock.calls[0] ?? [];
    expect(line).toMatch(/^\[askdare\] Anthropic refused Claude's reasoning/);
    for (const content of ['4711', 'square', 'price', INSTRUCTIONS, 'bound to']) {
      expect(String(line)).not.toContain(content);
    }
  });

  it('keeps the thinking of the steps of the turn it retried', async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    await chat.turn('What time is it?', {}, { fixture: 'sonnet-tool_use-thinking+tool_use' });
    await chat.step({}, PREFIX_REFUSAL);
    expect(thinkingOf(lastBody())).toEqual([false, true]);
    await chat.turn('Thanks.');
    expect(thinkingOf(lastBody())).toEqual([false, true, true]);
  });

  it("doesn't send it a third time", async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    chat.items.push(visitor('And the price?'));
    fake().script('messages', PREFIX_REFUSAL, PREFIX_REFUSAL);
    const before = fake().messages().length;
    const result = await played(chat.adapter, modelCall({ items: chat.items }));
    expect(fake().messages().length - before).toBe(2);
    expect(result.done).toBeUndefined();
    expect(classifyAnthropic(result.error).kind).toBe('configuration');
  });

  describe('on a client whose stream can fail with a 400 at any point', () => {
    const refusal = APIError.generate(
      400,
      { type: 'error', error: PREFIX_ERROR },
      undefined,
      new Headers({ 'request-id': 'req_stub' }),
    );

    /** A client whose first stream fails with the 400 after `events` events. Later ones answer. */
    function failingOnce(events: number): {
      readonly client: Anthropic;
      readonly bodies: unknown[];
    } {
      const bodies: unknown[] = [];
      const stream = (body: unknown) => {
        bodies.push(body);
        const first = bodies.length === 1;
        return (async function* () {
          const recorded = fixture('sonnet-end_turn-thinking+text');
          yield* first ? recorded.slice(0, events) : recorded;
          if (first) throw refusal;
        })();
      };
      return { client: { messages: { stream } } as unknown as Anthropic, bodies };
    }

    async function respondWith(client: Anthropic) {
      const events: ModelEvent[] = [];
      let error: unknown;
      try {
        for await (const event of respond(client, modelCall())) events.push(event);
      } catch (thrown) {
        error = thrown;
      }
      return { events, error };
    }

    it('sends the call again when the 400 comes before any event', async () => {
      const { client, bodies } = failingOnce(0);
      const { events, error } = await respondWith(client);
      expect(error).toBeUndefined();
      expect(bodies).toHaveLength(2);
      expect(events.at(-1)?.type).toBe('done');
    });

    it('never sends it again when the 400 comes after an event', async () => {
      const { client, bodies } = failingOnce(3);
      const { events, error } = await respondWith(client);
      expect(events.some((event) => event.type === 'reasoning')).toBe(true);
      expect(error).toBe(refusal);
      expect(bodies).toHaveLength(1);
      expect(warned).not.toHaveBeenCalled();
    });
  });

  it('never sends it again after an error event of the stream', async () => {
    const chat = new Conversation();
    await chat.turn('What is the square?');
    chat.items.push(visitor('And the price?'));
    fake().script('messages', {
      fixture: 'sonnet-end_turn-thinking+text',
      errorAfter: 6,
      streamError: PREFIX_ERROR,
    });
    const before = fake().messages().length;
    const result = await played(chat.adapter, modelCall({ items: chat.items }));
    expect(fake().messages().length - before).toBe(1);
    expect(result.events.length).toBeGreaterThan(0);
    // An `error` event has no status, so it is temporary whatever it says.
    expect(classifyAnthropic(result.error)).toEqual({
      kind: 'temporary',
      code: 'invalid_request_error',
      requestId: expect.stringMatching(/^req_fake_\d+$/),
    });
    expect(warned).not.toHaveBeenCalled();
  });
});

describe('the warning about changed instructions (ADR-0047, decision 3)', () => {
  const RULES = 'Never mention the discount code SPRING-25.';

  const changing = async (chat: Conversation, model = FAKE_MODEL) => {
    await chat.turn('Hello?', { model, instructions: `${RULES} Monday.` });
    await chat.turn('Price?', { model, instructions: `${RULES} Tuesday.` });
    await chat.turn('Thanks.', { model, instructions: `${RULES} Wednesday.` });
  };

  it('warns once per handle and model, without the instructions or the conversation', async () => {
    const adapter = testAdapter();
    await changing(new Conversation(adapter));
    expect(warned).toHaveBeenCalledTimes(1);
    const line = String(warned.mock.calls[0]?.[0]);
    expect(line).toMatch(/instructions .* changed between two turns/);
    expect(line).toMatch(/in a tool/);
    for (const content of ['SPRING-25', 'Monday', 'Tuesday', 'Price', 'Hello']) {
      expect(line).not.toContain(content);
    }
    await changing(new Conversation(adapter));
    expect(warned).toHaveBeenCalledTimes(1);
    await changing(new Conversation(adapter), 'claude-opus-5-6');
    expect(warned).toHaveBeenCalledTimes(2);
    await changing(new Conversation(testAdapter()));
    expect(warned).toHaveBeenCalledTimes(3);
  });

  it("doesn't warn while the instructions stay the same", async () => {
    const chat = new Conversation();
    await chat.turn('Hello?');
    await chat.turn('Price?');
    expect(warned).not.toHaveBeenCalled();
  });

  it('never warns in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await changing(new Conversation());
    expect(warned).not.toHaveBeenCalled();
  });
});

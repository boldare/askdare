import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore, PositionedItem } from '../conversations/port';
import { AskdareError } from '../errors';
import { putAttachment, turnFiles } from '../files/attachments';
import { memoryFiles } from '../files/memory';
import type { FileStore } from '../files/port';
import type { ModelGateway, TurnAttachment, TurnRequest } from '../gateway';
import { defineTool } from '../tools/define-tool';
import { createOpenAIGateway } from './gateway';
import { IMAGE_DETAIL } from './items';
import { OPENAI_TEST_BASE_URL, sseStream, textTurnEvents } from './testing/msw';

/**
 * Attachments in the app's file store (ADR-0037): every request of a conversation in an item store
 * sends their bytes inline, the same JSON on every replay, and a file the store no longer has as
 * a fixed placeholder.
 */
const server = setupServer();
let gateway: ModelGateway;
let bodies: Record<string, unknown>[];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  gateway = createOpenAIGateway({
    apiKey: 'sk-test',
    baseURL: OPENAI_TEST_BASE_URL,
    maxRetries: 0,
  });
});
beforeEach(() => {
  bodies = [];
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/** Answers each `POST /responses` in order: an array streams, an object is a JSON response. */
function serve(...responses: (readonly Record<string, unknown>[] | Record<string, unknown>)[]) {
  const queue = [...responses];
  server.use(
    http.post(`${OPENAI_TEST_BASE_URL}/responses`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      const next = queue.shift();
      if (next === undefined) throw new Error('No response left to serve.');
      if (Array.isArray(next)) {
        return new HttpResponse(sseStream(next), {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      return HttpResponse.json(next);
    }),
  );
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n%%EOF');
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

function makeBot(definition: Partial<BotDefinition> = {}) {
  return createBot({
    id: 'support',
    model: 'gpt-6.1-terra',
    instructions: 'Be brief.',
    attachments: {},
    ...definition,
  });
}

interface Where {
  readonly store: ConversationStore;
  readonly conversationId: string;
  readonly files: FileStore;
}

async function newConversation(files: FileStore = memoryFiles()): Promise<Where> {
  const store = memoryConversations();
  const conversationId = await store.create({ botId: 'support', owner: 'visitor:test' });
  return { store, conversationId, files };
}

/** Stores a file as the upload route does and returns it as the turn gets it. */
async function attach(
  where: Where,
  bytes: Uint8Array,
  kind: 'image' | 'pdf',
  name: string,
): Promise<TurnAttachment> {
  const mime = kind === 'image' ? 'image/png' : 'application/pdf';
  const fileId = await putAttachment(
    where.files,
    { bytes, mime, name },
    new AbortController().signal,
  );
  return { fileId, kind, location: 'file-store' };
}

function turn(where: Where, overrides: Partial<TurnRequest> = {}) {
  const bot = overrides.bot ?? makeBot();
  return gateway.runTurn({
    bot,
    conversationId: where.conversationId,
    conversations: where.store,
    files: turnFiles(where.files, bot),
    text: 'Hi',
    context: { locale: 'en' },
    safetyIdentifier: 'a'.repeat(64),
    visitorId: `v_${'0f'.repeat(16)}`,
    messageId: 'msg_r',
    signal: new AbortController().signal,
    emit: () => {},
    ...overrides,
  });
}

const inputOf = (body: Record<string, unknown> | undefined): unknown[] =>
  (body?.['input'] ?? []) as unknown[];
const userContent = (body: Record<string, unknown> | undefined, index = 0): unknown =>
  (inputOf(body)[index] as { content: unknown }).content;
const stored = async (where: Where): Promise<readonly PositionedItem[]> =>
  (await where.store.page(where.conversationId)).items;

describe('attachments in the file store', () => {
  it('sends an image as a data URL with the detail it reserves, and a PDF as file_data', async () => {
    const where = await newConversation();
    const image = await attach(where, PNG, 'image', 'photo.png');
    const pdf = await attach(where, PDF, 'pdf', 'invoice.pdf');
    serve(textTurnEvents(['A square and an invoice.']));
    await turn(where, { text: 'What are these?', attachments: [image, pdf] });

    expect(userContent(bodies[0])).toEqual([
      { type: 'input_text', text: 'What are these?' },
      { type: 'input_image', image_url: `data:image/png;base64,${base64(PNG)}`, detail: 'high' },
      {
        type: 'input_file',
        filename: 'invoice.pdf',
        file_data: `data:application/pdf;base64,${base64(PDF)}`,
      },
    ]);
    expect(IMAGE_DETAIL).toBe('high');
    expect(bodies[0]).toMatchObject({ store: false });
    // Nothing goes to OpenAI Files, and the stored part says where its bytes are.
    const [first] = await stored(where);
    expect(first).toMatchObject({
      type: 'message',
      parts: [
        { type: 'text', text: 'What are these?' },
        { type: 'file', fileId: image.fileId, kind: 'image', location: 'file-store' },
        { type: 'file', fileId: pdf.fileId, kind: 'pdf', location: 'file-store' },
      ],
    });
  });

  it('replays the same JSON on every later turn, so the prompt cache matches', async () => {
    const where = await newConversation();
    const pdf = await attach(where, PDF, 'pdf', 'invoice.pdf');
    serve(textTurnEvents(['Got it.']), textTurnEvents(['Still there.']), textTurnEvents(['Yes.']));
    await turn(where, { text: 'Read this', attachments: [pdf] });
    await turn(where, { text: 'And now?' });
    await turn(where, { text: 'Once more?' });

    const second = inputOf(bodies[1]);
    const third = inputOf(bodies[2]);
    expect(third.slice(0, second.length)).toEqual(second);
    expect(second[0]).toEqual(inputOf(bodies[0])[0]);
  });

  it('reads each file once per turn, however many steps it takes', async () => {
    const where = await newConversation();
    const image = await attach(where, PNG, 'image', 'photo.png');
    const get = vi.spyOn(where.files, 'get');
    serve(textTurnEvents(['Got it.']));
    await turn(where, { text: 'Look', attachments: [image] });
    expect(get).toHaveBeenCalledOnce();
  });

  it.each([
    ['an image', 'image', PNG, '[An attached image is no longer available.]'],
    ['a PDF', 'pdf', PDF, '[An attached PDF is no longer available.]'],
  ] as const)(
    'sends the same placeholder for %s the store no longer has, and rewrites nothing',
    async (_, kind, bytes, text) => {
      const where = await newConversation();
      const file = await attach(where, bytes, kind, `file.${kind}`);
      serve(textTurnEvents(['Got it.']), textTurnEvents(['Gone.']), textTurnEvents(['Gone.']));
      await turn(where, { text: 'Look', attachments: [file] });
      const before = await stored(where);
      await where.files.delete([file.fileId]);
      await turn(where, { text: 'And now?' });
      await turn(where, { text: 'Still?' });

      expect(userContent(bodies[1])).toEqual([
        { type: 'input_text', text: 'Look' },
        { type: 'input_text', text },
      ]);
      expect(userContent(bodies[2])).toEqual(userContent(bodies[1]));
      expect((await stored(where)).slice(0, before.length)).toEqual(before);
    },
  );

  it('counts bytes that are no longer an image or PDF as missing', async () => {
    const files = memoryFiles();
    const where = await newConversation({
      ...files,
      get: async (id, options) => {
        const file = await files.get(id, options);
        return file && { ...file, bytes: new TextEncoder().encode('<svg/>') };
      },
    });
    const image = await attach(where, PNG, 'image', 'photo.png');
    serve(textTurnEvents(['Got it.']));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Just attached and unreadable: the visitor attaches it again.
    await expect(turn(where, { text: 'Look', attachments: [image] })).rejects.toMatchObject({
      code: 'invalid_input',
      key: 'error.attachmentExpired',
    });
    expect(String(warn.mock.calls[0]?.[0])).not.toContain(image.fileId);
    warn.mockRestore();
    expect(bodies).toHaveLength(0);
    expect(await stored(where)).toEqual([]);
  });

  it('refuses a file of this turn that is already gone, storing nothing', async () => {
    const where = await newConversation();
    const image = await attach(where, PNG, 'image', 'photo.png');
    await where.files.delete([image.fileId]);
    await expect(turn(where, { text: 'Look', attachments: [image] })).rejects.toMatchObject({
      key: 'error.attachmentExpired',
    });
    expect(await stored(where)).toEqual([]);
  });

  it('fails the turn without storing the message when the store fails', async () => {
    const files = memoryFiles();
    const where = await newConversation({
      ...files,
      get: async () => {
        throw new Error('bucket unreachable');
      },
    });
    const image = await attach(where, PNG, 'image', 'photo.png');
    await expect(turn(where, { text: 'Look', attachments: [image] })).rejects.toThrow();
    expect(bodies).toHaveLength(0);
    expect(await stored(where)).toEqual([]);
  });

  it('sends a file-store part as its placeholder when the turn has no file store', async () => {
    const where = await newConversation();
    const image = await attach(where, PNG, 'image', 'photo.png');
    serve(textTurnEvents(['Got it.']), textTurnEvents(['Gone.']));
    await turn(where, { text: 'Look', attachments: [image] });
    await turn(where, { text: 'And now?', files: undefined });
    expect(userContent(bodies[1])).toEqual([
      { type: 'input_text', text: 'Look' },
      { type: 'input_text', text: '[An attached image is no longer available.]' },
    ]);
  });

  it('keeps OpenAI files of the same conversation as file_id', async () => {
    const where = await newConversation();
    const image = await attach(where, PNG, 'image', 'photo.png');
    serve(textTurnEvents(['Got it.']), textTurnEvents(['Both.']));
    await turn(where, { text: 'Old', attachments: [{ fileId: 'file-old', kind: 'pdf' }] });
    await turn(where, { text: 'New', attachments: [image] });
    expect(userContent(bodies[1])).toEqual([
      { type: 'input_text', text: 'Old' },
      { type: 'input_file', file_id: 'file-old' },
    ]);
    expect(userContent(bodies[1], 2)).toEqual([
      { type: 'input_text', text: 'New' },
      expect.objectContaining({ type: 'input_image', image_url: expect.any(String) }),
    ]);
    expect([...(await where.store.delete(where.conversationId)).fileIds].sort()).toEqual(
      ['file-old', image.fileId].sort(),
    );
  });

  describe('attachments.maxPerConversation', () => {
    it('refuses one more file over the cap before anything is stored or sent', async () => {
      const where = await newConversation();
      const bot = makeBot({ attachments: { maxPerConversation: 2 } });
      const one = await attach(where, PNG, 'image', 'one.png');
      const two = await attach(where, PNG, 'image', 'two.png');
      serve(textTurnEvents(['Got it.']), textTurnEvents(['Fine.']));
      await turn(where, { bot, text: 'Two', attachments: [one, two] });
      const before = await stored(where);

      const three = await attach(where, PNG, 'image', 'three.png');
      const refused = turn(where, { bot, text: 'Three', attachments: [three] });
      await expect(refused).rejects.toBeInstanceOf(AskdareError);
      await expect(refused).rejects.toMatchObject({
        code: 'invalid_input',
        key: 'error.conversationFiles',
        params: { max: 2 },
      });
      expect(bodies).toHaveLength(1);
      expect(await stored(where)).toEqual(before);
      // A message without files still goes through.
      await turn(where, { bot, text: 'Just text' });
      expect(bodies).toHaveLength(2);
    });

    it('counts a file once, however often it was sent', async () => {
      const where = await newConversation();
      const bot = makeBot({ attachments: { maxPerConversation: 1 } });
      const one = await attach(where, PNG, 'image', 'one.png');
      serve(textTurnEvents(['Got it.']), textTurnEvents(['Again.']));
      await turn(where, { bot, text: 'One', attachments: [one] });
      await turn(where, { bot, text: 'Same one', attachments: [one] });
      expect(bodies).toHaveLength(2);
    });

    it("doesn't count files before a compaction, which aren't replayed", async () => {
      const where = await newConversation();
      const bot = makeBot({ attachments: { maxPerConversation: 1 } });
      const one = await attach(where, PNG, 'image', 'one.png');
      serve(textTurnEvents(['Got it.']));
      await turn(where, { bot, text: 'One', attachments: [one] });
      const info = await where.store.info(where.conversationId);
      await where.store.append(
        where.conversationId,
        [
          {
            id: 'itm_compaction',
            type: 'native',
            provider: 'openai',
            family: 'gpt-6.1',
            kind: 'compaction',
            data: { type: 'compaction', encrypted_content: 'gAAAA-summary' },
          },
        ],
        { expect: info?.version },
      );
      const two = await attach(where, PNG, 'image', 'two.png');
      serve(textTurnEvents(['Fine.']));
      await turn(where, { bot, text: 'Two', attachments: [two] });
      expect(inputOf(bodies[1])).toHaveLength(2);
    });
  });

  it("doesn't run an approved tool when the store can't give the files back", async () => {
    const files = memoryFiles();
    let down = false;
    const where = await newConversation({
      ...files,
      get: async (id, options) => {
        if (down) throw new Error('bucket unreachable');
        return files.get(id, options);
      },
    });
    const booked: unknown[] = [];
    const bot = makeBot({
      tools: [
        defineTool({
          name: 'book_call',
          description: 'Books a call.',
          input: z.object({ day: z.string() }),
          approval: { summary: ({ day }) => `Book a call on ${day}` },
          execute: (input) => {
            booked.push(input);
            return { booked: true };
          },
        }),
      ],
    });
    const image = await attach(where, PNG, 'image', 'photo.png');
    serve(textTurnEvents(['Got it.']));
    await turn(where, { bot, text: 'Look', attachments: [image] });
    const before = await stored(where);
    down = true;
    const answered = turn(where, {
      bot,
      text: '',
      approval: {
        callId: 'call_book',
        name: 'book_call',
        arguments: '{"day":"Monday"}',
        approve: true,
      },
    });
    await expect(answered).rejects.toThrow();
    expect(booked).toEqual([]);
    expect(await stored(where)).toEqual(before);
  });

  it('refuses file-store attachments in a conversation the provider keeps', async () => {
    const files = memoryFiles();
    const where = await newConversation(files);
    const image = await attach(where, PNG, 'image', 'photo.png');
    const provider: ConversationStore = {
      ...where.store,
      context: async () => ({ kind: 'provider', provider: 'openai', ref: 'conv_1', version: 0 }),
    };
    await expect(
      turn({ ...where, store: provider }, { text: 'Look', attachments: [image] }),
    ).rejects.toMatchObject({ code: 'bot_unavailable' });
    expect(bodies).toHaveLength(0);
  });

  it('compacts with the same inline files as the turn', async () => {
    const where = await newConversation();
    const pdf = await attach(where, PDF, 'pdf', 'invoice.pdf');
    serve(textTurnEvents(['Got it.']));
    const bot = makeBot();
    const result = await turn(where, { bot, text: 'Read this', attachments: [pdf] });
    serve({
      id: 'resp_compact',
      object: 'response',
      status: 'completed',
      model: 'gpt-6.1-terra',
      output: [{ id: 'cmp_1', type: 'compaction', encrypted_content: 'gAAAA-summary' }],
      usage: { input_tokens: 100, output_tokens: 10 },
    });
    if (!gateway.compact) throw new Error('The OpenAI gateway compacts.');
    await gateway.compact({
      bot,
      conversationId: where.conversationId,
      conversations: where.store,
      files: turnFiles(where.files, bot),
      context: { locale: 'en' },
      safetyIdentifier: 'a'.repeat(64),
      version: result.version ?? 0,
      signal: new AbortController().signal,
    });
    expect(inputOf(bodies[1])[0]).toEqual(inputOf(bodies[0])[0]);
  });
});

describe('putAttachment', () => {
  const signal = new AbortController().signal;
  const file = { bytes: PNG, mime: 'image/png', name: 'photo.png' };

  it('stores again when a random ID starts like an OpenAI file', async () => {
    const files = memoryFiles();
    const ids = ['file-AAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBBB'];
    const deleted: string[] = [];
    const store: FileStore = {
      ...files,
      put: async () => ids.shift() ?? 'unexpected',
      delete: async (gone) => {
        deleted.push(...gone);
      },
    };
    await expect(putAttachment(store, file, signal)).resolves.toBe('BBBBBBBBBBBBBBBBBBBBBB');
    expect(deleted).toEqual(['file-AAAAAAAAAAAAAAAAAAAAAA']);
  });

  it('refuses an ID the port does not allow, and deletes it', async () => {
    const deleted: string[] = [];
    const store: FileStore = {
      ...memoryFiles(),
      put: async () => 'short',
      delete: async (gone) => {
        deleted.push(...gone);
      },
    };
    await expect(putAttachment(store, file, signal)).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect(deleted).toEqual(['short']);
  });
});

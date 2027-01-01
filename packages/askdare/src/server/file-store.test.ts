import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBot } from '../bot/define-bot';
import { visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import { memoryFiles } from '../files/memory';
import type { FileStore } from '../files/port';
import type { DiagnoseRequest, ModelGateway, TurnRequest } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import { doctorReportSchema } from '../protocol/doctor';
import { createTokenService, type TokenService } from '../security/tokens';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';

/** The handler with the app's file store (ADR-0037): uploads, sends and deletes. */
const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

const assets: EmbedAssets = {
  loaderJs: '',
  widgetJs: '',
  widgetCss: '',
  widgetJsFile: 'widget.abc123.js',
  widgetCssFile: 'widget.abc123.css',
  fontsCss: '',
  fontsCssFile: 'fonts.222.css',
  fontFiles: {},
  skinCss: '',
  skinCssFile: 'skin.333.css',
};

const bot = createBot({
  id: 'files',
  model: 'test-model',
  instructions: 'x',
  attachments: { maxPerConversation: 4 },
});

let tokens: TokenService;
let turns: TurnRequest[];
let uploads: number;
let openaiDeleted: string[];
let diagnoses: DiagnoseRequest[];

const gateway: ModelGateway = {
  uploadFile: async () => {
    uploads += 1;
    return `file-${uploads}`;
  },
  deleteFiles: async (ids) => {
    openaiDeleted.push(...ids);
  },
  transcribe: async () => ({ text: '', seconds: 0 }),
  diagnose: async (request) => {
    diagnoses.push(request);
    return [];
  },
  runTurn: async (request) => {
    turns.push(request);
    return {
      reason: 'completed',
      usage: {
        inputTokens: 1,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
      },
    };
  },
};

function handlerWith(files: FileStore | undefined) {
  const conversations = memoryConversations();
  const handler = createRequestHandler({
    openaiFiles: () => gateway,
    bots: [bot],
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations,
    files,
    tokens: async () => tokens,
    limits: createLimits({ store: memoryStore() }),
    clientIp: () => 'test',
    onError: () => {},
  });
  return { handler, conversations };
}

beforeAll(async () => {
  tokens = await createTokenService({ secret: 'ZmlsZS1zdG9yZS10ZXN0cy1zZWNyZXQtMTIzNDU2Nzg5MA' });
});
beforeEach(() => {
  turns = [];
  uploads = 0;
  openaiDeleted = [];
  diagnoses = [];
});

const headers = { origin: APP, host: 'app.example.com' };

async function auth(visitorId: string) {
  return { authorization: `Bearer ${(await tokens.issueAccess('files', visitorId)).token}` };
}

function upload(handler: RequestHandler, authorization: Record<string, string>) {
  return handler(
    new Request(`${BASE}/attachments`, {
      method: 'POST',
      headers: {
        ...headers,
        ...authorization,
        'content-type': 'application/octet-stream',
        'x-askdare-bot': 'files',
        'x-askdare-filename': 'photo.png',
      },
      body: PNG,
    }),
  );
}

function send(
  handler: RequestHandler,
  authorization: Record<string, string>,
  attachments: string[],
) {
  return handler(
    new Request(`${BASE}/messages`, {
      method: 'POST',
      headers: { ...headers, ...authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ botId: 'files', text: 'Look', attachments }),
    }),
  );
}

describe('a handler with a file store', () => {
  it('puts uploads in the store, never in OpenAI Files, and sends them from there', async () => {
    const files = memoryFiles();
    const put = vi.spyOn(files, 'put');
    const { handler } = handlerWith(files);
    const visitor = await auth(`v_${'f1'.repeat(16)}`);
    const response = await upload(handler, visitor);
    expect(response.status).toBe(200);
    const { attachment } = (await response.json()) as { attachment: { id: string } };
    expect(uploads).toBe(0);
    expect(put).toHaveBeenCalledWith(
      { bytes: PNG, mime: 'image/png', name: 'photo.png' },
      expect.anything(),
    );
    const grant = await tokens.verifyAttachment(attachment.id, 'files');
    expect(grant).toMatchObject({ location: 'file-store', kind: 'image' });
    expect(await files.get(grant.fileId)).toBeDefined();

    const sent = await send(handler, visitor, [attachment.id]);
    expect(sent.status).toBe(200);
    await sent.text();
    expect(turns.at(-1)?.attachments).toEqual([
      { fileId: grant.fileId, kind: 'image', location: 'file-store' },
    ]);
    expect(turns.at(-1)?.files).toBeDefined();
  });

  it("refuses a file store's handle once the handler has no file store", async () => {
    const withStore = handlerWith(memoryFiles());
    const visitor = await auth(`v_${'f2'.repeat(16)}`);
    const { attachment } = (await (await upload(withStore.handler, visitor)).json()) as {
      attachment: { id: string };
    };
    const without = handlerWith(undefined);
    const sent = await send(without.handler, visitor, [attachment.id]);
    expect(sent.status).toBe(400);
    expect(await sent.json()).toMatchObject({ error: { key: 'error.attachmentExpired' } });
    expect(turns).toHaveLength(0);
  });

  it('deletes a conversation with its files, each where it lives', async () => {
    const files = memoryFiles();
    const { handler, conversations } = handlerWith(files);
    const visitorId = `v_${'f3'.repeat(16)}`;
    const id = await conversations.create({ botId: 'files', owner: `visitor:${visitorId}` });
    const stored = await files.put({ bytes: PNG, mime: 'image/png', name: 'photo.png' });
    await conversations.append(id, [
      visitorItem({
        text: 'Old and new',
        attachments: [
          { fileId: 'file-old', kind: 'pdf' },
          { fileId: stored, kind: 'image', location: 'file-store' },
        ],
      }),
    ]);
    const resume = await tokens.issueResume('files', { visitorId, conversationId: id });
    const response = await handler(
      new Request(`${BASE}/conversation`, {
        method: 'DELETE',
        headers: { ...headers, ...(await auth(visitorId)), 'content-type': 'application/json' },
        body: JSON.stringify({ botId: 'files', resumeToken: resume.token }),
      }),
    );
    expect(response.status).toBe(204);
    expect(openaiDeleted).toEqual(['file-old']);
    expect(await files.get(stored)).toBeUndefined();
  });

  it('reports a file store that fails to delete, and still deletes the OpenAI files', async () => {
    const files: FileStore = {
      ...memoryFiles(),
      delete: async () => {
        throw new Error('bucket s3://private-name unreachable');
      },
    };
    const errors: string[] = [];
    const conversations = memoryConversations();
    const handler = createRequestHandler({
      openaiFiles: () => gateway,
      bots: [bot],
      basePath: '/api/chat',
      assets,
      gateway: () => gateway,
      conversations,
      files,
      tokens: async () => tokens,
      limits: createLimits({ store: memoryStore() }),
      clientIp: () => 'test',
      onError: (error) => errors.push(error.message),
    });
    const visitorId = `v_${'f4'.repeat(16)}`;
    const id = await conversations.create({ botId: 'files', owner: `visitor:${visitorId}` });
    await conversations.append(id, [
      visitorItem({
        text: 'Both',
        attachments: [
          { fileId: 'file-old', kind: 'pdf' },
          { fileId: 'A'.repeat(22), kind: 'image', location: 'file-store' },
        ],
      }),
    ]);
    const resume = await tokens.issueResume('files', { visitorId, conversationId: id });
    const response = await handler(
      new Request(`${BASE}/conversation`, {
        method: 'DELETE',
        headers: { ...headers, ...(await auth(visitorId)), 'content-type': 'application/json' },
        body: JSON.stringify({ botId: 'files', resumeToken: resume.token }),
      }),
    );
    expect(response.status).toBe(204);
    expect(openaiDeleted).toEqual(['file-old']);
    expect(errors).toHaveLength(1);
    // Counts only: never the store's own message, which may name a bucket.
    expect(errors[0]).toContain('1 attachment file');
    expect(errors[0]).not.toContain('private-name');
  });

  it("runs the file store's checks in doctor instead of a test upload to OpenAI", async () => {
    const files: FileStore = {
      ...memoryFiles(),
      diagnose: async () => [{ status: 'ok', title: 'The bucket answers.' }],
    };
    const { handler } = handlerWith(files);
    const response = await handler(
      new Request(`${BASE}/doctor`, {
        method: 'POST',
        headers: { authorization: `Bearer ${(await tokens.issueDoctor()).token}` },
      }),
    );
    const report = doctorReportSchema.parse(await response.json());
    expect(diagnoses).toEqual([expect.objectContaining({ attachments: false })]);
    expect(report.bots[0]?.checks).toEqual(
      expect.arrayContaining([
        { status: 'ok', title: 'The bucket answers.' },
        expect.objectContaining({ title: expect.stringContaining('your file store') }),
      ]),
    );
  });

  it("doesn't tell the widget the per-conversation cap", async () => {
    const { handler } = handlerWith(memoryFiles());
    const html = await (await handler(new Request(`${BASE}/embed/files`))).text();
    expect(html).toContain('"maxPerMessage":3');
    expect(html).not.toContain('maxPerConversation');
  });
});

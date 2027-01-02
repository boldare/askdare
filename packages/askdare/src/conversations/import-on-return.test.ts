import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { AskdareError } from '../errors';
import { type ConversationExport, withExport } from './export';
import { importOnReturn } from './import-on-return';
import { memoryConversations } from './memory';
import type { ConversationStore, ImportedConversation, StoredItem } from './port';
import { historyReader, withHistory } from './provider-history';

const OWNER = { botId: 'support', owner: 'visitor:v_owner' } as const;

const items: StoredItem[] = [
  {
    id: 'msg_q',
    type: 'message',
    role: 'user',
    parts: [{ type: 'text', text: 'Secret question' }],
  },
  { id: 'msg_a', type: 'message', role: 'assistant', parts: [{ type: 'text', text: 'Answer' }] },
];

const old = (id = 'conv_old'): ImportedConversation => ({
  id,
  ...OWNER,
  createdAt: Date.UTC(2026, 10, 1),
  updatedAt: Date.UTC(2026, 11, 1),
  items,
});

const unused = (): Promise<never> => Promise.reject(new Error('not used'));

interface Source extends ConversationStore {
  readonly exports: string[];
  readonly infos: string[];
  readonly deletes: string[];
  /** The next exports answer this, or wait for it when it is a promise. */
  answer: ConversationExport | Promise<ConversationExport> | Error;
  failDelete: boolean;
  /** `info` fails, as while OpenAI can't be reached. */
  failInfo: boolean;
}

/** The OpenAI store as the wrapper sees it: `info`, `delete` and an exporter. */
function source(conversation: ImportedConversation | undefined = old()): Source {
  const deleted = new Set<string>();
  const store: Source = {
    name: 'source',
    exports: [],
    infos: [],
    deletes: [],
    answer: conversation
      ? { outcome: 'found', conversation, leftOut: 0 }
      : { outcome: 'not_found' },
    failDelete: false,
    failInfo: false,
    create: unused,
    context: unused,
    append: unused,
    page: unused,
    async info(id) {
      store.infos.push(id);
      if (store.failInfo) throw new AskdareError('upstream_error');
      return conversation?.id === id && !deleted.has(id)
        ? {
            id,
            ...OWNER,
            createdAt: conversation.createdAt,
            updatedAt: conversation.createdAt,
            version: 0,
          }
        : undefined;
    },
    async delete(id) {
      store.deletes.push(id);
      if (store.failDelete) throw new AskdareError('upstream_error');
      deleted.add(id);
      return { fileIds: ['file-shared', 'file-source'] };
    },
  };
  return withExport(store, async (id) => {
    store.exports.push(id);
    const { answer } = store;
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

const gone = (error: unknown): boolean =>
  error instanceof AskdareError &&
  error.code === 'not_found' &&
  error.key === 'error.conversationGone';

async function failure(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
}

let warn: MockInstance<typeof console.warn>;
let logged: MockInstance<typeof console.error>;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('importOnReturn (ADR-0051)', () => {
  it('refuses, when it is built, a target without import, a provider store as target and a source it cannot read', () => {
    const { import: _import, ...withoutImport } = memoryConversations();
    expect(() => importOnReturn({ from: source(), to: withoutImport })).toThrow(TypeError);
    expect(() => importOnReturn({ from: source(), to: withoutImport })).toThrow(/\bto\b/);

    const provider = withHistory({ ...memoryConversations() }, async () => ({ messages: [] }));
    expect(() => importOnReturn({ from: source(), to: provider })).toThrow(TypeError);
    expect(() => importOnReturn({ from: source(), to: provider })).toThrow(/\bto\b/);

    expect(() =>
      importOnReturn({ from: memoryConversations(), to: memoryConversations() }),
    ).toThrow(/\bfrom\b/);
  });

  it("is an item store with the target's name, create and checks", async () => {
    const to = memoryConversations();
    const store = importOnReturn({ from: source(), to });
    expect(historyReader(store)).toBeUndefined();
    expect(store.name).toBe('memory');
    const id = await store.create(OWNER);
    expect(await to.info(id)).toMatchObject({ id, ...OWNER });
    expect(await store.diagnose?.()).toEqual(await to.diagnose?.());
  });

  it("reads the source's owner without copying anything, and never asks the source when the target fails", async () => {
    const from = source();
    const to = memoryConversations();
    const store = importOnReturn({ from, to });
    expect(await store.info('conv_old')).toMatchObject({ id: 'conv_old', ...OWNER });
    expect(from.exports).toEqual([]);
    expect(await to.info('conv_old')).toBeUndefined();

    const broken = importOnReturn({
      from,
      to: { ...to, info: () => Promise.reject(new Error('database down')) },
    });
    await expect(broken.info('conv_old')).rejects.toThrow('database down');
    await expect(broken.page('conv_old')).rejects.toThrow('database down');
    expect(from.infos).toEqual(['conv_old']);
    expect(from.exports).toEqual([]);
  });

  it('imports on the first context, page or append, and only then', async () => {
    for (const first of ['context', 'page', 'append'] as const) {
      const from = source();
      const to = memoryConversations();
      const store = importOnReturn({ from, to });
      if (first === 'context') {
        expect(await store.context('conv_old')).toMatchObject({ kind: 'items', version: 2 });
      } else if (first === 'page') {
        expect((await store.page('conv_old')).items.map((item) => item.id)).toEqual([
          'msg_q',
          'msg_a',
        ]);
      } else {
        const next: StoredItem = {
          id: 'itm_new',
          type: 'message',
          role: 'user',
          parts: [{ type: 'text', text: 'Back again' }],
        };
        expect(await store.append('conv_old', [next], { expect: 2 })).toBe(3);
      }
      expect(await to.info('conv_old')).toMatchObject({
        id: 'conv_old',
        ...OWNER,
        createdAt: Date.UTC(2026, 10, 1),
      });
      await store.page('conv_old');
      expect(from.exports).toEqual(['conv_old']);
      // Once, after the import: is the source still there?
      expect(from.infos).toEqual(['conv_old']);
    }
  });

  it('serves the copy when another request imported it first', async () => {
    const from = source();
    const to = memoryConversations();
    const store = importOnReturn({
      from,
      to: {
        ...to,
        // Another instance won the race: the copy is there, and this import changes nothing.
        import: async (conversation) => {
          await to.import?.(conversation);
          return false;
        },
      },
    });
    expect((await store.page('conv_old')).items).toHaveLength(2);
    // The request whose import stored the copy checks the source.
    expect(from.infos).toEqual([]);
  });

  it('deletes a copy stored after a delete ran during its export, so the delete holds', async () => {
    const from = source();
    let release: (value: ConversationExport) => void = () => {};
    from.answer = new Promise((resolve) => {
      release = resolve;
    });
    const to = memoryConversations();
    const store = importOnReturn({ from, to });
    const reading = store.page('conv_old');
    await vi.waitFor(() => expect(from.exports).toEqual(['conv_old']));
    // "Start a new conversation" while the history loads, which found no copy to delete.
    expect(await store.delete('conv_old')).toEqual({ fileIds: ['file-shared', 'file-source'] });
    release({ outcome: 'found', conversation: old(), leftOut: 0 });
    expect(gone(await failure(reading))).toBe(true);
    expect(await to.info('conv_old')).toBeUndefined();
    expect(from.deletes).toEqual(['conv_old']);
  });

  it('tries again to delete such a copy, and names it in the log when it can’t', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const failures of [1, 99]) {
        const from = source();
        let release: (value: ConversationExport) => void = () => {};
        from.answer = new Promise((resolve) => {
          release = resolve;
        });
        const memory = memoryConversations();
        let left = failures;
        const to: ConversationStore = {
          ...memory,
          delete: async (id, signal) => {
            if (left > 0) {
              left -= 1;
              throw new Error('Secret question');
            }
            return memory.delete(id, signal);
          },
        };
        const reading = importOnReturn({ from, to }).page('conv_old');
        await vi.waitFor(() => expect(from.exports).toEqual(['conv_old']));
        // Deleted at the source alone: the wrapper's own delete would use up a failure here.
        await from.delete('conv_old');
        release({ outcome: 'found', conversation: old(), leftOut: 0 });
        const failed = await failure(reading);
        if (failures === 1) {
          expect(gone(failed)).toBe(true);
          expect(await memory.info('conv_old')).toBeUndefined();
          expect(error).not.toHaveBeenCalled();
        } else {
          expect(error).toHaveBeenCalledTimes(1);
          expect(String(error.mock.calls[0]?.[0])).toContain('conversation conv_old');
          expect(String(error.mock.calls[0]?.[0])).not.toContain('Secret');
        }
      }
    } finally {
      error.mockRestore();
    }
  });

  it('serves the copy a bulk copy stored while the export found the original deleted', async () => {
    const from = source();
    let release: (value: ConversationExport) => void = () => {};
    from.answer = new Promise((resolve) => {
      release = resolve;
    });
    const to = memoryConversations();
    const store = importOnReturn({ from, to });
    const reading = store.page('conv_old');
    await vi.waitFor(() => expect(from.exports).toEqual(['conv_old']));
    // `migrate conversations --delete-source` copies it, then deletes the original.
    await to.import?.(old());
    release({ outcome: 'not_found' });
    expect((await reading).items.map((item) => item.id)).toEqual(['msg_q', 'msg_a']);
    expect(await to.info('conv_old')).toMatchObject({ id: 'conv_old', ...OWNER });
  });

  it("keeps a copy when the source can't say whether the conversation is still there", async () => {
    const from = source();
    from.failInfo = true;
    const to = memoryConversations();
    const store = importOnReturn({ from, to });
    expect((await store.page('conv_old')).items).toHaveLength(2);
    expect(from.infos).toEqual(['conv_old']);
    expect(await to.info('conv_old')).toMatchObject({ id: 'conv_old', version: 2 });
  });

  it('shares one export between concurrent first reads, and one caller leaving fails only that caller', async () => {
    const from = source();
    let release: (value: ConversationExport) => void = () => {};
    from.answer = new Promise((resolve) => {
      release = resolve;
    });
    const store = importOnReturn({ from, to: memoryConversations() });
    const leaving = new AbortController();
    const first = store.page('conv_old', { signal: leaving.signal });
    const second = store.context('conv_old');
    await vi.waitFor(() => expect(from.exports).toEqual(['conv_old']));
    leaving.abort();
    await expect(first).rejects.toThrow();
    release({ outcome: 'found', conversation: old(), leftOut: 0 });
    expect(await second).toMatchObject({ kind: 'items', version: 2 });
    expect(from.exports).toEqual(['conv_old']);
  });

  it('never asks the source about an ID it did not issue', async () => {
    const from = source(old('itm_not_openai'));
    const store = importOnReturn({ from, to: memoryConversations() });
    expect(await store.info('itm_not_openai')).toBeUndefined();
    await expect(store.page('itm_not_openai')).rejects.toThrow();
    await expect(store.context('itm_not_openai')).rejects.toThrow();
    expect(await store.delete('itm_not_openai')).toEqual({ fileIds: [] });
    expect([from.infos, from.exports, from.deletes]).toEqual([[], [], []]);
  });

  it('reads the store no more than without the wrapper for a conversation started there', async () => {
    const to = memoryConversations();
    const store = importOnReturn({ from: source(), to });
    const id = await store.create(OWNER);
    const info = vi.spyOn(to, 'info');
    await store.append(id, items);
    await store.context(id);
    await store.page(id);
    expect(info).not.toHaveBeenCalled();
  });

  it('deletes at the source first, keeps the copy when that fails, and returns each file once', async () => {
    const from = source();
    const to = memoryConversations();
    const store = importOnReturn({ from, to });
    await to.import?.({
      ...old(),
      items: [
        {
          id: 'msg_file',
          type: 'message',
          role: 'user',
          parts: [
            { type: 'file', fileId: 'file-shared', kind: 'pdf' },
            { type: 'file', fileId: 'file-copy', kind: 'image' },
          ],
        },
      ],
    });

    from.failDelete = true;
    expect((await failure(store.delete('conv_old'))) instanceof AskdareError).toBe(true);
    expect(await to.info('conv_old')).toBeDefined();

    from.failDelete = false;
    const { fileIds } = await store.delete('conv_old');
    expect([...fileIds].sort()).toEqual(['file-copy', 'file-shared', 'file-source']);
    expect(from.deletes).toEqual(['conv_old', 'conv_old']);
    expect(await to.info('conv_old')).toBeUndefined();

    const created = await store.create(OWNER);
    await store.delete(created);
    expect(from.deletes).toHaveLength(2);
  });

  it('sweeps the target, then deletes the originals, and logs only the ID when that fails', async () => {
    const from = source();
    const to = memoryConversations();
    const store = importOnReturn({ from, to });
    const day = 24 * 60 * 60 * 1000;
    await to.import?.({ ...old('conv_idle'), updatedAt: Date.now() - 2 * day });
    const created = await to.create(OWNER);
    from.failDelete = true;
    const swept = (await store.sweep?.(Date.now() + 1, 10)) ?? [];
    expect(swept.map((each) => each.id).sort()).toEqual([created, 'conv_idle'].sort());
    expect(from.deletes).toEqual(['conv_idle']);
    expect(logged).toHaveBeenCalledTimes(1);
    const line = String(logged.mock.calls[0]?.[0]);
    expect(line).toContain('conv_idle');
    expect(line).not.toContain('visitor:');
    expect(line).not.toContain('Secret');

    const { sweep: _sweep, ...unswept } = memoryConversations();
    expect(importOnReturn({ from, to: unswept }).sweep).toBeUndefined();
  });

  it("answers a conversation it can't copy, can't find or didn't write as gone", async () => {
    for (const answer of [
      { outcome: 'refused' },
      { outcome: 'not_found' },
      { outcome: 'not_askdare' },
    ] as const) {
      const from = source();
      from.answer = answer;
      const to = memoryConversations();
      const store = importOnReturn({ from, to });
      expect(gone(await failure(store.page('conv_old')))).toBe(true);
      expect(await to.info('conv_old')).toBeUndefined();
    }
    // Refused once, in one fixed line with no content and no owner.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).not.toMatch(/conv_old|visitor:|Secret/);
  });

  it('rethrows an outage of the source, and stores nothing in the target', async () => {
    const from = source();
    from.answer = new AskdareError('upstream_error', { retryAfterMs: 1_000 });
    const to = memoryConversations();
    const store = importOnReturn({ from, to });
    const error = await failure(store.context('conv_old'));
    expect(error instanceof AskdareError && error.code).toBe('upstream_error');
    expect(await to.info('conv_old')).toBeUndefined();
    // A later read tries again rather than serving an empty conversation.
    from.answer = { outcome: 'found', conversation: old(), leftOut: 0 };
    expect((await store.page('conv_old')).items).toHaveLength(2);
  });
});

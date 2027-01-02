import type { KnowledgeIndex } from '../knowledge/port';
import { type ConversationExporter, conversationExporter } from './export';
import { conversationGone } from './owner';
import type { ConversationStore } from './port';
import { historyReader } from './provider-history';
import { removeCopy } from './remove-copy';

export interface ImportOnReturnOptions {
  /**
   * Where the conversations are now: `openaiConversations()`, with its own `apiKey` or `baseURL`
   * when they live in another project than the bots' new one.
   */
  readonly from: ConversationStore;
  /** Where they move to: a store with `import`, such as `postgresConversations()`. */
  readonly to: ConversationStore;
  /**
   * The bots' own knowledge index, so the sources of imported answers keep their links. One index
   * per wrapper. Without it, they keep their titles only.
   */
  readonly index?: KnowledgeIndex | undefined;
}

/** The IDs OpenAI's Conversations API gives. No other ID is asked of the source. */
const SOURCE_ID = /^conv_/;

/**
 * How long one shared import may take, however long its callers wait. `askdare migrate
 * conversations --delete-source` leaves the original of a copy younger than this, plus a margin.
 */
export const IMPORT_TIMEOUT_MS: number = 60_000;

const invalid = (problem: string): TypeError =>
  new TypeError(`[askdare] importOnReturn(): ${problem}`);

/** Resolves with `work`, or rejects when `signal` aborts first. `work` itself goes on. */
function waitFor(work: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return work;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/**
 * Moves conversations from OpenAI's Conversations API into your own store as visitors return
 * (ADR-0051). A conversation is copied, under its `conv_…` ID, the first time it is read or
 * written, so handles issued before the move keep working. Everything new goes to `to`.
 *
 * ```ts
 * conversations: importOnReturn({ from: openaiConversations(), to: postgresConversations() }),
 * ```
 *
 * A visitor's delete deletes the conversation at OpenAI, then here, and fails while OpenAI can't be
 * reached. A sweep deletes it here, then at OpenAI, and logs the ID of an original it couldn't
 * delete. A copy stored while a delete ran is deleted once the import finds the original gone,
 * unless OpenAI doesn't answer then. Deleting at OpenAI doesn't erase the messages there: see
 * docs/privacy.md.
 */
export function importOnReturn(options: ImportOnReturnOptions): ConversationStore {
  const { from, to, index } = options;
  if (!to.import) {
    throw invalid(
      'to must be a store with import, such as postgresConversations() from @boldare/askdare-postgres.',
    );
  }
  if (historyReader(to) !== undefined) {
    throw invalid(
      'to must be a store that keeps the items itself, such as postgresConversations(), not openaiConversations().',
    );
  }
  const exporter: ConversationExporter | undefined = conversationExporter(from);
  if (!exporter) throw invalid('from must be openaiConversations().');

  /** Imports in flight, by ID: concurrent first reads share one. */
  const pending = new Map<string, Promise<void>>();

  const copy = async (id: string, signal: AbortSignal): Promise<void> => {
    const result = await exporter(id, { index, signal });
    switch (result.outcome) {
      case 'found': {
        // `false`: another request imported it first, and checks the source itself.
        if (!(await to.import?.(result.conversation, signal))) return;
        // A delete that ran during the export, on any instance, found no copy to delete. It deletes
        // the source first, so a source that is gone now means this copy must go too. The other
        // deleter of sources, `--delete-source`, never takes one whose copy is this recent: the
        // copy's `updatedAt` is the export time, and this check ends within IMPORT_TIMEOUT_MS.
        let gone = false;
        try {
          gone = (await from.info(id, signal)) === undefined;
        } catch {
          // Unknown, so the copy stays: removing it could lose a turn appended to it since.
        }
        if (!gone) return;
        await removeCopy(to, id, signal);
        throw conversationGone();
      }
      case 'refused':
        console.warn(
          "[askdare] A conversation at the source store has items askdare can't copy, so it wasn't imported. Its visitor starts a new one.",
        );
        throw conversationGone();
      case 'not_found':
        // A bulk copy may have stored the conversation and deleted its original during the export.
        if ((await to.info(id, signal)) !== undefined) return;
        throw conversationGone();
      case 'not_askdare':
        throw conversationGone();
    }
  };

  /** Makes sure the copy of a source conversation is there before `to` answers. */
  const imported = async (id: string, signal: AbortSignal | undefined): Promise<void> => {
    // The ID first: a conversation started since the move costs no extra read of the store.
    if (!SOURCE_ID.test(id) || (await to.info(id, signal)) !== undefined) return;
    let work = pending.get(id);
    if (!work) {
      // Its own deadline: one caller that leaves doesn't fail the others.
      work = copy(id, AbortSignal.timeout(IMPORT_TIMEOUT_MS)).finally(() => pending.delete(id));
      // Handled here too, so a failure nobody waits for any more isn't an unhandled rejection.
      work.catch(() => undefined);
      pending.set(id, work);
    }
    await waitFor(work, signal);
  };

  return {
    name: to.name,

    create: (owner, signal) => to.create(owner, signal),

    async info(id, signal) {
      const found = await to.info(id, signal);
      if (found !== undefined || !SOURCE_ID.test(id)) return found;
      // The source's owner, for the server to compare: reading copies nothing (decision 4).
      return from.info(id, signal);
    },

    async context(id, options) {
      await imported(id, options?.signal);
      return to.context(id, options);
    },

    async append(id, items, options) {
      await imported(id, options?.signal);
      return to.append(id, items, options);
    },

    async page(id, options) {
      await imported(id, options?.signal);
      return to.page(id, options);
    },

    async delete(id, signal) {
      if (!SOURCE_ID.test(id)) return to.delete(id, signal);
      // The source first: when that fails, the copy stays and the delete can be repeated. Deleting
      // the copy first would let an old handle import the conversation again.
      const source = await from.delete(id, signal);
      const target = await to.delete(id, signal);
      return { fileIds: [...new Set([...source.fileIds, ...target.fileIds])] };
    },

    ...(to.sweep
      ? {
          async sweep(idleSince: number, limit: number, signal?: AbortSignal) {
            const swept = (await to.sweep?.(idleSince, limit, signal)) ?? [];
            for (const { id } of swept) {
              if (!SOURCE_ID.test(id)) continue;
              try {
                await from.delete(id, signal);
              } catch {
                console.error(
                  `[askdare] The original of the swept conversation ${id} could not be deleted at the source store.`,
                );
              }
            }
            return swept;
          },
        }
      : {}),

    // The source's own check would create a conversation at OpenAI.
    ...(to.diagnose
      ? { diagnose: async (signal?: AbortSignal) => (await to.diagnose?.(signal)) ?? [] }
      : {}),
  };
}

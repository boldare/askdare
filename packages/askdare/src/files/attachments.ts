// Attachments in the app's own file store (ADR-0037): putting a visitor's file, reading the
// replayed ones back for a turn, the per-conversation cap, and deleting a conversation's files
// from wherever each one lives.
import { attachmentName, detectFile } from '../attachments/files';
import type { Bot } from '../bot/define-bot';
import { attachedFiles } from '../conversations/items';
import type { StoredItem } from '../conversations/port';
import { AskdareError } from '../errors';
import type { InlineFile, ModelGateway, TurnFiles } from '../gateway';
import type { FileStore, StoredFileInput } from './port';

/** An OpenAI file's ID. Nothing else in a stored conversation has this shape. */
export const OPENAI_FILE_ID: RegExp = /^file-[A-Za-z0-9_-]{1,128}$/;
/**
 * A file store's ID, as the port allows it: at least 128 random bits (22 base64url characters),
 * at most 128 characters. Never the shape of an OpenAI file's ID, which `put` makes sure of.
 */
const STORE_FILE_ID = /^(?!file-)[A-Za-z0-9_-]{22,128}$/;
/** How often `put` stores again when a store's random ID happens to start like an OpenAI one. */
const PUT_ATTEMPTS = 3;
/** The default of `files.retentionDays`: OpenAI's longest file expiry, as attachments had. */
export const FILE_RETENTION_DAYS = 30;
/** Files read at once for one turn: the default cap, plus a message's worth. */
const READ_CONCURRENCY = 8;

/** Whether an ID is a file store's, in the shape `putAttachment` accepts. */
export function isStoreFileId(id: string): boolean {
  return STORE_FILE_ID.test(id);
}

/**
 * Stores a visitor's checked file and returns its ID. An ID the port doesn't allow fails the
 * upload; one that starts like an OpenAI file's (`file-`, about one in a billion for a random ID)
 * is deleted and stored again, so a conversation's file IDs say where each file lives.
 */
export async function putAttachment(
  store: FileStore,
  file: StoredFileInput,
  signal: AbortSignal,
): Promise<string> {
  for (let attempt = 1; attempt <= PUT_ATTEMPTS; attempt += 1) {
    const id = await store.put(file, { signal });
    if (isStoreFileId(id)) return id;
    await store.delete([id], { signal }).catch(() => undefined);
    if (!OPENAI_FILE_ID.test(id)) break;
  }
  throw new AskdareError('internal_error', {
    message:
      'The file store returned an ID the FileStore port does not allow: 22 to 128 letters, digits, "_" and "-", from at least 128 random bits.',
  });
}

/** A conversation's file IDs by where they live: OpenAI Files, or the app's file store. */
export function filesByPlace(ids: readonly string[]): {
  readonly openai: readonly string[];
  readonly store: readonly string[];
} {
  const openai: string[] = [];
  const store: string[] = [];
  for (const id of ids) {
    if (OPENAI_FILE_ID.test(id)) openai.push(id);
    else if (isStoreFileId(id)) store.push(id);
  }
  return { openai, store };
}

/**
 * Deletes a deleted conversation's files, each where it lives (ADR-0037, decision 6). Best effort
 * like the OpenAI side: the conversation is already gone, so a failure is reported, and the file
 * store's retention removes what is left.
 */
export async function deleteAttachmentFiles(
  ids: readonly string[],
  places: {
    readonly gateway: () => Pick<ModelGateway, 'deleteFiles'>;
    readonly files?: FileStore | undefined;
    readonly onError: (error: AskdareError) => void;
  },
  signal?: AbortSignal,
): Promise<void> {
  const { openai, store } = filesByPlace(ids);
  if (store.length > 0) {
    if (places.files) {
      try {
        await places.files.delete(store, { signal });
      } catch {
        // Only the count: the store's error may name a bucket or key (ADR-0004).
        places.onError(
          new AskdareError('internal_error', {
            message: `The file store could not delete ${store.length} attachment file(s) of a deleted conversation; its retention removes them.`,
          }),
        );
      }
    } else {
      console.warn(
        `[askdare] ${store.length} attachment file(s) of a deleted conversation are in a file store that createChatHandler no longer has; delete them there.`,
      );
    }
  }
  if (openai.length > 0) await places.gateway().deleteFiles(openai);
}

/** The bytes the store gave back, checked again: a custom store's type or name is not trusted. */
function inlineFile(bytes: Uint8Array, name: string): InlineFile | undefined {
  const file = detectFile(bytes);
  if (!file) return undefined;
  return { bytes, mime: file.mime, filename: attachmentName(name, file) };
}

/**
 * The file store as a bot's turns see it: reads the replayed files back (a file whose bytes are
 * no longer a supported type counts as missing), and holds a conversation to the bot's
 * `attachments.maxPerConversation`.
 */
export function turnFiles(store: FileStore, bot: Bot): TurnFiles {
  return {
    async read(ids, signal) {
      const found = new Map<string, InlineFile | undefined>();
      const unique = [...new Set(ids)];
      let changed = 0;
      for (let index = 0; index < unique.length; index += READ_CONCURRENCY) {
        await Promise.all(
          unique.slice(index, index + READ_CONCURRENCY).map(async (id) => {
            const stored = isStoreFileId(id) ? await store.get(id, { signal }) : undefined;
            const file = stored ? inlineFile(stored.bytes, stored.name) : undefined;
            if (stored && !file) changed += 1;
            found.set(id, file);
          }),
        );
      }
      if (changed > 0) {
        console.warn(
          `[askdare] ${changed} attachment file(s) in the file store are no longer an image or PDF; the model gets a placeholder instead.`,
        );
      }
      return found;
    },

    admit(window, attached) {
      const max = bot.attachments?.maxPerConversation;
      if (attached === 0 || max === undefined) return;
      if (conversationFiles(window) <= max) return;
      throw new AskdareError('invalid_input', {
        message: `This conversation can have up to ${max} files. Start a new one to attach more.`,
        key: 'error.conversationFiles',
        params: { max },
      });
    },
  };
}

/** The files a replay window sends, each once: those the cap counts. */
export function conversationFiles(window: readonly StoredItem[]): number {
  return attachedFiles(window).length;
}

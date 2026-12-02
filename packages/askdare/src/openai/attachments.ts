import type OpenAI from 'openai';
import { NotFoundError } from 'openai';
import type { StoredItem } from '../conversations/port';
import type { TurnFiles } from '../gateway';
import { missingFileError } from './errors';
import { type InlineInput, inlineInput } from './items';

/** Longest expiry OpenAI allows; attachments outlive no conversation by more than this. */
export const FILE_TTL_SECONDS: number = 30 * 24 * 60 * 60;
/**
 * Files checked one by one when a request failed for missing files that the error doesn't name.
 * ADR-0037's default `attachments.maxPerConversation`: a conversation replays no more.
 */
const MAX_FILE_CHECKS = 8;
/** Items scanned for attachments before deleting a conversation (conversations are capped by maxTurns). */
const MAX_ITEMS = 1_000;

/** IDs of the files the visitor attached in a conversation. */
export async function attachedFileIds(client: OpenAI, conversationId: string): Promise<string[]> {
  const ids = new Set<string>();
  let scanned = 0;
  for await (const item of client.conversations.items.list(conversationId, { limit: 100 })) {
    scanned += 1;
    if (scanned > MAX_ITEMS) break;
    if (item.type !== 'message' || item.role !== 'user') continue;
    for (const part of item.content) {
      if ((part.type === 'input_image' || part.type === 'input_file') && part.file_id) {
        ids.add(part.file_id);
      }
    }
  }
  return [...ids];
}

/** Best effort: a file that fails to delete still expires on its own. */
export async function deleteFiles(client: OpenAI, fileIds: readonly string[]): Promise<void> {
  for (let index = 0; index < fileIds.length; index += 5) {
    await Promise.all(
      fileIds.slice(index, index + 5).map(async (fileId) => {
        try {
          await client.files.delete(fileId);
        } catch (error) {
          if (!(error instanceof NotFoundError)) {
            console.error('[askdare] could not delete an attachment file:', fileId);
          }
        }
      }),
    );
  }
}

/** The OpenAI files that replayed items send, oldest first, each once. */
export function replayedFileIds(items: readonly StoredItem[]): string[] {
  return replayedFiles(items, undefined);
}

/** The app's file store's files that replayed items send, oldest first, each once (ADR-0037). */
export function storedFileIds(items: readonly StoredItem[]): string[] {
  return replayedFiles(items, 'file-store');
}

function replayedFiles(items: readonly StoredItem[], location: 'file-store' | undefined): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.type !== 'message') continue;
    for (const part of item.parts) {
      if (part.type === 'file' && part.location === location) ids.add(part.fileId);
    }
  }
  return [...ids];
}

/**
 * Reads the file store's files that `items` send, for one request or turn, and encodes each once.
 * Without a file store, none: every such file goes in as its placeholder.
 */
export async function readInlineFiles(
  files: TurnFiles | undefined,
  items: readonly StoredItem[],
  signal: AbortSignal,
  known: Map<string, InlineInput | undefined> = new Map(),
): Promise<Map<string, InlineInput | undefined>> {
  const wanted = storedFileIds(items).filter((id) => !known.has(id));
  if (wanted.length === 0) return known;
  if (!files) {
    for (const id of wanted) known.set(id, undefined);
    return known;
  }
  const read = await files.read(wanted, signal);
  for (const id of wanted) {
    const file = read.get(id);
    known.set(id, file ? inlineInput(file) : undefined);
  }
  return known;
}

/**
 * The files of `sent` that OpenAI no longer has, when `error` says a request failed for missing
 * files; none for any other error. OpenAI names them in the error; only IDs the request sent count,
 * so the error can't add any. When it names none, up to {@link MAX_FILE_CHECKS} of them are looked
 * up, oldest first, as the oldest expire first.
 */
export async function missingFiles(
  client: OpenAI,
  error: unknown,
  sent: readonly string[],
  signal: AbortSignal,
): Promise<string[]> {
  const named = missingFileError(error);
  if (named === undefined) return [];
  const listed = sent.filter((id) => named.includes(id));
  if (listed.length > 0) return listed;
  const checked = await Promise.all(
    sent.slice(0, MAX_FILE_CHECKS).map(async (fileId) => {
      try {
        await client.files.retrieve(fileId, { signal });
        return [];
      } catch (lookup) {
        if (signal.aborted) throw lookup;
        // Any other failure leaves the file in: the turn then fails as it would have.
        return lookup instanceof NotFoundError ? [fileId] : [];
      }
    }),
  );
  return checked.flat();
}

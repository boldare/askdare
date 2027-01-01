import type { StoredItem } from '../conversations/port';
import type { InlineFile, TurnFiles } from '../gateway';

/**
 * The files that replayed items send from one place, oldest first, each once: the file store's, or
 * with `location` undefined, OpenAI's.
 */
export function replayedFiles(
  items: readonly StoredItem[],
  location: 'file-store' | undefined,
): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.type !== 'message') continue;
    for (const part of item.parts) {
      if (part.type === 'file' && part.location === location) ids.add(part.fileId);
    }
  }
  return [...ids];
}

/** The app's file store's files that replayed items send, oldest first, each once (ADR-0037). */
export function storedFileIds(items: readonly StoredItem[]): string[] {
  return replayedFiles(items, 'file-store');
}

/**
 * Reads the file store's files that `items` send, for one request or turn: `undefined` for one the
 * store no longer has. Without a file store, none: every such file goes in as its placeholder.
 */
export async function readStoredFiles(
  files: TurnFiles | undefined,
  items: readonly StoredItem[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, InlineFile | undefined>> {
  const known = new Map<string, InlineFile | undefined>();
  const wanted = storedFileIds(items);
  if (wanted.length === 0) return known;
  if (!files) {
    for (const id of wanted) known.set(id, undefined);
    return known;
  }
  const read = await files.read(wanted, signal);
  for (const id of wanted) known.set(id, read.get(id));
  return known;
}

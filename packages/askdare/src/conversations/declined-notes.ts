import { isCompactionStopNote } from './compaction';
import { isVisitorMessage } from './handoff-notes';
import { newItemId } from './items';
import type { StoredItem } from './port';

/**
 * The fixed developer notes after a turn the model declined to answer, on a provider that keeps
 * refusing a conversation while such a turn stays in it (ADR-0047, decision 4). They carry no
 * content. A provider that reads notes as stored gets their sentence.
 */
const DECLINED =
  "[askdare:declined]\nThe model declined to answer the visitor's previous message. That message and everything done for it are left out of later requests.";
const DECLINED_ACTED =
  "[askdare:declined] acted\nThe model declined to answer the visitor's previous message. That message and everything done for it are left out of later requests. A tool may already have acted on it.";

/** The note that keeps the declined turn before it out of later model calls. */
export function declinedNote(acted: boolean): StoredItem {
  return {
    id: newItemId(),
    type: 'message',
    role: 'developer',
    parts: [{ type: 'text', text: acted ? DECLINED_ACTED : DECLINED }],
  };
}

/**
 * What a stored declined note records. Only developer messages with exactly one of the fixed texts
 * count, which only the server writes, so neither a visitor nor the model can forge one.
 */
export function storedDeclinedNote(item: StoredItem): { readonly acted: boolean } | undefined {
  if (item.type !== 'message' || item.role !== 'developer') return undefined;
  const text = item.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
  if (text === DECLINED) return { acted: false };
  if (text === DECLINED_ACTED) return { acted: true };
  return undefined;
}

/**
 * The items a model may see: without the turn before each {@link declinedNote}. That turn runs from
 * the latest visitor message before the note, never from before an earlier declined note, and from
 * the window's start when no visitor message precedes it. Its developer notes and form values stay,
 * since what they record happened all the same. So do the note, a compaction, which holds the
 * conversation before it, and askdare's note that compaction stopped.
 */
export function withoutDeclined<T extends StoredItem>(items: readonly T[]): readonly T[] {
  const left = new Set<number>();
  // Where the next declined turn can start at the earliest.
  let start = 0;
  let message: number | undefined;
  for (const [index, item] of items.entries()) {
    if (isVisitorMessage(item, items[index - 1])) {
      message = index;
      continue;
    }
    if (!storedDeclinedNote(item)) continue;
    for (let at = message ?? start; at < index; at += 1) {
      const each = items[at];
      if (each === undefined) continue;
      const kept =
        each.type === 'message'
          ? each.role === 'developer' ||
            (each.role === 'user' && !isVisitorMessage(each, items[at - 1]))
          : isCompactionStopNote(each) || (each.type === 'native' && each.kind === 'compaction');
      if (!kept) left.add(at);
    }
    start = index + 1;
    message = undefined;
  }
  return left.size === 0 ? items : items.filter((_, index) => !left.has(index));
}

import { storedDeclinedNote } from '../conversations/declined-notes';
import { storedGuardNote } from '../conversations/guard-notes';
import { isVisitorMessage } from '../conversations/handoff-notes';
import { placedNoteText } from '../conversations/placed-notes';
import type { StoredItem } from '../conversations/port';

const isNote = (item: StoredItem): boolean => item.type === 'message' && item.role === 'developer';

const textOf = (item: StoredItem): string =>
  item.type === 'message'
    ? item.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
    : '';

/**
 * Without the answers output checks withheld or replaced (ADR-0022), and the native items that
 * repeat them. A note settles the assistant messages since the latest visitor message, declined
 * note or other guard note: output checks settle every turn, so an earlier note bounds a later one,
 * as in an approval turn after its card turn. A replacement stays, since the visitor saw it.
 */
function withoutSettled(
  items: readonly StoredItem[],
  visitors: ReadonlySet<StoredItem>,
): readonly StoredItem[] {
  const left = new Set<string>();
  let answers: string[] = [];
  let replacement = false;
  for (const item of items) {
    const replaces = replacement;
    replacement = false;
    const verdict = storedGuardNote(item);
    if (verdict !== undefined) {
      if (verdict !== 'allowed') for (const id of answers) left.add(id);
      answers = [];
      replacement = verdict === 'replaced';
    } else if (visitors.has(item) || storedDeclinedNote(item)) {
      answers = [];
    } else if (item.type === 'message' && item.role === 'assistant' && !replaces) {
      answers.push(item.id);
    }
  }
  if (left.size === 0) return items;
  return items.filter((item) => {
    if (item.type === 'message') return item.role !== 'assistant' || !left.has(item.id);
    return item.type !== 'native' || !item.covers?.some((id) => left.has(id));
  });
}

/**
 * Puts the notes after the visitor's messages. Notes, and the form values after a form's `sent`
 * note, wait for the next visitor message. The values go right after it. The notes follow only
 * right after a `user` message, before the next assistant message, call or native item or at the
 * end, each text once per group. Whatever still waits at the end came after the visitor's latest
 * message, and goes out after their next one.
 */
function placed(items: readonly StoredItem[], visitors: ReadonlySet<StoredItem>): StoredItem[] {
  const out: StoredItem[] = [];
  let held: StoredItem[] = [];
  let ready: StoredItem[] = [];
  const release = (): void => {
    const last = out.at(-1);
    if (ready.length === 0 || last?.type !== 'message' || last.role !== 'user') return;
    const texts = new Set<string>();
    for (const note of ready) {
      if (!texts.has(textOf(note))) out.push(note);
      texts.add(textOf(note));
    }
    ready = [];
  };
  for (const item of items) {
    if (visitors.has(item)) {
      out.push(item, ...held.filter((each) => !isNote(each)));
      ready.push(...held.filter(isNote));
      held = [];
    } else if (item.type === 'message' && item.role !== 'assistant') {
      held.push(item);
    } else {
      if (item.type !== 'call_output') release();
      out.push(item);
    }
  }
  release();
  return out;
}

/**
 * What a provider that checks that a conversation is append-only reads (ADR-0047, decisions 3 and
 * 4), from a window already without blocked messages and declined turns. It leaves out native items
 * of other providers and withheld or replaced answers, gives each note askdare's wording for its
 * new place, and places it after the visitor's messages, never inside a turn. Within one turn, each
 * call's items are the previous call's followed by what its step stored, whatever notes the server
 * appended meanwhile.
 */
export function appendOnlyItems(items: readonly StoredItem[], provider: string): StoredItem[] {
  // Told apart on the stored notes, before any is rewritten or left out.
  const visitors = new Set(items.filter((item, index) => isVisitorMessage(item, items[index - 1])));
  const own = items.filter((item) => item.type !== 'native' || item.provider === provider);
  const worded = withoutSettled(own, visitors).flatMap((item): StoredItem[] => {
    if (!isNote(item)) return [item];
    const text = placedNoteText(item);
    return text === undefined
      ? []
      : [{ id: item.id, type: 'message', role: 'developer', parts: [{ type: 'text', text }] }];
  });
  return placed(worded, visitors);
}

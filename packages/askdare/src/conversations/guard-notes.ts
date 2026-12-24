import type { AnswerVerdict } from '../gateway';
import { isFormValues, storedHandoffNote } from './handoff-notes';
import { newItemId } from './items';
import type { StoredItem } from './port';

/**
 * The fixed developer notes that settle a checked answer (ADR-0022). They carry no content: a
 * replacement is stored after its note as an assistant message, so text derived from model output
 * never gains developer authority.
 */
const NOTES = {
  allowed: "[askdare:allowed]\nThe site's checks passed your previous answer.",
  withheld:
    "[askdare:withheld]\nThe site's content policy withheld your previous answer: the visitor never saw it. Don't repeat it.",
  replaced:
    "[askdare:replaced]\nThe site's content policy replaced your previous answer with the assistant message that follows; the visitor saw only that one.",
} as const satisfies Record<AnswerVerdict['action'], string>;

/** The note a verdict writes. */
export const guardNote = (action: AnswerVerdict['action']): string => NOTES[action];

/** The action a note's text settles, if it is exactly one of the notes. */
export function guardNoteAction(text: string): AnswerVerdict['action'] | undefined {
  for (const action of ['allowed', 'withheld', 'replaced'] as const) {
    if (text === NOTES[action]) return action;
  }
  return undefined;
}

/**
 * The items that record what output checks decided, appended after the turn's items: history
 * shows the answer only once it is settled, and the next model call reads the note too.
 */
export function settledAnswerItems(verdict: AnswerVerdict): StoredItem[] {
  const items: StoredItem[] = [
    {
      id: newItemId(),
      type: 'message',
      role: 'developer',
      parts: [{ type: 'text', text: NOTES[verdict.action] }],
    },
  ];
  if (verdict.action === 'replaced') {
    items.push({
      id: newItemId(),
      type: 'message',
      role: 'assistant',
      parts: [{ type: 'text', text: verdict.text }],
    });
  }
  return items;
}

/**
 * The fixed developer note after a visitor's message that the model provider's own guardrail
 * blocked (ADR-0042). Its sentence is for a version of askdare that doesn't know the note.
 */
const BLOCKED =
  "[askdare:blocked]\nThe model provider blocked the visitor's previous message. Don't answer it.";

/** The note that keeps the visitor's message before it out of later model calls. */
export function blockedNote(): StoredItem {
  return {
    id: newItemId(),
    type: 'message',
    role: 'developer',
    parts: [{ type: 'text', text: BLOCKED }],
  };
}

/**
 * The items a model may see: without each {@link blockedNote} and the visitor's message before it.
 * A form sent while that turn ran stands between the two, and its values are a `user` item but not
 * the visitor's message. They count as values only after the form's note: a visitor can type their
 * marker.
 */
export function withoutBlocked<T extends StoredItem>(items: readonly T[]): readonly T[] {
  const left = new Set<number>();
  let message: number | undefined;
  let afterSent = false;
  for (const [index, item] of items.entries()) {
    const values = afterSent && isFormValues(item);
    const note = storedHandoffNote(item);
    afterSent = note?.kind === 'form' && note.state === 'sent';
    if (item.type !== 'message' || values) continue;
    if (item.role === 'user') message = index;
    else if (item.role === 'developer' && textOf(item) === BLOCKED) {
      left.add(index);
      if (message !== undefined) left.add(message);
      message = undefined;
    }
  }
  return left.size === 0 ? items : items.filter((_, index) => !left.has(index));
}

const textOf = (item: Extract<StoredItem, { type: 'message' }>): string =>
  item.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

/**
 * The verdict a stored note records (ADR-0022). Only developer messages count, which only the
 * server writes; neither a visitor nor the model can forge one.
 */
export function storedGuardNote(item: StoredItem): AnswerVerdict['action'] | undefined {
  if (item.type !== 'message' || item.role !== 'developer') return undefined;
  return guardNoteAction(textOf(item));
}

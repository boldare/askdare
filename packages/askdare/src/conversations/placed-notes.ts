import { storedDeclinedNote } from './declined-notes';
import { storedGuardNote } from './guard-notes';
import {
  FORM_VALUES_MARKER,
  HANDOFF_SENTENCES,
  LIVE_SENTENCES,
  type LiveNote,
  storedHandoffNote,
  storedLiveNote,
} from './handoff-notes';
import type { StoredItem } from './port';

/**
 * The first line of every placed note. Without it, the smallest model tested sometimes acted on a
 * note (ADR-0047, decision 3).
 */
const LEAD = 'This app received the following while the visitor was writing.';

const WITHHELD =
  "The site's content policy withheld one of your earlier answers, so it is left out here. The visitor never saw it. Don't repeat it.";
const REPLACED =
  "The site's content policy replaced one of your earlier answers. Only the replacement is shown here, and the visitor saw only that one.";
const FORM_SHOWN = 'The visitor was shown a form under one of your earlier answers.';
const FORM_SENT = `The visitor sent a form. You don't see what it holds unless a visitor message starting with ${FORM_VALUES_MARKER} shows it. Don't ask for the same details again.`;
const LIVE =
  'A person from the team joined the chat. Until that chat ended, the assistant messages were theirs, not yours.';
const PERSON =
  'An assistant message during the chat with a person from the team was written by that person, not by you.';
const VISITOR =
  'During the chat with a person from the team, the visitor wrote to that person, not to you.';
const DECLINED =
  'An earlier message from the visitor, and everything done for it, were left out because you declined to answer it.';
const ACTED = 'A tool may already have acted on it, and what it did stands.';

function liveSentence(note: LiveNote): string {
  switch (note.kind) {
    case 'person':
      return PERSON;
    case 'visitor':
      return VISITOR;
    case 'state':
      return note.state === 'live' ? LIVE : LIVE_SENTENCES[note.state];
  }
}

function sentence(item: StoredItem): string | undefined {
  const verdict = storedGuardNote(item);
  if (verdict !== undefined) {
    return verdict === 'withheld' ? WITHHELD : verdict === 'replaced' ? REPLACED : undefined;
  }
  const declined = storedDeclinedNote(item);
  if (declined) return declined.acted ? `${DECLINED} ${ACTED}` : DECLINED;
  const note = storedHandoffNote(item);
  if (note?.kind === 'handoff') return HANDOFF_SENTENCES[note.state];
  if (note?.kind === 'form') return note.state === 'shown' ? FORM_SHOWN : FORM_SENT;
  const live = storedLiveNote(item);
  return live ? liveSentence(live) : undefined;
}

/**
 * A stored developer note as it reads where a provider that checks that a conversation is
 * append-only gets it: after the visitor's messages (ADR-0047, decisions 3 and 4). Undefined for a
 * note that is left out: `[askdare:allowed]` and any other developer message. Built from fixed
 * texts only, never from the stored one, so no name, picture, form name or call ID gets through.
 */
export function placedNoteText(item: StoredItem): string | undefined {
  const text = sentence(item);
  return text === undefined ? undefined : `${LEAD}\n${text}`;
}

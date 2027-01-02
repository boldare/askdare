import { LIVE_TARGET, personName } from '../handoff/live';
import { HANDOFF_REASONS } from '../handoff/report';
import type { FormPurpose } from '../protocol/forms';
import {
  HANDOFF_STATES,
  type HandoffState,
  type HandoffWords,
  handoffWordsOf,
  type LiveHandoffState,
} from '../protocol/handoff';
import { isAvatarUrl } from '../protocol/live';
import { newItemId } from './items';
import type { StoredItem } from './port';

/*
 * The fixed developer notes that record a handoff (ADR-0030) and a form (ADR-0031) in the
 * conversation, as ADR-0022's notes do for checked answers. Their first line is machine-readable
 * and carries only what the server decided (a state, a form's name, a call's ID); the sentence
 * after it is fixed. A handoff's note may end with a line of the site's own words while nobody was
 * available (ADR-0056), which come from its code and never from the model or the visitor. After a
 * live chat nobody joined, the offer's note ends with a line naming that chat's request, and a
 * `waiting` note may end with its request's facts: what the server decided, never what anyone
 * wrote. A live chat's state note may end with a fixed line saying that the chat opened in the
 * live channel only (ADR-0057). The next model call reads them as stored, except on a provider
 * that checks that a conversation is append-only: there the model reads the wording of
 * `placedNoteText`, possibly only after the visitor's next message. The history rebuilds the
 * states from the stored notes. Only developer messages count, which only the server writes.
 */

export const HANDOFF_SENTENCES: Readonly<Record<HandoffState, string>> = {
  requested: 'The visitor asked for a person and sees a form for their contact details.',
  sent: 'A request for a person was sent to the team; they will reply to the visitor, usually by email. Do not offer it again.',
  saved:
    'Nobody could take the visitor’s request, so their message was saved; a person will reply later. Do not offer it again.',
  unavailable: 'The visitor asked for a person, but nobody from the team is available right now.',
  failed: 'The visitor’s request for a person could not reach the team.',
  limited: 'The visitor asked for a person again; one was already asked in this conversation.',
  waiting:
    'The visitor’s request for a person reached the team’s live chat; a person may join this conversation.',
  live: 'A person from the team joined the chat.',
  ended: 'The chat with the person from the team has ended.',
  missed: 'Nobody from the team joined the chat in time.',
};

/** The states a live chat's notes record (ADR-0044, decision 3). */
export type LiveState = LiveHandoffState;
const LIVE_STATES: readonly LiveState[] = ['waiting', 'live', 'ended', 'missed'];

export const LIVE_SENTENCES: Readonly<Record<LiveState | 'person' | 'visitor', string>> = {
  waiting:
    'The visitor asked for a person, and the request reached the team’s live chat. Until a person joins or the wait ends, the visitor’s messages go to the team and you do not answer.',
  live: 'A person from the team joined the chat. The assistant messages after [askdare:live] person notes are theirs, not yours.',
  ended:
    'The person from the team finished the chat; you answer again. Do not repeat what they said.',
  missed:
    'Nobody from the team joined in time; you answer again. The team still has the request and will get back to the visitor if they left a way to reach them.',
  person: 'The next assistant message was written by a person from the team, not by you.',
  visitor: 'The visitor wrote the next message to the person from the team while you were silent.',
};

/** The marker of a live chat's notes (ADR-0044, decision 3). */
const LIVE_MARKER = '[askdare:live]';

const FORM_SENT =
  'The visitor sent the form. You do not see what it holds unless it follows as [askdare:form-values]; do not ask for the same details again.';
const FORM_SHOWN = 'The visitor sees a form under your previous answer.';

/** The marker of the user message with a form's `toModel` values (ADR-0031, decision 5). */
export const FORM_VALUES_MARKER = '[askdare:form-values]';

/** The marker of a handoff note's line with the site's words (ADR-0056), as JSON. */
const WORDS_MARKER = '[askdare:handoff-words]';
/** The marker of a `waiting` note's line with its request's facts (ADR-0056, decision 4), as JSON. */
const FACTS_MARKER = '[askdare:live-request]';
/** The marker of a handoff note's line that makes it a missed chat's offer, as JSON. */
const OFFER_MARKER = '[askdare:missed-offer]';
/** A live state note's line for a chat opened with `handoff.live.answerIn: 'channel'` (ADR-0057). */
const PLACE_LINE = '[askdare:live-place] channel';

const HANDOFF_ID = /^ho_[0-9a-f]{32}$/;
const CALL = /^[A-Za-z0-9_-]{1,128}$/;
const NAME = /^[a-z0-9_]{1,32}$/;
const HANDOFF_LINE = /^\[askdare:handoff\] ([a-z]+)(?: ([A-Za-z0-9_-]{1,128}))?$/;
const FORM_LINE =
  /^\[askdare:form\] ([a-z0-9_]{1,32}) (shown|sent) ([A-Za-z0-9_-]{1,128})(?: (lead|handoff|message)(?: ([A-Za-z0-9-]{1,35}))?)?$/;
const LOCALE = /^[A-Za-z0-9-]{1,35}$/;
const LIVE_LINE =
  /^\[askdare:live\] (waiting|live|ended|missed|person|visitor) (\d{1,15})(?: (.+))?$/;

const developer = (text: string): StoredItem => ({
  id: newItemId(),
  type: 'message',
  role: 'developer',
  parts: [{ type: 'text', text }],
});

type HandoffReason = (typeof HANDOFF_REASONS)[number];

/**
 * A missed chat's request, on the offer's handoff note (ADR-0056, decision 4): what the message
 * left in its form reports. `id` is the request's handoff ID.
 */
export interface MissedRequest {
  readonly id: string;
  readonly reason: HandoffReason;
  readonly trigger: 'model' | 'visitor';
}

/**
 * A live chat request's facts, on its `waiting` note for a bot with
 * `handoff.unavailable.afterMissed` (ADR-0056, decision 4). Never a contact value, an identity, a
 * summary or anything the visitor wrote.
 */
export interface LiveRequestFacts extends MissedRequest {
  readonly locale: string;
  /** Whether the request carried an email: the signed-in visitor's, or one in its form. */
  readonly email: boolean;
}

/** The JSON object on the line after `marker` in a note's text, past its first line. */
function markedObject(text: string, marker: string): Record<string, unknown> | undefined {
  const line = text
    .split('\n')
    .slice(1)
    .find((each) => each.startsWith(`${marker} `));
  if (line === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line.slice(marker.length + 1));
  } catch {
    return undefined;
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : undefined;
}

const hasExactly = (value: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

function missedRequestOf(value: Readonly<Record<string, unknown>>): MissedRequest | undefined {
  const { id, reason, trigger } = value;
  if (typeof id !== 'string' || !HANDOFF_ID.test(id)) return undefined;
  if (!HANDOFF_REASONS.includes(reason as HandoffReason)) return undefined;
  if (trigger !== 'model' && trigger !== 'visitor') return undefined;
  return { id, reason: reason as HandoffReason, trigger };
}

/** The facts, checked strictly: any other key, or any failed check, is no facts (fail closed). */
function factsOf(value: unknown): LiveRequestFacts | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Readonly<Record<string, unknown>>;
  if (!hasExactly(record, ['id', 'locale', 'reason', 'trigger', 'email'])) return undefined;
  const request = missedRequestOf(record);
  const { locale, email } = record;
  if (!request || typeof locale !== 'string' || !LOCALE.test(locale)) return undefined;
  if (typeof email !== 'boolean') return undefined;
  return { ...request, locale, email };
}

function offerOf(value: Readonly<Record<string, unknown>> | undefined): MissedRequest | undefined {
  return value && hasExactly(value, ['id', 'reason', 'trigger'])
    ? missedRequestOf(value)
    : undefined;
}

/**
 * A handoff's state; with `callId`, the form it continues, so the history puts the state on the
 * answer that form is under. With `words`, the site's own words while nobody was available
 * (ADR-0056), on a line of their own: they come from the site's code, or from a console user who
 * may edit `message` (ADR-0057, T59), so the model may read them, and the history shows them again
 * as the visitor read them. With `missed`, a last line makes it
 * the offer after a live chat nobody joined, which the history shows as an entry of its own.
 */
export function handoffNote(
  state: HandoffState,
  callId?: string,
  words?: HandoffWords,
  missed?: MissedRequest,
): StoredItem {
  const id = callId !== undefined && CALL.test(callId) ? ` ${callId}` : '';
  const kept = handoffWordsOf(words);
  const line =
    kept.message === undefined && kept.link === undefined
      ? ''
      : `\n${WORDS_MARKER} ${JSON.stringify(kept)}`;
  const request =
    missed && offerOf({ id: missed.id, reason: missed.reason, trigger: missed.trigger });
  const offer = request ? `\n${OFFER_MARKER} ${JSON.stringify(request)}` : '';
  return developer(`[askdare:handoff] ${state}${id}\n${HANDOFF_SENTENCES[state]}${line}${offer}`);
}

/** The site's words in a stored note's text, checked again. Undefined without any. */
function noteWords(text: string): HandoffWords | undefined {
  const line = text.split('\n').find((each) => each.startsWith(`${WORDS_MARKER} `));
  if (line === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line.slice(WORDS_MARKER.length + 1));
  } catch {
    return undefined;
  }
  const words = handoffWordsOf(parsed);
  return words.message === undefined && words.link === undefined ? undefined : words;
}

/**
 * A live chat's state (ADR-0044, decision 3): `at` is when it changed, in epoch milliseconds,
 * which drives the timeouts, since some stores keep no times; `target` is the live channel's.
 * A `waiting` note may end with its request's `facts` (ADR-0056, decision 4), on a line after the
 * sentence, so every reader of the first line reads the note as before. With `channelOnly`, the
 * last line says that the chat opened in the live channel only (ADR-0057).
 */
export function liveStateNote(
  state: LiveState,
  at: number,
  target: string,
  facts?: LiveRequestFacts,
  channelOnly?: boolean,
): StoredItem {
  const where = LIVE_TARGET.test(target) ? ` ${target}` : '';
  const checked =
    state === 'waiting' && facts
      ? factsOf({
          id: facts.id,
          locale: facts.locale,
          reason: facts.reason,
          trigger: facts.trigger,
          email: facts.email,
        })
      : undefined;
  const line = checked
    ? `\n${FACTS_MARKER} ${JSON.stringify({
        id: checked.id,
        locale: checked.locale,
        reason: checked.reason,
        trigger: checked.trigger,
        email: checked.email,
      })}`
    : '';
  const place = channelOnly ? `\n${PLACE_LINE}` : '';
  return developer(
    `${LIVE_MARKER} ${state} ${Math.floor(at)}${where}\n${LIVE_SENTENCES[state]}${line}${place}`,
  );
}

/**
 * A person's message in a live chat: the note, then their words as an `assistant` message, so they
 * carry neither developer authority nor the visitor's voice. Appended together. The note's first
 * line has the time, then the picture's URL (which a name can't start with), then the name.
 */
export function personItems(
  text: string,
  at: number,
  name?: string,
  avatar?: string,
): StoredItem[] {
  const shown = name === undefined ? undefined : personName(name);
  const picture = isAvatarUrl(avatar) ? ` ${avatar}` : '';
  return [
    developer(
      `${LIVE_MARKER} person ${Math.floor(at)}${picture}${shown ? ` ${shown}` : ''}\n${LIVE_SENTENCES.person}`,
    ),
    { id: newItemId(), type: 'message', role: 'assistant', parts: [{ type: 'text', text }] },
  ];
}

/** The visitor's message while the bot is silent: the note, then their `user` message. */
export function visitorItems(text: string, at: number): StoredItem[] {
  return [
    developer(`${LIVE_MARKER} visitor ${Math.floor(at)}\n${LIVE_SENTENCES.visitor}`),
    { id: newItemId(), type: 'message', role: 'user', parts: [{ type: 'text', text }] },
  ];
}

/** What a live chat's note records. */
export type LiveNote =
  | {
      readonly kind: 'state';
      readonly state: LiveState;
      readonly at: number;
      readonly target?: string | undefined;
      /** A `waiting` note's request, when its facts line passed every check. */
      readonly facts?: LiveRequestFacts | undefined;
      /** The chat opened with `handoff.live.answerIn: 'channel'` (ADR-0057). Never `false`. */
      readonly channelOnly?: true | undefined;
    }
  | {
      readonly kind: 'person';
      readonly at: number;
      readonly name?: string | undefined;
      readonly avatar?: string | undefined;
    }
  | { readonly kind: 'visitor'; readonly at: number };

/** What a stored developer note of a live chat records, if it is one. */
export function storedLiveNote(item: StoredItem): LiveNote | undefined {
  if (item.type !== 'message' || item.role !== 'developer') return undefined;
  const text = textOf(item) ?? '';
  const [line] = text.split('\n', 1);
  const match = line === undefined ? null : LIVE_LINE.exec(line);
  if (!match?.[1] || match[2] === undefined) return undefined;
  const at = Number(match[2]);
  if (!Number.isSafeInteger(at)) return undefined;
  const rest = match[3];
  switch (match[1]) {
    case 'visitor':
      return rest === undefined ? { kind: 'visitor', at } : undefined;
    case 'person': {
      if (rest === undefined) return { kind: 'person', at };
      // A name can't start with `https:`, so a picture's URL is told from it.
      const [first = '', ...others] = rest.split(' ');
      const avatar = first.startsWith('https:') ? first : undefined;
      const name = avatar === undefined ? rest : others.join(' ');
      if (avatar !== undefined && !isAvatarUrl(avatar)) return undefined;
      if (name !== '' && personName(name) !== name) return undefined;
      return {
        kind: 'person',
        at,
        ...(name === '' ? {} : { name }),
        ...(avatar === undefined ? {} : { avatar }),
      };
    }
    default: {
      const state = match[1] as LiveState;
      if (!LIVE_STATES.includes(state)) return undefined;
      if (rest !== undefined && !LIVE_TARGET.test(rest)) return undefined;
      const facts = state === 'waiting' ? factsOf(markedObject(text, FACTS_MARKER)) : undefined;
      const channelOnly = text.split('\n').slice(1).includes(PLACE_LINE);
      return {
        kind: 'state',
        state,
        at,
        ...(rest === undefined ? {} : { target: rest }),
        ...(facts ? { facts } : {}),
        ...(channelOnly ? { channelOnly: true as const } : {}),
      };
    }
  }
}

/** A form the server showed outside a model call: the one a visitor's handoff asks for. */
export function formShownNote(
  name: string,
  callId: string,
  purpose: FormPurpose,
  /** The visitor's language, for a handle issued again after a reload. */
  locale?: string,
): StoredItem {
  const language = locale !== undefined && LOCALE.test(locale) ? ` ${locale}` : '';
  return developer(`[askdare:form] ${name} shown ${callId} ${purpose}${language}\n${FORM_SHOWN}`);
}

/** A form was sent; it never holds a value. */
export function formSentNote(name: string, callId: string): StoredItem {
  return developer(`[askdare:form] ${name} sent ${callId}\n${FORM_SENT}`);
}

/**
 * The values of a form's `toModel` fields, as a user message after its note, so what the visitor
 * typed never carries developer authority.
 */
export function formValuesItem(lines: readonly (readonly [string, string])[]): StoredItem {
  return {
    id: newItemId(),
    type: 'message',
    role: 'user',
    parts: [
      {
        type: 'text',
        text: [FORM_VALUES_MARKER, ...lines.map(([label, value]) => `${label}: ${value}`)].join(
          '\n',
        ),
      },
    ],
  };
}

export type HandoffNote =
  | {
      readonly kind: 'handoff';
      readonly state: HandoffState;
      readonly callId?: string | undefined;
      /** The site's words while nobody was available (ADR-0056), checked again when read. */
      readonly words?: HandoffWords | undefined;
      /** Set only on the offer after a live chat nobody joined: that chat's request. */
      readonly missed?: MissedRequest | undefined;
    }
  | {
      readonly kind: 'form';
      readonly name: string;
      readonly state: 'shown' | 'sent';
      readonly callId: string;
      readonly purpose?: FormPurpose | undefined;
      readonly locale?: string | undefined;
    };

const textOf = (item: StoredItem): string | undefined => {
  if (item.type !== 'message') return undefined;
  let text = '';
  for (const part of item.parts) if (part.type === 'text') text += part.text;
  return text;
};

/** What a stored developer note records, if it is one of these notes. */
export function storedHandoffNote(item: StoredItem): HandoffNote | undefined {
  if (item.type !== 'message' || item.role !== 'developer') return undefined;
  const text = textOf(item) ?? '';
  const [line] = text.split('\n', 1);
  if (line === undefined) return undefined;
  const handoff = HANDOFF_LINE.exec(line);
  if (handoff) {
    const state = handoff[1] as HandoffState;
    if (!HANDOFF_STATES.includes(state)) return undefined;
    const words = noteWords(text);
    const missed = offerOf(markedObject(text, OFFER_MARKER));
    return {
      kind: 'handoff',
      state,
      ...(handoff[2] === undefined ? {} : { callId: handoff[2] }),
      ...(words ? { words } : {}),
      ...(missed ? { missed } : {}),
    };
  }
  const form = FORM_LINE.exec(line);
  if (form?.[1] && NAME.test(form[1]) && form[3]) {
    return {
      kind: 'form',
      name: form[1],
      state: form[2] as 'shown' | 'sent',
      callId: form[3],
      ...(form[4] ? { purpose: form[4] as FormPurpose } : {}),
      ...(form[5] ? { locale: form[5] } : {}),
    };
  }
  return undefined;
}

/** Whether a stored user message is a form's values, which the history doesn't show. */
export function isFormValues(item: StoredItem): boolean {
  return (
    item.type === 'message' &&
    item.role === 'user' &&
    (textOf(item) ?? '').startsWith(`${FORM_VALUES_MARKER}\n`)
  );
}

/**
 * Whether a stored item is a message the visitor wrote: a `user` message, except a form's values
 * right after the form's `sent` note (`previous`, the item stored before it). A visitor can type
 * the values' marker, so it counts only there.
 */
export function isVisitorMessage(item: StoredItem, previous: StoredItem | undefined): boolean {
  if (item.type !== 'message' || item.role !== 'user') return false;
  const note = previous === undefined ? undefined : storedHandoffNote(previous);
  return !(note?.kind === 'form' && note.state === 'sent' && isFormValues(item));
}

import { z } from 'zod';
import { HANDOFF_REASONS } from '../handoff/report';
import { type HandoffState, type HandoffWords, handoffWordsOf } from '../protocol/handoff';
import type { StoredToolCall } from './define-tool';

/*
 * Handoff to a person (ADR-0030): a reserved tool the model calls with a reason from a fixed list.
 * The server answers it itself, with the handoff's state; the model never chooses where the
 * request goes, who gets it or what it holds beyond the reason and, when the bot allows it, a
 * short summary.
 */

/** The reserved tool's name: `defineBot` refuses a bot tool with it. */
export const HANDOFF = 'handoff';

/** The longest summary passed on; the server cuts longer ones. */
export const MAX_HANDOFF_SUMMARY = 500;

export const HANDOFF_DESCRIPTION: string = [
  'Ask a person from the team to take over: they get a request and reply to the visitor outside this chat, usually by email.',
  'Call it when the visitor asks for a person, when you cannot help with what they need, for a complaint, for a sensitive matter, or for a sales enquiry a person should handle.',
  'Call it at most once per answer. Do not call it again after the conversation says a person was already asked.',
  'You will be told whether the request went through; tell the visitor in your own words.',
].join(' ');

/** The description of a bot with live chat (ADR-0044): a person may join this very chat. */
export const LIVE_HANDOFF_DESCRIPTION: string = [
  'Ask a person from the team to take over: they get a request and may join this chat to write to the visitor here.',
  'Call it when the visitor asks for a person, when you cannot help with what they need, for a complaint, for a sensitive matter, or for a sales enquiry a person should handle.',
  'Call it at most once per answer. Do not call it again after the conversation says a person was already asked.',
  'You will be told whether the request went through; tell the visitor in your own words.',
].join(' ');

/** The call's arguments as JSON Schema, for strict mode: every field required, `summary` nullable. */
export function handoffParameters(summary: boolean): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        enum: [...HANDOFF_REASONS],
        description:
          'visitor_asked: they asked for a person; cannot_help: you cannot answer or do what they need; complaint; sensitive: a personal or delicate matter; sales: a purchase or offer.',
      },
      ...(summary
        ? {
            summary: {
              type: ['string', 'null'],
              description: `A short note for the person, at most ${MAX_HANDOFF_SUMMARY} characters: what the visitor needs. Null when there is nothing to add.`,
            },
          }
        : {}),
    },
    required: summary ? ['reason', 'summary'] : ['reason'],
    additionalProperties: false,
  };
}

const args = z.object({
  reason: z.enum(HANDOFF_REASONS as [string, ...string[]]),
  summary: z.string().nullable().optional(),
});

export interface HandoffArguments {
  readonly reason: (typeof HANDOFF_REASONS)[number];
  readonly summary?: string | undefined;
}

/**
 * The call's arguments, checked again on the server. An unknown reason counts as `cannot_help`;
 * the summary is trimmed and cut to {@link MAX_HANDOFF_SUMMARY} characters.
 */
export function handoffArguments(json: string): HandoffArguments {
  let parsed: z.infer<typeof args> | undefined;
  try {
    const result = args.safeParse(JSON.parse(json));
    parsed = result.success ? result.data : undefined;
  } catch {
    parsed = undefined;
  }
  const reason = (parsed?.reason ?? 'cannot_help') as HandoffArguments['reason'];
  const summary = parsed?.summary?.trim();
  return summary
    ? { reason, summary: [...summary].slice(0, MAX_HANDOFF_SUMMARY).join('') }
    : { reason };
}

/** What the model is told about each state: fixed text, so nothing it wrote comes back. */
const SENTENCES: Readonly<Record<HandoffState, string>> = {
  requested:
    'The visitor sees a form for their contact details under your answer; the request goes to the team once they send it. Do not ask for those details in text.',
  sent: 'The request reached the team. A person will reply to the visitor, usually by email.',
  saved:
    'Nobody could take it now, so the visitor’s message was saved; a person will reply later, usually by email.',
  unavailable:
    'Nobody from the team is available right now, and there is no way to leave a message here. Say so, and keep helping if you can.',
  failed:
    'The request could not reach the team. Apologise, suggest trying again later, and keep helping if you can.',
  limited: 'A person was already asked in this conversation; they will get back to the visitor.',
  waiting:
    'The request reached the team’s live chat, and a person may join this chat soon. Tell the visitor in one short sentence that they can write to the person here; after this answer you stay silent until the chat with the person ends.',
  // A model's call only ever ends `waiting`; the other live states come from the live channel.
  live: 'A person from the team joined the chat.',
  ended: 'The chat with the person from the team has ended.',
  missed: 'Nobody from the team joined the chat in time.',
};

/** What the model is told when the visitor also reads the site's own words (ADR-0056). */
const WORDS_SENTENCES = {
  message: 'The visitor also sees the team’s own message with this outcome. You may repeat it.',
  link: 'The visitor also sees the team’s own link with this outcome. You may repeat it, and never give the visitor another link for this.',
  both: 'The visitor also sees the team’s own message and link with this outcome. You may repeat them, and never give the visitor another link for this.',
} as const;

/**
 * The output of a `handoff` call: fixed text, but for the site's own `words` while nobody was
 * available (ADR-0056), which come from its code and never from the model.
 */
export function handoffOutput(
  state: HandoffState,
  form?: { readonly name: string; readonly purpose: string },
  /** The visitor's language, kept with a form for a handle issued again after a reload. */
  locale?: string,
  words?: HandoffWords,
): string {
  const { message, link } = handoffWordsOf(words);
  const told =
    message !== undefined && link
      ? WORDS_SENTENCES.both
      : message !== undefined
        ? WORDS_SENTENCES.message
        : link
          ? WORDS_SENTENCES.link
          : undefined;
  return JSON.stringify({
    state,
    ...(form ? { form: form.name, purpose: form.purpose } : {}),
    ...(form && locale !== undefined && LOCALE.test(locale) ? { locale } : {}),
    ...(message === undefined ? {} : { message }),
    ...(link ? { link } : {}),
    note: told ? `${SENTENCES[state]} ${told}` : SENTENCES[state],
  });
}

const output = z.object({
  state: z.enum(['requested', 'sent', 'saved', 'unavailable', 'failed', 'limited', 'waiting']),
  form: z.string().optional(),
  purpose: z.enum(['handoff', 'message']).optional(),
  locale: z
    .string()
    .regex(/^[A-Za-z0-9-]{1,35}$/)
    .optional(),
  // Checked by the protocol's rules below: words that fail are dropped, the state stays.
  message: z.unknown().optional(),
  link: z.unknown().optional(),
});

const LOCALE = /^[A-Za-z0-9-]{1,35}$/;

/**
 * A stored `handoff` call's state and form, read back from its output for the history, with the
 * site's words when they pass the protocol's rules again.
 */
export function readHandoffOutput(call: Pick<StoredToolCall, 'output'>):
  | {
      readonly state: HandoffState;
      readonly form?: string;
      readonly purpose?: 'handoff' | 'message';
      readonly locale?: string;
      readonly words?: HandoffWords;
    }
  | undefined {
  if (call.output === undefined) return undefined;
  try {
    const parsed = output.safeParse(JSON.parse(call.output));
    if (!parsed.success) return undefined;
    const { state, form, purpose, locale } = parsed.data;
    const words = handoffWordsOf(parsed.data);
    const kept = words.message === undefined && words.link === undefined ? {} : { words };
    if (!form || !purpose) return { state, ...kept };
    return locale ? { state, form, purpose, locale, ...kept } : { state, form, purpose, ...kept };
  } catch {
    return undefined;
  }
}

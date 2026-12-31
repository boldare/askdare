import type { Bot, HandoffUnavailable } from '../bot/define-bot';
import { formShownNote, handoffNote, type LiveRequestFacts } from '../conversations/handoff-notes';
import type { StoredItem } from '../conversations/port';
import type { AskdareError } from '../errors';
import type { TokenService } from '../security/tokens';
import { AVAILABILITY_TIMEOUT_MS } from './availability';
import { handoffWords } from './handoff-words';

/**
 * What follows the `missed` note of a chat nobody joined, for a bot with
 * `handoff.unavailable.afterMissed` (ADR-0056, decision 4): a handoff note with the site's words and
 * the request, and the form for a message, noted as shown. Empty when there is nothing to offer.
 * A request that carried an email gets no form. The words get the request's language and no
 * identity, since a chat can turn missed without any request from the visitor, and `available` is
 * never asked. The caller holds the chat's end claim, so the site's functions run once. `message`
 * is the bot's effective one (ADR-0057): `handoff.unavailable.message` unless the console saved
 * its own.
 */
export async function missedOfferItems(
  bot: Bot,
  chat: {
    readonly conversationId: string;
    readonly target: string;
    readonly at: number;
    readonly facts: LiveRequestFacts;
  },
  tokens: TokenService,
  onError: (error: AskdareError) => void,
  message: HandoffUnavailable['message'] = bot.handoff?.unavailable?.message,
): Promise<StoredItem[]> {
  const unavailable = bot.handoff?.unavailable;
  if (!unavailable?.afterMissed) return [];
  const { facts } = chat;
  const words = await handoffWords(
    { ...unavailable, message },
    { bot: bot.id, locale: facts.locale },
    AVAILABILITY_TIMEOUT_MS,
    onError,
  );
  const form = facts.email ? undefined : unavailable.form || undefined;
  if (!form && words.message === undefined && words.link === undefined) return [];
  const request = { id: facts.id, reason: facts.reason, trigger: facts.trigger };
  if (!form) return [handoffNote('unavailable', undefined, words, request)];
  // Minted by the server, the same for every attempt at this chat's end.
  const key = await tokens.pseudonym(
    `missed-offer:${chat.conversationId}:${chat.target}:${chat.at}`,
  );
  const callId = `hm_${key.slice(0, 32)}`;
  return [
    handoffNote('requested', callId, words, request),
    formShownNote(form.name, callId, 'message', facts.locale),
  ];
}

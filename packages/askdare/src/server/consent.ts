import type { Bot } from '../bot/define-bot';
import { AskdareError } from '../errors';
import type { AccessConsent, ConsentGrant, ResumeConsent } from '../security/tokens';
import type { ChatConsentRecord } from './consent-record';
import { consentVersion } from './consent-text';

/*
 * The server's side of consent before the chat (ADR-0050, decisions 2, 3, 7 and 8): which
 * acceptance a session or a request has, and the check every route that takes something new from
 * the visitor runs right after the tokens.
 */

/** Without a conversation, a renewal passes an acceptance on for an hour after it was given. */
const RENEWAL_SECONDS = 60 * 60;

/**
 * Whether an access token's acceptance lets the session send something new: always for a bot
 * without `consent`. Otherwise it must be bound to the session's identity key, both absent
 * counting as equal, and be of the current version while `askAgain` is on.
 */
export function consentGiven(
  bot: Pick<Bot, 'consent'>,
  acceptance: AccessConsent | undefined,
  key: string | undefined,
): boolean {
  const consent = bot.consent;
  if (!consent) return true;
  if (!acceptance || acceptance.identityKey !== key) return false;
  return !consent.askAgain || acceptance.version === consentVersion(bot);
}

/** Throws `consent_required` unless `consentGiven`. Returns at once for a bot without `consent`. */
export function requireConsent(
  bot: Pick<Bot, 'consent'>,
  acceptance: AccessConsent | undefined,
  key: string | undefined,
): void {
  if (!consentGiven(bot, acceptance, key)) throw new AskdareError('consent_required');
}

/** The reports' `consent` for a bot with `consent` and `record`; undefined otherwise. */
export function consentRecord(
  bot: Pick<Bot, 'consent'>,
  grant: ConsentGrant | undefined,
): ChatConsentRecord | undefined {
  if (!bot.consent?.record || !grant) return undefined;
  return { version: grant.version, at: grant.at * 1000, locale: grant.locale, text: grant.text };
}

/** The acceptance itself, without what a token binds it to. */
const grantOf = ({ version, at, locale, text }: ConsentGrant): ConsentGrant => ({
  version,
  at,
  locale,
  text,
});

const sameGrant = (one: ConsentGrant, other: ConsentGrant): boolean =>
  one.version === other.version &&
  one.at === other.at &&
  one.locale === other.locale &&
  one.text === other.text;

/**
 * A request's acceptance (ADR-0050, decision 8): the later of the resume token's and the access
 * token's. The same acceptance in both keeps the resume token's flag. One taken from the access
 * token is not noted.
 */
export function requestAcceptance(
  resumed: ResumeConsent | undefined,
  access: ConsentGrant | undefined,
): ResumeConsent | undefined {
  if (!access) return resumed;
  if (resumed && (sameGrant(resumed, access) || resumed.at > access.at)) return resumed;
  return { ...grantOf(access), noted: false };
}

/** What `POST /session` weighs for a bot with `consent` (ADR-0050, decisions 3 and 7). */
export interface SessionConsentInput {
  /** The resume token's acceptance and its binding, when the token is resumable. */
  readonly resumed?:
    | { readonly consent: ResumeConsent; readonly identityKey: string | undefined }
    | undefined;
  /** The previous access token's acceptance, when it is the session's visitor's. */
  readonly renewed?: AccessConsent | undefined;
  /** The session's identity key. */
  readonly key: string | undefined;
  /** The server's time, in Unix seconds. */
  readonly now: number;
  /** The request's `consent`: `{ text }` to agree, `null` to withdraw. */
  readonly given: { readonly text: string } | null | undefined;
  /** The session's language, and the hash of the bot's current text in it. */
  readonly locale: string;
  readonly hash: string;
}

/**
 * The acceptance a new access token carries. Agreeing to the current text gives a new one, which
 * wins. Otherwise the later of the resumable resume token's and, for an hour after it was given,
 * the previous access token's, each only when bound to the session's key or to nobody. With
 * `askAgain`, one of another version is dropped. What is left is bound to the session's key.
 */
export function sessionAcceptance(
  bot: Pick<Bot, 'consent'>,
  input: SessionConsentInput,
): AccessConsent | undefined {
  const consent = bot.consent;
  if (!consent || input.given === null) return undefined;
  const bound = (grant: ConsentGrant): AccessConsent =>
    input.key === undefined ? grantOf(grant) : { ...grantOf(grant), identityKey: input.key };
  const version = consentVersion(bot);
  if (input.given?.text === input.hash) {
    return bound({ version, at: input.now, locale: input.locale, text: input.hash });
  }
  const belongs = (identityKey: string | undefined): boolean =>
    identityKey === undefined || identityKey === input.key;
  const { resumed, renewed } = input;
  const candidates = [
    resumed && belongs(resumed.identityKey) ? resumed.consent : undefined,
    renewed && belongs(renewed.identityKey) && input.now - renewed.at <= RENEWAL_SECONDS
      ? renewed
      : undefined,
  ].filter(
    (grant): grant is ConsentGrant =>
      grant !== undefined && (!consent.askAgain || grant.version === version),
  );
  const latest = candidates.reduce<ConsentGrant | undefined>(
    (later, grant) => (later === undefined || grant.at > later.at ? grant : later),
    undefined,
  );
  return latest && bound(latest);
}

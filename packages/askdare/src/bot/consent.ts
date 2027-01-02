/**
 * Consent before the chat (ADR-0050). Off by default: without it, nothing changes. The server
 * refuses what a visitor sends until they agreed, and records the acceptance in the conversation.
 * This is not legal advice: consent is the right basis only for a site that chose it.
 */
export interface BotConsent {
  /**
   * Who processes what the visitor writes, named once in the built-in text as its subject, such as
   * `Acme Ltd.`: 1 to 100 characters, trimmed. Without it, the text says "The operator of this
   * website", and `askdare doctor` warns.
   */
  readonly controller?: string | undefined;
  /**
   * The link to your privacy policy under the question: an https URL or a path on your app.
   * Default: `widget.disclosure.privacyUrl`, while the AI notice is on.
   */
  readonly privacyUrl?: string | undefined;
  /**
   * The name of your own text's version, such as `2026-12`: 1 to 32 letters, digits, `.`, `_` or
   * `-`, starting with a letter or digit, and never starting with `askdare-`. Required once
   * `widget.texts` replaces `consent.title`, `consent.text` or `consent.accept`. Default: the
   * built-in texts' own version.
   */
  readonly version?: string | undefined;
  /** When the chat asks: `'first-message'`, before anything the visitor sends. The default. */
  readonly when?: 'first-message' | undefined;
  /**
   * Asks again a visitor who agreed to another version, at their next message or form. With
   * `false`, any earlier version counts, and only new visitors see a new text. Default `true`.
   */
  readonly askAgain?: boolean | undefined;
  /**
   * Records each acceptance once per conversation as a note without content, and puts it in the
   * transcript, lead and handoff reports. `false` keeps the question and the refusal, and loses
   * the means to show that a visitor agreed (GDPR Art. 7(1)). Default `true`.
   */
  readonly record?: boolean | undefined;
}

/** A bot's consent settings, resolved. Internal. */
export interface ResolvedConsent {
  /** Trimmed. Undefined: the text names "The operator of this website" in the visitor's language. */
  readonly controller: string | undefined;
  /** The option's link, else the AI notice's while the notice is on. */
  readonly privacyUrl: string | undefined;
  /** The site's own version. Undefined: the built-in texts' version (`consentVersion`). */
  readonly version: string | undefined;
  readonly when: 'first-message';
  readonly askAgain: boolean;
  readonly record: boolean;
}

/** A consent version's name (ADR-0050, decision 6), the site's or a built-in one. */
export const CONSENT_VERSION: RegExp = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** What the built-in texts' versions start with, so a site's own can't be mistaken for one. */
export const BUILT_IN_VERSION_PREFIX = 'askdare-';

/** The texts a site can't replace without naming its version (ADR-0050, decision 6). */
export const VERSIONED_TEXTS: readonly string[] = [
  'consent.title',
  'consent.text',
  'consent.accept',
];

const OPTIONS = ['controller', 'privacyUrl', 'version', 'when', 'askAgain', 'record'];
const MAX_CONTROLLER = 100;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** One problem of the `consent` option, with the path below `consent`. */
export interface ConsentIssue {
  readonly path: readonly string[];
  readonly message: string;
}

/**
 * What `defineBot` refuses in `consent`. `link` is the rule of `widget.disclosure.privacyUrl`,
 * which the privacy link follows too.
 */
export function consentIssues(value: unknown, link: RegExp): ConsentIssue[] {
  if (value === undefined || typeof value === 'boolean') return [];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [{ path: [], message: 'must be true, false or an object' }];
  }
  const options = value as Readonly<Record<string, unknown>>;
  const issues: ConsentIssue[] = Object.keys(options)
    .filter((key) => !OPTIONS.includes(key))
    .map((key) => ({ path: [], message: `has an unknown key "${key}"` }));
  const { controller, privacyUrl, version, when, askAgain, record } = options;
  if (
    controller !== undefined &&
    (typeof controller !== 'string' ||
      controller.trim().length === 0 ||
      controller.trim().length > MAX_CONTROLLER ||
      CONTROL.test(controller))
  ) {
    issues.push({
      path: ['controller'],
      message: `must be 1 to ${MAX_CONTROLLER} characters with no control character`,
    });
  }
  if (privacyUrl !== undefined && (typeof privacyUrl !== 'string' || !link.test(privacyUrl))) {
    issues.push({ path: ['privacyUrl'], message: 'must be an https URL or a path like /privacy' });
  }
  if (version !== undefined) {
    if (typeof version !== 'string' || !CONSENT_VERSION.test(version)) {
      issues.push({
        path: ['version'],
        message:
          'must be 1 to 32 letters, digits, dots, underscores or dashes, starting with a letter or digit',
      });
    } else if (version.startsWith(BUILT_IN_VERSION_PREFIX)) {
      issues.push({
        path: ['version'],
        message: `must not start with ${BUILT_IN_VERSION_PREFIX}, which the built-in texts use`,
      });
    }
  }
  if (when !== undefined && when !== 'first-message') {
    issues.push({ path: ['when'], message: "must be 'first-message'" });
  }
  for (const [name, flag] of [
    ['askAgain', askAgain],
    ['record', record],
  ] as const) {
    if (flag !== undefined && typeof flag !== 'boolean') {
      issues.push({ path: [name], message: 'must be true or false' });
    }
  }
  return issues;
}

/**
 * The first of `VERSIONED_TEXTS` that `widget.texts` replaces, in the set for every language or in
 * any language's set; undefined when it replaces none.
 */
export function replacedConsentText(texts: unknown): string | undefined {
  if (typeof texts !== 'object' || texts === null) return undefined;
  const sets = Object.values(texts).some((entry) => typeof entry === 'object' && entry !== null)
    ? Object.values(texts)
    : [texts];
  for (const set of sets) {
    if (typeof set !== 'object' || set === null) continue;
    const key = VERSIONED_TEXTS.find((each) => Object.hasOwn(set, each));
    if (key !== undefined) return key;
  }
  return undefined;
}

/** The setting with its defaults; undefined when it is off (`false` or absent). */
export function resolveConsent(
  consent: boolean | BotConsent | undefined,
  disclosure: false | { readonly privacyUrl: string | undefined },
): ResolvedConsent | undefined {
  if (consent === undefined || consent === false) return undefined;
  const options: BotConsent = consent === true ? {} : consent;
  return Object.freeze({
    controller: options.controller?.trim(),
    privacyUrl: options.privacyUrl ?? (disclosure === false ? undefined : disclosure.privacyUrl),
    version: options.version,
    when: 'first-message',
    askAgain: options.askAgain ?? true,
    record: options.record ?? true,
  });
}

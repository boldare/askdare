import type { ChatHandoffReport, HandoffTransport } from '@boldare/askdare/next';
import {
  commonFailure,
  discard,
  errorCode,
  type Failure,
  isFailure,
  postJson,
  statusText,
} from './request';
import { ticketJson } from './ticket';
import { tokenCache, ZENDESK_SCOPE } from './token';
import { ZendeskHandoffError } from './zendesk-error';

export interface ZendeskHandoffOptions {
  /** Your Zendesk subdomain: `acme` for acme.zendesk.com. */
  readonly subdomain: string;
  /** The ID of a confidential OAuth client, from your app's environment. */
  readonly clientId: string;
  /** The OAuth client's secret, from your app's environment. */
  readonly clientSecret: string;
  /** The group the tickets go to. Without it, Zendesk's own rules assign them. */
  readonly groupId?: number | undefined;
  /** The tickets' tags, before the reason. Default `['askdare']`. */
  readonly tags?: readonly string[] | undefined;
}

/** How long a handoff and its requests may take. Tests pass smaller values. */
export interface ZendeskTimings {
  /** Everything, retry included, within core's ten seconds. */
  readonly budgetMs: number;
  /** One request. */
  readonly timeoutMs: number;
  /** The wait before a retry, when Zendesk doesn't name one. */
  readonly retryDelayMs: number;
  /** A retry with less time left would only add a duplicate. */
  readonly minRetryMs: number;
}

const TIMINGS: ZendeskTimings = {
  budgetMs: 9000,
  timeoutMs: 4000,
  retryDelayMs: 500,
  minRetryMs: 1000,
};
const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{0,62}$/i;
const PREFIX = '[askdare] zendeskHandoff:';
const WHAT = 'the ticket';

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function parseSubdomain(subdomain: unknown): string {
  if (typeof subdomain === 'string' && subdomain.includes('.')) {
    throw new TypeError(
      `${PREFIX} \`subdomain\` takes the subdomain only, such as \`acme\` for acme.zendesk.com.`,
    );
  }
  if (typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain)) {
    throw new TypeError(
      `${PREFIX} \`subdomain\` must be letters, digits and hyphens, such as \`acme\`.`,
    );
  }
  return subdomain.toLowerCase();
}

function parseCredential(name: string, value: unknown): string {
  if (typeof value !== 'string' || value === '' || /[\r\n\p{Zl}\p{Zp}]/u.test(value)) {
    throw new TypeError(`${PREFIX} \`${name}\` must be a non-empty string on one line.`);
  }
  return value;
}

function parseGroupId(groupId: unknown): number | undefined {
  if (groupId === undefined) return undefined;
  if (typeof groupId !== 'number' || !Number.isSafeInteger(groupId) || groupId < 1) {
    throw new TypeError(`${PREFIX} \`groupId\` must be a positive whole number.`);
  }
  return groupId;
}

function parseTags(tags: unknown): readonly string[] {
  if (tags === undefined) return ['askdare'];
  if (
    !Array.isArray(tags) ||
    tags.some((tag) => typeof tag !== 'string' || tag === '' || /[\s,]/.test(tag))
  ) {
    throw new TypeError(
      `${PREFIX} \`tags\` must be a list of non-empty tags without spaces or commas.`,
    );
  }
  return [...tags];
}

async function refusal(
  response: Response,
  cachedToken: boolean,
  groupSet: boolean,
): Promise<Failure> {
  const code = await errorCode(response);
  const status = statusText(response.status, code);
  switch (response.status) {
    case 401:
      return {
        error: new ZendeskHandoffError(
          `Zendesk refused the access token ${status}. Check that the OAuth client's agent is active and keeps its role.`,
        ),
        // A token from an earlier handoff may have been revoked: exchange again, at once.
        ...(cachedToken ? { retryAfterMs: 0 } : {}),
      };
    case 403:
      return {
        error: new ZendeskHandoffError(
          `Zendesk refused ${WHAT} ${status}. Check that the OAuth client allows ${ZENDESK_SCOPE} and that its agent's role can create tickets.`,
        ),
      };
    case 404:
      return {
        error: new ZendeskHandoffError(`Zendesk answered 404 to ${WHAT}. Check subdomain.`),
      };
    case 422:
      // An expired or locked account answers 422 too, so groupId is a suspect only when it is set.
      return {
        error: new ZendeskHandoffError(
          `Zendesk refused ${WHAT} ${status}. Check ${groupSet ? 'groupId, ' : ''}the ticket's fields and the account's state.`,
        ),
      };
    default:
      return {
        error: new ZendeskHandoffError(
          code === 'IdempotentRequestError'
            ? `Zendesk refused ${WHAT} ${status}: it saw this handoff's ID before, with a different ticket.`
            : `Zendesk refused ${WHAT} ${status}.`,
        ),
      };
  }
}

/** `zendeskHandoff` with its timings as a parameter, for the tests. */
export function createZendeskHandoff(
  options: ZendeskHandoffOptions,
  timings: ZendeskTimings,
): ((report: ChatHandoffReport) => Promise<void>) & Required<Pick<HandoffTransport, 'diagnose'>> {
  const origin = `https://${parseSubdomain(options.subdomain)}.zendesk.com`;
  const clientId = parseCredential('clientId', options.clientId);
  const clientSecret = parseCredential('clientSecret', options.clientSecret);
  const groupId = parseGroupId(options.groupId);
  const tags = parseTags(options.tags);
  const tokens = tokenCache(origin, clientId, clientSecret, timings.retryDelayMs);

  const deliver = async (report: ChatHandoffReport): Promise<void> => {
    const deadline = Date.now() + timings.budgetMs;
    const body = ticketJson(report, { tags, groupId });

    function timeout(): number {
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new ZendeskHandoffError(
          `Zendesk did not take the handoff within ${timings.budgetMs} ms.`,
        );
      }
      return Math.min(timings.timeoutMs, left);
    }

    async function attempt(): Promise<Failure | undefined> {
      const token = await tokens.get(timeout());
      if (isFailure(token)) return token;
      const response = await postJson(
        `${origin}/api/v2/tickets`,
        { authorization: `Bearer ${token.value}`, 'idempotency-key': report.id },
        body,
        timeout(),
        WHAT,
        timings.retryDelayMs,
      );
      if (isFailure(response)) return response;
      // Any 2xx is the ticket, a repeat that Zendesk answers from its idempotency cache included.
      if (response.ok) {
        await discard(response);
        return undefined;
      }
      const common = await commonFailure(response, WHAT, timings.retryDelayMs);
      if (common) return common;
      if (response.status === 401) tokens.drop(token.value);
      return refusal(response, token.cached, groupId !== undefined);
    }

    let retried = false;
    for (;;) {
      const failure = await attempt();
      if (failure === undefined) return;
      const pause = failure.retryAfterMs;
      if (retried || pause === undefined || deadline - Date.now() < pause + timings.minRetryMs) {
        throw failure.error;
      }
      retried = true;
      if (pause > 0) await wait(pause);
    }
  };

  // What `askdare doctor` asks Zendesk: a token, which only the right subdomain, credentials and
  // scope get. It creates no ticket, and the scope can't read groups, so `groupId` isn't checked.
  const diagnose: HandoffTransport['diagnose'] = async () => {
    const token = await tokens.renew(timings.timeoutMs);
    if (!isFailure(token)) {
      return [
        {
          status: 'ok',
          title: `Zendesk gives the OAuth client a token with the scope ${ZENDESK_SCOPE}.`,
        },
      ];
    }
    // Only an outage or a rate limit is worth another try: the rest is the setup.
    const passing = token.retryAfterMs !== undefined;
    return [{ status: passing ? 'warn' : 'fail', title: token.error.message }];
  };

  return Object.assign(deliver, { diagnose });
}

/**
 * A handoff transport that creates a Zendesk ticket per report, with the visitor as requester
 * and the report in a private note. It signs in with OAuth client credentials. A network error,
 * a `429` or a `5xx` gets one retry within the handoff's ten seconds, under the same
 * `Idempotency-Key`. Throws when no ticket was created. `askdare doctor` checks the subdomain, the
 * client and its scope through its `diagnose`.
 */
export function zendeskHandoff(
  options: ZendeskHandoffOptions,
): ((report: ChatHandoffReport) => Promise<void>) & Required<Pick<HandoffTransport, 'diagnose'>> {
  return createZendeskHandoff(options, TIMINGS);
}

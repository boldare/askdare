import { type ModelProvider, modelProvider } from './model-provider';
import {
  isOpenRouterRouter,
  listedOpenRouterModel,
  refusedOpenRouterModel,
} from './open-router-models';
import {
  type Classification,
  openResponses,
  type ProfileCapabilities,
  type ProfileModel,
  type UpstreamFailure,
} from './profile';

/** How one model behaves on OpenRouter. Copy a verified model's entry from the docs. */
export interface OpenRouterModel {
  /**
   * When the model may offer reply options, for a bot with `widget.replies: 'suggest'`: `after` its
   * answer (the default), `before` it, for a model that drops the call otherwise, or `off`.
   */
  readonly replies?: 'after' | 'before' | 'off';
  /**
   * Asks for prompt caching with top-level `cache_control`, which Claude models need. Default
   * `false`: other models cache by themselves, or not at all.
   */
  readonly promptCache?: boolean;
  /** Whether the model follows a JSON schema, so `eval.grader` may use it. Default `false`. */
  readonly structuredOutputs?: boolean;
}

/** Which upstream providers OpenRouter may send a conversation to. Strict by default. */
export interface OpenRouterRouting {
  /**
   * Only upstreams with zero data retention. Default `true`. Some of them still keep content that
   * their safety checks flag: see the docs on model providers.
   */
  readonly zdr?: boolean;
  /** `deny` (the default) skips upstreams that may store prompts or train on them. */
  readonly dataCollection?: 'deny' | 'allow';
}

export interface OpenRouterOptions {
  /** Default `process.env.OPENROUTER_API_KEY`, read on the first request. */
  readonly apiKey?: string;
  /**
   * Default `https://openrouter.ai/api/v1`. `https://eu.openrouter.ai/api/v1` keeps processing in
   * the EU, on OpenRouter's Business and Enterprise plans.
   */
  readonly baseURL?: string;
  /**
   * How each model behaves, by its OpenRouter ID. A bot's model that isn't here runs with the
   * defaults, and `createChatHandler` warns once.
   */
  readonly models?: Readonly<Record<string, OpenRouterModel>>;
  readonly routing?: OpenRouterRouting;
  /**
   * Names your app to OpenRouter, which gives it a public page on openrouter.ai. Off unless set.
   */
  readonly attribution?: { readonly url: string; readonly title?: string };
}

const BASE_URL = 'https://openrouter.ai/api/v1';

/**
 * What rests on OpenRouter's docs and on spike S6b until the live run of ADR-0042 confirms it. Each
 * line is one assumption: change it here, and the startup checks, requests and tests follow.
 */
export const OPENROUTER_CAPABILITIES: ProfileCapabilities = {
  // Pending (`settings` probe). OpenRouter documents both `model.reasoning.effort` and
  // `model.verbosity`; list the ones that change something.
  modelSettings: [],
  // Pending: an image and a PDF have to be read before bots may take attachments here.
  inlineFiles: false,
};

/**
 * Pending (`replay` probe): whether encrypted reasoning comes back without asking. Every upstream
 * S6b tried accepted the field, and leaving it out where it is needed would lose the reasoning
 * between steps. An empty list stops sending it.
 */
export const OPENROUTER_INCLUDE: readonly string[] = ['reasoning.encrypted_content'];

/** `error_type` values that mean the conversation no longer fits. */
const TOO_LONG_TYPES: ReadonlySet<string> = new Set([
  'context_length_exceeded',
  'token_limit_exceeded',
]);

/*
 * An error's message is matched only where the status and type leave the meaning open, only in its
 * first characters, and from its start where the wording is known: the rest can quote a visitor.
 */

/** The longest part of a message that is matched. */
const MATCHED_CHARS = 300;

/** The same in words: "maximum context length is 200000 tokens" (S6b), "prompt is too long: 9 tokens". */
const TOO_LONG_MESSAGE =
  /maximum context length (?:is|of) \d|context[ _]length[ _]exceeded|^(?:your )?input exceeds the (?:model's )?(?:maximum )?context (?:window|length)\b|^prompt is too long\b/i;

/** S6b's answer for a model OpenRouter doesn't have: 400 "… is not a valid model ID". */
const UNKNOWN_MODEL = /^\S+ is not a valid model ID\b/i;

/** No upstream is left for the request's `provider` preferences ("No endpoints found …"), as 404. */
const NO_UPSTREAM = /^no (?:allowed |available )?(?:model )?(?:endpoints?|providers?)\b/i;

/**
 * The same as 503, which is also what an overload answers, so the message has to name the routing:
 * "There is no available model provider that meets your routing requirements".
 */
const UNMET_ROUTING =
  /^(?:there is )?no (?:allowed |available )?(?:model )?(?:endpoints?|providers?)\b[^"]*\b(?:routing requirements|data policy)\b/i;

/** A guardrail's block, as its docs word it; budgets and the key's rights answer 403 too. */
const GUARDRAIL_BLOCK = /^(?:request blocked(?: by content filter)?:|blocked PII detected:)/i;

/** The limit that passes by itself: requests in flight reserve the balance. */
const IN_FLIGHT = 'openrouter_in_flight_budget';

const temporary: Classification = { kind: 'temporary' };
const configuration = (advice: string): Classification => ({ kind: 'configuration', advice });

/**
 * What an OpenRouter error means (ADR-0042, decision 5). The status and `error_type` decide; the
 * message only where neither says enough. Pending: S6b recorded the shapes of an unknown model, a
 * bad key and an overflow before `error_type` was documented, and 402, 403, 429 and 503 rest on the
 * docs (https://openrouter.ai/docs/api_reference/errors-and-debugging, checked 2026-12-24).
 */
export function classifyOpenRouter(failure: UpstreamFailure): Classification {
  const { status, type } = failure;
  const message = failure.message.slice(0, MATCHED_CHARS);
  if (status !== undefined && status >= 300 && status < 400) {
    return configuration(
      "OpenRouter's address answered with a redirect, which askdare doesn't follow: it would send the conversation somewhere else. Check baseURL in openRouter().",
    );
  }
  if (status === 403 && (failure.contentBlocked || GUARDRAIL_BLOCK.test(message))) {
    return blocked;
  }
  if (type === 'content_policy_violation' || type === 'refusal') return temporary;
  // First, since the message of an overflow may come with any 4xx code.
  if ((type !== undefined && TOO_LONG_TYPES.has(type)) || TOO_LONG_MESSAGE.test(message)) {
    if (status === undefined || status === 400 || status === 413) return { kind: 'too_long' };
  }
  if (status === 401 || type === 'authentication') {
    return configuration(
      'OpenRouter rejected the API key. Check OPENROUTER_API_KEY, and that the key is not disabled or expired.',
    );
  }
  if (status === 402 || type === 'payment_required') {
    if (failure.limitSource === IN_FLIGHT) return temporary;
    return configuration(
      'OpenRouter refused the payment: the account is out of credits, or the key or a budget reached its limit. Add credits or raise the limit at https://openrouter.ai/settings.',
    );
  }
  if (status === 403 || type === 'permission_denied' || failure.code === 'permission_denied') {
    return configuration(
      "OpenRouter refused the request (403): the key, a budget or a guardrail doesn't allow it. Check the key's limits and the guardrails at https://openrouter.ai/settings.",
    );
  }
  if (status === 404 || type === 'not_found') {
    return NO_UPSTREAM.test(message) ? noUpstream : unknownModel;
  }
  if (status === 503 || type === 'provider_overloaded')
    return UNMET_ROUTING.test(message) ? noUpstream : overloaded;
  if (status !== undefined && status !== 400 && status !== 422) return temporary;
  if (UNKNOWN_MODEL.test(message)) return unknownModel;
  if (failure.field !== undefined) {
    return configuration(
      `OpenRouter refused the request field ${failure.field}, which askdare sent. Update @boldare/askdare, or report it with the model's ID.`,
    );
  }
  // An item of `input` in a form it doesn't take: every later message sends the same item again.
  if (failure.type === 'invalid_prompt' || failure.code === 'invalid_prompt') {
    return configuration(
      "OpenRouter refused the conversation as askdare sent it (invalid_prompt), and will refuse it again. Update @boldare/askdare, or report it with the model's ID and what the conversation held: tool calls, files, or answers from before a switch from OpenAI.",
    );
  }
  return temporary;
}

const unknownModel = configuration(
  "OpenRouter doesn't have the bot's model. Check the model in defineBot against https://openrouter.ai/models.",
);

const noUpstream = configuration(
  "No upstream provider of the bot's model meets openRouter's routing. Pick another model, or relax routing (zdr, dataCollection) if your privacy notice allows it.",
);

/** Without the routing's name in it, a 503 passes by itself; one that doesn't has another cause. */
const overloaded: Classification = {
  kind: 'temporary',
  advice:
    'If it keeps happening, no upstream provider of the model may meet the routing (zdr, dataCollection).',
};

const blocked: Classification = {
  kind: 'blocked',
  advice:
    'A guardrail of the OpenRouter account blocked the content: a prompt injection or content filter.',
};

/** No single model call costs more, in US dollars; a higher figure is a broken answer. */
const MAX_CALL_COST = 1_000;

/**
 * What OpenRouter charged for a response, from `usage.cost` in US dollars. Undefined for a request
 * on the app's own upstream key (`is_byok`), whose figure leaves out the upstream's bill.
 */
export function openRouterCost(usage: unknown): number | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined;
  const { cost, is_byok: ownKey } = usage as { cost?: unknown; is_byok?: unknown };
  if (ownKey === true) return undefined;
  return typeof cost === 'number' && cost >= 0 && cost <= MAX_CALL_COST ? cost : undefined;
}

function invalid(option: string, problem: string): TypeError {
  return new TypeError(`[askdare] openRouter(): ${option} ${problem}.`);
}

/** An unknown key is a typo that would silently leave a default in force. */
function knownKeys(value: object, keys: readonly string[], option: string): void {
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra !== undefined) {
    throw invalid(`${option}${extra}`, `is not an option; use ${keys.join(', ')}`);
  }
}

function parseUrl(value: unknown): URL | undefined {
  try {
    return typeof value === 'string' ? new URL(value) : undefined;
  } catch {
    return undefined;
  }
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/;

/** The address the key and every conversation go to: https, or this machine. */
function checkedBaseURL(value: string): string {
  const url = parseUrl(value);
  const safe =
    url?.protocol === 'https:' || (url?.protocol === 'http:' && LOOPBACK.test(url.hostname));
  if (!url || !safe || url.username !== '' || url.password !== '' || url.search !== '') {
    throw invalid('baseURL', `must be an https URL such as ${BASE_URL}`);
  }
  return value.replace(/\/+$/, '');
}

function checkedModels(
  models: Readonly<Record<string, OpenRouterModel>>,
): Map<string, Partial<ProfileModel>> {
  const checked = new Map<string, Partial<ProfileModel>>();
  for (const [id, entry] of Object.entries(models)) {
    const name = `models["${id}"]`;
    if (typeof entry !== 'object' || entry === null) throw invalid(name, 'must be an object');
    knownKeys(entry, ['replies', 'promptCache', 'structuredOutputs'], `${name}.`);
    const { replies, promptCache, structuredOutputs } = entry;
    if (replies !== undefined && !['after', 'before', 'off'].includes(replies)) {
      throw invalid(`${name}.replies`, "must be 'after', 'before' or 'off'");
    }
    for (const [key, value] of Object.entries({ promptCache, structuredOutputs })) {
      if (value !== undefined && typeof value !== 'boolean') {
        throw invalid(`${name}.${key}`, 'must be true or false');
      }
    }
    checked.set(id, {
      ...(replies === undefined ? {} : { replies }),
      ...(promptCache === undefined ? {} : { promptCache }),
      ...(structuredOutputs === undefined ? {} : { structuredOutputs }),
    });
  }
  return checked;
}

function attributionHeaders(
  attribution: OpenRouterOptions['attribution'],
): Readonly<Record<string, string>> {
  if (attribution === undefined) return {};
  const { url, title } = attribution;
  const parsed = parseUrl(url);
  if (parsed?.protocol !== 'https:' && parsed?.protocol !== 'http:') {
    throw invalid('attribution.url', "must be your site's URL");
  }
  // Header values are Latin-1 at most; anything else would make every request throw.
  if (title !== undefined && !/^[\x20-\x7e]{1,100}$/.test(title)) {
    throw invalid('attribution.title', 'must be 1 to 100 ASCII characters');
  }
  return {
    'HTTP-Referer': parsed.href,
    ...(title === undefined ? {} : { 'X-OpenRouter-Title': title }),
  };
}

/**
 * Runs the handler's bots on OpenRouter instead of OpenAI (ADR-0042):
 *
 * ```ts
 * createChatHandler({
 *   bots,
 *   conversations: postgresConversations(),
 *   provider: openRouter({ models: { '<model ID>': { promptCache: true } } }),
 * });
 * ```
 *
 * It needs a conversation store of your own, and `createChatHandler` refuses bots that use what
 * only OpenAI has. By default, conversations go only to upstream providers that neither keep them
 * nor train on them. See docs/providers.md.
 */
export function openRouter(options: OpenRouterOptions = {}): ModelProvider {
  return openRouterWith(OPENROUTER_CAPABILITIES, options);
}

/** `openRouter()` with other capabilities, so tests cover what the live run may turn on. */
export function openRouterWith(
  capabilities: ProfileCapabilities,
  options: OpenRouterOptions = {},
): ModelProvider {
  knownKeys(options, ['apiKey', 'baseURL', 'models', 'routing', 'attribution'], '');
  const { zdr = true, dataCollection = 'deny' } = options.routing ?? {};
  knownKeys(options.routing ?? {}, ['zdr', 'dataCollection'], 'routing.');
  if (typeof zdr !== 'boolean') throw invalid('routing.zdr', 'must be true or false');
  if (dataCollection !== 'deny' && dataCollection !== 'allow') {
    throw invalid('routing.dataCollection', "must be 'deny' or 'allow'");
  }
  const routing = { zdr, data_collection: dataCollection };
  return modelProvider({
    apiKey: options.apiKey,
    profile: openResponses({
      id: 'openrouter',
      label: 'OpenRouter',
      keyVariable: 'OPENROUTER_API_KEY',
      baseURL: checkedBaseURL(options.baseURL ?? BASE_URL),
      headers: attributionHeaders(options.attribution),
      capabilities,
      models: checkedModels(options.models ?? {}),
      refusedModel: refusedOpenRouterModel,
      listedModel: listedOpenRouterModel,
      isRouter: isOpenRouterRouter,
      turnFields: (model) => ({
        provider: routing,
        ...(OPENROUTER_INCLUDE.length > 0 ? { include: [...OPENROUTER_INCLUDE] } : {}),
        ...(model.promptCache ? { cache_control: { type: 'ephemeral' } } : {}),
      }),
      // Only upstreams that take the schema (ADR-0042, decision 8). Turns don't ask for it: the
      // Claude endpoints don't list `parallel_tool_calls`.
      graderFields: () => ({ provider: { ...routing, require_parameters: true } }),
      classify: classifyOpenRouter,
      costUsd: openRouterCost,
    }),
  });
}

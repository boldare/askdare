import type { Bot } from '../bot/define-bot';
import type { ModelGateway } from '../gateway';
import { createOpenAIGateway } from '../openai/gateway';
import { createProfileGateway } from '../openai/profiles/gateway';
import {
  handleOrUndefined,
  type ModelProvider,
  type ResolvedHandle,
} from '../openai/profiles/model-provider';
import {
  checkBotOnProvider,
  type ProviderSetup,
  unconfiguredModels,
} from '../openai/profiles/startup';
import { GatewayUnavailableError } from '../server/gateway-unavailable';

/** The resolver gets no signal, so askdare bounds it. */
export const RESOLVER_TIMEOUT_MS = 10_000;

/** A function that picks a bot's provider and key (ADR-0047, decision 5). */
export type ProviderResolver = (context: {
  readonly botId: string;
}) => ModelProvider | Promise<ModelProvider>;

export interface BotGatewaysOptions {
  /** A handle checked at startup, a resolver, or undefined for OpenAI with `OPENAI_API_KEY`. */
  readonly provider: ResolvedHandle | ProviderResolver | undefined;
  readonly openaiApiKey: string | undefined;
  /** What a resolved provider's check of a bot reads, as at startup. Called on the first check. */
  readonly setup: () => ProviderSetup;
}

export interface BotGateways {
  /** The gateway of a registered bot, never of an ID a request named. */
  gatewayFor(bot: Bot): Promise<ModelGateway>;
  /** Deletes OpenAI Files, handler-wide: never through a resolver (ADR-0047, decision 5). */
  openaiFiles(): Pick<ModelGateway, 'deleteFiles'>;
}

/** With a provider, attachments were never sent to OpenAI Files here, and earlier ones expire. */
const NO_OPENAI_FILES: Pick<ModelGateway, 'deleteFiles'> = { deleteFiles: async () => {} };

const prefix = /^\[askdare\] /;

function missingVariable(resolved: ResolvedHandle): GatewayUnavailableError {
  const { keyVariable, kind, label } = resolved;
  return new GatewayUnavailableError(`${keyVariable} is not configured.`, {
    status: 'fail',
    title: `${keyVariable} is not set where the app runs.`,
    fix:
      kind === 'profile'
        ? `Add a key of your ${label} account to the app's environment.`
        : "Add the key of the bot's OpenAI project to the app's environment.",
  });
}

/** The key a gateway uses: the one given, and only that, or the variable's when none was given. */
function keyOf(resolved: ResolvedHandle, bot: Bot): string {
  if (!resolved.keyGiven) {
    const key = process.env[resolved.keyVariable];
    if (!key) throw missingVariable(resolved);
    return key;
  }
  const { apiKey } = resolved;
  if (typeof apiKey === 'string' && apiKey !== '') return apiKey;
  const factory = resolved.kind === 'profile' ? resolved.profile.factory : 'openai';
  return unavailable(
    `[askdare] Bot "${bot.id}": the apiKey given to ${factory}() is empty.`,
    `The apiKey given to ${factory}() is empty.`,
    `Check what the app passes to ${factory}() for this bot: a key lookup that found nothing gives undefined.`,
  );
}

function unavailable(cause: string, title: string, fix: string): never {
  throw new GatewayUnavailableError(cause, { status: 'fail', title, fix });
}

function createGateway(resolved: ResolvedHandle, bot: Bot): ModelGateway {
  const apiKey = keyOf(resolved, bot);
  if (resolved.kind === 'profile') {
    return createProfileGateway({ profile: resolved.profile, apiKey, givenKey: resolved.keyGiven });
  }
  return createOpenAIGateway({
    apiKey,
    ...(resolved.baseURL === undefined ? {} : { baseURL: resolved.baseURL }),
    givenKey: resolved.keyGiven,
    refuseRedirects: true,
  });
}

const TIMEOUT = Symbol('timeout');

/** The resolver's answer for a bot: nothing of what it threw or returned leaves this function. */
async function resolve(
  resolver: ProviderResolver,
  bot: Bot,
): Promise<{ readonly handle: object; readonly resolved: ResolvedHandle }> {
  const context = Object.freeze({ botId: bot.id });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMEOUT>((done) => {
    timer = setTimeout(() => done(TIMEOUT), RESOLVER_TIMEOUT_MS);
  });
  const fail = (what: string, fix: string): never =>
    unavailable(
      `[askdare] The provider resolver ${what} for bot "${bot.id}".`,
      `The provider resolver ${what} for this bot.`,
      fix,
    );
  let returned: unknown;
  try {
    // A synchronous throw rejects it too.
    const call = new Promise<unknown>((done) => done(resolver(context)));
    // It may still reject after the deadline, with nobody waiting for it.
    call.catch(() => undefined);
    returned = await Promise.race([call, deadline]);
  } catch {
    return fail(
      'failed',
      "Check the function given as provider in createChatHandler. askdare doesn't log its error, which could hold a key.",
    );
  } finally {
    clearTimeout(timer);
  }
  if (returned === TIMEOUT) {
    return fail(
      `took longer than ${RESOLVER_TIMEOUT_MS / 1000} s`,
      'Make the function given as provider answer sooner, for example by caching its lookups.',
    );
  }
  if (returned === undefined) {
    return fail(
      'returned no provider',
      'Return a provider for every bot, such as openai() or openRouter(). A bot without one is never moved to another account.',
    );
  }
  const resolved = handleOrUndefined(returned);
  if (!resolved) {
    return fail(
      'returned something other than a provider',
      'Return a provider made by openai() or openRouter(), imported from @boldare/askdare/next.',
    );
  }
  return { handle: returned as object, resolved };
}

/**
 * The gateway of each bot (ADR-0047, decision 5). Without a provider or with one handle, one
 * gateway, created on first use. With a resolver, the resolver runs for every operation, and
 * the gateway and each bot's check are kept per handle it returned.
 */
export function botGateways(options: BotGatewaysOptions): BotGateways {
  const { provider } = options;
  if (provider === undefined) {
    let gateway: ModelGateway | undefined;
    const openai = (): ModelGateway => {
      if (gateway) return gateway;
      const apiKey = options.openaiApiKey ?? process.env['OPENAI_API_KEY'];
      if (!apiKey) throw missingVariable(OPENAI_DEFAULT);
      gateway = createOpenAIGateway({ apiKey });
      return gateway;
    };
    return { gatewayFor: async () => openai(), openaiFiles: openai };
  }
  if (typeof provider !== 'function') {
    let gateway: ModelGateway | undefined;
    return {
      gatewayFor: async (bot) => (gateway ??= createGateway(provider, bot)),
      openaiFiles: () => NO_OPENAI_FILES,
    };
  }

  const gateways = new WeakMap<object, ModelGateway>();
  /** Per handle, each bot checked on it: undefined when it passed, its failure otherwise. */
  const checked = new WeakMap<object, Map<string, GatewayUnavailableError | undefined>>();

  const check = (handle: object, resolved: ResolvedHandle, bot: Bot): void => {
    let bots = checked.get(handle);
    if (!bots) {
      bots = new Map();
      checked.set(handle, bots);
    }
    if (bots.has(bot.id)) {
      const failure = bots.get(bot.id);
      if (failure) throw failure;
      return;
    }
    let failure: GatewayUnavailableError | undefined;
    if (resolved.kind === 'profile') {
      try {
        checkBotOnProvider(bot, resolved.profile, options.setup());
        const unconfigured = unconfiguredModels([bot], resolved.profile);
        if (unconfigured !== undefined) console.warn(`[askdare] ${unconfigured}`);
      } catch (error) {
        // askdare's own words about the bot's setup: they name no key.
        const message =
          error instanceof TypeError
            ? error.message
            : `[askdare] Bot "${bot.id}" could not be checked on ${resolved.label}.`;
        failure = new GatewayUnavailableError(message, {
          status: 'fail',
          title: `This bot can't run on ${resolved.label}.`,
          fix: message.replace(prefix, ''),
        });
      }
    }
    bots.set(bot.id, failure);
    if (failure) throw failure;
  };

  return {
    async gatewayFor(bot) {
      const { handle, resolved } = await resolve(provider, bot);
      check(handle, resolved, bot);
      let gateway = gateways.get(handle);
      if (!gateway) {
        const created = createGateway(resolved, bot);
        const picked = {
          status: 'ok' as const,
          title: `The provider resolver picks ${resolved.label} for this bot.`,
        };
        gateway = {
          ...created,
          diagnose: async (request) => [picked, ...(await created.diagnose(request))],
        };
        gateways.set(handle, gateway);
      }
      return gateway;
    },
    openaiFiles: () => NO_OPENAI_FILES,
  };
}

/** The handler's OpenAI without `provider`, for the words of a missing key. */
const OPENAI_DEFAULT: ResolvedHandle = {
  kind: 'openai',
  label: 'OpenAI',
  keyVariable: 'OPENAI_API_KEY',
  apiKey: undefined,
  keyGiven: false,
  baseURL: undefined,
};

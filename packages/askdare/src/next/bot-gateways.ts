import type { Bot } from '../bot/define-bot';
import {
  botModelSchema,
  describeModelSettings,
  type ModelSettings,
  modelId,
  modelSettings,
} from '../bot/model-settings';
import type {
  DiagnoseRequest,
  FallbackTarget,
  ModelGateway,
  TranscriptionRequest,
} from '../gateway';
import { checkBotOnAdapter } from '../model/adapter-checks';
import { adapterGateway } from '../model/adapter-gateway';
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
import type { DoctorCheck } from '../protocol/doctor';
import { changingInstructionsChecks } from '../server/changing-instructions';
import { GatewayUnavailableError } from '../server/gateway-unavailable';
import type { CheckedServices, ServiceEntry, ServiceName } from './services';

/** The resolver gets no signal, so askdare bounds it. */
export const RESOLVER_TIMEOUT_MS = 10_000;

/** A function that picks a bot's provider and key (ADR-0047, decision 5). */
export type ProviderResolver = (context: {
  readonly botId: string;
}) => ModelProvider | Promise<ModelProvider>;

/**
 * The app's function that names a bot's fallback model, or undefined for none (ADR-0047, decision
 * 10). askdare checks what it returns.
 */
export type FallbackResolver = (context: { readonly botId: string }) => unknown;

export interface BotGatewaysOptions {
  /** A handle checked at startup, a resolver, or undefined for OpenAI with `OPENAI_API_KEY`. */
  readonly provider: ResolvedHandle | ProviderResolver | undefined;
  readonly openaiApiKey: string | undefined;
  /** What a resolved provider's check of a bot reads, as at startup. Called on the first check. */
  readonly setup: () => ProviderSetup;
  /** Who transcribes and moderates for every bot that uses it (ADR-0047, decision 6). */
  readonly services?: CheckedServices | undefined;
  /** The app's `fallback` function (ADR-0047, decision 10). */
  readonly fallback?: FallbackResolver | undefined;
}

export interface BotGateways {
  /** The gateway of a registered bot, never of an ID a request named. */
  gatewayFor(bot: Bot): Promise<ModelGateway>;
  /** Deletes OpenAI Files, handler-wide: never through a resolver (ADR-0047, decision 5). */
  openaiFiles(): Pick<ModelGateway, 'deleteFiles'>;
  /**
   * The bot's fallback model, checked on its provider, or undefined for a bot without one. Throws
   * a `GatewayUnavailableError` when it can't be had. Never cached: the function runs every time.
   */
  fallbackFor(bot: Bot): Promise<FallbackTarget | undefined>;
}

/** The gateways of the bots' own providers, before their fallbacks. */
type OwnGateways = Omit<BotGateways, 'fallbackFor'>;

/** With a provider, attachments were never sent to OpenAI Files here, and earlier ones expire. */
const NO_OPENAI_FILES: Pick<ModelGateway, 'deleteFiles'> = { deleteFiles: async () => {} };

const prefix = /^\[askdare\] /;

/** Where a handle came from besides `provider`: an entry of `services`, or `fallback`. */
type HandleOption = ServiceName | 'fallback';

/** The option a handle came from: `provider`, the entry of `services` it serves, or `fallback`. */
const optionOf = (option: HandleOption | undefined): string =>
  option === undefined ? 'provider' : option === 'fallback' ? option : `services.${option}`;

/** A handle whose gateway reads a key: any but an adapter's, which keeps its own. */
type KeyedHandle = Exclude<ResolvedHandle, { readonly kind: 'adapter' }>;

function missingVariable(resolved: KeyedHandle): GatewayUnavailableError {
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

/**
 * A handle without a key in `services` or `fallback`: it reads its variable, such as
 * `OPENAI_API_KEY`, never the bot's key.
 */
function missingOptionVariable(
  resolved: KeyedHandle,
  option: HandleOption,
  bot: Bot,
): GatewayUnavailableError {
  const name = optionOf(option);
  const { keyVariable } = resolved;
  const factory = resolved.kind === 'profile' ? resolved.profile.factory : 'openai';
  const key =
    resolved.kind === 'profile' ? `a key of your ${resolved.label} account` : 'an OpenAI key';
  return new GatewayUnavailableError(
    `[askdare] Bot "${bot.id}": ${name} is ${factory}() without an apiKey, and ${keyVariable} is not set.`,
    {
      status: 'fail',
      title: `${keyVariable}, which ${name} reads, is not set where the app runs.`,
      fix: `Add ${key} to the app's environment, or pass one to ${factory}({ apiKey }) in ${name}.`,
    },
  );
}

/** The key a gateway uses: the one given, and only that, or the variable's when none was given. */
function keyOf(resolved: KeyedHandle, bot: Bot, option: HandleOption | undefined): string {
  if (!resolved.keyGiven) {
    const key = process.env[resolved.keyVariable];
    if (key) return key;
    throw option === undefined
      ? missingVariable(resolved)
      : missingOptionVariable(resolved, option, bot);
  }
  const { apiKey } = resolved;
  if (typeof apiKey === 'string' && apiKey !== '') return apiKey;
  const factory = resolved.kind === 'profile' ? resolved.profile.factory : 'openai';
  const given = option === undefined ? `${factory}()` : `${factory}() in ${optionOf(option)}`;
  return unavailable(
    `[askdare] Bot "${bot.id}": the apiKey given to ${given} is empty.`,
    `The apiKey given to ${given} is empty.`,
    `Check what the app passes to ${given} for this bot: a key lookup that found nothing gives undefined.`,
  );
}

function unavailable(cause: string, title: string, fix: string): never {
  throw new GatewayUnavailableError(cause, { status: 'fail', title, fix });
}

function createGateway(resolved: ResolvedHandle, bot: Bot, option?: HandleOption): ModelGateway {
  if (resolved.kind === 'adapter') return adapterGateway(resolved.adapter);
  const apiKey = keyOf(resolved, bot, option);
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

/**
 * On a provider that checks that a conversation is append-only, doctor also reads the bot's
 * instructions twice and warns when they change (ADR-0047, decision 4). Made per bot, outside the
 * caches, which keep one gateway per handle.
 */
function checkingInstructions(
  gateway: ModelGateway,
  resolved: ResolvedHandle,
  bot: Bot,
): ModelGateway {
  if (resolved.kind !== 'adapter' || !resolved.adapter.appendOnly) return gateway;
  const { label } = resolved;
  return {
    ...gateway,
    diagnose: (request) => changingInstructionsChecks(bot, label, () => gateway.diagnose(request)),
  };
}

const TIMEOUT = Symbol('timeout');

/** A failed function of the app's, in askdare's words, which name the bot and the option. */
const resolverFailure = (option: string, bot: Bot, what: string, fix: string): never =>
  unavailable(
    `[askdare] The ${option} resolver ${what} for bot "${bot.id}".`,
    `The ${option} resolver ${what} for this bot.`,
    fix,
  );

/**
 * What an app's function returns for a bot, within 10 s, given the bot's ID and nothing else.
 * Nothing of what it threw leaves this function.
 */
async function bounded(
  resolver: (context: { readonly botId: string }) => unknown,
  bot: Bot,
  option: string,
): Promise<unknown> {
  const context = Object.freeze({ botId: bot.id });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMEOUT>((done) => {
    timer = setTimeout(() => done(TIMEOUT), RESOLVER_TIMEOUT_MS);
  });
  let returned: unknown;
  try {
    // A synchronous throw rejects it too.
    const call = new Promise<unknown>((done) => done(resolver(context)));
    returned = await Promise.race([call, deadline]);
  } catch {
    return resolverFailure(
      option,
      bot,
      'failed',
      `Check the function given as ${option} in createChatHandler. askdare doesn't log its error, which could hold a key.`,
    );
  } finally {
    clearTimeout(timer);
  }
  if (returned === TIMEOUT) {
    return resolverFailure(
      option,
      bot,
      `took longer than ${RESOLVER_TIMEOUT_MS / 1000} s`,
      `Make the function given as ${option} answer sooner, for example by caching its lookups.`,
    );
  }
  return returned;
}

/**
 * The resolver's answer for a bot: nothing of what it threw or returned leaves this function. A
 * `service` function must return `openai()`, the only provider that serves one.
 */
async function resolve(
  resolver: ProviderResolver,
  bot: Bot,
  service?: ServiceName,
): Promise<{ readonly handle: object; readonly resolved: ResolvedHandle }> {
  const option = optionOf(service);
  const fail = (what: string, fix: string): never => resolverFailure(option, bot, what, fix);
  const returned = await bounded(resolver, bot, option);
  if (returned === undefined) {
    return fail(
      'returned no provider',
      service === undefined
        ? 'Return a provider for every bot, such as openai(), openRouter() or modelProvider(). A bot without one is never moved to another account.'
        : `Return openai() for every bot with ${service === 'transcription' ? 'voice' : 'moderation'}. A bot without one never falls back to another key.`,
    );
  }
  const resolved = handleOrUndefined(returned);
  if (!resolved) {
    return fail(
      'returned something other than a provider',
      service === undefined
        ? 'Return a provider made by openai() or openRouter(), imported from @boldare/askdare/next, or by modelProvider() from @boldare/askdare.'
        : 'Return a provider made by openai(), imported from @boldare/askdare/next.',
    );
  }
  if (service !== undefined && resolved.kind !== 'openai') {
    return unavailable(
      `[askdare] The ${option} resolver returned ${resolved.label} for bot "${bot.id}", which has no ${service}.`,
      `The ${option} resolver returned ${resolved.label} for this bot, which has no ${service}.`,
      `Return openai() from @boldare/askdare/next: only OpenAI serves ${option}.`,
    );
  }
  return { handle: returned as object, resolved };
}

/**
 * The gateway of each bot, on its own provider (ADR-0047, decision 5). Without a provider or with
 * one handle, one gateway, created on first use. With a resolver, the resolver runs for every
 * operation, and the gateway and each bot's check are kept per handle it returned.
 */
function providerGateways(options: BotGatewaysOptions): OwnGateways {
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
      async gatewayFor(bot) {
        gateway ??= createGateway(provider, bot);
        return checkingInstructions(gateway, provider, bot);
      },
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
    if (resolved.kind !== 'openai') {
      try {
        if (resolved.kind === 'adapter') {
          checkBotOnAdapter(bot, resolved.adapter, options.setup());
        } else {
          checkBotOnProvider(bot, resolved.profile, options.setup());
          const unconfigured = unconfiguredModels([bot], resolved.profile);
          if (unconfigured !== undefined) console.warn(`[askdare] ${unconfigured}`);
        }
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
      return checkingInstructions(gateway, resolved, bot);
    },
    openaiFiles: () => NO_OPENAI_FILES,
  };
}

/** A gateway that can serve both services: only `openai()` makes one. */
type ServiceGateway = ModelGateway & Required<Pick<ModelGateway, 'moderate' | 'diagnoseService'>>;

const servesBoth = (gateway: ModelGateway): gateway is ServiceGateway =>
  gateway.moderate !== undefined && gateway.diagnoseService !== undefined;

/** The gateway of a service for a bot: one per handle, created on first use, as for a provider. */
function serviceGateways(): (
  entry: ServiceEntry,
  service: ServiceName,
  bot: Bot,
) => Promise<ServiceGateway> {
  const gateways = new WeakMap<object, ServiceGateway>();
  return async (entry, service, bot) => {
    const { handle, resolved } =
      typeof entry === 'function' ? await resolve(entry, bot, service) : entry;
    const known = gateways.get(handle);
    if (known) return known;
    const created = createGateway(resolved, bot, service);
    if (!servesBoth(created)) {
      return unavailable(
        `[askdare] Bot "${bot.id}": the provider of ${optionOf(service)} has no ${service}.`,
        `The provider of ${optionOf(service)} has no ${service}.`,
        `Pass openai() from @boldare/askdare/next as ${optionOf(service)}.`,
      );
    }
    gateways.set(handle, created);
    return created;
  };
}

/** Where a bot's texts go for moderation, for doctor: only what its settings check. */
function moderatedLine(bot: Bot): DoctorCheck {
  const checks = bot.guardrails.moderation;
  const what = !checks?.input ? 'answers' : checks.output ? 'messages and answers' : 'messages';
  return {
    status: 'ok',
    title: `This bot's ${what} go to OpenAI for moderation (services.moderation).`,
  };
}

const TRANSCRIBED: DoctorCheck = {
  status: 'ok',
  title: "This bot's recordings go to OpenAI for transcription (services.transcription).",
};

/**
 * Each bot's provider's gateway, with the transcription and moderation of `services` in place of
 * the provider's for a bot that uses them (ADR-0047, decision 6).
 */
function servicedGateways(options: BotGatewaysOptions): OwnGateways {
  const own = providerGateways(options);
  const { services } = options;
  if (!services || (services.transcription === undefined && services.moderation === undefined)) {
    return own;
  }
  const served = serviceGateways();

  return {
    async gatewayFor(bot) {
      const gateway = await own.gatewayFor(bot);
      const transcribing = bot.voice ? services.transcription : undefined;
      const moderating = bot.guardrails.moderation ? services.moderation : undefined;
      if (transcribing === undefined && moderating === undefined) return gateway;
      // Resolved before any caller gets the gateway: none can moderate on the bot's own provider,
      // or skip moderation, when the service can't be had.
      const moderator = moderating && (await served(moderating, 'moderation', bot));
      return {
        ...gateway,
        ...(moderator ? { moderate: moderator.moderate } : {}),
        // Resolved per dictation, so a broken entry never blocks text messages.
        ...(transcribing
          ? {
              transcribe: async (request: TranscriptionRequest) =>
                (await served(transcribing, 'transcription', bot)).transcribe(request),
            }
          : {}),
        async diagnose(request: DiagnoseRequest) {
          const transcriptionModel = transcribing ? request.transcriptionModel : undefined;
          const checks = [
            ...(await gateway.diagnose(
              transcribing ? { ...request, transcriptionModel: undefined } : request,
            )),
          ];
          if (transcribing && transcriptionModel !== undefined) {
            try {
              const transcriber = await served(transcribing, 'transcription', bot);
              checks.push(
                TRANSCRIBED,
                ...(await transcriber.diagnoseService({ transcriptionModel })),
              );
            } catch (error) {
              if (!(error instanceof GatewayUnavailableError)) throw error;
              checks.push(error.check);
            }
          }
          const moderation = bot.guardrails.moderation;
          if (moderator && moderation) {
            checks.push(
              moderatedLine(bot),
              ...(await moderator.diagnoseService({ moderationModel: moderation.model })),
            );
          }
          return checks;
        },
      };
    },
    openaiFiles: own.openaiFiles,
  };
}

/** A bot's fallback as its function named it: the handle, its provider and the model. */
interface NamedFallback {
  readonly handle: object;
  readonly resolved: ResolvedHandle;
  readonly model: string;
  readonly modelSettings: ModelSettings;
}

/**
 * What the `fallback` function names for a bot, read within 10 s: undefined for a bot without a
 * fallback. Nothing of what it threw or returned leaves this function.
 */
async function nameFallback(
  fallback: FallbackResolver,
  bot: Bot,
): Promise<NamedFallback | undefined> {
  const returned = await bounded(fallback, bot, 'fallback');
  if (returned === undefined) return undefined;
  const { provider, model } = (
    typeof returned === 'object' && returned !== null ? returned : {}
  ) as {
    readonly provider?: unknown;
    readonly model?: unknown;
  };
  const resolved = handleOrUndefined(provider);
  if (!resolved) {
    return resolverFailure(
      'fallback',
      bot,
      'returned something other than { provider, model }',
      'Return { provider, model } for a bot with a fallback, with a provider made by openai() or openRouter(), imported from @boldare/askdare/next, or by modelProvider() from @boldare/askdare. Return undefined for a bot without one.',
    );
  }
  const parsed = botModelSchema.safeParse(model);
  if (!parsed.success) {
    return resolverFailure(
      'fallback',
      bot,
      'returned an invalid model',
      "Return model as defineBot's model takes it: a model ID, or { id, reasoning, verbosity }.",
    );
  }
  return {
    handle: provider as object,
    resolved,
    model: modelId(parsed.data),
    modelSettings: modelSettings(parsed.data),
  };
}

/**
 * Each bot's fallback model (ADR-0047, decision 10): named by the app's function on every call,
 * checked once per handle, bot and model, as a bot is on the provider a resolver returns, with one
 * gateway per handle. Voice and moderation stay with the bot's own provider or `services`, and
 * eval never falls back, so the checks leave those out.
 */
function fallbackGateways(
  fallback: FallbackResolver,
  setup: () => ProviderSetup,
): {
  readonly fallbackFor: (bot: Bot) => Promise<FallbackTarget | undefined>;
  readonly checks: (bot: Bot) => Promise<DoctorCheck[]>;
} {
  const gateways = new WeakMap<object, ModelGateway>();
  /** Per handle, by bot and model: undefined when the bot passed, its failure otherwise. */
  const checked = new WeakMap<object, Map<string, GatewayUnavailableError | undefined>>();

  const check = (named: NamedFallback, bot: Bot): void => {
    const { handle, resolved, model } = named;
    let bots = checked.get(handle);
    if (!bots) {
      bots = new Map();
      checked.set(handle, bots);
    }
    const key = [bot.id, model, describeModelSettings(named.modelSettings)].join('\u0000');
    if (bots.has(key)) {
      const failure = bots.get(key);
      if (failure) throw failure;
      return;
    }
    let failure: GatewayUnavailableError | undefined;
    if (resolved.kind !== 'openai') {
      const moved: Bot = { ...bot, model, modelSettings: named.modelSettings };
      const known: ProviderSetup = {
        ...setup(),
        eval: undefined,
        services: { transcription: true, moderation: true },
      };
      try {
        if (resolved.kind === 'adapter') {
          checkBotOnAdapter(moved, resolved.adapter, known);
        } else {
          checkBotOnProvider(moved, resolved.profile, known);
          const unconfigured = unconfiguredModels([moved], resolved.profile);
          if (unconfigured !== undefined) console.warn(`[askdare] ${unconfigured}`);
        }
      } catch (error) {
        // askdare's own words about the bot's setup: they name no key.
        const words =
          error instanceof TypeError
            ? error.message.replace(prefix, '')
            : `Bot "${bot.id}" could not be checked on ${resolved.label}.`;
        failure = new GatewayUnavailableError(
          `[askdare] The fallback model of bot "${bot.id}" can't run on ${resolved.label}. ${words}`,
          {
            status: 'fail',
            title: `This bot's fallback model can't run on ${resolved.label}.`,
            fix: words,
          },
        );
      }
    }
    bots.set(key, failure);
    if (failure) throw failure;
  };

  const targetOf = (named: NamedFallback, bot: Bot): FallbackTarget => {
    check(named, bot);
    const { handle, resolved } = named;
    let gateway = gateways.get(handle);
    if (!gateway) {
      gateway = createGateway(resolved, bot, 'fallback');
      gateways.set(handle, gateway);
    }
    return {
      gateway: checkingInstructions(gateway, resolved, bot),
      model: named.model,
      modelSettings: named.modelSettings,
    };
  };

  return {
    async fallbackFor(bot) {
      const named = await nameFallback(fallback, bot);
      return named && targetOf(named, bot);
    },
    async checks(bot) {
      let named: NamedFallback | undefined;
      let target: FallbackTarget;
      try {
        named = await nameFallback(fallback, bot);
        if (!named) return [];
        target = targetOf(named, bot);
      } catch (error) {
        if (!(error instanceof GatewayUnavailableError)) throw error;
        return [error.check];
      }
      return [
        {
          status: 'ok',
          title: `When ${bot.model} fails for a while, this bot's conversation goes to ${target.model} on ${named.resolved.label} (fallback).`,
        },
        ...(await target.gateway.diagnose({
          model: target.model,
          modelSettings: target.modelSettings,
          maxOutputTokens: bot.limits.maxOutputTokens,
          vectorStoreId: bot.knowledge?.vectorStoreId,
          webSearch: bot.webSearch !== undefined,
          attachments: false,
        })),
      ];
    },
  };
}

/**
 * The gateway of each bot (ADR-0047, decisions 5, 6 and 10): its provider's, with the
 * transcription and moderation of `services` for a bot that uses them, and its fallback model.
 * Doctor checks the fallback after the bot's own provider.
 */
export function botGateways(options: BotGatewaysOptions): BotGateways {
  const own = servicedGateways(options);
  const { fallback } = options;
  if (!fallback) return { ...own, fallbackFor: async () => undefined };
  const fallbacks = fallbackGateways(fallback, options.setup);
  return {
    async gatewayFor(bot) {
      const gateway = await own.gatewayFor(bot);
      return {
        ...gateway,
        diagnose: async (request) => [
          ...(await gateway.diagnose(request)),
          ...(await fallbacks.checks(bot)),
        ],
      };
    },
    openaiFiles: own.openaiFiles,
    fallbackFor: fallbacks.fallbackFor,
  };
}

/** The handler's OpenAI without `provider`, for the words of a missing key. */
const OPENAI_DEFAULT: KeyedHandle = {
  kind: 'openai',
  label: 'OpenAI',
  keyVariable: 'OPENAI_API_KEY',
  apiKey: undefined,
  keyGiven: false,
  baseURL: undefined,
};

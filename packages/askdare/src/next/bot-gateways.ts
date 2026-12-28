import type { Bot } from '../bot/define-bot';
import type { DiagnoseRequest, ModelGateway, TranscriptionRequest } from '../gateway';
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

export interface BotGatewaysOptions {
  /** A handle checked at startup, a resolver, or undefined for OpenAI with `OPENAI_API_KEY`. */
  readonly provider: ResolvedHandle | ProviderResolver | undefined;
  readonly openaiApiKey: string | undefined;
  /** What a resolved provider's check of a bot reads, as at startup. Called on the first check. */
  readonly setup: () => ProviderSetup;
  /** Who transcribes and moderates for every bot that uses it (ADR-0047, decision 6). */
  readonly services?: CheckedServices | undefined;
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

/** The option a handle came from: `provider`, or the entry of `services` it serves. */
const optionOf = (service: ServiceName | undefined): string =>
  service === undefined ? 'provider' : `services.${service}`;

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

/** `openai()` without a key, in `services`: it reads `OPENAI_API_KEY`, never the bot's key. */
function missingServiceVariable(service: ServiceName, bot: Bot): GatewayUnavailableError {
  const option = optionOf(service);
  return new GatewayUnavailableError(
    `[askdare] Bot "${bot.id}": ${option} is openai() without an apiKey, and OPENAI_API_KEY is not set.`,
    {
      status: 'fail',
      title: `OPENAI_API_KEY, which ${option} reads, is not set where the app runs.`,
      fix: `Add an OpenAI key to the app's environment, or pass one to openai({ apiKey }) in ${option}.`,
    },
  );
}

/** The key a gateway uses: the one given, and only that, or the variable's when none was given. */
function keyOf(resolved: KeyedHandle, bot: Bot, service: ServiceName | undefined): string {
  if (!resolved.keyGiven) {
    const key = process.env[resolved.keyVariable];
    if (key) return key;
    throw service === undefined ? missingVariable(resolved) : missingServiceVariable(service, bot);
  }
  const { apiKey } = resolved;
  if (typeof apiKey === 'string' && apiKey !== '') return apiKey;
  const factory = resolved.kind === 'profile' ? resolved.profile.factory : 'openai';
  const given = service === undefined ? `${factory}()` : `${factory}() in ${optionOf(service)}`;
  return unavailable(
    `[askdare] Bot "${bot.id}": the apiKey given to ${given} is empty.`,
    `The apiKey given to ${given} is empty.`,
    `Check what the app passes to ${given} for this bot: a key lookup that found nothing gives undefined.`,
  );
}

function unavailable(cause: string, title: string, fix: string): never {
  throw new GatewayUnavailableError(cause, { status: 'fail', title, fix });
}

function createGateway(resolved: ResolvedHandle, bot: Bot, service?: ServiceName): ModelGateway {
  if (resolved.kind === 'adapter') return adapterGateway(resolved.adapter);
  const apiKey = keyOf(resolved, bot, service);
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
  const context = Object.freeze({ botId: bot.id });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMEOUT>((done) => {
    timer = setTimeout(() => done(TIMEOUT), RESOLVER_TIMEOUT_MS);
  });
  const fail = (what: string, fix: string): never =>
    unavailable(
      `[askdare] The ${option} resolver ${what} for bot "${bot.id}".`,
      `The ${option} resolver ${what} for this bot.`,
      fix,
    );
  let returned: unknown;
  try {
    // A synchronous throw rejects it too.
    const call = new Promise<unknown>((done) => done(resolver(context)));
    returned = await Promise.race([call, deadline]);
  } catch {
    return fail(
      'failed',
      `Check the function given as ${option} in createChatHandler. askdare doesn't log its error, which could hold a key.`,
    );
  } finally {
    clearTimeout(timer);
  }
  if (returned === TIMEOUT) {
    return fail(
      `took longer than ${RESOLVER_TIMEOUT_MS / 1000} s`,
      `Make the function given as ${option} answer sooner, for example by caching its lookups.`,
    );
  }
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
function providerGateways(options: BotGatewaysOptions): BotGateways {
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
 * The gateway of each bot (ADR-0047, decisions 5 and 6): its provider's, with the transcription
 * and moderation of `services` in place of the provider's for a bot that uses them.
 */
export function botGateways(options: BotGatewaysOptions): BotGateways {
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

/** The handler's OpenAI without `provider`, for the words of a missing key. */
const OPENAI_DEFAULT: KeyedHandle = {
  kind: 'openai',
  label: 'OpenAI',
  keyVariable: 'OPENAI_API_KEY',
  apiKey: undefined,
  keyGiven: false,
  baseURL: undefined,
};

import type OpenAI from 'openai';
import { APIConnectionError, APIError, toFile } from 'openai';
import {
  describeModelSettings,
  effortOutrunsLimit,
  HIGH_EFFORT_MIN_OUTPUT_TOKENS,
  type ModelSettings,
} from '../bot/model-settings';
import type { DiagnoseRequest, ServiceDiagnoseRequest } from '../gateway';
import { knowledgeChecks } from '../knowledge/diagnose';
import type { DoctorCheck } from '../protocol/doctor';
import { modelSettingsParams, rejectedSetting } from './model-settings';

/** Doctor requests fail fast instead of retrying: the operator is waiting at a terminal. */
const OPTIONS = { timeout: 20_000, maxRetries: 0 } as const;

interface Failure {
  readonly status: number | undefined;
  readonly code: string | undefined;
  /** A restricted key without the scope: 401 `missing_scope` ("Missing scopes: …"), or 403. */
  readonly forbidden: boolean;
}

/** Only the status and code leave this module: OpenAI messages may quote part of the key. */
function failureOf(error: unknown): Failure {
  if (error instanceof APIConnectionError) {
    return { status: undefined, code: 'connection', forbidden: false };
  }
  if (error instanceof APIError) {
    const code = typeof error.code === 'string' ? error.code : undefined;
    const forbidden =
      error.status === 403 ||
      (error.status === 401 && (code === 'missing_scope' || /missing scopes/i.test(error.message)));
    return { status: error.status, code, forbidden };
  }
  return { status: undefined, code: undefined, forbidden: false };
}

const KEY_REJECTED: DoctorCheck = {
  status: 'fail',
  title: 'OpenAI rejected OPENAI_API_KEY.',
  fix: "Create a key in the bot's OpenAI project and set OPENAI_API_KEY where the app runs.",
};

/** The same for a key the app gave to `openai()`, which never comes from the environment. */
const GIVEN_KEY_REJECTED: DoctorCheck = {
  status: 'fail',
  title: 'OpenAI rejected the apiKey given to openai().',
  fix: "Check the key the app passes to openai() for this bot: it must be a key of the bot's OpenAI project.",
};

/** The common outcomes; `forbidden` names the permission a restricted key needs. */
function failed(what: string, failure: Failure, forbidden: string): DoctorCheck {
  if (failure.forbidden)
    return { status: 'fail', title: `The key may not ${what}.`, fix: forbidden };
  if (failure.status === 401) return KEY_REJECTED;
  if (failure.code === 'insufficient_quota') {
    return {
      status: 'fail',
      title: 'The OpenAI project is out of credit or reached its spend limit.',
      fix: "Check the project's billing and limits in the OpenAI dashboard.",
    };
  }
  if (failure.code === 'connection') {
    return { status: 'fail', title: `Could not reach the OpenAI API to ${what}.` };
  }
  const detail = [failure.status && `HTTP ${failure.status}`, failure.code].filter(Boolean);
  return { status: 'fail', title: `Could not ${what} (${detail.join(', ') || 'unknown error'}).` };
}

/** One second of silent 16 kHz mono PCM: the smallest honest transcription request. */
function silentWav(): Uint8Array {
  const rate = 16_000;
  const size = rate * 2;
  const view = new DataView(new ArrayBuffer(44 + size));
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index++) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + size, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, size, true);
  return new Uint8Array(view.buffer);
}

const DEPRECATIONS = 'https://developers.openai.com/api/docs/deprecations';

/**
 * A model OpenAI has announced a shutdown for still works today, so this is a warning. The date
 * comes from the API, never from a list here; only its `YYYY-MM-DD` part reaches the report.
 */
function shutdownWarning(model: string, use: string, shutdownDate: unknown): DoctorCheck {
  const date =
    typeof shutdownDate === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(shutdownDate)?.[0] : undefined;
  return {
    status: 'warn',
    title:
      date === undefined
        ? `Model ${model} has an announced shutdown date.`
        : `Model ${model} is scheduled to shut down on ${date}.`,
    fix: `Change ${use} in defineBot to the replacement OpenAI recommends: ${DEPRECATIONS}`,
  };
}

const MODELS = 'https://developers.openai.com/api/docs/models';

/** A model that refused one of the bot's settings: `setting` is its `defineBot` name. */
function settingRejected(model: string, setting: string, settings: ModelSettings): DoctorCheck {
  const value = setting === 'model.verbosity' ? settings.verbosity : settings.reasoningEffort;
  return {
    status: 'fail',
    title: `Model ${model} rejected ${setting}: ${String(value)}.`,
    fix: `Set ${setting} in defineBot to a value this model supports (its page lists them: ${MODELS}), or remove it.`,
  };
}

async function checkModel(client: OpenAI, model: string, use: string): Promise<DoctorCheck> {
  try {
    const found = await client.models.retrieve(model, OPTIONS);
    // Optional and often absent: OpenAI sets it once a shutdown is announced.
    if (found.shutdown_date) {
      return shutdownWarning(model, use, found.shutdown_date);
    }
    return { status: 'ok', title: `Model ${model} is available.` };
  } catch (error) {
    const failure = failureOf(error);
    if (failure.status === 404) {
      return {
        status: 'fail',
        title: `Model ${model} isn't available to this OpenAI project.`,
        fix: `Check ${use} in defineBot, and the project's model allowlist.`,
      };
    }
    if (failure.forbidden) {
      return {
        status: 'warn',
        title: 'The key may not look up models, so the model name was not checked.',
        fix: 'Allow "List models: Read" for the key, or ignore this.',
      };
    }
    return failed(`look up ${model}`, failure, 'Allow "List models: Read" for the key.');
  }
}

/**
 * Whether the key can create and delete conversations: `openaiConversations().diagnose()`, so
 * `askdare doctor` asks it only of apps whose conversations OpenAI keeps. A store that keeps the
 * items never calls the Conversations API, which isn't eligible for zero data retention.
 *
 * `signal` is doctor's time limit for the store check; once it ends, so do the requests.
 */
export async function checkConversations(
  client: OpenAI,
  signal?: AbortSignal,
): Promise<DoctorCheck> {
  const options = signal ? { ...OPTIONS, signal } : OPTIONS;
  let conversationId: string | undefined;
  try {
    conversationId = (
      await client.conversations.create({ metadata: { askdare_doctor: 'true' } }, options)
    ).id;
    await client.conversations.delete(conversationId, options);
    return { status: 'ok', title: 'The key can create and delete conversations.' };
  } catch (error) {
    const what = conversationId === undefined ? 'create conversations' : 'delete conversations';
    if (conversationId !== undefined) {
      // Second chance, so the empty test conversation doesn't stay forever. Without the signal,
      // which may have ended; and not awaited then, so the report keeps its time limit.
      const retry = client.conversations.delete(conversationId, OPTIONS).catch(() => undefined);
      if (!signal?.aborted) await retry;
    }
    if (signal?.aborted) {
      return {
        status: 'fail',
        title: `The OpenAI API did not answer in time to ${what}.`,
        fix: 'Run doctor again. If it keeps timing out, check the OpenAI status page and the network between this server and OpenAI.',
      };
    }
    return failed(
      what,
      failureOf(error),
      'Give the key write access to conversations; chat history lives there.',
    );
  }
}

/**
 * Regional endpoints that process requests in their region without hosted tools, web search
 * included (data residency guide, checked 2026-11-30:
 * https://developers.openai.com/api/docs/guides/data-residency). Regions that only store data
 * there process requests globally, where web search works.
 */
const NO_HOSTED_TOOLS: ReadonlyMap<string, string> = new Map([
  ['au.api.openai.com', 'Australia'],
  ['in.api.openai.com', 'India'],
  ['jp.api.openai.com', 'Japan'],
  ['ae.api.openai.com', 'the United Arab Emirates'],
]);

/** A bot with `webSearch` on a regional endpoint that has no hosted web search (ADR-0038). */
export function webSearchCheck(baseURL: string): DoctorCheck | undefined {
  let host: string;
  try {
    host = new URL(baseURL).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  const region = NO_HOSTED_TOOLS.get(host);
  if (region === undefined) return undefined;
  return {
    status: 'fail',
    title: `The bot turns webSearch on, but OpenAI's endpoint for ${region} (${host}) has no hosted web search.`,
    fix: 'Remove webSearch from the bot, or use a project in the United States or Europe.',
  };
}

/**
 * Live checks for `askdare doctor`, each the cheapest request that proves a feature works with
 * this key: a 16-token response, a file that is deleted straight away, and one second of silence
 * for dictation. The conversation store checks itself (`checkConversations`). `givenKey`: the
 * key came from `openai({ apiKey })`, so a rejection doesn't name `OPENAI_API_KEY`.
 */
export async function diagnoseBot(
  client: OpenAI,
  request: DiagnoseRequest,
  givenKey = false,
): Promise<readonly DoctorCheck[]> {
  const checks = await liveChecks(client, request);
  return givenKey
    ? checks.map((check) => (check === KEY_REJECTED ? GIVEN_KEY_REJECTED : check))
    : checks;
}

async function liveChecks(client: OpenAI, request: DiagnoseRequest): Promise<DoctorCheck[]> {
  // Known without a request, so reported even when the key is rejected.
  const regional = request.webSearch === true ? webSearchCheck(client.baseURL) : undefined;
  const model = await checkModel(client, request.model, 'model');
  if (model === KEY_REJECTED) return regional ? [model, regional] : [model];
  const checks: DoctorCheck[] = [model];
  if (regional) checks.push(regional);

  const settings = request.modelSettings ?? {};
  if (model.status !== 'fail') {
    const named = describeModelSettings(settings);
    try {
      // 16 tokens even with reasoning: a response that ends `incomplete` still proves the
      // settings were accepted, since a model rejects them before it starts (ADR-0036).
      await client.responses.create(
        {
          model: request.model,
          input: 'Reply with OK.',
          max_output_tokens: 16,
          store: false,
          ...modelSettingsParams(settings),
        },
        OPTIONS,
      );
      checks.push({
        status: 'ok',
        title: `The key can create responses with ${request.model}${named ? ` (${named})` : ''}.`,
      });
    } catch (error) {
      const setting = rejectedSetting(error);
      checks.push(
        setting === undefined
          ? failed(
              `create responses with ${request.model}`,
              failureOf(error),
              'Allow "Responses API: Write" for the key.',
            )
          : settingRejected(request.model, setting, settings),
      );
    }
  }
  if (
    request.maxOutputTokens !== undefined &&
    effortOutrunsLimit(settings, request.maxOutputTokens)
  ) {
    checks.push({
      status: 'warn',
      title: `Reasoning effort ${String(settings.reasoningEffort)} with limits.maxOutputTokens ${request.maxOutputTokens}: the model may spend them all on reasoning and answer nothing.`,
      fix: `Raise limits.maxOutputTokens to at least ${HIGH_EFFORT_MIN_OUTPUT_TOKENS}, or lower model.reasoning.effort.`,
    });
  }

  if (request.vectorStoreId !== undefined) {
    checks.push(await checkVectorStore(client, request.vectorStoreId));
  }

  if (request.knowledgeIndex !== undefined) {
    checks.push(...(await knowledgeChecks(request.knowledgeIndex)));
  }

  if (request.transcriptionModel !== undefined) {
    checks.push(...(await transcriptionChecks(client, request.transcriptionModel)));
  }

  if (request.attachments) {
    try {
      const file = await client.files.create(
        {
          file: await toFile(new TextEncoder().encode('askdare doctor'), 'askdare-doctor.txt', {
            type: 'text/plain',
          }),
          purpose: 'user_data',
          expires_after: { anchor: 'created_at', seconds: 3600 },
        },
        OPTIONS,
      );
      await client.files.delete(file.id, OPTIONS);
      checks.push({
        status: 'ok',
        title:
          "Attachments go to OpenAI Files (not eligible for Zero Data Retention), and the key can upload visitors' files.",
      });
    } catch (error) {
      checks.push(failed('upload files', failureOf(error), 'Allow "Files: Write" for the key.'));
    }
  }
  return checks;
}

/** The transcription model, then one second of silence, for a bot's own key or a service's. */
async function transcriptionChecks(client: OpenAI, model: string): Promise<DoctorCheck[]> {
  const voice = await checkModel(client, model, 'voice.model');
  if (voice.status === 'fail') return [voice];
  try {
    await client.audio.transcriptions.create(
      {
        file: await toFile(silentWav(), 'askdare-doctor.wav', { type: 'audio/wav' }),
        model,
      },
      OPTIONS,
    );
    return [voice, { status: 'ok', title: 'The key can transcribe speech.' }];
  } catch (error) {
    return [
      voice,
      failed(
        'transcribe speech',
        failureOf(error),
        'Allow "Model capabilities: Request" for the key.',
      ),
    ];
  }
}

/** One free request to the moderation endpoint, as `moderation` sends it. */
async function moderationCheck(client: OpenAI, model: string): Promise<DoctorCheck> {
  try {
    await client.moderations.create({ model, input: ['askdare doctor'] }, OPTIONS);
    return { status: 'ok', title: `The key can moderate text with ${model}.` };
  } catch (error) {
    return failed(
      `moderate text with ${model}`,
      failureOf(error),
      'Let the key call the moderation endpoint, /v1/moderations.',
    );
  }
}

/**
 * Live checks of a key that `services` names (ADR-0047, decision 6): the same transcription
 * checks as a bot's own key gets, and one moderation request. `givenKey` as in `diagnoseBot`.
 */
export async function diagnoseService(
  client: OpenAI,
  request: ServiceDiagnoseRequest,
  givenKey = false,
): Promise<readonly DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  if (request.transcriptionModel !== undefined) {
    checks.push(...(await transcriptionChecks(client, request.transcriptionModel)));
  }
  if (request.moderationModel !== undefined) {
    checks.push(await moderationCheck(client, request.moderationModel));
  }
  return givenKey
    ? checks.map((check) => (check === KEY_REJECTED ? GIVEN_KEY_REJECTED : check))
    : checks;
}

async function checkVectorStore(client: OpenAI, id: string): Promise<DoctorCheck> {
  try {
    const store = await client.vectorStores.retrieve(id, OPTIONS);
    const { completed, failed: broken, in_progress: indexing } = store.file_counts;
    const resync = 'Run `npx @boldare/askdare kb sync <folder>` with this project’s key.';
    if (store.status === 'expired') {
      return { status: 'fail', title: `Vector store ${id} has expired.`, fix: resync };
    }
    if (completed === 0) {
      return {
        status: 'warn',
        title: `Vector store ${id} has no searchable documents.`,
        fix: resync,
      };
    }
    if (broken > 0 || indexing > 0) {
      return {
        status: 'warn',
        title: `Vector store ${id}: ${completed} documents ready, ${indexing} indexing, ${broken} failed.`,
        fix: broken > 0 ? resync : 'Wait for indexing to finish.',
      };
    }
    return { status: 'ok', title: `Vector store ${id}: ${completed} documents ready.` };
  } catch (error) {
    const failure = failureOf(error);
    if (failure.status === 404) {
      return {
        status: 'fail',
        title: `Vector store ${id} doesn't exist in this OpenAI project.`,
        fix: 'Stores belong to one project: run kb sync with this project’s key and use the ID it prints.',
      };
    }
    return failed(`read vector store ${id}`, failure, 'Allow "Vector Stores: Read" for the key.');
  }
}

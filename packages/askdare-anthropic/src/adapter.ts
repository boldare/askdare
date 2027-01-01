import type Anthropic from '@anthropic-ai/sdk';
import type { ModelAdapter, ModelCall, ModelEvent } from '@boldare/askdare';
import { classifyAnthropic } from './classify';
import { anthropicClient } from './client';
import { diagnoseAnthropic } from './diagnose';
import { MissingKeyError } from './errors';
import { instructionsWarning } from './instructions-warning';
import type { CheckedOptions } from './options';
import { CLAUDE_EFFORTS, DEFAULT_MAX_TOKENS, PROVIDER } from './request';
import { respond } from './respond';

/** Bump it whenever what the adapter sends changes: the eval fingerprint includes it. */
export const ADAPTER_VERSION = '3';

async function* answers(
  connect: () => Anthropic,
  warn: (call: ModelCall) => void,
  call: ModelCall,
  refusalFallback: boolean,
): AsyncGenerator<ModelEvent> {
  if (call.signal.aborted) throw call.signal.reason;
  const client = connect();
  warn(call);
  yield* respond(client, call, { refusalFallback });
}

/**
 * The adapter behind `anthropic()`, with its own client and key in the closure only: nothing a
 * caller can reach holds them (ADR-0047, decision 7). Internal: the package entry exports only
 * `anthropic()`.
 */
export function anthropicAdapter(options: CheckedOptions): ModelAdapter {
  let client: Anthropic | undefined;
  /** The client, made on first use. Without a key nothing is sent, and the next call looks again. */
  const connect = (): Anthropic => {
    if (client !== undefined) return client;
    const { key } = options;
    const value = key.given ? key.key : process.env['ANTHROPIC_API_KEY'];
    if (value === undefined || value === '') throw new MissingKeyError(key.given);
    client = anthropicClient(value, options.baseURL);
    return client;
  };
  const warn = instructionsWarning();
  return {
    id: PROVIDER,
    version: ADAPTER_VERSION,
    label: 'Anthropic',
    capabilities: {
      appendOnly: true,
      inlineFiles: true,
      modelSettings: ['model.reasoning.effort'],
      reasoningEfforts: [...CLAUDE_EFFORTS],
      defaultMaxOutputTokens: DEFAULT_MAX_TOKENS,
      model: (id) => ({
        replies: options.replies.get(id) ?? 'before',
        structuredOutputs: options.structuredOutputs.has(id),
      }),
    },
    respond: (call) => answers(connect, warn, call, options.refusalFallback.has(call.model)),
    classify: classifyAnthropic,
    diagnose: (request) =>
      diagnoseAnthropic(connect, request, {
        refusalFallback: options.refusalFallback.has(request.model),
      }),
  };
}

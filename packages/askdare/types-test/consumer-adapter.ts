// A package with a model adapter of its own (ADR-0047, decision 1), as far as the published types
// go: the port, the handle, createChatHandler and the contract suite, against dist/.
import {
  type AdapterDiagnoseRequest,
  defineBot,
  type ModelAdapter,
  type ModelCall,
  type ModelEvent,
  type ModelFailure,
  type ModelProvider,
  memoryConversations,
  modelProvider,
} from '@boldare/askdare';
import { createChatHandler, type ModelProvider as NextModelProvider } from '@boldare/askdare/next';
import {
  type ModelAdapterContractOptions,
  type ModelAdapterScenario,
  modelAdapterContract,
} from '@boldare/askdare/testing';

const adapter: ModelAdapter = {
  id: 'acme',
  version: '1.0.0',
  label: 'Acme',
  capabilities: {
    appendOnly: true,
    inlineFiles: false,
    modelSettings: ['model.reasoning.effort'],
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultMaxOutputTokens: 4_096,
    model: () => ({ replies: 'before', structuredOutputs: true }),
  },
  async *respond(call: ModelCall): AsyncIterable<ModelEvent> {
    const tools: readonly string[] = call.tools.map((tool) => tool.name);
    const effort = call.settings.reasoningEffort;
    const limit: number = call.maxOutputTokens ?? 4_096;
    const schema: Readonly<Record<string, unknown>> | undefined = call.outputSchema?.schema;
    yield {
      type: 'reasoning',
      delta: `${effort ?? 'default'} ${tools.length} ${limit} ${schema ? 'json' : 'text'}`,
    };
    yield { type: 'text', delta: 'Hello!' };
    yield {
      type: 'done',
      stop: 'end',
      items: [
        {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'Hello!' }],
        },
        {
          id: 'nat_1',
          type: 'native',
          provider: 'acme',
          covers: ['msg_1'],
          data: { said: 'Hello!' },
        },
      ],
      usage: {
        inputTokens: 10,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 2,
        reasoningTokens: 0,
      },
      model: call.model,
    };
  },
  classify: (): ModelFailure => ({ kind: 'temporary', status: 529 }),
  diagnose: async (request: AdapterDiagnoseRequest) => [
    { status: 'ok', title: `Acme has ${request.model}.` },
  ],
};

const handle: ModelProvider = modelProvider(adapter);
// One declaration: the handle from `@boldare/askdare` is the one `./next` takes.
const same: NextModelProvider = handle;
const bot = defineBot({ id: 'support', model: 'acme-model', instructions: 'Be brief.' });

export const direct: ReturnType<typeof createChatHandler> = createChatHandler({
  bots: [bot],
  conversations: memoryConversations(),
  provider: same,
});

export const resolved: ReturnType<typeof createChatHandler> = createChatHandler({
  bots: [bot],
  conversations: memoryConversations(),
  provider: async ({ botId }) => (botId === 'support' ? handle : modelProvider(adapter)),
});

declare const runner: Omit<ModelAdapterContractOptions, 'model'>;
const options: ModelAdapterContractOptions = { ...runner, model: 'acme-model', timeoutMs: 1_000 };
modelAdapterContract('acme', (_scenario: ModelAdapterScenario) => adapter, options);

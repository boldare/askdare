import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { BotDefinition } from '../../bot/define-bot';
import { createBot } from '../../bot/define-bot';
import type { ModelSettings } from '../../bot/model-settings';
import { memoryConversations } from '../../conversations/memory';
import { withHistory } from '../../conversations/provider-history';
import { fakeConversations } from '../../conversations/testing/fake-store';
import { defineTool } from '../../tools/define-tool';
import { resolveProvider } from './model-provider';
import { openRouter, openRouterWith } from './open-router';
import type { ProfileCapabilities } from './profile';
import { checkBotOnProvider, type ProviderSetup, unconfiguredModels } from './startup';

const MODEL = 'vendor/model';
const SETUP: ProviderSetup = {
  conversations: memoryConversations(),
  files: false,
  eval: undefined,
};

function check(
  definition: Partial<BotDefinition> = {},
  setup: Partial<ProviderSetup> = {},
  capabilities?: ProfileCapabilities,
): void {
  const options = { models: { 'vendor/strict': { structuredOutputs: true } } };
  const provider = capabilities ? openRouterWith(capabilities, options) : openRouter(options);
  checkBotOnProvider(
    createBot({ id: 'support', model: MODEL, instructions: 'Be brief.', ...definition }),
    resolveProvider(provider).profile,
    { ...SETUP, ...setup },
  );
}

const grader = (model: string, settings: ModelSettings = {}) => ({
  eval: { grader: { model, settings }, serviceTier: undefined },
});

describe('checkBotOnProvider', () => {
  it('accepts a bot with tools, checks of its own and suggested replies', () => {
    expect(() =>
      check({
        tools: [
          defineTool({
            name: 'get_order',
            description: 'Looks up an order.',
            input: z.object({}),
            execute: () => ({ status: 'sent' }),
          }),
        ],
        onInput: () => ({ action: 'allow' }),
        widget: { replies: 'suggest' },
      }),
    ).not.toThrow();
  });

  it.each<[string, Partial<BotDefinition>, Partial<ProviderSetup>, RegExp]>([
    ['no conversation store', {}, { conversations: undefined }, /conversation store of your own/],
    [
      'conversations kept at OpenAI',
      {},
      { conversations: withHistory(fakeConversations(), async () => ({ messages: [] })) },
      /conversation store of your own/,
    ],
    [
      "OpenAI's vector store",
      { knowledge: { vectorStoreId: 'vs_1' } },
      {},
      /knowledge\.vectorStoreId.*knowledge\.index/s,
    ],
    ['moderation', { moderation: { model: 'moderation-model' } }, {}, /moderation.*onInput/s],
    ['voice input', { voice: { model: 'transcribe-model' } }, {}, /transcription.*Turn voice off/s],
    ['attachments without a file store', { attachments: {} }, {}, /OpenAI Files/],
    ['attachments with one', { attachments: {} }, { files: true }, /hasn't verified images/],
    ['compaction', { limits: { compactAt: 50_000 } }, {}, /limits\.maxTurns/],
    ['a verbosity', { model: { id: MODEL, verbosity: 'low' } }, {}, /model\.verbosity/],
    [
      'flex evals',
      {},
      { eval: { grader: undefined, serviceTier: 'flex' } },
      /eval\.serviceTier 'flex'/,
    ],
    ['a grader without structured outputs', {}, grader(MODEL), /structuredOutputs: true/],
    [
      'a verbosity for the grader',
      {},
      grader('vendor/strict', { verbosity: 'low' }),
      /model\.verbosity.*eval\.grader/s,
    ],
  ])('refuses %s, with what to do instead', (_, definition, setup, message) => {
    expect(() => check(definition, setup)).toThrow(TypeError);
    expect(() => check(definition, setup)).toThrow(message);
    expect(() => check(definition, setup)).toThrow(/Bot "support"/);
  });

  describe('with services (ADR-0047, decision 6)', () => {
    const moderated = { moderation: { model: 'moderation-model' } };
    const voiced = { voice: { model: 'transcribe-model' } };

    it.each<[string, Partial<BotDefinition>, NonNullable<ProviderSetup['services']>]>([
      ['moderation', moderated, { transcription: false, moderation: true }],
      ['voice input', voiced, { transcription: true, moderation: false }],
    ])('accepts %s when its entry is set', (_, definition, services) => {
      expect(() => check(definition, { services })).not.toThrow();
    });

    it.each<[string, Partial<BotDefinition>, NonNullable<ProviderSetup['services']>, RegExp]>([
      [
        'moderation',
        moderated,
        { transcription: true, moderation: false },
        /services\.moderation.*onInput/s,
      ],
      [
        'voice input',
        voiced,
        { transcription: false, moderation: true },
        /services\.transcription.*Turn voice off/s,
      ],
    ])('refuses %s when only the other entry is set', (_, definition, services, message) => {
      expect(() => check(definition, { services })).toThrow(TypeError);
      expect(() => check(definition, { services })).toThrow(message);
    });
  });

  // https://openrouter.ai/docs/guides/routing/model-variants/overview, read 2026-12-24.
  it.each([
    ['the web search variant', 'vendor/model:online', /web search/],
    ['the same among others', 'vendor/model:nitro:online', /web search/],
    ['a preset', '@preset/support', /preset/],
    ['a model with a preset', 'vendor/model@preset/support', /preset/],
    ['a router', 'openrouter/auto', /router/],
    ['an alias of a router', '~openrouter/auto-latest', /router/],
    ['the batch variant', 'vendor/model:batch', /:batch/],
    ['a variant askdare does not know', 'vendor/model:Online', /:Online/],
  ])('refuses %s, for bots and the grader', (_, model, message) => {
    expect(() => check({ model })).toThrow(message);
    expect(() => check({ model: { id: model } })).toThrow(/its model/);
    const options = { models: { [model]: { structuredOutputs: true } } };
    const { profile } = resolveProvider(openRouter(options));
    const bot = createBot({ id: 'support', model: MODEL, instructions: 'Be brief.' });
    const setup = { ...SETUP, ...grader(model) };
    expect(() => checkBotOnProvider(bot, profile, setup)).toThrow(message);
    expect(() => checkBotOnProvider(bot, profile, setup)).toThrow(/eval\.grader's model/);
  });

  it.each([
    'vendor/model:free',
    'vendor/model:nitro:exacto',
    'vendor/model:floor',
    '~vendor/latest',
  ])('accepts %s, which stays within the routing', (model) => {
    expect(() => check({ model })).not.toThrow();
  });

  it('refuses hosted web search', () => {
    expect(() => check({ webSearch: { when: 'always' } })).toThrow(/no hosted web search/);
  });

  it('accepts a reasoning effort, for the bot and the grader', () => {
    const model = { id: MODEL, reasoning: { effort: 'low' } } as const;
    expect(() =>
      check({ model }, grader('vendor/strict', { reasoningEffort: 'low' })),
    ).not.toThrow();
  });

  it('accepts a grader whose model is marked for structured outputs', () => {
    expect(() => check({}, grader('vendor/strict'))).not.toThrow();
  });

  it('follows the capabilities, so the live run can turn a feature on in one place', () => {
    const capabilities: ProfileCapabilities = {
      modelSettings: ['model.reasoning.effort'],
      inlineFiles: true,
    };
    const model = { id: MODEL, reasoning: { effort: 'low' } } as const;
    expect(() => check({ model, attachments: {} }, { files: true }, capabilities)).not.toThrow();
    // Files at OpenAI stay out of reach whatever the provider reads.
    expect(() => check({ attachments: {} }, {}, capabilities)).toThrow(/s3Files/);
    expect(() => check({ model: { id: MODEL, verbosity: 'low' } }, {}, capabilities)).toThrow(
      /model\.verbosity/,
    );
  });
});

describe('unconfiguredModels', () => {
  const bot = (id: string, model: string) => createBot({ id, model, instructions: 'Be brief.' });

  it('names each model without an entry once', () => {
    const { profile } = resolveProvider(openRouter({ models: { 'a/known': {} } }));
    expect(unconfiguredModels([bot('a', 'a/known')], profile)).toBeUndefined();
    const warning = unconfiguredModels(
      [bot('a', 'a/known'), bot('b', 'a/new'), bot('c', 'a/new')],
      profile,
    );
    expect(warning?.match(/a\/new/g)).toHaveLength(1);
    expect(warning).toContain('#verified-models');
  });
});

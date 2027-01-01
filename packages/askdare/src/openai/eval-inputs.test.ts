import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { fakeEmbedder } from '../knowledge/fake-embedder';
import { memoryKnowledgeIndex } from '../knowledge/memory-index';
import { RETRIEVAL_RULE } from '../knowledge/tool';
import { defineTool } from '../tools/define-tool';
import { SELF_DISCLOSURE_RULE } from '../turn/instructions';
import { evalInputs } from './eval-inputs';
import { createOpenAIGateway } from './gateway';
import { responseTools } from './tools';

const BASE: BotDefinition = {
  id: 'support',
  model: 'gpt-6.1-terra',
  instructions: ({ locale }) => `Be brief. Answer in ${locale}.`,
};

const lookup = defineTool({
  name: 'order_status',
  description: 'Looks up an order.',
  input: z.object({ orderId: z.string() }),
  execute: async () => ({ status: 'shipped' }),
});

describe('evalInputs', () => {
  it('holds the instructions as sent, with askdare’s rules, for the version and the locale', () => {
    const bot = createBot({
      ...BASE,
      versions: { shorter: { instructions: ({ locale }) => `Be very brief, in ${locale}.` } },
      knowledge: { index: memoryKnowledgeIndex({ embedder: fakeEmbedder() }) },
    });
    const own = evalInputs({ bot, version: bot.version, context: { locale: 'pl' } });
    expect(own['instructions']).toBe(
      `Be brief. Answer in pl.\n\n${SELF_DISCLOSURE_RULE}\n\n${RETRIEVAL_RULE}`,
    );
    const shorter = evalInputs({ bot, version: 'shorter', context: { locale: 'en' } });
    expect(shorter['instructions']).toBe(
      `Be very brief, in en.\n\n${SELF_DISCLOSURE_RULE}\n\n${RETRIEVAL_RULE}`,
    );
  });

  it('holds the tools the steps send, the model, its settings and the output limit', () => {
    const bot = createBot({
      ...BASE,
      model: { id: 'gpt-6.1-terra', reasoning: { effort: 'low' }, verbosity: 'low' },
      tools: [lookup],
      limits: { maxOutputTokens: 2_048 },
    });
    const inputs = evalInputs({ bot, version: bot.version, context: { locale: 'en' } });
    expect(inputs['tools']).toEqual(responseTools(bot));
    expect(inputs['tools']).toEqual([expect.objectContaining({ name: 'order_status' })]);
    expect(inputs['model']).toBe('gpt-6.1-terra');
    expect(inputs['settings']).toEqual({
      reasoning: { effort: 'low' },
      text: { verbosity: 'low' },
    });
    expect(inputs['maxOutputTokens']).toBe(2_048);
  });

  it('throws when the instructions throw', () => {
    const bot = createBot({
      ...BASE,
      instructions: () => {
        throw new Error('no texts for this language');
      },
    });
    expect(() => evalInputs({ bot, version: bot.version, context: { locale: 'en' } })).toThrow(
      'no texts for this language',
    );
  });

  it('is what the OpenAI gateway answers', () => {
    const gateway = createOpenAIGateway({ apiKey: 'sk-test', maxRetries: 0 });
    const bot = createBot(BASE);
    const request = { bot, version: bot.version, context: { locale: 'en' } };
    expect(gateway.evalInputs?.(request)).toEqual(evalInputs(request));
  });
});

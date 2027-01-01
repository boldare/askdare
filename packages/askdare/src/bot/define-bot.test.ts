import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineForm } from '../forms/define-form';
import { fakeEmbedder } from '../knowledge/fake-embedder';
import { memoryKnowledgeIndex } from '../knowledge/memory-index';
import { defineTool } from '../tools/define-tool';
import {
  type BotDefinition,
  compactionWarnings,
  createBot,
  defineBot,
  type LiveJoin,
  type LiveWholeConversation,
  widgetTexts,
} from './define-bot';

describe('createBot', () => {
  it('applies default limits and normalizes instructions to a function', () => {
    const bot = createBot({ id: 'support', model: 'test-model', instructions: 'Be helpful.' });
    expect(bot.limits).toEqual({
      maxOutputTokens: 1024,
      maxInputChars: 4000,
      maxSteps: 5,
      turnTimeoutMs: 120_000,
      dailyTokens: 2_000_000,
      dailyTokensPerIp: 200_000,
      sessionsPerIpPerHour: 30,
      conversationsPerIpPerHour: 20,
      messagesPerVisitorPerMinute: 10,
      messagesPerIpPerMinute: 30,
      maxTurns: 50,
      uploadsPerVisitorPerHour: 20,
      uploadsPerIpPerHour: 60,
      uploadsPerDay: 500,
      formsPerVisitorPerMinute: 5,
      formsPerIpPerMinute: 5,
      formsPerVisitorPerDay: 20,
      formsPerIpPerDay: 20,
      transcriptionsPerVisitorPerHour: 30,
      voiceSecondsPerDay: 3_600,
      voiceSecondsPerIpPerDay: 600,
      compactAt: undefined,
      remoteCalls: { perTurn: 5, perBotPerDay: 1_000, perVisitorPerDay: 100 },
    });
    expect(bot.voice).toBeUndefined();
    expect(bot.instructions({ locale: 'en' })).toBe('Be helpful.');
    expect(bot.attachments).toBeUndefined();
  });

  it('requires a transcription model for voice input and defaults to 60 seconds', () => {
    const bot = createBot({ id: 'a', model: 'm', instructions: 'x', voice: { model: ' t ' } });
    expect(bot.voice).toEqual({ model: 't', maxSeconds: 60 });
    expect(() =>
      createBot({ id: 'a', model: 'm', instructions: 'x', voice: { model: '' } }),
    ).toThrow(/voice\.model is required/);
  });

  it('defaults attachments to images and PDFs up to 4 MB, 3 per message', () => {
    const bot = createBot({ id: 'a', model: 'm', instructions: 'x', attachments: { pdf: false } });
    expect(bot.attachments).toEqual({
      images: true,
      pdf: false,
      maxBytes: 4_000_000,
      maxPerMessage: 3,
      maxPdfPages: 40,
      maxPerConversation: 8,
    });
    expect(() =>
      createBot({
        id: 'a',
        model: 'm',
        instructions: 'x',
        attachments: { images: false, pdf: false },
      }),
    ).toThrow(/attachments must allow images or pdf/);
  });

  it('keeps instruction functions and overrides selected limits', () => {
    const bot = createBot({
      id: 'sales-pl',
      model: 'test-model',
      instructions: ({ locale }) => `Answer in ${locale}.`,
      limits: { maxSteps: 2 },
    });
    expect(bot.instructions({ locale: 'pl' })).toBe('Answer in pl.');
    expect(bot.limits.maxSteps).toBe(2);
    expect(bot.limits.maxOutputTokens).toBe(1024);
  });

  it('takes a page of the app as embedPath, and nothing that could leave it (ADR-0018)', () => {
    const base = { id: 'a', model: 'm', instructions: 'x' };
    expect(createBot(base).embedPath).toBeUndefined();
    expect(createBot({ ...base, embedPath: '/askdare/support' }).embedPath).toBe(
      '/askdare/support',
    );
    for (const embedPath of [
      'https://evil.example/x',
      '//evil.example',
      '/a/../b',
      'askdare',
      '/a?b=1',
    ]) {
      expect(() => createBot({ ...base, embedPath })).toThrow(
        /embedPath must be a path of this app/,
      );
    }
  });

  it('defaults the widget config and keeps allowed origins unique', () => {
    const bot = createBot({
      id: 'a',
      model: 'm',
      instructions: 'x',
      security: { allowedOrigins: ['https://example.com', 'https://example.com'] },
      widget: { title: 'Helper', locale: 'pl' },
    });
    expect(bot.security.allowedOrigins).toEqual(['https://example.com']);
    expect(bot.widget).toMatchObject({
      title: 'Helper',
      locale: 'pl',
      greeting: expect.any(String),
    });
  });

  it('defaults knowledge search to 5 results and allows no knowledge base', () => {
    const bot = createBot({
      id: 'a',
      model: 'm',
      instructions: 'x',
      knowledge: { vectorStoreId: 'vs_1' },
    });
    expect(bot.knowledge).toEqual({ vectorStoreId: 'vs_1', maxResults: 5 });
    expect(
      createBot({ id: 'a', model: 'm', instructions: 'x', knowledge: undefined }).knowledge,
    ).toBeUndefined();
  });

  it('takes an own index instead of a vector store, and one or the other', () => {
    const index = memoryKnowledgeIndex({ embedder: fakeEmbedder() });
    const bot = createBot({ id: 'a', model: 'm', instructions: 'x', knowledge: { index } });
    expect(bot.knowledge).toEqual({ vectorStoreId: undefined, index, maxResults: 5 });
    const both = { index, vectorStoreId: 'vs_1' } as unknown as BotDefinition['knowledge'];
    expect(() => createBot({ id: 'a', model: 'm', instructions: 'x', knowledge: both })).toThrow(
      /knowledge must have either vectorStoreId or index, not both/,
    );
    expect(() =>
      createBot({
        id: 'a',
        model: 'm',
        instructions: 'x',
        knowledge: {} as BotDefinition['knowledge'],
      }),
    ).toThrow(/either vectorStoreId or index/);
    const fake = { index: { search: () => [] } } as unknown as BotDefinition['knowledge'];
    expect(() => createBot({ id: 'a', model: 'm', instructions: 'x', knowledge: fake })).toThrow(
      /knowledge\.index must be a KnowledgeIndex/,
    );
  });

  it('reserves search_knowledge', () => {
    const tool = defineTool({
      name: 'search_knowledge',
      description: 'Mine.',
      input: z.object({}),
      execute: () => null,
    });
    expect(() => createBot({ id: 'a', model: 'm', instructions: 'x', tools: [tool] })).toThrow(
      /reserved name search_knowledge/,
    );
  });

  it('keeps web search off unless the bot turns it on, as a fallback by default (ADR-0038)', () => {
    const base = { id: 'a', model: 'm', instructions: 'x' };
    expect(createBot(base).webSearch).toBeUndefined();
    const bot = createBot({ ...base, knowledge: { vectorStoreId: 'vs_1' }, webSearch: {} });
    expect(bot.webSearch).toEqual({
      when: 'fallback',
      allowedDomains: [],
      contextSize: undefined,
      liveAccess: true,
      country: undefined,
      limits: { perTurn: 2, perVisitorPerDay: 10, perBotPerDay: 200 },
    });
    expect(
      createBot({
        ...base,
        webSearch: {
          when: 'always',
          allowedDomains: ['Gov.PL', 'gov.pl'],
          country: 'pl',
          limits: { perTurn: 1 },
        },
      }).webSearch,
    ).toMatchObject({
      allowedDomains: ['gov.pl'],
      country: 'PL',
      limits: { perTurn: 1, perVisitorPerDay: 10, perBotPerDay: 200 },
    });
  });

  it('refuses fallback without knowledge, and settings OpenAI would refuse', () => {
    const base = { id: 'a', model: 'm', instructions: 'x' };
    expect(() => createBot({ ...base, webSearch: {} })).toThrow(/webSearch\.when must be 'always'/);
    expect(() => createBot({ ...base, webSearch: { when: 'fallback' } })).toThrow(
      /webSearch\.when/,
    );
    const invalid: unknown[] = [
      { when: 'always', allowedDomains: ['https://gov.pl'] },
      { when: 'always', allowedDomains: [] },
      { when: 'always', allowedDomains: Array.from({ length: 101 }, (_, i) => `d${i}.pl`) },
      { when: 'always', country: 'Poland' },
      { when: 'always', limits: { perTurn: 0 } },
      { when: 'always', limits: { perTurn: 11 } },
      { when: 'always', preview: true },
      { when: 'sometimes' },
    ];
    for (const webSearch of invalid) {
      expect(() => createBot({ ...base, webSearch } as BotDefinition)).toThrow(/webSearch/);
    }
  });

  it('reserves web_search', () => {
    const tool = defineTool({
      name: 'web_search',
      description: 'Mine.',
      input: z.object({}),
      execute: () => null,
    });
    expect(() => createBot({ id: 'a', model: 'm', instructions: 'x', tools: [tool] })).toThrow(
      /reserved name web_search/,
    );
  });

  it('compacts from 20,000 to 272,000 tokens, and only when asked (ADR-0029)', () => {
    const base = { id: 'a', model: 'm', instructions: 'x' };
    expect(createBot({ ...base, limits: { compactAt: 20_000 } }).limits.compactAt).toBe(20_000);
    expect(createBot({ ...base, limits: { compactAt: 272_000 } }).limits.compactAt).toBe(272_000);
    for (const compactAt of [19_999, 272_001, 50_000.5]) {
      expect(() => createBot({ ...base, limits: { compactAt } })).toThrow(/compactAt/);
    }
  });

  it('checks the remote call limits (ADR-0038)', () => {
    const base = { id: 'a', model: 'm', instructions: 'x' };
    const bot = createBot({
      ...base,
      limits: { remoteCalls: { perTurn: 0, perBotPerDay: 50 } },
    });
    expect(bot.limits.remoteCalls).toEqual({ perTurn: 0, perBotPerDay: 50, perVisitorPerDay: 100 });
    expect(() => createBot({ ...base, limits: { remoteCalls: { perTurn: 51 } } })).toThrow(
      /remoteCalls\.perTurn/,
    );
    expect(() =>
      createBot({
        ...base,
        limits: { remoteCalls: { perDay: 5 } as unknown as { perBotPerDay: number } },
      }),
    ).toThrow(/remoteCalls/);
  });

  it('warns at startup when compactAt meets a store that keeps no items', () => {
    const bots = [
      createBot({ id: 'a', model: 'm', instructions: 'x', limits: { compactAt: 40_000 } }),
      createBot({ id: 'b', model: 'm', instructions: 'x' }),
    ];
    expect(compactionWarnings(bots, false)).toEqual([]);
    const warnings = compactionWarnings(bots, true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Bot "a" sets limits\.compactAt/);
  });

  it('is frozen', () => {
    const bot = createBot({ id: 'a', model: 'm', instructions: 'x' });
    expect(Object.isFrozen(bot)).toBe(true);
    expect(Object.isFrozen(bot.limits)).toBe(true);
  });

  it.each([
    [{ id: 'Bad Id', model: 'm', instructions: 'x' }, /id use 1-48 lowercase/],
    [{ id: 'ok', model: '  ', instructions: 'x' }, /model is required/],
    [{ id: 'ok', model: 'm', instructions: '' }, /instructions/],
    [{ id: 'ok', model: 'm', instructions: 'x', limits: { maxSteps: 50 } }, /limits\.maxSteps/],
    [
      {
        id: 'ok',
        model: 'm',
        instructions: 'x',
        security: { allowedOrigins: ['https://*.example.com'] },
      },
      /security\.allowedOrigins\.0 must be an https origin/,
    ],
    [
      {
        id: 'ok',
        model: 'm',
        instructions: 'x',
        security: { allowedOrigins: ['https://example.com/path'] },
      },
      /must be an https origin/,
    ],
    [{ id: 'ok', model: 'm', instructions: 'x', widget: { locale: 'english please' } }, /BCP 47/],
    [
      { id: 'ok', model: 'm', instructions: 'x', knowledge: { vectorStoreId: 'file-1' } },
      /knowledge\.vectorStoreId must be a vector store ID/,
    ],
    [
      {
        id: 'ok',
        model: 'm',
        instructions: 'x',
        knowledge: { vectorStoreId: 'vs_1', maxResults: 100 },
      },
      /knowledge\.maxResults/,
    ],
    [
      {
        id: 'ok',
        model: 'm',
        instructions: 'x',
        security: { allowedOrigins: ['http://www.example.com'] },
      },
      /https origin/,
    ],
  ])('rejects invalid definitions (%#)', (definition, message) => {
    expect(() => createBot(definition)).toThrow(message);
  });

  describe('widget.texts per language', () => {
    const define = (widget: NonNullable<Parameters<typeof createBot>[0]['widget']>) =>
      createBot({ id: 'a', model: 'm', instructions: 'x', widget });

    it('keeps the flat form for every language, with the shortcuts winning', () => {
      const bot = define({
        title: 'Shortcut',
        texts: { 'header.title': 'Flat', 'launcher.label': 'Questions?' },
      });
      expect(bot.widget.texts).toEqual({
        'header.title': 'Shortcut',
        'launcher.label': 'Questions?',
      });
      expect(bot.widget.textsByLocale).toEqual({});
      expect(widgetTexts(bot.widget, 'pl')).toBe(bot.widget.texts);
    });

    it('picks the set for the tag, then its primary subtag, else en for a language without a dictionary', () => {
      const bot = define({
        locale: 'auto',
        greeting: 'Hi from the shortcut',
        texts: {
          en: { 'launcher.label': 'Questions?' },
          'pl-PL': { 'launcher.label': 'Pytania?', 'welcome.greeting': 'Cześć' },
          NL: { 'launcher.label': 'Vragen?' },
        },
      });
      expect(Object.keys(bot.widget.textsByLocale)).toEqual(['en', 'pl-PL', 'nl']);
      expect(bot.widget.texts).toEqual({ 'welcome.greeting': 'Hi from the shortcut' });
      expect(widgetTexts(bot.widget, 'pl-PL')).toEqual({
        'launcher.label': 'Pytania?',
        'welcome.greeting': 'Cześć',
      });
      expect(widgetTexts(bot.widget, 'nl-BE')['launcher.label']).toBe('Vragen?');
      expect(widgetTexts(bot.widget, 'en-GB')['launcher.label']).toBe('Questions?');
      // Swedish has no dictionary, so it shows English, with the en set.
      expect(widgetTexts(bot.widget, 'sv')['launcher.label']).toBe('Questions?');
      // Another tag of the same language uses its set.
      expect(widgetTexts(bot.widget, 'pl')['launcher.label']).toBe('Pytania?');
      // Polish has a dictionary: without its set it gets only the shortcuts, never English texts.
      const englishOnly = define({
        locale: 'auto',
        greeting: 'Hi',
        texts: { en: { 'launcher.label': 'Q' } },
      });
      expect(widgetTexts(englishOnly.widget, 'pl')).toEqual({ 'welcome.greeting': 'Hi' });
      // The resolved shortcuts follow the bot's own language, English for auto.
      expect(bot.widget.launcherLabel).toBe('Questions?');
      expect(bot.widget.greeting).toBe('Hi from the shortcut');
    });

    it('keeps the greeting next to the launcher off unless the bot turns it on', () => {
      expect(define({}).widget.launcherGreeting).toBeUndefined();
      expect(define({ launcherGreeting: false }).widget.launcherGreeting).toBeUndefined();
      expect(define({ launcherGreeting: true }).widget.launcherGreeting).toEqual({
        delaySeconds: 5,
      });
      expect(define({ launcherGreeting: {} }).widget.launcherGreeting).toEqual({ delaySeconds: 5 });
      expect(define({ launcherGreeting: { delaySeconds: 1.5 } }).widget.launcherGreeting).toEqual({
        delaySeconds: 1.5,
      });
      // The welcome screen's greeting is another text: setting one doesn't turn the other on.
      expect(define({ greeting: 'Hi' }).widget.launcherGreeting).toBeUndefined();
      expect(() => define({ launcherGreeting: { delaySeconds: -1 } })).toThrow(
        /widget\.launcherGreeting/,
      );
      expect(() => define({ launcherGreeting: { delaySeconds: 601 } })).toThrow(
        /widget\.launcherGreeting/,
      );
      expect(() => define({ launcherGreeting: { text: 'Hi' } as never })).toThrow(
        /widget\.launcherGreeting/,
      );
    });

    it("resolves a fixed locale's shortcuts from its own set", () => {
      const bot = define({ locale: 'pl', texts: { pl: { 'header.title': 'Asystent' } } });
      expect(bot.widget.title).toBe('Asystent');
    });

    it('rejects unknown keys, invalid tags and the same language twice', () => {
      expect(() => define({ texts: { 'no.such.key': 'x' } as never })).toThrow(/widget\.texts/);
      expect(() => define({ texts: { en: { 'no.such.key': 'x' } } as never })).toThrow(
        /widget\.texts\.en/,
      );
      expect(() => define({ texts: { 'not a tag!': { 'launcher.label': 'x' } } })).toThrow(
        /BCP 47/,
      );
      expect(() =>
        define({ texts: { pl: { 'launcher.label': 'a' }, PL: { 'launcher.label': 'b' } } }),
      ).toThrow(/same language twice/);
      expect(() => define({ texts: { en: { 'launcher.label': '' } } })).toThrow(/widget\.texts/);
    });
  });

  describe('model settings (ADR-0036)', () => {
    const base = { id: 'a', instructions: 'x' };

    it('takes a string with no settings, as before', () => {
      const bot = createBot({ ...base, model: ' gpt-test ' });
      expect(bot.model).toBe('gpt-test');
      expect(bot.modelSettings).toEqual({});
    });

    it('takes the ID with a reasoning effort and a verbosity, and keeps model a string', () => {
      const bot = createBot({
        ...base,
        model: { id: ' gpt-test ', reasoning: { effort: 'low' }, verbosity: 'high' },
      });
      expect(bot.model).toBe('gpt-test');
      expect(bot.modelSettings).toEqual({ reasoningEffort: 'low', verbosity: 'high' });
      expect(createBot({ ...base, model: { id: 'm' } }).modelSettings).toEqual({});
    });

    it('rejects a typo at startup with the path of the field', () => {
      const definition = (model: unknown) => ({ ...base, model }) as BotDefinition;
      expect(() => createBot(definition({ id: 'm', reasoning: { effort: 'hihg' } }))).toThrow(
        /model\.reasoning\.effort Invalid option/,
      );
      expect(() => createBot(definition({ id: 'm', verbosity: 'short' }))).toThrow(
        /model\.verbosity Invalid option/,
      );
      expect(() => createBot(definition({ id: 'm', reasoningEffort: 'low' }))).toThrow(
        /model Unrecognized key: "reasoningEffort"\.$/,
      );
      expect(() =>
        createBot(definition({ id: 'm', reasoning: { effort: 'low', mode: 'pro' } })),
      ).toThrow(/model\.reasoning Unrecognized key: "mode"/);
    });

    it('names the environment variable when the ID is missing, in either form', () => {
      const definition = (model: unknown) => ({ ...base, model }) as BotDefinition;
      expect(() => createBot(definition(undefined))).toThrow(/ASKDARE_MODEL/);
      expect(() => createBot(definition(''))).toThrow(/model is required.*ASKDARE_MODEL/);
      expect(() => createBot(definition({ id: '', verbosity: 'low' }))).toThrow(
        /model\.id is required.*ASKDARE_MODEL/,
      );
    });
  });

  describe('transparency (ADR-0045)', () => {
    const base = { id: 'a', model: 'm', instructions: 'x' };

    it('marks answers and tells the bot to say it is an AI, unless the bot turns one off', () => {
      expect(createBot(base).transparency).toEqual({ marking: true, selfDisclosure: true });
      expect(createBot({ ...base, transparency: { marking: false } }).transparency).toEqual({
        marking: false,
        selfDisclosure: true,
      });
      expect(createBot({ ...base, transparency: { selfDisclosure: false } }).transparency).toEqual({
        marking: true,
        selfDisclosure: false,
      });
    });

    it('rejects a typo at startup', () => {
      const transparency = { mark: false } as unknown as NonNullable<BotDefinition['transparency']>;
      expect(() => createBot({ ...base, transparency })).toThrow(/Unrecognized key: "mark"/);
    });
  });

  describe('handoff.live.wholeConversation (ADR-0044, as built in 0.10-l2)', () => {
    const base = { id: 'a', model: 'm', instructions: 'x' };
    type Whole = boolean | LiveWholeConversation;
    const whole = (
      wholeConversation: Whole | undefined,
      content: 'none' | 'summary' | 'transcript' | 'absent' = 'transcript',
    ) =>
      createBot({
        ...base,
        handoff: {
          ...(content === 'absent' ? {} : { content }),
          live: wholeConversation === undefined ? {} : { wholeConversation },
        },
      }).handoff?.live?.wholeConversation;

    it('is off when absent or false', () => {
      expect(whole(undefined)).toBeUndefined();
      expect(whole(false)).toBeUndefined();
      expect(createBot({ ...base, handoff: { live: true } }).handoff?.live).toHaveProperty(
        'wholeConversation',
        undefined,
      );
    });

    it('resolves true and {} to 200 messages and 100,000 characters, and keeps set values', () => {
      expect(whole(true)).toEqual({ maxMessages: 200, maxCharacters: 100_000 });
      expect(whole({})).toEqual({ maxMessages: 200, maxCharacters: 100_000 });
      expect(whole({ maxMessages: 1 })).toEqual({ maxMessages: 1, maxCharacters: 100_000 });
      expect(whole({ maxMessages: 1_000, maxCharacters: 400_000 })).toEqual({
        maxMessages: 1_000,
        maxCharacters: 400_000,
      });
      expect(whole({ maxCharacters: 4_000 })).toEqual({ maxMessages: 200, maxCharacters: 4_000 });
    });

    it('refuses limits out of range with a TypeError that names the option', () => {
      const cases: [Whole, string][] = [
        [{ maxMessages: 0 }, 'maxMessages'],
        [{ maxMessages: 1_001 }, 'maxMessages'],
        [{ maxMessages: 1.5 }, 'maxMessages'],
        [{ maxCharacters: 3_999 }, 'maxCharacters'],
        [{ maxCharacters: 400_001 }, 'maxCharacters'],
      ];
      for (const [value, option] of cases) {
        expect(() => whole(value), JSON.stringify(value)).toThrow(TypeError);
        expect(() => whole(value), JSON.stringify(value)).toThrow(
          `handoff.live.wholeConversation.${option}`,
        );
      }
      expect(() => whole({ maxMessage: 5 } as Whole)).toThrow(/Unrecognized key: "maxMessage"/);
    });

    it("needs handoff.content 'transcript', and says which content it got", () => {
      for (const content of ['absent', 'none', 'summary'] as const) {
        const refused = () => whole(true, content);
        const got = content === 'absent' ? 'none' : content;
        expect(refused, content).toThrow(TypeError);
        expect(refused, content).toThrow(
          `handoff.live.wholeConversation needs handoff.content 'transcript', got '${got}'`,
        );
        expect(() => whole(false, content), content).not.toThrow();
        expect(() => whole({ maxMessages: 5 }, content), content).toThrow(/handoff\.content/);
      }
    });
  });
});

describe('handoff.live.answerIn (ADR-0057, decision 1)', () => {
  const base = { id: 'a', model: 'm', instructions: 'x' };
  const live = (answerIn: unknown) =>
    createBot({
      ...base,
      handoff: { live: { answerIn } as { answerIn?: 'both' | 'channel' | 'console' } },
    }).handoff?.live;

  it("accepts 'both', 'channel' and 'console', and resolves 'both' and unset to no answerIn", () => {
    expect(live('channel')?.answerIn).toBe('channel');
    expect(live('console')?.answerIn).toBe('console');
    expect(live('both')).not.toHaveProperty('answerIn');
    expect(live(undefined)).not.toHaveProperty('answerIn');
    expect(createBot({ ...base, handoff: { live: true } }).handoff?.live).not.toHaveProperty(
      'answerIn',
    );
  });

  it('refuses any other value with a TypeError that names the option', () => {
    for (const value of ['slack', 3, null, 'Both', '']) {
      expect(() => live(value), String(value)).toThrow(TypeError);
      expect(() => live(value), String(value)).toThrow(
        "handoff.live.answerIn must be 'both', 'channel' or 'console'",
      );
    }
  });
});

describe('handoff.live.join (ADR-0055, decision 8)', () => {
  const base = { id: 'a', model: 'm', instructions: 'x' };
  const join = (value: unknown) =>
    createBot({ ...base, handoff: { live: { join: value as boolean | LiveJoin } } }).handoff?.live
      ?.join;

  it('is off when absent or false', () => {
    expect(createBot({ ...base, handoff: { live: true } }).handoff?.live?.join).toBeUndefined();
    expect(join(undefined)).toBeUndefined();
    expect(join(false)).toBeUndefined();
  });

  it('resolves true and {} to 15 seconds with the notice, and keeps set values', () => {
    expect(join(true)).toEqual({ checkSeconds: 15, notice: true });
    expect(join({})).toEqual({ checkSeconds: 15, notice: true });
    expect(join({ checkSeconds: 5 })).toEqual({ checkSeconds: 5, notice: true });
    expect(join({ checkSeconds: 60, notice: false })).toEqual({ checkSeconds: 60, notice: false });
    expect(join({ checkSeconds: false })).toEqual({ checkSeconds: false, notice: true });
    expect(join({ notice: false })).toEqual({ checkSeconds: 15, notice: false });
  });

  it('refuses checkSeconds out of range or not whole, with a TypeError that names the option', () => {
    for (const checkSeconds of [4, 61, 7.5, 0, true, '15', null]) {
      const refused = () => join({ checkSeconds });
      expect(refused, String(checkSeconds)).toThrow(TypeError);
      expect(refused, String(checkSeconds)).toThrow(
        'handoff.live.join.checkSeconds must be a whole number from 5 to 60, or false',
      );
    }
    expect(() => join({ notice: 'yes' })).toThrow('handoff.live.join.notice must be true or false');
  });

  it('refuses an unknown key with the option’s path, and a value of the wrong type', () => {
    expect(() => join({ checkSecond: 15 })).toThrow(TypeError);
    expect(() => join({ checkSecond: 15 })).toThrow(/handoff\.live\.join.*Unrecognized key/);
    expect(() => join('yes')).toThrow(TypeError);
  });
});

describe('handoff.unavailable (ADR-0056)', () => {
  const contact = defineForm({
    name: 'contact',
    model: false,
    title: 'Contact',
    fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
  });
  const note = defineForm({
    name: 'note',
    model: false,
    title: 'Leave a message',
    fields: [{ name: 'text', type: 'textarea', label: 'Message' }],
  });
  const base = { id: 'a', model: 'm', instructions: 'x', forms: [contact, note] };
  const available = () => false;
  const bot = (unavailable: unknown, handoff: Record<string, unknown> = { available }) =>
    createBot({
      ...base,
      handoff: { form: 'contact', ...handoff, unavailable } as BotDefinition['handoff'],
    });
  /** Asserts a TypeError that names `path` with `why`. */
  const refuses = (unavailable: unknown, path: string, why: RegExp | string) => {
    const label = JSON.stringify(unavailable);
    expect(() => bot(unavailable), label).toThrow(TypeError);
    expect(() => bot(unavailable), label).toThrow(path);
    expect(() => bot(unavailable), label).toThrow(why);
  };

  it('is undefined without the option, and resolves the defaults with it', () => {
    expect(createBot({ ...base, handoff: { available } }).handoff?.unavailable).toBeUndefined();
    expect(bot({})?.handoff?.unavailable).toEqual({
      hide: false,
      form: contact,
      message: undefined,
      link: undefined,
      afterMissed: false,
    });
    expect(bot({}, { available, form: undefined }).handoff?.unavailable?.form).toBe(false);
    expect(bot({ form: 'note', hide: 'button' }).handoff?.unavailable).toMatchObject({
      hide: 'button',
      form: note,
    });
    expect(bot({ form: false, hide: true }).handoff?.unavailable).toMatchObject({
      hide: true,
      form: false,
    });
  });

  it('normalizes static words and keeps functions as they are', () => {
    const message = () => 'Later.';
    expect(
      bot({
        message: { EN: ' We answer at 9. ', pl: 'Odpowiadamy o 9.' },
        link: { url: 'https://example.com/book', label: ' Book a call ' },
      }).handoff?.unavailable,
    ).toMatchObject({
      message: { en: 'We answer at 9.', pl: 'Odpowiadamy o 9.' },
      link: { url: 'https://example.com/book', label: 'Book a call' },
    });
    expect(bot({ message }).handoff?.unavailable?.message).toBe(message);
    expect(bot({ message: `line one\nline two` }).handoff?.unavailable?.message).toBe(
      'line one\nline two',
    );
    expect(bot({ message: 'x'.repeat(500) }).handoff?.unavailable?.message).toHaveLength(500);
    expect(() =>
      bot({ link: { url: 'mailto:team@example.com', label: 'x'.repeat(120) } }),
    ).not.toThrow();
    expect(() => bot({ link: { url: 'tel:+48123456789', label: 'Call us' } })).not.toThrow();
  });

  it('needs handoff.available', () => {
    expect(() => bot({}, {})).toThrow(TypeError);
    expect(() => bot({}, {})).toThrow('handoff.unavailable needs handoff.available');
  });

  it('refuses a form that names no form in forms, and form: true', () => {
    refuses({ form: 'missing' }, 'handoff.unavailable.form', 'must name a form in forms');
    refuses({ form: true }, 'handoff.unavailable.form', 'must name a form in forms');
  });

  it('refuses a hide other than true, false or button', () => {
    refuses({ hide: 'yes' }, 'handoff.unavailable.hide', "must be true, false or 'button'");
    refuses({ hide: 1 }, 'handoff.unavailable.hide', "must be true, false or 'button'");
  });

  describe('afterMissed (decision 4)', () => {
    const live = { available, live: true };
    const path = 'handoff.unavailable.afterMissed';

    it('is false by default, and takes true with a live chat and something to offer', () => {
      expect(bot({}, live).handoff?.unavailable?.afterMissed).toBe(false);
      expect(bot({ afterMissed: false }).handoff?.unavailable?.afterMissed).toBe(false);
      expect(bot({ afterMissed: true }, live).handoff?.unavailable?.afterMissed).toBe(true);
      // The form for a message alone, the words alone, or the link alone is enough.
      expect(() => bot({ afterMissed: true, form: 'note' }, live)).not.toThrow();
      expect(() =>
        bot({ afterMissed: true, form: false, message: 'Back at 9.' }, live),
      ).not.toThrow();
      expect(() =>
        bot(
          { afterMissed: true, form: false, link: { url: 'https://example.com/b', label: 'Book' } },
          live,
        ),
      ).not.toThrow();
      expect(() =>
        bot(
          { afterMissed: true, message: () => undefined },
          { available, live: true, form: undefined },
        ),
      ).not.toThrow();
    });

    it('refuses a value that is not a boolean', () => {
      refuses({ afterMissed: 'yes' }, path, 'must be true or false');
      refuses({ afterMissed: 1 }, path, 'must be true or false');
    });

    it('refuses true without handoff.live', () => {
      refuses({ afterMissed: true }, path, 'needs handoff.live: only a live chat can be missed');
      expect(() => bot({ afterMissed: true }, { available, live: false })).toThrow(path);
    });

    it('refuses true with nothing to offer', () => {
      const why = 'has nothing to offer: set unavailable.form, message or link';
      const refused = (unavailable: unknown, handoff: Record<string, unknown>) => {
        expect(() => bot(unavailable, handoff)).toThrow(TypeError);
        expect(() => bot(unavailable, handoff)).toThrow(path);
        expect(() => bot(unavailable, handoff)).toThrow(why);
      };
      refused({ afterMissed: true, form: false }, live);
      // Neither unavailable.form nor handoff.form.
      refused({ afterMissed: true }, { ...live, form: undefined });
    });

    it('still needs handoff.available', () => {
      expect(() => bot({ afterMissed: true }, { live: true })).toThrow(
        'handoff.unavailable needs handoff.available',
      );
    });
  });

  it('refuses a message that is empty, too long, badly tagged or holds a control character', () => {
    const path = 'handoff.unavailable.message';
    refuses({ message: '  ' }, path, 'must not be empty');
    refuses({ message: 'x'.repeat(501) }, path, 'must be at most 500 characters');
    refuses({ message: { 'not a tag!': 'Hi' } }, path, 'BCP 47');
    refuses({ message: 'Tab\there' }, path, 'no control character but a line feed');
    refuses({ message: { en: 'Fine', pl: 'Bell\u0007' } }, path, 'no control character');
    refuses({ message: 42 }, path, 'must be a string or a map');
  });

  it('refuses javascript:, http: and data: links', () => {
    for (const url of [
      'javascript:alert(1)',
      'http://example.com/book',
      'data:text/html,<b>hi</b>',
      'ftp://example.com/',
    ]) {
      refuses({ link: { url, label: 'Book' } }, 'handoff.unavailable.link.url', 'https:, mailto:');
    }
  });

  it('refuses a URL that is too long, holds whitespace, has a user name or no host', () => {
    const path = 'handoff.unavailable.link.url';
    const long = `https://example.com/${'a'.repeat(2_049 - 'https://example.com/'.length)}`;
    expect(long).toHaveLength(2_049);
    refuses({ link: { url: long, label: 'Book' } }, path, 'https:');
    expect(() => bot({ link: { url: long.slice(0, 2_048), label: 'Book' } })).not.toThrow();
    refuses({ link: { url: 'https://example.com/a b', label: 'Book' } }, path, 'whitespace');
    refuses({ link: { url: 'https://example.com/\u0000', label: 'Book' } }, path, 'https:');
    refuses({ link: { url: 'https://anna@example.com/', label: 'Book' } }, path, 'user name');
    refuses({ link: { url: 'https://a:b@example.com/', label: 'Book' } }, path, 'password');
    refuses({ link: { url: 'https://', label: 'Book' } }, path, 'host');
    refuses({ link: { url: 'https:example.com', label: 'Book' } }, path, 'https:');
  });

  it('refuses a label that is empty, too long or not on one line', () => {
    const path = 'handoff.unavailable.link.label';
    const url = 'https://example.com/book';
    refuses({ link: { url, label: ' ' } }, path, 'must not be empty');
    refuses({ link: { url, label: 'x'.repeat(121) } }, path, 'must be at most 120 characters');
    refuses({ link: { url, label: 'Book\na call' } }, path, 'one line');
    refuses({ link: { url, label: { en: 'Book', pl: 'Umów\u2028rozmowę' } } }, path, 'one line');
  });

  it('refuses a link with an unknown key or of the wrong type', () => {
    refuses(
      { link: { url: 'https://example.com/', label: 'Book', target: '_top' } },
      'handoff.unavailable.link',
      'unknown key "target"',
    );
    refuses({ link: 'https://example.com/' }, 'handoff.unavailable.link', '{ url, label }');
  });
});

describe('handoff.unavailable refuses DEL and C1 controls at startup (ADR-0056)', () => {
  const build = (unavailable: unknown) => () =>
    createBot({
      id: 'a',
      model: 'm',
      instructions: 'x',
      handoff: { available: () => false, unavailable } as BotDefinition['handoff'],
    });

  it('names the option for a control in a message, a URL or a label', () => {
    // From code points: these characters are invisible, and a stray escape could hide them.
    for (const control of [0x7f, 0x80, 0x85, 0x9f].map((code) => String.fromCharCode(code))) {
      expect(build({ message: `Back${control} at 9.` })).toThrow(
        'handoff.unavailable.message must be plain text with no control character but a line feed',
      );
      expect(build({ link: { url: `https://example.com/bo${control}ok`, label: 'Book' } })).toThrow(
        'handoff.unavailable.link.url must be an https:, mailto: or tel: URL',
      );
      expect(build({ link: { url: 'https://example.com/', label: `Bo${control}ok` } })).toThrow(
        'handoff.unavailable.link.label must be plain text on one line',
      );
    }
  });
});

describe('handoff.unavailable refuses a password in a link (ADR-0056)', () => {
  it('names the URL for an https: URL with a password but no user name', () => {
    expect(() =>
      createBot({
        id: 'a',
        model: 'm',
        instructions: 'x',
        handoff: {
          available: () => false,
          unavailable: { link: { url: 'https://:secret@example.com/', label: 'Book' } },
        },
      }),
    ).toThrow('handoff.unavailable.link.url must be an https:, mailto: or tel: URL');
  });
});

describe("handoff.unavailable.link's scheme is the start of its URL (ADR-0056)", () => {
  it('refuses at startup a URL that holds an allowed scheme only later', () => {
    for (const url of [
      "javascript:alert('https://x')",
      'data:text/html,https://x',
      'javascript:alert(1)//mailto:a',
      'http://evil.example/?https://x',
      "javascript:alert('tel:1')",
      'data:text/html,tel:1',
      'javascript:alert(1)//tel:1',
      'http://evil.example/?tel:1',
    ]) {
      expect(
        () =>
          createBot({
            id: 'a',
            model: 'm',
            instructions: 'x',
            handoff: {
              available: () => false,
              unavailable: { link: { url, label: 'Book' } },
            },
          }),
        url,
      ).toThrow('handoff.unavailable.link.url must be an https:, mailto: or tel: URL');
    }
  });
});

describe('widget.times (ADR-0058)', () => {
  const definition = (times: unknown): BotDefinition =>
    ({ id: 'support', model: 'm', instructions: 'x', widget: { times } }) as BotDefinition;
  const resolved = (times: unknown) => createBot(definition(times)).widget.times;
  const DEFAULTS = {
    show: 'live',
    messages: 'group',
    days: true,
    groupMinutes: 5,
    clock: 'auto',
  } as const;

  it('shows times on a live chat by default, one per group of 5 minutes, with days and the reader’s clock', () => {
    expect(createBot({ id: 'support', model: 'm', instructions: 'x' }).widget.times).toEqual(
      DEFAULTS,
    );
    expect(resolved(undefined)).toEqual(DEFAULTS);
    expect(resolved({})).toEqual(DEFAULTS);
  });

  it('takes true as all, and every other form with the defaults for what it leaves out', () => {
    expect(resolved(true)).toEqual({ ...DEFAULTS, show: 'all' });
    expect(resolved('all')).toEqual({ ...DEFAULTS, show: 'all' });
    expect(resolved('live')).toEqual(DEFAULTS);
    expect(resolved(false)).toEqual({ ...DEFAULTS, show: false });
    expect(resolved({ show: true })).toEqual({ ...DEFAULTS, show: 'all' });
    expect(resolved({ show: false })).toEqual({ ...DEFAULTS, show: false });
    expect(resolved({ messages: 'each', clock: '24h' })).toEqual({
      ...DEFAULTS,
      messages: 'each',
      clock: '24h',
    });
    expect(
      resolved({ show: 'all', messages: false, days: false, groupMinutes: 60, clock: '12h' }),
    ).toEqual({ show: 'all', messages: false, days: false, groupMinutes: 60, clock: '12h' });
    expect(resolved({ messages: 'hover', groupMinutes: 1 })).toEqual({
      ...DEFAULTS,
      messages: 'hover',
      groupMinutes: 1,
    });
  });

  const WHOLE = "widget.times must be true, false, 'live', 'all' or an object of options.";
  const OPTIONS = 'The options are show, messages, days, groupMinutes, clock.';
  const MINUTES = 'widget.times.groupMinutes must be a whole number from 1 to 60.';
  it.each([
    [null, WHOLE],
    ['each', WHOLE],
    [5, WHOLE],
    [[], WHOLE],
    [{ format: 'short' }, `widget.times.format is not an option. ${OPTIONS}`],
    [{ show: 'some' }, "widget.times.show must be true, false, 'live' or 'all'."],
    [{ show: null }, "widget.times.show must be true, false, 'live' or 'all'."],
    [{ messages: 'every' }, "widget.times.messages must be 'group', 'each', 'hover' or false."],
    [{ messages: true }, "widget.times.messages must be 'group', 'each', 'hover' or false."],
    [{ days: 'yes' }, 'widget.times.days must be true or false.'],
    [{ days: null }, 'widget.times.days must be true or false.'],
    [{ groupMinutes: 0 }, MINUTES],
    [{ groupMinutes: 61 }, MINUTES],
    [{ groupMinutes: 1.5 }, MINUTES],
    [{ groupMinutes: '5' }, MINUTES],
    [{ clock: '36h' }, "widget.times.clock must be 'auto', '12h' or '24h'."],
  ])('refuses %j with a TypeError that names the bot and the option', (times, problem) => {
    const define = (): unknown => defineBot(definition(times));
    expect(define).toThrow(TypeError);
    // The whole message, so it never ends with two periods.
    expect(define).toThrow(new TypeError(`[askdare] Invalid bot "support": ${problem}`));
  });

  it('reports a bad times option among the bot’s other problems', () => {
    const define = () =>
      createBot({
        id: 'support',
        model: 'm',
        instructions: 'x',
        widget: { title: '', times: { groupMinutes: 0 } },
      });
    expect(define).toThrow(/: widget\.title .+; widget\.times\.groupMinutes must be a whole/);
    expect(define).toThrow(/from 1 to 60\.$/);
  });
});

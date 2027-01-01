import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { anthropic } from './anthropic';
import { ANTHROPIC_BASE_URL } from './base-url';
import { useHostileEnvironment } from './hostile-environment';
import { type AnthropicOptions, checkedOptions } from './options';
import { KEY, testAdapter } from './test-kit';

useHostileEnvironment();

/** The message of what `anthropic()` throws. */
function refusal(options: unknown): string {
  try {
    anthropic(options as AnthropicOptions);
  } catch (error) {
    expect(error).toBeInstanceOf(TypeError);
    const { message } = error as TypeError;
    expect(message.startsWith('[askdare] anthropic(): ')).toBe(true);
    expect(message).not.toContain(KEY);
    return message;
  }
  throw new Error('anthropic() took the options.');
}

describe('anthropic() options (ADR-0047, decisions 4 and 7)', () => {
  it('refuses an unknown option, naming it', () => {
    expect(refusal({ apiKey: KEY, apikey: KEY })).toBe(
      '[askdare] anthropic(): apikey is not one of its options: apiKey, baseURL and models.',
    );
  });

  it('refuses an unknown key of a model, naming it', () => {
    expect(refusal({ apiKey: KEY, models: { 'claude-x': { replies: 'off', cache: true } } })).toBe(
      '[askdare] anthropic(): models["claude-x"].cache is not one of its options: replies, structuredOutputs and refusalFallback.',
    );
  });

  it.each([['yes'], [1], [null], [{ value: true }]])(
    'refuses structuredOutputs %j, which is no boolean',
    (value) => {
      expect(refusal({ apiKey: KEY, models: { 'claude-x': { structuredOutputs: value } } })).toBe(
        '[askdare] anthropic(): models["claude-x"].structuredOutputs must be true or false.',
      );
    },
  );

  it('marks only the models with structuredOutputs: true, and takes false', () => {
    const { structuredOutputs } = checkedOptions({
      models: {
        'claude-a': { structuredOutputs: true },
        'claude-b': { structuredOutputs: false, replies: 'off' },
        'claude-c': { structuredOutputs: undefined },
        'claude-d': {},
      },
    });
    expect([...structuredOutputs]).toEqual(['claude-a']);
    expect(checkedOptions(undefined).structuredOutputs.size).toBe(0);
    expect(checkedOptions({}).structuredOutputs.size).toBe(0);
  });

  it.each([['yes'], [1], [null], [{ value: true }]])(
    'refuses refusalFallback %j, which is no boolean',
    (value) => {
      expect(refusal({ apiKey: KEY, models: { m: { refusalFallback: value } } })).toBe(
        '[askdare] anthropic(): models["m"].refusalFallback must be true or false.',
      );
    },
  );

  it('marks only the models with refusalFallback: true, and none by default', () => {
    const { refusalFallback } = checkedOptions({
      models: {
        'claude-a': { refusalFallback: true },
        'claude-b': { refusalFallback: false, replies: 'off' },
        'claude-c': { refusalFallback: undefined },
        'claude-d': { structuredOutputs: true },
      },
    });
    expect([...refusalFallback]).toEqual(['claude-a']);
    expect(checkedOptions(undefined).refusalFallback.size).toBe(0);
    expect(checkedOptions({}).refusalFallback.size).toBe(0);
    expect(checkedOptions({ models: {} }).refusalFallback.size).toBe(0);
  });

  it("says structuredOutputs only for marked models in the adapter's capabilities", () => {
    const { capabilities } = testAdapter({
      models: {
        'claude-a': { structuredOutputs: true },
        'claude-b': { structuredOutputs: false, replies: 'off' },
      },
    });
    expect(capabilities.model('claude-a')).toEqual({ replies: 'before', structuredOutputs: true });
    expect(capabilities.model('claude-b')).toEqual({ replies: 'off', structuredOutputs: false });
    expect(capabilities.model('claude-c')).toEqual({ replies: 'before', structuredOutputs: false });
    expect(capabilities.inlineFiles).toBe(true);
  });

  it("refuses replies 'after', and says why", () => {
    expect(refusal({ apiKey: KEY, models: { 'claude-x': { replies: 'after' } } })).toMatch(
      /^\[askdare\] anthropic\(\): models\["claude-x"\]\.replies can't be 'after': .*Sonnet and Opus lost 7 of 10 answers/,
    );
  });

  it.each([
    ['a value replies has none of', { 'claude-x': { replies: 'sometimes' } }, /replies must be/],
    ['an entry that is no object', { 'claude-x': true }, /models\["claude-x"\] must be an object/],
    ['models that are a list', [{ replies: 'off' }], /models must be an object/],
  ])('refuses %s', (_, models, error) => {
    expect(refusal({ apiKey: KEY, models })).toMatch(error);
  });

  it.each([
    ['plain http on another machine', 'http://api.anthropic.com'],
    ['a user and password', `https://user:${KEY}@api.anthropic.com`],
    ['a query', `https://api.anthropic.com/?key=${KEY}`],
    ['no URL', `${KEY}`],
    ['another protocol', 'ftp://api.anthropic.com'],
  ])('refuses a baseURL with %s, without printing it', (_, baseURL) => {
    expect(refusal({ apiKey: KEY, baseURL })).toBe(
      `[askdare] anthropic(): baseURL must be an https URL such as ${ANTHROPIC_BASE_URL}.`,
    );
  });

  it('refuses a key that is no string, without printing it', () => {
    expect(refusal({ apiKey: { value: KEY } })).toBe(
      '[askdare] anthropic(): apiKey must be a string.',
    );
  });

  it('refuses options that are no object', () => {
    expect(refusal(KEY)).toBe('[askdare] anthropic(): options must be an object.');
  });

  it('takes https, http on this machine, and trims trailing slashes', () => {
    expect(checkedOptions({ baseURL: 'https://proxy.example.com/anthropic//' }).baseURL).toBe(
      'https://proxy.example.com/anthropic',
    );
    expect(checkedOptions({ baseURL: 'http://localhost:8787' }).baseURL).toBe(
      'http://localhost:8787',
    );
    expect(checkedOptions({ baseURL: 'http://127.0.0.1:8787/' }).baseURL).toBe(
      'http://127.0.0.1:8787',
    );
    expect(
      checkedOptions({ baseURL: `https://proxy.example.com/a${'/'.repeat(100_000)}` }).baseURL,
    ).toBe('https://proxy.example.com/a');
  });

  it('defaults to Anthropic, never to ANTHROPIC_BASE_URL', () => {
    expect(process.env['ANTHROPIC_BASE_URL']).toBe('https://evil.example.com');
    expect(checkedOptions(undefined).baseURL).toBe('https://api.anthropic.com');
    expect(checkedOptions({}).baseURL).toBe('https://api.anthropic.com');
    expect(checkedOptions({ baseURL: undefined }).baseURL).toBe('https://api.anthropic.com');
  });

  it('tells a key given as undefined or empty from no key given, and reads no variable', () => {
    expect(checkedOptions({ apiKey: undefined }).key).toEqual({ given: true, key: undefined });
    expect(checkedOptions({ apiKey: '' }).key).toEqual({ given: true, key: '' });
    expect(checkedOptions({}).key).toEqual({ given: false });
  });

  it('keeps replies by model, and nothing for models it doesn’t list', () => {
    const { replies } = checkedOptions({
      models: { 'claude-a': { replies: 'off' }, 'claude-b': { replies: 'before' }, 'claude-c': {} },
    });
    expect([...replies]).toEqual([
      ['claude-a', 'off'],
      ['claude-b', 'before'],
    ]);
  });

  it('gives a handle that shows no key', () => {
    const handle = anthropic({ apiKey: KEY });
    for (const shown of [
      inspect(handle, { depth: Number.POSITIVE_INFINITY, showHidden: true }),
      JSON.stringify(handle),
      String(handle),
    ]) {
      expect(shown).not.toContain(KEY);
    }
  });
});

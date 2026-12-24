import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { resolveProvider } from './model-provider';
import {
  classifyOpenRouter,
  OPENROUTER_CAPABILITIES,
  OPENROUTER_INCLUDE,
  type OpenRouterOptions,
  openRouter,
  openRouterCost,
} from './open-router';
import type { UpstreamFailure } from './profile';

const profileOf = (options?: OpenRouterOptions) => resolveProvider(openRouter(options)).profile;

describe('openRouter() options', () => {
  it('works with none: strict routing, no attribution, the key from the environment', () => {
    const { profile, apiKey } = resolveProvider(openRouter());
    expect(apiKey).toBeUndefined();
    expect(profile).toMatchObject({
      id: 'openrouter',
      keyVariable: 'OPENROUTER_API_KEY',
      baseURL: 'https://openrouter.ai/api/v1',
      headers: {},
    });
    expect(profile.turnFields('any/model')).toEqual({
      provider: { zdr: true, data_collection: 'deny' },
      include: [...OPENROUTER_INCLUDE],
    });
  });

  it('gives a model that is not in the map the conservative defaults', () => {
    const profile = profileOf({ models: { 'a/known': { promptCache: true } } });
    expect(profile.configures('a/known')).toBe(true);
    expect(profile.configures('a/other')).toBe(false);
    expect(profile.model('a/other')).toEqual({
      replies: 'after',
      promptCache: false,
      structuredOutputs: false,
    });
    expect(profile.model('a/known').promptCache).toBe(true);
    // An inherited property is no entry.
    expect(profile.configures('constructor')).toBe(false);
  });

  it('asks for prompt caching only where the map says so', () => {
    const profile = profileOf({ models: { 'a/cached': { promptCache: true } } });
    expect(profile.turnFields('a/cached')).toMatchObject({ cache_control: { type: 'ephemeral' } });
    expect(profile.turnFields('a/plain')).not.toHaveProperty('cache_control');
  });

  it('relaxes routing only as told, for turns and the grader alike', () => {
    const profile = profileOf({ routing: { dataCollection: 'allow' } });
    expect(profile.turnFields('a/b')).toMatchObject({
      provider: { zdr: true, data_collection: 'allow' },
    });
    expect(profile.graderFields('a/b')).toEqual({
      provider: { zdr: true, data_collection: 'allow', require_parameters: true },
    });
  });

  it('sends attribution headers only when set', () => {
    expect(profileOf({ attribution: { url: 'https://example.com' } }).headers).toEqual({
      'HTTP-Referer': 'https://example.com/',
    });
    expect(
      profileOf({ attribution: { url: 'https://example.com', title: 'Example' } }).headers,
    ).toEqual({ 'HTTP-Referer': 'https://example.com/', 'X-OpenRouter-Title': 'Example' });
  });

  it('takes the EU address, and http only on this machine', () => {
    expect(profileOf({ baseURL: 'https://eu.openrouter.ai/api/v1/' }).baseURL).toBe(
      'https://eu.openrouter.ai/api/v1',
    );
    expect(profileOf({ baseURL: 'http://localhost:4000/v1' }).baseURL).toBe(
      'http://localhost:4000/v1',
    );
  });

  it.each<[string, unknown, RegExp]>([
    ['an unknown option', { route: {} }, /route is not an option/],
    ['an unknown routing option', { routing: { ZDR: false } }, /routing\.ZDR is not an option/],
    ['a routing value of another type', { routing: { zdr: 'no' } }, /routing\.zdr must be/],
    ['another data collection', { routing: { dataCollection: 'none' } }, /dataCollection must be/],
    ['an unknown model option', { models: { 'a/b': { cache: true } } }, /cache is not an option/],
    ['another replies mode', { models: { 'a/b': { replies: 'never' } } }, /replies must be/],
    ['a flag of another type', { models: { 'a/b': { promptCache: 1 } } }, /promptCache must be/],
    ['a model that is no object', { models: { 'a/b': true } }, /must be an object/],
    ['a plain http address', { baseURL: 'http://openrouter.ai/api/v1' }, /https URL/],
    ['an address with a password', { baseURL: 'https://u:p@openrouter.ai' }, /https URL/],
    ['no address', { baseURL: 'openrouter' }, /https URL/],
    ['an attribution without a URL', { attribution: { url: 'example' } }, /attribution\.url/],
    [
      'a title a header cannot carry',
      { attribution: { url: 'https://example.com', title: 'Zażółć\n' } },
      /attribution\.title/,
    ],
  ])('refuses %s', (_, options, message) => {
    expect(() => openRouter(options as OpenRouterOptions)).toThrow(TypeError);
    expect(() => openRouter(options as OpenRouterOptions)).toThrow(message);
  });

  it('shows neither its key nor its settings when printed', () => {
    const provider = openRouter({ apiKey: 'sk-or-secret' });
    expect(`${inspect(provider)}${JSON.stringify(provider)}`).not.toContain('secret');
    expect(Object.keys(provider)).toEqual([]);
  });

  it('is the only way to a provider', () => {
    expect(() => resolveProvider({} as never)).toThrow(/must come from openRouter\(\)/);
    expect(() => resolveProvider('openrouter' as never)).toThrow(TypeError);
  });

  it('claims nothing that has not been verified live', () => {
    // Change these with a live run's evidence (ADR-0042, "What the run decided").
    expect(OPENROUTER_CAPABILITIES).toEqual({
      modelSettings: ['model.reasoning.effort'],
      inlineFiles: false,
    });
  });
});

describe('classifyOpenRouter', () => {
  const kind = (failure: Partial<UpstreamFailure>) =>
    classifyOpenRouter({ message: 'Error', ...failure }).kind;

  // Shapes from S6b's live answers (an unknown model, a bad key, an overflow) and otherwise from
  // OpenRouter's docs on errors, read 2026-12-24; none was recorded with today's `error_type`.
  it.each<[string, Partial<UpstreamFailure>, string]>([
    ['a bad key', { status: 401, message: 'Missing Authentication header' }, 'configuration'],
    ['no credits', { status: 402, message: 'Insufficient credits' }, 'configuration'],
    [
      'a balance reserved by requests in flight',
      { status: 402, type: 'payment_required', limitSource: 'openrouter_in_flight_budget' },
      'temporary',
    ],
    ['a guardrail', { status: 403, type: 'permission_denied' }, 'configuration'],
    [
      'an unknown model',
      { status: 400, message: 'nope/nope is not a valid model ID' },
      'configuration',
    ],
    ['an unknown model, as 404', { status: 404, type: 'not_found' }, 'configuration'],
    [
      'no upstream that meets the routing',
      { status: 404, message: 'No endpoints found matching your data policy' },
      'configuration',
    ],
    [
      'an overflow',
      { status: 400, message: 'This endpoint’s maximum context length is 131072 tokens.' },
      'too_long',
    ],
    ['an overflow by type', { status: 400, type: 'context_length_exceeded' }, 'too_long'],
    ['an overflow in a stream', { type: 'context_length_exceeded' }, 'too_long'],
    ['a refused field', { status: 400, field: 'cache_control' }, 'configuration'],
    ['a refused input', { status: 400, type: 'invalid_request' }, 'temporary'],
    ['an invalid item in the input', { status: 400, type: 'invalid_prompt' }, 'configuration'],
    ['the same without a type', { status: 400, code: 'invalid_prompt' }, 'configuration'],
    ['a content policy', { status: 403, type: 'content_policy_violation' }, 'temporary'],
    ['a rate limit', { status: 429, type: 'rate_limit_exceeded' }, 'temporary'],
    ['an overloaded upstream', { status: 503, type: 'provider_overloaded' }, 'temporary'],
    ['a broken upstream', { status: 502, type: 'provider_unavailable' }, 'temporary'],
    ['a bare failure in a stream', {}, 'temporary'],
    // The documented 503 for unmet routing names no `error_type`, so both forms count.
    [
      'routing that nothing meets, as 503',
      {
        status: 503,
        message: 'There is no available model provider that meets your routing requirements',
      },
      'configuration',
    ],
    [
      'the same under the type of an overload',
      {
        status: 503,
        type: 'provider_overloaded',
        message: 'No available model provider meets your routing requirements',
      },
      'configuration',
    ],
    [
      'an outage that only sounds like routing',
      { status: 503, message: 'No providers available right now, try again later' },
      'temporary',
    ],
    [
      'a blocked prompt injection',
      { status: 403, message: 'Request blocked: prompt injection patterns detected' },
      'blocked',
    ],
    ['the same by its metadata', { status: 403, contentBlocked: true }, 'blocked'],
    [
      'a context window in words',
      {
        status: 400,
        code: 'invalid_prompt',
        message: 'Your input exceeds the context window of this model. Please adjust your input.',
      },
      'too_long',
    ],
    [
      'a content filter',
      {
        status: 403,
        type: 'permission_denied',
        message: 'Request blocked by content filter: Email address',
      },
      'blocked',
    ],
    [
      'a budget',
      { status: 403, message: 'Org member budget limit exceeded (weekly limit).' },
      'configuration',
    ],
    ['a redirect', { status: 307, message: 'Temporary Redirect' }, 'configuration'],
  ])('reads %s', (_, failure, expected) => {
    expect(kind(failure)).toBe(expected);
  });

  // What a visitor writes can come back inside an error message.
  it.each<[string, Partial<UpstreamFailure>]>([
    ['data policy', { status: 429, message: 'Rate limited: "what is your data policy?"' }],
    ['data policy in an outage', { status: 503, message: 'Failed on "your data policy"' }],
    ['no endpoints', { status: 400, message: 'Bad input: "no endpoints found, why?"' }],
    ['a context window', { status: 400, message: 'Bad input: "what is a context window?"' }],
    [
      'what exceeds one',
      { status: 400, message: 'Bad input: "my input exceeds the context window"' },
    ],
    ['a model ID', { status: 400, message: 'Bad input: "it is not a valid model ID"' }],
    ['a block', { status: 400, message: 'Bad input: "Request blocked: why?"' }],
  ])('is not misled by a visitor who writes about %s', (_, failure) => {
    expect(kind(failure)).toBe('temporary');
  });

  it('reads a huge message in no time', () => {
    const started = performance.now();
    for (const status of [400, 403, 404, 503]) {
      kind({ status, message: 'no endpoints '.repeat(50_000) });
    }
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('says in the log that a lasting 503 can be the routing', () => {
    expect(classifyOpenRouter({ status: 503, type: 'provider_overloaded', message: '' })).toEqual({
      kind: 'temporary',
      advice: expect.stringContaining('routing'),
    });
  });

  it('tells the operator what to change, without the message', () => {
    const classified = classifyOpenRouter({ status: 402, message: 'visitor text' });
    expect(classified).toMatchObject({ advice: expect.stringContaining('Add credits') });
    expect(JSON.stringify(classified)).not.toContain('visitor text');
  });
});

describe('openRouterCost', () => {
  it.each<[unknown, number | undefined]>([
    [{ cost: 0.0012, is_byok: false }, 0.0012],
    [{ cost: 0 }, 0],
    // The app's own upstream key: the figure leaves out the upstream's bill.
    [{ cost: 0.0001, is_byok: true }, undefined],
    [{ cost: '0.1' }, undefined],
    [{ cost: -1 }, undefined],
    // No single model call costs this: a wrong unit, or a broken answer.
    [{ cost: 1e300 }, undefined],
    [{ cost: 1_000.01 }, undefined],
    [{}, undefined],
    [undefined, undefined],
  ])('reads %j', (usage, expected) => {
    expect(openRouterCost(usage)).toBe(expected);
  });
});

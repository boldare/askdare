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
    // Change these with the live run's evidence (ADR-0042, "Live results").
    expect(OPENROUTER_CAPABILITIES).toEqual({ modelSettings: [], inlineFiles: false });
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
  ])('reads %s', (_, failure, expected) => {
    expect(kind(failure)).toBe(expected);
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
    [{}, undefined],
    [undefined, undefined],
  ])('reads %j', (usage, expected) => {
    expect(openRouterCost(usage)).toBe(expected);
  });
});

import { describe, expect, it } from 'vitest';
import { scriptedAdapter } from '../model/fake-adapter';
import { modelProvider, RESERVED_PROVIDER_IDS } from '../model/model-provider';
import { resolveHandle, resolveProvider } from './profiles/model-provider';
import { openRouter } from './profiles/open-router';
import { compactionModel } from './replay';

describe('the provider IDs an adapter may not take (ADR-0042, decision 0)', () => {
  it("hold the provider of OpenAI's native items", () => {
    expect(RESERVED_PROVIDER_IDS).toContain(compactionModel('gpt-test').provider);
  });

  it("hold openRouter()'s profile ID", () => {
    const { profile } = resolveProvider(openRouter({ apiKey: 'sk-or-v1-test' }));
    expect(RESERVED_PROVIDER_IDS).toContain(profile.id);
    expect(RESERVED_PROVIDER_IDS).toContain(compactionModel('vendor/model', profile).provider);
  });
});

describe('a handle of modelProvider()', () => {
  it('is a provider createChatHandler takes', () => {
    const handle = modelProvider(scriptedAdapter([], { id: 'acme', label: 'Acme' }));
    expect(resolveHandle(handle)).toMatchObject({ kind: 'adapter', label: 'Acme' });
    expect(() => resolveProvider(handle)).toThrow(TypeError);
  });
});

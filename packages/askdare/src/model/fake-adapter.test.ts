import { describe, expect, it } from 'vitest';
import { type ModelAdapterScenario, modelAdapterContract } from '../testing/model-adapter-contract';
import { type BrokenRule, fakeAdapter } from './fake-adapter';
import type { ModelAdapter } from './port';

modelAdapterContract('the fake adapter', (scenario) => fakeAdapter(scenario), {
  describe,
  it,
  expect,
  model: 'fake-model',
  timeoutMs: 1_000,
});

/** The suite's tests by name, run by hand: a recording runner keeps their bodies. */
function recordedSuite(
  create: (scenario: ModelAdapterScenario) => ModelAdapter,
): Map<string, () => Promise<void>> {
  const tests = new Map<string, () => Promise<void>>();
  modelAdapterContract('a broken fake', create, {
    describe: (_, body) => body(),
    it: (name, body) => void tests.set(name, body),
    expect,
    model: 'fake-model',
    timeoutMs: 200,
  });
  return tests;
}

describe('the contract suite', () => {
  it('has at least 10 tests', () => {
    expect(recordedSuite((scenario) => fakeAdapter(scenario)).size).toBeGreaterThanOrEqual(10);
  });

  it.each<[BrokenRule, string, string]>([
    [
      'stored-text',
      'stores text other than it streamed',
      'text: stores exactly the text it streamed',
    ],
    [
      'second-done',
      'yields a second done',
      'text: yields text events, then exactly one done with stop end and nothing after it',
    ],
    [
      'event-after-done',
      'yields an event after done',
      'text: yields text events, then exactly one done with stop end and nothing after it',
    ],
    [
      'no-done',
      'ends without done and without throwing',
      'text: yields text events, then exactly one done with stop end and nothing after it',
    ],
    ['foreign-native', "returns another provider's native item", 'text: returns only valid items'],
    ['covers-outside', 'covers an item outside its done', 'text: returns only valid items'],
    ['data-not-json', 'returns data no store can keep', 'text: returns only valid items'],
    ['zero-usage', 'reports no tokens for a call', 'text: reports valid usage'],
    [
      'long-call-id',
      'returns a call ID the chat cannot read',
      'parallel calls: returns only valid items',
    ],
    [
      'ignores-abort',
      'ignores an aborted signal',
      'abort: throws in time without done when the signal is already aborted',
    ],
    [
      'ignores-abort',
      'ignores a signal that aborts',
      'abort: throws in time without done when the signal aborts after the first event',
    ],
    [
      'broken-as-configuration',
      'classifies a broken stream as configuration',
      'broken stream: throws without done, and classifies the error as temporary',
    ],
    [
      'needs-output-limit',
      'throws without an output limit',
      'text: answers with its own output limit when maxOutputTokens is undefined',
    ],
    [
      'cut-without-limit',
      'stops at the output limit when it gets none',
      'text: answers with its own output limit when maxOutputTokens is undefined',
    ],
    [
      'silent-without-limit',
      'answers nothing when it gets no output limit',
      'text: answers with its own output limit when maxOutputTokens is undefined',
    ],
  ])('fails a fake that breaks %s (%s) in its test', async (breaks, _, name) => {
    const broken = recordedSuite((scenario) => fakeAdapter(scenario, { breaks }));
    const test = broken.get(name);
    expect(test).toBeDefined();
    await expect(test?.()).rejects.toThrow();
    // The same test passes on the fake that keeps the rule.
    await expect(recordedSuite((scenario) => fakeAdapter(scenario)).get(name)?.()).resolves.toBe(
      undefined,
    );
  });
});

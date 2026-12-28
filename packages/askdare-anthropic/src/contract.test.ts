import { type ModelAdapterScenario, modelAdapterContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';
import { parallelCalls, refusedAfterText } from './built-events';
import { type Answer, FAKE_MODEL } from './fake-anthropic';
import { useHostileEnvironment } from './hostile-environment';
import { testAdapter, useFakeAnthropic } from './test-kit';

useHostileEnvironment();
const fake = useFakeAnthropic();

/** What the fake plays for each scenario of the suite: recorded streams where S15 has one. */
const ANSWERS: Readonly<Record<ModelAdapterScenario, Answer>> = {
  text: { fixture: 'sonnet-end_turn-thinking+text' },
  parallel_calls: { events: parallelCalls('get_weather', 'get_time') },
  replay: { fixture: 'opus-end_turn-text' },
  max_output_tokens: { fixture: 'haiku-max_tokens-thinking+text' },
  refusal: { events: refusedAfterText() },
  broken_stream: { fixture: 'sonnet-end_turn-thinking+text', cutAfter: 9 },
};

// The eval fingerprint includes it: a change of what the adapter sends must change it here too.
it('has the version of what it sends today', () => {
  expect(testAdapter().version).toBe('2');
});

modelAdapterContract(
  'anthropic',
  (scenario) => {
    fake().answerWith(ANSWERS[scenario]);
    return testAdapter();
  },
  { describe, it, expect, model: FAKE_MODEL },
);

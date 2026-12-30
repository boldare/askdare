import { describe, expect, it } from 'vitest';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { callOutputTokens } from './call-output-tokens';

const bot = (limits: BotDefinition['limits'] = {}) =>
  createBot({ id: 'support', model: 'fake-model', instructions: 'Be brief.', limits });

describe('callOutputTokens', () => {
  it("gives the bot's own limit on every call, whatever the provider's default", () => {
    const own = bot({ maxOutputTokens: 700, maxSteps: 3 });
    expect([1, 2, 3].map((call) => callOutputTokens(own, 4_096, call))).toEqual([700, 700, 700]);
  });

  it('gives limits.maxOutputTokens on the forced last step', () => {
    expect(callOutputTokens(bot({ maxSteps: 3 }), 4_096, 3)).toBe(1_024);
    expect(callOutputTokens(bot({ maxSteps: 1 }), 4_096, 1)).toBe(1_024);
  });

  it('gives limits.maxOutputTokens without a provider default', () => {
    expect(callOutputTokens(bot({ maxSteps: 3 }), undefined, 1)).toBe(1_024);
  });

  it("gives the provider's default otherwise", () => {
    const steps = bot({ maxSteps: 3 });
    expect([1, 2].map((call) => callOutputTokens(steps, 4_096, call))).toEqual([4_096, 4_096]);
  });
});

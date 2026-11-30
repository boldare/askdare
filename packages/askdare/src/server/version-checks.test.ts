import { describe, expect, it } from 'vitest';
import { createBot } from '../bot/define-bot';
import { versionChecks } from './version-checks';

describe('versionChecks (askdare doctor, ADR-0039 decision 5)', () => {
  it('says nothing about a bot with one unnamed version whose instructions resolve', () => {
    expect(versionChecks(createBot({ id: 'a', model: 'm', instructions: 'Help.' }))).toEqual([]);
  });

  it('lists the versions and the split, and resolves every version for a sample visitor', () => {
    const locales: string[] = [];
    const bot = createBot({
      id: 'a',
      model: 'm',
      instructions: 'Help.',
      version: 'v1',
      versions: {
        shorter: { instructions: 'Short.' },
        local: {
          instructions: ({ locale }) => {
            locales.push(locale);
            return `In ${locale}.`;
          },
        },
      },
      experiment: { name: 'shorter-answers', split: { v1: 80, shorter: 20 } },
      widget: { locale: 'pl' },
    });
    expect(versionChecks(bot)).toEqual([
      {
        status: 'ok',
        title:
          'Prompt versions: v1 80%, shorter 20%, local 0%, split by the experiment "shorter-answers".',
      },
    ]);
    expect(locales).toEqual(['pl']);
  });

  it('names the own version without an experiment', () => {
    const bot = createBot({ id: 'a', model: 'm', instructions: 'Help.', version: 'v2' });
    expect(versionChecks(bot)).toEqual([
      {
        status: 'ok',
        title: 'Prompt versions: v2. No experiment: "v2" answers every new conversation.',
      },
    ]);
  });

  it('fails a version whose instructions throw or are empty, by the error name only', () => {
    const bot = createBot({
      id: 'a',
      model: 'm',
      instructions: () => {
        throw new RangeError('secret detail');
      },
      versions: { blank: { instructions: () => ' ' } },
    });
    const checks = versionChecks(bot);
    expect(checks.filter((check) => check.status === 'fail').map((check) => check.title)).toEqual([
      'The instructions of version "default" threw RangeError for an anonymous visitor in en.',
      'The instructions of version "blank" are empty for an anonymous visitor in en.',
    ]);
    expect(JSON.stringify(checks)).not.toContain('secret detail');
  });

  it('fails the instructions of a bot without versions when they throw', () => {
    const bot = createBot({
      id: 'a',
      model: 'm',
      instructions: () => {
        throw new Error('x');
      },
    });
    expect(versionChecks(bot)).toEqual([
      {
        status: 'fail',
        title: 'The instructions threw Error for an anonymous visitor in en.',
        fix: 'Fix the instructions function in defineBot: it runs on every turn that uses it.',
      },
    ]);
  });
});

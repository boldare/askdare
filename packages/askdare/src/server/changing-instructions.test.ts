import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { type DoctorCheck, doctorReportSchema } from '../protocol/doctor';
import { changingInstructionsChecks, INSTRUCTIONS_REREAD_MS } from './changing-instructions';

const MARKER = 'Qm7Xc3Tz9Ka5Wb';
const PROVIDER: readonly DoctorCheck[] = [{ status: 'ok', title: 'Acme has acme-model.' }];
const CHANGED = 'The instructions changed between two reads at least a second apart.';

const bot = (extra: Partial<BotDefinition> = {}) =>
  createBot({ id: 'support', model: 'acme-model', instructions: 'Be brief.', ...extra });

/** Instructions that return a new text on each read. */
const counter = (text = 'Be brief.') => {
  let reads = 0;
  return () => `${text} Read ${++reads}.`;
};

/** Instructions that do something else on the read with this number, counting from 1. */
const onRead = (number: number, then: () => unknown) => {
  let reads = 0;
  return (() => (++reads === number ? then() : 'Be brief.')) as () => string;
};

const fails = (error: Error) => () => {
  throw error;
};

async function run(
  checked: ReturnType<typeof bot>,
  providerChecks: () => Promise<readonly DoctorCheck[]> = async () => PROVIDER,
): Promise<DoctorCheck[]> {
  const result = changingInstructionsChecks(checked, 'Acme', providerChecks);
  await vi.advanceTimersByTimeAsync(INSTRUCTIONS_REREAD_MS);
  return result;
}

const own = (checks: readonly DoctorCheck[]) => checks.slice(PROVIDER.length);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('changingInstructionsChecks (askdare doctor, ADR-0047 decision 4)', () => {
  it('warns once about instructions that differ on each read, after the provider checks', async () => {
    const checks = await run(bot({ instructions: counter() }));
    expect(checks.slice(0, PROVIDER.length)).toEqual(PROVIDER);
    expect(own(checks)).toEqual([{ status: 'warn', title: CHANGED, fix: expect.any(String) }]);
    expect(checks[1]?.fix).toContain('On Acme,');
    expect(checks[1]?.fix).toContain('in a tool.');
  });

  it('warns in production too', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(own(await run(bot({ instructions: counter() })))).toEqual([
      expect.objectContaining({ status: 'warn', title: CHANGED }),
    ]);
  });

  it('names only the version that changed', async () => {
    const checks = await run(
      bot({
        version: 'v1',
        versions: { shorter: { instructions: counter() }, steady: { instructions: () => 'Same.' } },
      }),
    );
    expect(own(checks).map((check) => check.title)).toEqual([
      'The instructions of version "shorter" changed between two reads at least a second apart.',
    ]);
  });

  it('names every changed version in their order', async () => {
    const checks = await run(
      bot({
        instructions: counter(),
        version: 'v1',
        versions: { steady: { instructions: 'Same.' }, shorter: { instructions: counter() } },
      }),
    );
    expect(own(checks).map((check) => check.title)).toEqual([
      'The instructions of versions "v1", "shorter" changed between two reads at least a second apart.',
    ]);
  });

  it.each([
    ['a string', 'Be brief.'],
    ['a function that always returns the same text', () => 'Be brief.'],
  ])('adds no line for %s', async (_case, instructions) => {
    expect(await run(bot({ instructions }))).toEqual(PROVIDER);
  });

  it('warns about instructions with the time to the second', async () => {
    vi.setSystemTime(new Date('2026-12-28T10:00:00.250Z'));
    const checks = await run(
      bot({ instructions: () => `Now is ${new Date().toISOString().slice(0, 19)}.` }),
    );
    expect(own(checks)).toEqual([expect.objectContaining({ status: 'warn', title: CHANGED })]);
  });

  it('waits a second after the first read when the provider checks resolve at once', async () => {
    let settled = false;
    const result = changingInstructionsChecks(bot(), 'Acme', async () => PROVIDER).then(
      (checks) => {
        settled = true;
        return checks;
      },
    );
    await vi.advanceTimersByTimeAsync(INSTRUCTIONS_REREAD_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await result).toEqual(PROVIDER);
  });

  it('waits no further when the provider checks took longer than a second', async () => {
    let settled = false;
    const slow = () =>
      new Promise<readonly DoctorCheck[]>((done) => setTimeout(() => done(PROVIDER), 1_500));
    const result = changingInstructionsChecks(bot(), 'Acme', slow).then((checks) => {
      settled = true;
      return checks;
    });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await result).toEqual(PROVIDER);
  });

  it('waits no longer when the system clock is set back meanwhile', async () => {
    let settled = false;
    const result = changingInstructionsChecks(bot(), 'Acme', async () => PROVIDER).then(
      (checks) => {
        settled = true;
        return checks;
      },
    );
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.advanceTimersByTimeAsync(INSTRUCTIONS_REREAD_MS);
    expect(settled).toBe(true);
    expect(await result).toEqual(PROVIDER);
  });

  it('waits a second', () => {
    expect(INSTRUCTIONS_REREAD_MS).toBe(1_000);
  });

  it('lets a rejection of the provider checks through, after one read of each version', async () => {
    const error = new Error('provider failed');
    const mine = vi.fn(() => 'Be brief.');
    const other = vi.fn(() => 'Short.');
    const result = changingInstructionsChecks(
      bot({ instructions: mine, version: 'v1', versions: { shorter: { instructions: other } } }),
      'Acme',
      async () => {
        throw error;
      },
    );
    const settled = expect(result).rejects.toBe(error);
    await vi.advanceTimersByTimeAsync(INSTRUCTIONS_REREAD_MS * 2);
    await settled;
    expect(mine).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['changed', () => counter(MARKER)],
    ['threw', () => onRead(2, fails(new Error(`Lookup failed for ${MARKER}.`)))],
    ['unchanged', () => () => `Be brief. ${MARKER}`],
  ])('quotes neither the instructions nor an error: %s', async (_case, instructions) => {
    const logs = (['warn', 'error', 'log', 'info'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const checks = await run(bot({ instructions: instructions() }));
    expect(JSON.stringify(checks)).not.toContain(MARKER);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it('fails a throw on the second read only, naming only the error class', async () => {
    const checks = await run(
      bot({ instructions: onRead(2, fails(new TypeError(`No stock for ${MARKER}.`))) }),
    );
    expect(own(checks)).toEqual([
      {
        status: 'fail',
        title: 'The instructions failed on one of two reads: threw TypeError.',
        fix: 'Fix the instructions function in defineBot: it runs on every turn, and fails some of them.',
      },
    ]);
    expect(JSON.stringify(checks)).not.toContain(MARKER);
  });

  it('fails a throw on the first read only', async () => {
    const checks = await run(bot({ instructions: onRead(1, fails(new RangeError('first'))) }));
    expect(own(checks)).toEqual([
      expect.objectContaining({
        status: 'fail',
        title: 'The instructions failed on one of two reads: threw RangeError.',
      }),
    ]);
  });

  it('adds no line for instructions that throw on every read', async () => {
    expect(await run(bot({ instructions: fails(new Error('always')) }))).toEqual(PROVIDER);
  });

  it('fails empty text on the second read', async () => {
    const checks = await run(bot({ instructions: onRead(2, () => '  ') }));
    expect(own(checks)).toEqual([expect.objectContaining({ status: 'fail' })]);
    expect(checks[1]?.title).toMatch(/ no text\.$/);
  });

  it('fails a second read that returns a Promise that never settles, and still resolves', async () => {
    const checks = await run(bot({ instructions: onRead(2, () => new Promise(() => undefined)) }));
    expect(own(checks)).toEqual([
      expect.objectContaining({
        status: 'fail',
        title: 'The instructions failed on one of two reads: no text.',
      }),
    ]);
  });

  it('fails a second read that returns a rejected Promise, and leaves no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => void unhandled.push(reason);
    process.on('unhandledRejection', listen);
    try {
      const checks = await run(
        bot({ instructions: onRead(2, () => Promise.reject(new Error(MARKER))) }),
      );
      expect(own(checks)).toEqual([expect.objectContaining({ status: 'fail' })]);
      for (const _turn of [1, 2, 3]) await new Promise((done) => setImmediate(done));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listen);
    }
  });

  describe('the report limits', () => {
    const names = Array.from({ length: 10 }, (_, index) => `${'v'.repeat(31)}${index}`);
    const tenVersions = (instructions: () => () => string) =>
      bot({
        instructions: instructions(),
        version: names[0],
        versions: Object.fromEntries(
          names.slice(1).map((name) => [name, { instructions: instructions() }]),
        ),
      });
    const report = (checks: readonly DoctorCheck[]) =>
      doctorReportSchema.parse({
        development: false,
        sharedLimits: false,
        gallery: false,
        bots: [{ id: 'support', checks }],
      });

    it('keeps the warning about 10 long version names under 500 characters', async () => {
      const checks = await run(tenVersions(() => counter()));
      expect(own(checks)).toEqual([expect.objectContaining({ status: 'warn' })]);
      expect(checks[1]?.title.length).toBeLessThanOrEqual(500);
      expect(checks[1]?.title).toContain(`"${names[9]}"`);
      expect(() => report(checks)).not.toThrow();
    });

    it('keeps the failure of 10 long version names under 500 characters', async () => {
      class LongError extends Error {
        override readonly name = `Lookup${'Failure'.repeat(12)}Error`;
      }
      const checks = await run(tenVersions(() => onRead(2, fails(new LongError()))));
      expect(own(checks)).toEqual([expect.objectContaining({ status: 'fail' })]);
      expect(new LongError().name.length).toBeGreaterThan(60);
      expect(checks[1]?.title.length).toBeLessThanOrEqual(500);
      expect(() => report(checks)).not.toThrow();
    });

    it('adds at most two lines, one for changed and one for broken versions', async () => {
      const checks = await run(
        bot({
          instructions: counter(),
          version: 'v1',
          versions: {
            shorter: { instructions: onRead(2, fails(new Error('second'))) },
            other: { instructions: counter() },
            last: { instructions: onRead(1, () => '') },
          },
        }),
      );
      expect(own(checks)).toEqual([
        {
          status: 'warn',
          title:
            'The instructions of versions "v1", "other" changed between two reads at least a second apart.',
          fix: expect.any(String),
        },
        {
          status: 'fail',
          title:
            'The instructions of versions "shorter", "last" failed on one of two reads: threw Error.',
          fix: expect.any(String),
        },
      ]);
    });
  });
});

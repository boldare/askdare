import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBot } from '../bot/define-bot';
import { AskdareError } from '../errors';
import type { DiagnoseRequest } from '../gateway';
import { doctorReportSchema } from '../protocol/doctor';
import { ADAPTER_DIAGNOSE_TIMEOUT_MS, adapterGateway } from './adapter-gateway';
import { type FakeAdapterOptions, scriptedAdapter } from './fake-adapter';
import { adapterOf, type CheckedAdapter, modelProvider } from './model-provider';
import type { AdapterDiagnoseRequest } from './port';

const MARKER = 'Jx4Pq9Zw';

const checkedOf = (options: FakeAdapterOptions = {}): CheckedAdapter => {
  const checked = adapterOf(modelProvider(scriptedAdapter([], { label: 'Acme', ...options })));
  if (!checked) throw new Error('modelProvider() refused the adapter.');
  return checked;
};

const REQUEST: DiagnoseRequest = {
  model: 'acme-model',
  modelSettings: { reasoningEffort: 'high', verbosity: 'low' },
  maxOutputTokens: 1_000,
  attachments: false,
};

afterEach(() => {
  vi.useRealTimers();
});

describe("an adapter's doctor checks", () => {
  it("passes the bot's model, settings and limit with a signal, and keeps 8 checks in the doctor's bounds", async () => {
    const diagnose = vi.fn(async (_request: AdapterDiagnoseRequest) => [
      { status: 'nope', title: 'An unknown status.' },
      { status: 'ok', title: 42 },
      ...Array.from({ length: 10 }, (_, index) => ({
        status: 'warn' as const,
        title: `${index}${'t'.repeat(600)}`,
        fix: 'f'.repeat(600),
      })),
    ]);
    const gateway = adapterGateway(
      checkedOf({ diagnose: diagnose as never, modelSettings: ['model.reasoning.effort'] }),
    );
    const checks = await gateway.diagnose(REQUEST);
    const [request] = diagnose.mock.calls[0] ?? [];
    expect(request).toMatchObject({
      model: 'acme-model',
      settings: { reasoningEffort: 'high' },
      maxOutputTokens: 1_000,
    });
    expect(request?.settings).not.toHaveProperty('verbosity');
    expect(request?.signal).toBeInstanceOf(AbortSignal);
    const own = checks.filter((check) => /^\d/.test(check.title));
    expect(own).toHaveLength(8);
    for (const check of own) {
      expect(check.title).toHaveLength(500);
      expect(check.fix).toHaveLength(500);
    }
    // The same warning about the effort as on a profile, after the adapter's checks.
    expect(checks.at(-1)?.title).toMatch(
      /^Reasoning effort high with limits\.maxOutputTokens 1000/,
    );
    expect(() =>
      doctorReportSchema.parse({
        development: false,
        sharedLimits: false,
        gallery: false,
        bots: [{ id: 'support', checks }],
      }),
    ).not.toThrow();
  });

  it('takes control characters out of the checks, which a terminal would obey', async () => {
    const gateway = adapterGateway(
      checkedOf({
        diagnose: async () => [
          { status: 'fail', title: 'Bad\u001b[2J\nkey.', fix: 'Set\u0007it.' },
          { status: 'ok', title: '\u001b' },
        ],
      }),
    );
    const checks = await gateway.diagnose({ ...REQUEST, modelSettings: {} });
    expect(checks).toEqual([
      { status: 'fail', title: 'Bad [2J key.', fix: 'Set it.' },
      { status: 'ok', title: 'A check without a title.' },
    ]);
  });

  it('gives one failed check that names only the error class when diagnose throws', async () => {
    const gateway = adapterGateway(
      checkedOf({
        diagnose: async () => {
          throw new TypeError(`The key ${MARKER} is wrong.`);
        },
      }),
    );
    const checks = await gateway.diagnose({ ...REQUEST, modelSettings: {} });
    expect(checks).toEqual([{ status: 'fail', title: "Could not run Acme's checks (TypeError)." }]);
    expect(JSON.stringify(checks)).not.toContain(MARKER);
  });

  it('names no error class that is not a plain name', async () => {
    const gateway = adapterGateway(
      checkedOf({
        diagnose: async () => {
          throw Object.assign(new Error('x'), { name: `Lookup failed for ${MARKER}` });
        },
      }),
    );
    const checks = await gateway.diagnose({ ...REQUEST, modelSettings: {} });
    expect(checks).toEqual([
      { status: 'fail', title: "Could not run Acme's checks (unknown error)." },
    ]);
  });

  it('gives one failed check for checks that are not a list', async () => {
    const gateway = adapterGateway(
      checkedOf({ diagnose: async () => ({ status: 'ok', title: 'One.' }) as never }),
    );
    const checks = await gateway.diagnose({ ...REQUEST, modelSettings: {} });
    expect(checks).toEqual([{ status: 'fail', title: "Could not run Acme's checks (TypeError)." }]);
  });

  it('keeps a fix only when it is a string', async () => {
    const gateway = adapterGateway(
      checkedOf({
        diagnose: async () =>
          [
            { status: 'warn', title: 'A fix that is no string.', fix: { text: MARKER } },
            { status: 'warn', title: 'A fix.', fix: 'Do this.' },
          ] as never,
      }),
    );
    const checks = await gateway.diagnose({ ...REQUEST, modelSettings: {} });
    expect(checks).toEqual([
      { status: 'warn', title: 'A fix that is no string.' },
      { status: 'warn', title: 'A fix.', fix: 'Do this.' },
    ]);
  });

  it('stops waiting after 20 seconds, even for an adapter that ignores the signal', async () => {
    vi.useFakeTimers();
    let aborted = false;
    const gateway = adapterGateway(
      checkedOf({
        diagnose: ({ signal }) => {
          signal.addEventListener('abort', () => {
            aborted = true;
          });
          return new Promise(() => undefined);
        },
      }),
    );
    let settled = false;
    const checking = gateway.diagnose({ ...REQUEST, modelSettings: {} }).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(19_999);
    expect({ settled, aborted }).toEqual({ settled: false, aborted: false });
    await vi.advanceTimersByTimeAsync(1);
    expect(await checking).toEqual([
      { status: 'fail', title: "Could not run Acme's checks (TimeoutError)." },
    ]);
    expect(aborted).toBe(true);
    expect(ADAPTER_DIAGNOSE_TIMEOUT_MS).toBe(20_000);
  });

  it('keeps the checks of an adapter that answers just before 20 seconds', async () => {
    vi.useFakeTimers();
    const gateway = adapterGateway(
      checkedOf({
        diagnose: () =>
          new Promise((done) =>
            setTimeout(() => done([{ status: 'ok', title: 'Acme answers.' }]), 19_990),
          ),
      }),
    );
    const checking = gateway.diagnose({ ...REQUEST, modelSettings: {} });
    await vi.advanceTimersByTimeAsync(19_990);
    expect(await checking).toEqual([{ status: 'ok', title: 'Acme answers.' }]);
  });
});

describe("an adapter's gateway", () => {
  it('carries the adapter ID for reports, and takes no uploads or recordings', async () => {
    const gateway = adapterGateway(checkedOf({ id: 'acme' }));
    expect(gateway.provider).toBe('acme');
    await expect(
      gateway.uploadFile({ bytes: new Uint8Array(), filename: 'a.pdf', mime: 'application/pdf' }),
    ).rejects.toBeInstanceOf(AskdareError);
    await expect(
      gateway.transcribe({
        bytes: new Uint8Array(),
        filename: 'a.webm',
        mime: 'audio/webm',
        model: 'x',
        languages: [],
      }),
    ).rejects.toBeInstanceOf(AskdareError);
    await expect(gateway.deleteFiles(['file-1'])).resolves.toBeUndefined();
    expect(gateway.grade).toBeDefined();
    expect(gateway.compact).toBeUndefined();
    expect(gateway.moderate).toBeUndefined();
    expect(gateway.vectorStoreFiles).toBeUndefined();
  });

  it('carries the defaultMaxOutputTokens modelProvider() checked', () => {
    const adapter = scriptedAdapter([], { defaultMaxOutputTokens: 4_096 });
    const checked = adapterOf(modelProvider(adapter));
    if (!checked) throw new Error('modelProvider() refused the adapter.');
    (adapter.capabilities as { defaultMaxOutputTokens: number }).defaultMaxOutputTokens = 16;
    expect(adapterGateway(checked).defaultMaxOutputTokens).toBe(4_096);
  });

  it('describes what a turn sends for the eval fingerprint, with the adapter ID and version', () => {
    const bot = createBot({ id: 'support', model: 'acme-model', instructions: 'Be brief.' });
    const inputs = adapterGateway(checkedOf({ id: 'acme', version: '2.1.0' })).evalInputs?.({
      bot,
      version: bot.version,
      context: { locale: 'en' },
    });
    expect(inputs).toMatchObject({
      model: 'acme-model',
      settings: {},
      maxOutputTokens: bot.limits.maxOutputTokens,
      provider: 'acme',
      adapterVersion: '2.1.0',
      tools: [],
    });
    expect(String(inputs?.['instructions'])).toContain('Be brief.');
  });

  it('reports the ID, version and label it checked, whatever the adapter becomes later', async () => {
    const adapter = scriptedAdapter([], {
      id: 'acme',
      version: '1.0.0',
      label: 'Acme',
      diagnose: async () => {
        throw new Error('down');
      },
    });
    const checked = adapterOf(modelProvider(adapter));
    if (!checked) throw new Error('modelProvider() refused the adapter.');
    Object.assign(adapter, { id: 'openai', version: '9.9.9', label: 'Renamed' });
    const gateway = adapterGateway(checked);
    const bot = createBot({ id: 'support', model: 'acme-model', instructions: 'Be brief.' });

    expect(gateway.provider).toBe('acme');
    expect(
      gateway.evalInputs?.({ bot, version: bot.version, context: { locale: 'en' } }),
    ).toMatchObject({ provider: 'acme', adapterVersion: '1.0.0' });
    expect(await gateway.diagnose({ ...REQUEST, modelSettings: {} })).toEqual([
      { status: 'fail', title: "Could not run Acme's checks (Error)." },
    ]);
  });
});

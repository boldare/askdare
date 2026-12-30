import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { scriptedAdapter } from './fake-adapter';
import { adapterOf, modelProvider } from './model-provider';
import type { ModelAdapter } from './port';

/** A value no message of askdare's contains by chance. */
const MARKER = 'Zq8Wv3Kx';

const valid = (): ModelAdapter => scriptedAdapter([], { id: 'acme', label: 'Acme' });

/** The adapter with some fields replaced, each holding the marker where it can. */
const changed = (fields: Record<string, unknown>): ModelAdapter =>
  ({ ...valid(), ...fields }) as unknown as ModelAdapter;

const capabilities = (fields: Record<string, unknown>): ModelAdapter =>
  changed({ capabilities: { ...valid().capabilities, ...fields } });

describe('modelProvider (ADR-0047, decision 1)', () => {
  it.each<[string, () => unknown]>([
    ['not an object', () => `adapter-${MARKER}`],
    ['null', () => null],
    ['without respond', () => changed({ respond: MARKER })],
    ['without classify', () => changed({ classify: undefined })],
    ['without diagnose', () => changed({ diagnose: { marker: MARKER } })],
    ['an id with capitals', () => changed({ id: `Acme${MARKER}` })],
    ['an id that starts with a digit', () => changed({ id: '9acme' })],
    ['an id with a space', () => changed({ id: `acme ${MARKER.toLowerCase()}` })],
    ['an id over 32 characters', () => changed({ id: `a${'b'.repeat(32)}` })],
    ['an empty id', () => changed({ id: '' })],
    ['an id that is no string', () => changed({ id: 42 })],
    ['an empty version', () => changed({ version: '' })],
    ['a blank version', () => changed({ version: '   ' })],
    ['a version on two lines', () => changed({ version: `1.0\n${MARKER}` })],
    ['a version over 64 characters', () => changed({ version: `${MARKER}${'1'.repeat(60)}` })],
    ['an empty label', () => changed({ label: '' })],
    ['a label on two lines', () => changed({ label: `Acme\r${MARKER}` })],
    [
      'a version split by a line separator',
      () => changed({ version: `1.0${String.fromCharCode(0x2028)}${MARKER}` }),
    ],
    [
      'a label split by a paragraph separator',
      () => changed({ label: `Acme${String.fromCharCode(0x2029)}${MARKER}` }),
    ],
    ['a label with a tab', () => changed({ label: `Acme\t${MARKER}` })],
    ['a label over 64 characters', () => changed({ label: `${MARKER}${'A'.repeat(60)}` })],
    ['no capabilities', () => changed({ capabilities: undefined })],
    ['appendOnly that is no boolean', () => capabilities({ appendOnly: MARKER })],
    ['inlineFiles that is no boolean', () => capabilities({ inlineFiles: 1 })],
    ['modelSettings that is no list', () => capabilities({ modelSettings: MARKER })],
    ['an unknown model setting', () => capabilities({ modelSettings: [`model.${MARKER}`] })],
    ['an empty list of reasoning efforts', () => capabilities({ reasoningEfforts: [] })],
    [
      'an unknown reasoning effort',
      () => capabilities({ reasoningEfforts: ['low', `${MARKER}`.toLowerCase()] }),
    ],
    ['reasoningEfforts that is no list', () => capabilities({ reasoningEfforts: MARKER })],
    ['reasoningEfforts that is null', () => capabilities({ reasoningEfforts: null })],
    ['model that is no function', () => capabilities({ model: { replies: 'after' } })],
    [
      'no defaultMaxOutputTokens',
      () => {
        const { defaultMaxOutputTokens: _, ...rest } = valid().capabilities;
        return changed({ capabilities: rest });
      },
    ],
    ['defaultMaxOutputTokens 0', () => capabilities({ defaultMaxOutputTokens: 0 })],
    ['defaultMaxOutputTokens 15', () => capabilities({ defaultMaxOutputTokens: 15 })],
    ['defaultMaxOutputTokens 128,001', () => capabilities({ defaultMaxOutputTokens: 128_001 })],
    ['defaultMaxOutputTokens 1.5', () => capabilities({ defaultMaxOutputTokens: 1.5 })],
    ['defaultMaxOutputTokens NaN', () => capabilities({ defaultMaxOutputTokens: Number.NaN })],
    [
      'defaultMaxOutputTokens Infinity',
      () => capabilities({ defaultMaxOutputTokens: Number.POSITIVE_INFINITY }),
    ],
    ['defaultMaxOutputTokens as a string', () => capabilities({ defaultMaxOutputTokens: MARKER })],
  ])('refuses %s with a TypeError that prints none of it', (_, adapter) => {
    let thrown: unknown;
    try {
      modelProvider(adapter() as ModelAdapter);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(TypeError);
    const { message } = thrown as TypeError;
    expect(message.startsWith('[askdare] modelProvider():')).toBe(true);
    expect(message).not.toContain(MARKER);
    expect(message).not.toContain(MARKER.toLowerCase());
  });

  it.each(['openai', 'openrouter'])(
    'refuses the id %s, which a provider askdare ships has',
    (id) => {
      expect(() => modelProvider(changed({ id }))).toThrow(TypeError);
      expect(() => modelProvider(changed({ id }))).toThrow(
        /^\[askdare\] modelProvider\(\): .*is reserved for a provider askdare ships/,
      );
    },
  );

  it('accepts a valid adapter, and each call gives a new handle', () => {
    const adapter = valid();
    const first = modelProvider(adapter);
    const second = modelProvider(adapter);
    expect(first).not.toBe(second);
    expect(Object.isFrozen(first)).toBe(true);
    expect(adapterOf(first)?.adapter).toBe(adapter);
    expect(adapterOf({})).toBeUndefined();
    expect(adapterOf('acme')).toBeUndefined();
  });

  it('accepts an id of 32 characters, and a version and a label of 64', () => {
    const longest = changed({
      id: `a-${'0'.repeat(29)}z`,
      version: `1.${'0'.repeat(62)}`,
      label: `A${'c'.repeat(63)}`,
    });
    expect(adapterOf(modelProvider(longest))).toMatchObject({
      id: `a-${'0'.repeat(29)}z`,
      version: `1.${'0'.repeat(62)}`,
      label: `A${'c'.repeat(63)}`,
    });
    expect(() => modelProvider(changed({ version: `1.${'0'.repeat(63)}` }))).toThrow(TypeError);
    expect(() => modelProvider(changed({ label: `A${'c'.repeat(64)}` }))).toThrow(TypeError);
  });

  it('keeps what it checked, whatever the adapter becomes later', () => {
    const adapter = {
      ...valid(),
      capabilities: { ...valid().capabilities, appendOnly: true, modelSettings: [] },
    } as { -readonly [K in keyof ModelAdapter]: ModelAdapter[K] };
    const handle = modelProvider(adapter);
    adapter.id = 'openai';
    adapter.label = `Other${MARKER}`;
    adapter.version = '2.0.0';
    adapter.capabilities = {
      ...adapter.capabilities,
      appendOnly: false,
      modelSettings: ['model.verbosity'],
    };
    expect(adapterOf(handle)).toMatchObject({
      id: 'acme',
      label: 'Acme',
      version: '1.0.0',
      appendOnly: true,
      modelSettings: [],
    });
  });

  it.each([16, 128_000])('accepts defaultMaxOutputTokens %i', (tokens) => {
    const checked = adapterOf(modelProvider(capabilities({ defaultMaxOutputTokens: tokens })));
    expect(checked?.defaultMaxOutputTokens).toBe(tokens);
  });

  it('keeps the defaultMaxOutputTokens it checked after the adapter changed it', () => {
    const adapter = {
      ...valid(),
      capabilities: { ...valid().capabilities, defaultMaxOutputTokens: 4_096 },
    } as { -readonly [K in keyof ModelAdapter]: ModelAdapter[K] };
    const handle = modelProvider(adapter);
    (adapter.capabilities as { defaultMaxOutputTokens: number }).defaultMaxOutputTokens = 16;
    adapter.capabilities = { ...adapter.capabilities, defaultMaxOutputTokens: 100 };
    expect(adapterOf(handle)?.defaultMaxOutputTokens).toBe(4_096);
  });

  it('keeps the reasoning efforts once each and frozen, and none when the adapter lists none', () => {
    const efforts = ['low', 'max', 'low'];
    const checked = adapterOf(modelProvider(capabilities({ reasoningEfforts: efforts })));
    efforts.push('none');
    expect(checked?.reasoningEfforts).toEqual(['low', 'max']);
    expect(Object.isFrozen(checked?.reasoningEfforts)).toBe(true);
    expect(adapterOf(modelProvider(valid()))?.reasoningEfforts).toBeUndefined();
  });

  it('prints nothing of the adapter', () => {
    const handle = modelProvider(changed({ id: 'acme', label: `Acme ${MARKER}` }));
    for (const printed of [String(handle), JSON.stringify(handle), inspect(handle)]) {
      expect(printed).not.toContain('acme');
      expect(printed).not.toContain(MARKER);
    }
    expect(Object.keys(handle)).toEqual([]);
  });
});

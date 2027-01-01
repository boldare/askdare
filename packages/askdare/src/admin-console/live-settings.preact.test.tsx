/** @jsxImportSource preact */
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setToken } from './api';
import { LiveSettings } from './live-settings';

// Settings in the Live view (ADR-0057, decision 2) against a fake console API that keeps each
// bot's stored fields and version as r2's server does: the form, Save, Use the code's value, the
// conflict, the read-only view, fields set in code, the page's checks and the server's refusals.

const NOW = Date.UTC(2026, 11, 31, 10, 0, 0);
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const FUNCTION = Symbol('a function in code');
const NAMES = ['enabled', 'answerIn', 'waitMinutes', 'idleMinutes', 'names', 'message'];

interface Stored {
  value?: unknown;
  by?: string;
  at: number;
}

interface FakeBot {
  version: number;
  code: Record<string, unknown>;
  stored: Record<string, Stored>;
  allowed: string[];
  /** The bot sets `handoff.unavailable`, so it has a `message` field. */
  unavailable: boolean;
}

interface Call {
  readonly action: string;
  readonly body: Record<string, unknown>;
}

type Override = (
  action: string,
  body: Record<string, unknown>,
  init: RequestInit,
) => Response | undefined | Promise<Response | undefined>;

let root: HTMLElement;
let calls: Call[];
let bots: Map<string, FakeBot>;
let fields: string[];
let canEdit: boolean;
let override: Override | undefined;

const fakeBot = (extra: Partial<FakeBot> = {}): FakeBot => ({
  version: 0,
  code: {
    enabled: true,
    answerIn: 'both',
    waitMinutes: 10,
    idleMinutes: 30,
    names: true,
    message: null,
  },
  stored: {},
  allowed: ['both', 'console'],
  unavailable: true,
  ...extra,
});

function botOf(id: unknown): FakeBot {
  const bot = bots.get(String(id));
  if (!bot) throw new Error(`No bot ${String(id)}`);
  return bot;
}

/** The fake's version of r2's checks, enough to mark a stored value as ignored. */
function passes(bot: FakeBot, field: string, value: unknown): boolean {
  switch (field) {
    case 'waitMinutes':
      return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 120;
    case 'idleMinutes':
      return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 240;
    case 'answerIn':
      return bot.allowed.includes(String(value));
    case 'message':
      return typeof value === 'string' || typeof value === 'object';
    default:
      return typeof value === 'boolean';
  }
}

function view(id: string): unknown {
  const bot = botOf(id);
  const shown: Record<string, unknown> = {};
  for (const field of NAMES) {
    if (field === 'message' && !bot.unavailable) continue;
    const entry = bot.stored[field];
    const code = bot.code[field];
    shown[field] = {
      ...(code === FUNCTION ? { codeFunction: true } : { code: code ?? null }),
      ...(entry && 'value' in entry
        ? { value: entry.value, ignored: !passes(bot, field, entry.value) }
        : {}),
      ...(entry?.by ? { by: entry.by } : {}),
      ...(entry ? { at: entry.at } : {}),
      ...(field === 'answerIn' ? { allowed: bot.allowed } : {}),
    };
  }
  return { bot: id, version: bot.version, fields: shown };
}

/** A save as the server makes it, from this page or another one. */
function store(id: string, changes: Record<string, unknown>, by: string): void {
  const bot = botOf(id);
  for (const [field, value] of Object.entries(changes)) {
    bot.stored[field] = value === null ? { by, at: Date.now() } : { value, by, at: Date.now() };
  }
  bot.version += 1;
}

const refusal = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  calls = [];
  bots = new Map([['support', fakeBot()]]);
  fields = [...NAMES];
  canEdit = true;
  override = undefined;
  setToken('token-0');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const action = url.slice(url.lastIndexOf('/api/') + 5);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push({ action, body });
      const special = await override?.(action, body, init);
      if (special) return special;
      if (action === 'live-settings') {
        return Response.json({ fields, canEdit, bots: [...bots.keys()].map(view) });
      }
      if (action === 'live-settings-save') {
        const bot = botOf(body['bot']);
        if (body['version'] !== bot.version) {
          return Response.json({ outcome: 'conflict', settings: view(String(body['bot'])) });
        }
        store(String(body['bot']), body['changes'] as Record<string, unknown>, 'Tom');
        return Response.json({ outcome: 'saved', settings: view(String(body['bot'])) });
      }
      return refusal(404, 'not_found', 'Not found.');
    }),
  );
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  setToken(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = (ms = 0): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function open(): Promise<void> {
  await act(() => {
    render(<LiveSettings />, root);
  });
  await settle();
}

const text = (element: Element | null = root): string => element?.textContent ?? '';
const saves = (): Record<string, unknown>[] =>
  calls.filter((call) => call.action === 'live-settings-save').map((call) => call.body);
const rowOf = (field: string): HTMLElement => {
  const row = root.querySelector<HTMLElement>(`[data-field="${field}"]`);
  if (!row) throw new Error(`No row for ${field}`);
  return row;
};
const button = (name: string, scope: Element = root): HTMLButtonElement | undefined =>
  [...scope.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === name);

/** The control a label names, by `for` or inside it. */
function control<T extends HTMLElement = HTMLInputElement>(name: string, scope: Element = root): T {
  const label = [...scope.querySelectorAll('label')].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
  const found = label?.htmlFor
    ? document.getElementById(label.htmlFor)
    : label?.querySelector('input');
  if (!found) throw new Error(`No control labelled ${name}`);
  return found as T;
}

async function click(element: HTMLElement | undefined): Promise<void> {
  if (!element) throw new Error('Nothing to click');
  await act(() => element.click());
  await settle();
}

async function type(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(() => {
    element.value = value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const save = (): Promise<void> => click(button('Save'));

/** The texts an element's `aria-describedby` points at. */
const described = (element: Element): string[] =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => text(document.getElementById(id)));

/** One page-side refusal: nothing sent, the control marked and described, and focused. */
function expectRefused(element: HTMLElement, message: string): void {
  expect(saves()).toEqual([]);
  expect(element.getAttribute('aria-invalid')).toBe('true');
  expect(described(element)).toContain(message);
  expect(document.activeElement).toBe(element);
}

const CHANGES = [
  {
    field: 'enabled',
    change: () => click(control('Live chat on')),
    value: false,
  },
  {
    field: 'answerIn',
    change: () => click(control('Only in this console')),
    value: 'console',
  },
  {
    field: 'waitMinutes',
    change: () => type(control('Minutes a visitor waits'), '7'),
    value: 7,
  },
  {
    field: 'idleMinutes',
    change: () => type(control('Minutes before a quiet chat ends'), '45'),
    value: 45,
  },
  {
    field: 'names',
    change: () => click(control('Show colleagues’ names to visitors')),
    value: false,
  },
  {
    field: 'message',
    change: () => type(control<HTMLTextAreaElement>('Text'), '  We answer on weekdays.  '),
    value: 'We answer on weekdays.',
  },
] as const;

describe('Settings: saving and resetting each field', () => {
  for (const { field, change, value } of CHANGES) {
    it(`saves ${field} with one request, resets it with null, and sends each answer’s version`, async () => {
      await open();
      await change();
      await save();
      expect(saves()).toEqual([{ bot: 'support', version: 0, changes: { [field]: value } }]);
      expect(text(root.querySelector('[role="status"]'))).toBe(
        'Saved. New requests use it within 30 seconds.',
      );
      expect(text(rowOf(field))).toContain('Changed by Tom, ');
      expect(rowOf(field).querySelector('time')?.getAttribute('datetime')).toMatch(ISO);
      expect(rowOf(field).querySelector('time')?.textContent).toMatch(
        /^Dec 31, 2026, \d{1,2}:\d\d\s[AP]M$/,
      );

      await click(button('Use the code’s value', rowOf(field)));
      expect(saves()[1]).toEqual({ bot: 'support', version: 1, changes: { [field]: null } });
      expect(text(rowOf(field))).toContain('Reset to the code’s value by Tom, ');
      expect(text(rowOf(field))).not.toContain('Saved in the console');
      expect(button('Use the code’s value', rowOf(field))).toBeUndefined();

      await change();
      await save();
      expect(saves()).toHaveLength(3);
      expect(saves()[2]).toEqual({ bot: 'support', version: 2, changes: { [field]: value } });
    });
  }

  it('starts each control from the stored value that applies, and says who saved it and when', async () => {
    store('support', { waitMinutes: 5, enabled: false, message: { en: 'Back soon.' } }, 'Anna');
    await open();
    expect(control('Minutes a visitor waits').value).toBe('5');
    expect(control('Live chat on').checked).toBe(false);
    expect(control('Language, such as en or pl-PL').value).toBe('en');
    expect(control<HTMLTextAreaElement>('Text').value).toBe('Back soon.');
    expect(text(rowOf('waitMinutes'))).toMatch(
      /In code: 10Saved in the console: 5\. Changed by Anna, Dec 31, 2026, \d{1,2}:\d\d\s[AP]M\./,
    );
    expect(text(rowOf('message'))).toContain('Saved in the console: en: Back soon.');
  });

  it('leaves out the name of a sign-in with ADMIN_SECRET', async () => {
    botOf('support').stored['waitMinutes'] = { value: 5, at: NOW };
    botOf('support').stored['idleMinutes'] = { at: NOW };
    await open();
    expect(text(rowOf('waitMinutes'))).toMatch(/Saved in the console: 5\. Changed on Dec 31/);
    expect(text(rowOf('idleMinutes'))).toMatch(/Reset to the code’s value on Dec 31/);
  });

  it('sends nothing when nothing changed, and says so', async () => {
    await open();
    await type(control('Minutes a visitor waits'), '11');
    await type(control('Minutes a visitor waits'), '10');
    await save();
    expect(saves()).toEqual([]);
    expect(text(root.querySelector('[role="status"]'))).toBe('Nothing has changed.');
  });

  it('sends nothing for a second press while a save runs', async () => {
    let release: (() => void) | undefined;
    override = async (action) => {
      if (action === 'live-settings-save') {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return undefined;
    };
    await open();
    await type(control('Minutes a visitor waits'), '7');
    await save();
    expect(button('Save')?.disabled).toBe(true);
    expect(button('Use the code’s value')).toBeUndefined();
    await save();
    await act(() => {
      root.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    });
    await settle();
    expect(saves()).toHaveLength(1);
    release?.();
    await settle();
    expect(button('Save')?.disabled).toBe(false);
    expect(saves()).toHaveLength(1);
    expect(botOf('support').version).toBe(1);
  });

  it('keeps the focus on Save after a save, and moves it to the field after a reset', async () => {
    await open();
    await type(control('Minutes a visitor waits'), '7');
    button('Save')?.focus();
    await save();
    expect(document.activeElement).toBe(button('Save'));
    await click(button('Use the code’s value', rowOf('waitMinutes')));
    expect(document.activeElement).toBe(control('Minutes a visitor waits'));
  });

  it('keeps the other unsaved edits when a field is reset', async () => {
    store('support', { waitMinutes: 5 }, 'Anna');
    await open();
    await type(control('Minutes before a quiet chat ends'), '45');
    await click(button('Use the code’s value', rowOf('waitMinutes')));
    expect(saves()).toEqual([{ bot: 'support', version: 1, changes: { waitMinutes: null } }]);
    expect(control('Minutes a visitor waits').value).toBe('10');
    expect(control('Minutes before a quiet chat ends').value).toBe('45');
    await save();
    expect(saves()[1]).toEqual({ bot: 'support', version: 2, changes: { idleMinutes: 45 } });
  });

  it('saves a message per language as a map, and one row without a language as a string', async () => {
    await open();
    await type(control<HTMLTextAreaElement>('Text'), 'Back soon.');
    await click(button('Add a language'));
    expect(document.activeElement).toBe(root.querySelectorAll('[data-field="message"] input')[1]);
    const languages = root.querySelectorAll<HTMLInputElement>('[data-field="message"] input');
    const texts = root.querySelectorAll<HTMLTextAreaElement>('[data-field="message"] textarea');
    await type(languages[0] as HTMLInputElement, 'en');
    await type(languages[1] as HTMLInputElement, ' pl-PL ');
    await type(texts[1] as HTMLTextAreaElement, 'Wrócimy.\nDo zobaczenia.');
    await save();
    expect(saves()[0]?.['changes']).toEqual({
      message: { en: 'Back soon.', 'pl-PL': 'Wrócimy.\nDo zobaczenia.' },
    });
    await click(button('Remove the language in row 2'));
    await type(
      root.querySelector<HTMLInputElement>('[data-field="message"] input') as HTMLInputElement,
      '',
    );
    await save();
    expect(saves()[1]?.['changes']).toEqual({ message: 'Back soon.' });
  });
});

describe('Settings: a conflict', () => {
  it('on Save: nothing is saved, the other change shows with its name and time, and the next Save stores the edit', async () => {
    await open();
    store('support', { waitMinutes: 20 }, 'Anna');
    await type(control('Minutes a visitor waits'), '7');
    await save();
    expect(saves()).toEqual([{ bot: 'support', version: 0, changes: { waitMinutes: 7 } }]);
    expect(botOf('support').stored['waitMinutes']?.value).toBe(20);
    const notice = root.querySelector<HTMLElement>('.ac-live-warn[tabindex="-1"]');
    expect(text(notice)).toContain(
      'Someone else saved these settings after you opened them. Nothing was saved. Their change is below. Save again to replace it.',
    );
    expect(text(notice?.querySelector('li') ?? null)).toMatch(
      /^Minutes a visitor waits: 20, by Anna, Dec 31, 2026, \d{1,2}:\d\d\s[AP]M$/,
    );
    expect(notice?.querySelector('time')?.getAttribute('datetime')).toMatch(ISO);
    expect(document.activeElement).toBe(notice);
    expect(control('Minutes a visitor waits').value).toBe('7');
    expect(text(rowOf('waitMinutes'))).toContain('Saved in the console: 20. Changed by Anna');

    await save();
    expect(saves()[1]).toEqual({ bot: 'support', version: 1, changes: { waitMinutes: 7 } });
    expect(botOf('support').stored['waitMinutes']?.value).toBe(7);
    expect(root.querySelector('.ac-live-warn[tabindex="-1"]')).toBeNull();
  });

  it('on Use the code’s value: nothing is saved, and the other change shows first', async () => {
    store('support', { waitMinutes: 5 }, 'Anna');
    await open();
    store('support', { names: false }, 'Anna');
    await click(button('Use the code’s value', rowOf('waitMinutes')));
    expect(saves()).toEqual([{ bot: 'support', version: 1, changes: { waitMinutes: null } }]);
    expect(botOf('support').stored['waitMinutes']?.value).toBe(5);
    const notice = root.querySelector<HTMLElement>('.ac-live-warn[tabindex="-1"]');
    expect(text(notice)).toContain('Nothing was saved.');
    expect(text(notice?.querySelector('li') ?? null)).toMatch(
      /^Show colleagues’ names to visitors: off, by Anna, Dec 31/,
    );
    expect(document.activeElement).toBe(notice);
    expect(control('Show colleagues’ names to visitors').checked).toBe(false);
    expect(control('Minutes a visitor waits').value).toBe('5');

    await click(button('Use the code’s value', rowOf('waitMinutes')));
    expect(saves()[1]).toEqual({ bot: 'support', version: 2, changes: { waitMinutes: null } });
    expect(control('Minutes a visitor waits').value).toBe('10');
  });

  it('keeps the user’s edit, shows the other person’s value in an unedited field, and the next Save sends only the edit', async () => {
    await open();
    store('support', { waitMinutes: 20, message: 'Away for lunch.' }, 'Anna');
    await type(control('Minutes before a quiet chat ends'), '45');
    await save();
    expect(control('Minutes before a quiet chat ends').value).toBe('45');
    expect(control('Minutes a visitor waits').value).toBe('20');
    expect(control<HTMLTextAreaElement>('Text').value).toBe('Away for lunch.');
    const listed = [...root.querySelectorAll('.ac-live-warn li')].map((item) => text(item));
    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatch(/^Minutes a visitor waits: 20, by Anna/);
    expect(listed[1]).toMatch(/^Message while nobody is available: Away for lunch\., by Anna/);
    await save();
    expect(saves()[1]).toEqual({ bot: 'support', version: 1, changes: { idleMinutes: 45 } });
  });

  it('on Use the code’s value: another field’s edit stays, and the next Save sends only the edit', async () => {
    store('support', { waitMinutes: 5 }, 'Anna');
    await open();
    await type(control('Minutes before a quiet chat ends'), '45');
    store('support', { names: false }, 'Anna');
    await click(button('Use the code’s value', rowOf('waitMinutes')));
    expect(saves()).toEqual([{ bot: 'support', version: 1, changes: { waitMinutes: null } }]);
    expect(control('Minutes before a quiet chat ends').value).toBe('45');
    expect(control('Minutes a visitor waits').value).toBe('5');
    expect(control('Show colleagues’ names to visitors').checked).toBe(false);

    await save();
    expect(saves()[1]).toEqual({ bot: 'support', version: 2, changes: { idleMinutes: 45 } });
  });

  it('lists a reset by someone else as the code’s value', async () => {
    store('support', { waitMinutes: 5 }, 'Anna');
    await open();
    store('support', { waitMinutes: null }, 'Anna');
    await type(control('Minutes before a quiet chat ends'), '45');
    await save();
    expect(text(root.querySelector('.ac-live-warn li'))).toMatch(
      /^Minutes a visitor waits: the code’s value, by Anna, Dec 31/,
    );
    expect(control('Minutes a visitor waits').value).toBe('10');
  });
});

describe('Settings: what the server decides', () => {
  it('shows a read-only view for a role below settings.role: the values and their lines, no control', async () => {
    canEdit = false;
    store('support', { waitMinutes: 5 }, 'Anna');
    await open();
    expect(text()).toContain('Your role can read these settings but not change them.');
    expect(root.querySelectorAll('input, textarea, select, button')).toHaveLength(0);
    expect(root.querySelector('form')).toBeNull();
    const terms = [...root.querySelectorAll('dt')].map((term) => text(term));
    expect(terms).toEqual([
      'Live chat on',
      'Where chats are answered',
      'Minutes a visitor waits',
      'Minutes before a quiet chat ends',
      'Show colleagues’ names to visitors',
      'Message while nobody is available',
    ]);
    const values = [...root.querySelectorAll('dd')].map((value) => text(value));
    expect(values[0]).toBe('In use: onIn code: on');
    expect(values[1]).toBe(
      'In use: Wherever the app has set upIn code: Wherever the app has set up',
    );
    expect(values[2]).toMatch(
      /^In use: 5In code: 10Saved in the console: 5\. Changed by Anna, Dec 31, 2026, \d{1,2}:\d\d\s[AP]M\.$/,
    );
    expect(values[5]).toBe('In use: the chat’s usual wordsIn code: the chat’s usual words');
  });

  it('shows the code’s value as in use in the read-only view for a field outside fields, whatever is stored', async () => {
    canEdit = false;
    fields = ['waitMinutes'];
    store('support', { enabled: false, idleMinutes: 99 }, 'Anna');
    await open();
    const values = [...root.querySelectorAll('dd')].map((value) => text(value));
    expect(values[0]).toMatch(/^In use: onIn code: on/);
    expect(values[3]).toMatch(/^In use: 30In code: 30/);
    expect(text()).not.toContain('While live chat is off');
    expect(text()).not.toContain('99');
  });

  it('shows a field outside fields as set in code, with the code’s value, whatever is stored', async () => {
    fields = ['enabled', 'waitMinutes'];
    store('support', { idleMinutes: 99, answerIn: 'console' }, 'Anna');
    await open();
    const idle = [...root.querySelectorAll('.ac-ls-row')].find((row) =>
      text(row).startsWith('Minutes before a quiet chat ends'),
    );
    expect(text(idle ?? null)).toBe('Minutes before a quiet chat endsIn code: 30 Set in code');
    expect(idle?.querySelectorAll('input, button')).toHaveLength(0);
    const place = [...root.querySelectorAll('.ac-ls-row')].find((row) =>
      text(row).startsWith('Where chats are answered'),
    );
    expect(text(place ?? null)).toBe(
      'Where chats are answeredIn code: Wherever the app has set up Set in code',
    );
    expect(root.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(root.querySelectorAll('[data-field]')).toHaveLength(2);
    await type(control('Minutes a visitor waits'), '7');
    await save();
    expect(saves()[0]?.['changes']).toEqual({ waitMinutes: 7 });
  });

  it('starts a control with an ignored stored value from the code’s, and offers to drop it', async () => {
    botOf('support').stored['waitMinutes'] = { value: 500, by: 'Anna', at: NOW };
    await open();
    expect(control('Minutes a visitor waits').value).toBe('10');
    expect(text(rowOf('waitMinutes'))).toContain(
      'The saved value no longer passes its check, so the code’s value applies.',
    );
    expect(text(rowOf('waitMinutes'))).not.toContain('Saved in the console');
    await save();
    expect(saves()).toEqual([]);
    await click(button('Use the code’s value', rowOf('waitMinutes')));
    expect(saves()).toEqual([{ bot: 'support', version: 0, changes: { waitMinutes: null } }]);
  });

  it('says a function in code, and starts the message with one empty row', async () => {
    botOf('support').code['message'] = FUNCTION;
    await open();
    expect(text(rowOf('message'))).toContain('In code: a function');
    expect(control('Language, such as en or pl-PL').value).toBe('');
    expect(control<HTMLTextAreaElement>('Text').value).toBe('');
    await save();
    expect(saves()).toEqual([]);
  });

  it('offers only the places in allowed, and no message field for a bot without one', async () => {
    bots.set('sales', fakeBot({ allowed: ['channel'], unavailable: false }));
    botOf('sales').code['answerIn'] = 'channel';
    await open();
    const [support, sales] = [...root.querySelectorAll('section.ac-ls-bot')];
    expect(text(support?.querySelector('h3') ?? null)).toBe('support');
    expect(text(sales?.querySelector('h3') ?? null)).toBe('sales');
    const places = (scope: Element | undefined) =>
      [...(scope?.querySelectorAll('[data-field="answerIn"] label') ?? [])].map((label) =>
        text(label),
      );
    expect(places(support)).toEqual(['Wherever the app has set up', 'Only in this console']);
    expect(places(sales)).toEqual(['Only in the channel, such as Slack']);
    expect(support?.querySelector('[data-field="message"]')).not.toBeNull();
    expect(sales?.querySelector('[data-field="message"]')).toBeNull();
    expect(text(sales ?? null)).not.toContain('Message while nobody is available');
  });

  it('shows each field in the order of the bot’s fields, each help line tied to its control', async () => {
    await open();
    const order = [...root.querySelectorAll<HTMLElement>('[data-field]')].map(
      (row) => row.dataset['field'],
    );
    expect(order).toEqual(NAMES);
    expect(described(control('Live chat on'))).toEqual([
      'Off, a visitor who asks for a person gets what they get while nobody is available. Open chats go on.',
    ]);
    expect(described(control('Only in this console'))).toEqual([
      'For new requests. An open chat stays where it began.',
    ]);
    expect(described(control('Minutes a visitor waits'))).toEqual([
      'Then the request counts as missed. From 1 to 120.',
    ]);
    expect(described(control('Minutes before a quiet chat ends'))).toEqual([
      'Without a message from either side. From 1 to 240.',
    ]);
    expect(described(control('Show colleagues’ names to visitors'))).toEqual([
      'Off, visitors see the bot’s word for the team instead.',
    ]);
    expect(described(control<HTMLTextAreaElement>('Text'))).toEqual([
      'Plain text, up to 500 characters per language. It replaces the bot’s own words while nobody is available.',
    ]);
    const wait = control('Minutes a visitor waits');
    expect([wait.type, wait.min, wait.max, wait.step]).toEqual(['number', '1', '120', '1']);
    expect(control('Minutes before a quiet chat ends').max).toBe('240');
    expect(root.querySelector('[data-field="answerIn"]')?.tagName).toBe('FIELDSET');
    expect(text(root.querySelector('[data-field="answerIn"] legend'))).toBe(
      'Where chats are answered',
    );
  });
});

describe('Settings: the page’s checks', () => {
  const MINUTES = [
    ['Minutes a visitor waits', '0', 'Use a whole number from 1 to 120.'],
    ['Minutes a visitor waits', '121', 'Use a whole number from 1 to 120.'],
    ['Minutes a visitor waits', '1.5', 'Use a whole number from 1 to 120.'],
    ['Minutes before a quiet chat ends', '0', 'Use a whole number from 1 to 240.'],
    ['Minutes before a quiet chat ends', '241', 'Use a whole number from 1 to 240.'],
  ] as const;
  for (const [label, value, message] of MINUTES) {
    it(`refuses ${value} in “${label}” without a request`, async () => {
      await open();
      await type(control(label), value);
      await save();
      expectRefused(control(label), message);
    });
  }

  it('focuses the first field with an error, and sends nothing for any', async () => {
    await open();
    await type(control('Minutes before a quiet chat ends'), '241');
    await type(control('Minutes a visitor waits'), '0');
    await save();
    expectRefused(control('Minutes a visitor waits'), 'Use a whole number from 1 to 120.');
    expect(control('Minutes before a quiet chat ends').getAttribute('aria-invalid')).toBe('true');
  });

  it('refuses a text of 501 characters after trimming, and takes 500', async () => {
    await open();
    const area = control<HTMLTextAreaElement>('Text');
    await type(area, `  ${'a'.repeat(501)}\n`);
    await save();
    expectRefused(area, 'A text can be at most 500 characters. This one has 501.');
    await type(area, `  ${'a'.repeat(500)}\n`);
    await save();
    expect(saves()[0]?.['changes']).toEqual({ message: 'a'.repeat(500) });
  });

  it('refuses an empty text', async () => {
    botOf('support').code['message'] = 'Back soon.';
    await open();
    const area = control<HTMLTextAreaElement>('Text');
    await type(area, '   ');
    await save();
    expectRefused(area, 'The text can’t be empty.');
  });

  it('can’t add a 21st language', async () => {
    await open();
    for (let rows = 1; rows < 20; rows += 1) await click(button('Add a language'));
    expect(root.querySelectorAll('[data-field="message"] textarea')).toHaveLength(20);
    expect(button('Add a language')).toBeUndefined();
    expect(text(rowOf('message'))).toContain('20 languages, the most a message can have.');
  });

  it('refuses two rows when one has no language', async () => {
    await open();
    await type(control<HTMLTextAreaElement>('Text'), 'Back soon.');
    await click(button('Add a language'));
    const languages = root.querySelectorAll<HTMLInputElement>('[data-field="message"] input');
    const texts = root.querySelectorAll<HTMLTextAreaElement>('[data-field="message"] textarea');
    await type(languages[1] as HTMLInputElement, 'pl');
    await type(texts[1] as HTMLTextAreaElement, 'Wrócimy.');
    await save();
    expectRefused(
      languages[0] as HTMLInputElement,
      'With more than one row, each needs a language.',
    );
    expect(languages[1]?.getAttribute('aria-invalid')).toBeNull();
  });

  it('refuses the same language twice, whatever its case', async () => {
    await open();
    await click(button('Add a language'));
    const languages = root.querySelectorAll<HTMLInputElement>('[data-field="message"] input');
    const texts = root.querySelectorAll<HTMLTextAreaElement>('[data-field="message"] textarea');
    await type(languages[0] as HTMLInputElement, 'en');
    await type(texts[0] as HTMLTextAreaElement, 'Back soon.');
    await type(languages[1] as HTMLInputElement, 'EN');
    await type(texts[1] as HTMLTextAreaElement, 'Back later.');
    await save();
    expectRefused(languages[1] as HTMLInputElement, 'The language EN is there twice.');
  });
});

describe('Settings: failures', () => {
  it('puts a server invalid_input for message under the editor, with the focus', async () => {
    override = (action) =>
      action === 'live-settings-save'
        ? refusal(
            400,
            'invalid_input',
            'message must use BCP 47 tags like en or pl-PL as languages.',
          )
        : undefined;
    await open();
    await type(control('Language, such as en or pl-PL'), 'not a tag');
    await type(control<HTMLTextAreaElement>('Text'), 'Back soon.');
    await save();
    expect(saves()).toHaveLength(1);
    const language = control('Language, such as en or pl-PL');
    expect(language.getAttribute('aria-invalid')).toBe('true');
    expect(described(language)).toContain(
      'message must use BCP 47 tags like en or pl-PL as languages.',
    );
    expect(control<HTMLTextAreaElement>('Text').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(language);
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('puts any other refusal at the form, with the focus, and keeps the edits', async () => {
    override = (action) =>
      action === 'live-settings-save'
        ? refusal(400, 'invalid_input', 'The request was invalid.')
        : undefined;
    await open();
    await type(control('Minutes a visitor waits'), '7');
    await save();
    const alert = root.querySelector('form [role="alert"]');
    expect(text(alert)).toBe('The request was invalid.');
    expect(document.activeElement).toBe(alert?.parentElement);
    expect(control('Minutes a visitor waits').getAttribute('aria-invalid')).toBeNull();
    expect(control('Minutes a visitor waits').value).toBe('7');

    override = (action) =>
      action === 'live-settings-save'
        ? refusal(500, 'internal_error', 'The store failed.')
        : undefined;
    await save();
    expect(text(root.querySelector('form [role="alert"]'))).toBe(
      'Something went wrong on the server. Try again; the server’s logs have the details.',
    );
    override = undefined;
    await save();
    expect(root.querySelector('form [role="alert"]')).toBeNull();
    expect(botOf('support').stored['waitMinutes']?.value).toBe(7);
  });

  it('offers Try again after a failed read, and reads again', async () => {
    override = (action) =>
      action === 'live-settings' ? refusal(500, 'internal_error', 'The store failed.') : undefined;
    await open();
    expect(text(root.querySelector('[role="alert"]'))).toBe(
      'Something went wrong on the server. Try again; the server’s logs have the details.',
    );
    expect(root.querySelector('form')).toBeNull();
    override = undefined;
    await click(button('Try again'));
    expect(calls.filter((call) => call.action === 'live-settings')).toHaveLength(2);
    expect(root.querySelector('form')).not.toBeNull();
    expect(document.activeElement).toBe(root.querySelector('h2'));
  });

  it('ends a read that doesn’t answer within 20 seconds the same way', async () => {
    override = (action, _body, init) =>
      action === 'live-settings'
        ? new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError')),
            );
          })
        : undefined;
    await open();
    expect(text(root.querySelector('[role="status"]'))).toBe('Loading the settings…');
    await settle(19_999);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    await settle(1);
    expect(text(root.querySelector('[role="alert"]'))).toBe(
      'The server could not be reached. Check your connection and try again.',
    );
    expect(button('Try again')).toBeDefined();
  });
});

describe('Settings: the rest of the part', () => {
  it('reads with exactly {} each time it opens, renders the heading at once, and focuses it', async () => {
    await act(() => {
      render(<LiveSettings />, root);
    });
    expect(text(root.querySelector('h2'))).toBe('Live chat settings');
    expect(document.activeElement).toBe(root.querySelector('h2'));
    await settle();
    await act(() => render(null, root));
    await open();
    expect(calls.filter((call) => call.action === 'live-settings')).toEqual([
      { action: 'live-settings', body: {} },
      { action: 'live-settings', body: {} },
    ]);
  });

  it('says what visitors get while live chat is off, in the form', async () => {
    const OFF = 'While live chat is off, visitors who ask for a person get what they get';
    await open();
    expect(text()).not.toContain(OFF);
    await click(control('Live chat on'));
    expect(text(rowOf('enabled'))).toContain(OFF);
    expect(described(control('Live chat on')).at(-1)).toContain('A handoff form they send is kept');
    await click(control('Live chat on'));
    expect(text()).not.toContain(OFF);
  });

  it('says what visitors get while live chat is off, read-only', async () => {
    canEdit = false;
    store('support', { enabled: false }, 'Anna');
    await open();
    expect(text(root.querySelector('dd'))).toContain(
      'While live chat is off, visitors who ask for a person get what they get while nobody is available: the bot’s form, message or link for that time. A handoff form they send is kept as a message. Chats already open go on.',
    );
  });

  it('renders a stored message with markup as text', async () => {
    store('support', { message: '<b>x</b>' }, '<i>Anna</i>');
    botOf('support').code['message'] = { en: '<b>code</b>' };
    await open();
    expect(text(rowOf('message'))).toContain('Saved in the console: <b>x</b>.');
    expect(text(rowOf('message'))).toContain('In code: en: <b>code</b>');
    expect(text(rowOf('message'))).toContain('Changed by <i>Anna</i>');
    expect(control<HTMLTextAreaElement>('Text').value).toBe('<b>x</b>');
    expect(root.querySelector('b, i')).toBeNull();
  });

  it('keeps nothing in the browser’s storage', async () => {
    const before = [localStorage.length, sessionStorage.length, document.cookie];
    store('support', { waitMinutes: 5 }, 'Anna');
    await open();
    await type(control('Minutes a visitor waits'), '7');
    await save();
    expect([localStorage.length, sessionStorage.length, document.cookie]).toEqual(before);
  });
});

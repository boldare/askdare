import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOT_TOKEN, type FakeSlack, fakeSlack, type ScriptedAnswer } from './fake-slack';
import {
  createSlackAvailability,
  type SlackAvailabilityOptions,
  slackAvailability,
} from './slack-availability';

// Distinctive markers: none of them may reach a log line or a thrown message.
const ACTIVE = 'U0ACTIVEMK1';
const AWAY = 'U0AWAYMRK2';
const AWAY_TOO = 'U0AWAYMRK3';
const HANGING = 'U0HANGMRK4';
const UNKNOWN = 'U0NOBODYMK5';
const BOT = 'bot-marker-7c3e';
const OTHER_BOT = 'bot-marker-other-91d';
const WRONG_TOKEN = 'xoxb-wrong-marker-5e2b';
const MARKERS = [BOT_TOKEN, WRONG_TOKEN, ACTIVE, AWAY, AWAY_TOO, HANGING, UNKNOWN, BOT, OTHER_BOT];
const FAST = { budgetMs: 500 };
const PREFIX = '[askdare] slackAvailability:';

const server = setupServer();
let slack: FakeSlack;
let logged: string[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
beforeEach(() => {
  slack = fakeSlack();
  server.use(...slack.handlers);
  slack.presence.set(ACTIVE, 'active');
  slack.presence.set(AWAY, 'away');
  slack.presence.set(AWAY_TOO, 'away');
  slack.presence.set(HANGING, 'active');
  logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});
afterEach(() => {
  for (const line of logged) {
    for (const marker of MARKERS) expect(line).not.toContain(marker);
  }
  server.resetHandlers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const context = (bot = BOT) => ({ bot, locale: 'en' });

function availability(
  options: Partial<SlackAvailabilityOptions> = {},
): ReturnType<typeof createSlackAvailability> {
  return createSlackAvailability({ token: BOT_TOKEN, people: [ACTIVE], ...options }, FAST);
}

const warnings = (): string[] => logged.filter((line) => line.startsWith(PREFIX));
const usersAsked = (method: 'users.getPresence' | 'dnd.info'): unknown[] =>
  slack.callsOf(method).map((call) => call.params['user']);

/** Makes every call of `method` for `user` hang until its request is aborted. */
function hangFor(method: 'users.getPresence' | 'dnd.info', user: string): void {
  server.use(
    http.post(`https://slack.com/api/${method}`, async ({ request }) => {
      const params = new URLSearchParams(await request.clone().text());
      if (params.get('user') !== user) return undefined;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000);
        request.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      return HttpResponse.error();
    }),
  );
}

/** Fails every `users.getPresence` call for `user`, whichever call arrives first. */
function failFor(user: string): void {
  server.use(
    http.post('https://slack.com/api/users.getPresence', async ({ request }) => {
      const params = new URLSearchParams(await request.clone().text());
      return params.get('user') === user ? HttpResponse.error() : undefined;
    }),
  );
}

/** The thrown message, checked for markers. */
function thrown(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(TypeError);
    const message = (error as TypeError).message;
    expect(message.startsWith(PREFIX)).toBe(true);
    for (const marker of MARKERS) expect(message).not.toContain(marker);
    return message;
  }
  throw new Error('expected a TypeError');
}

/** A Do Not Disturb window around now, in Unix seconds. */
const seconds = (offsetMinutes: number): number =>
  Math.floor(Date.now() / 1000) + offsetMinutes * 60;

describe('slackAvailability: the answer', () => {
  it('resolves true as soon as one person is active, while another call hangs', async () => {
    hangFor('users.getPresence', HANGING);
    const check = availability({ people: [HANGING, AWAY, ACTIVE] });
    const started = Date.now();
    expect(await check(context())).toBe(true);
    expect(Date.now() - started).toBeLessThan(FAST.budgetMs / 2);
  });

  it('resolves false when everyone is away, with one users.getPresence per person', async () => {
    const check = availability({ people: [AWAY, AWAY_TOO] });
    expect(await check(context())).toBe(false);
    expect(usersAsked('users.getPresence').sort()).toEqual([AWAY, AWAY_TOO].sort());
  });

  it('asks a person listed twice once', async () => {
    const check = availability({ people: [AWAY, AWAY_TOO, AWAY] });
    expect(await check(context())).toBe(false);
    expect(usersAsked('users.getPresence').sort()).toEqual([AWAY, AWAY_TOO].sort());
  });

  it('shares one call per person between checks at the same time', async () => {
    const check = availability({ people: [AWAY, AWAY_TOO] });
    expect(await Promise.all([check(context()), check(context(OTHER_BOT))])).toEqual([
      false,
      false,
    ]);
    expect(slack.callsOf('users.getPresence')).toHaveLength(2);
  });

  it.each([
    ['unavailable', false],
    ['available', true],
  ] as const)(
    'settles within core’s two seconds with the real timings and whenUnknown %s',
    async (whenUnknown, expected) => {
      hangFor('users.getPresence', HANGING);
      const check = slackAvailability({ token: BOT_TOKEN, people: [HANGING], whenUnknown });
      const started = Date.now();
      expect(await check(context())).toBe(expected);
      expect(Date.now() - started).toBeLessThan(2000);
    },
  );

  it('settles in time even when a request ignores its abort', async () => {
    vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise<Response>(() => {}));
    const started = Date.now();
    expect(await availability({ whenUnknown: 'available' })(context())).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('slackAvailability: whenUnknown', () => {
  const failures: readonly [string, () => void][] = [
    ['a failed call', () => failFor(HANGING)],
    ['a timeout', () => hangFor('users.getPresence', HANGING)],
  ];
  for (const [whenUnknown, expected] of [
    ['unavailable', false],
    ['available', true],
  ] as const) {
    for (const [name, fail] of failures) {
      it(`answers ${expected} with whenUnknown ${whenUnknown} and ${name}`, async () => {
        fail();
        const check = availability({ people: [HANGING, AWAY], whenUnknown });
        expect(await check(context())).toBe(expected);
      });
    }

    it(`answers false with whenUnknown ${whenUnknown} when everyone is known and away`, async () => {
      const check = availability({ people: [AWAY, AWAY_TOO], whenUnknown });
      expect(await check(context())).toBe(false);
    });
  }
});

describe('slackAvailability: failed calls', () => {
  it('makes one call for a 429, logs nothing and answers by whenUnknown', async () => {
    const limited: ScriptedAnswer = {
      status: 429,
      headers: { 'retry-after': '0' },
      body: { ok: false, error: 'ratelimited' },
    };
    slack.script('users.getPresence', limited);
    expect(await availability()(context())).toBe(false);
    expect(slack.callsOf('users.getPresence')).toHaveLength(1);

    slack.script('users.getPresence', limited);
    expect(await availability({ whenUnknown: 'available' })(context())).toBe(true);
    expect(slack.callsOf('users.getPresence')).toHaveLength(2);
    expect(logged).toEqual([]);
  });

  it('counts a network error as failed and logs nothing', async () => {
    slack.script('users.getPresence', 'network');
    expect(await availability()(context())).toBe(false);
    expect(logged).toEqual([]);
  });

  it.each([
    ['users.getPresence', { ok: true, presence: 'busy' }],
    ['users.getPresence', { ok: true }],
    ['dnd.info', { ok: true, dnd_enabled: 'yes' }],
    ['dnd.info', { ok: true, dnd_enabled: true }],
    ['dnd.info', { ok: true, dnd_enabled: true, next_dnd_start_ts: '1', next_dnd_end_ts: 2 }],
  ] as const)(
    'counts a malformed %s answer as failed and logs nothing (%j)',
    async (method, body) => {
      slack.script(method, { status: 200, body });
      const check = availability({ doNotDisturb: 'unavailable' });
      expect(await check(context())).toBe(false);
      slack.script(method, { status: 200, body });
      const lenient = availability({ doNotDisturb: 'unavailable', whenUnknown: 'available' });
      expect(await lenient(context())).toBe(true);
      expect(logged).toEqual([]);
    },
  );
});

describe('slackAvailability: setup mistakes', () => {
  const missingScope = (needed: string): ScriptedAnswer => ({
    status: 200,
    body: { ok: false, error: 'missing_scope', needed, provided: 'chat:write' },
  });

  it('warns once per code for missing_scope, naming users:read, and keeps nothing', async () => {
    const check = availability();
    slack.script('users.getPresence', missingScope('users:read'), missingScope('users:read'));
    expect(await check(context())).toBe(false);
    expect(await check(context())).toBe(false);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain('users.getPresence');
    expect(warnings()[0]).toContain('missing_scope');
    expect(warnings()[0]).toContain('users:read');

    slack.script('users.getPresence', { status: 200, body: { ok: false, error: 'token_revoked' } });
    expect(await check(context())).toBe(false);
    expect(warnings()).toHaveLength(2);
    expect(warnings()[1]).toContain('token_revoked');

    // Nothing was kept: the fixed setup answers on the next check.
    expect(await check(context())).toBe(true);
    expect(slack.callsOf('users.getPresence')).toHaveLength(4);
    expect(logged).toEqual(warnings());
  });

  it('names dnd:read for a missing_scope from dnd.info', async () => {
    slack.script('dnd.info', missingScope('dnd:read'));
    const check = availability({ doNotDisturb: 'unavailable' });
    expect(await check(context())).toBe(false);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain('dnd.info');
    expect(warnings()[0]).toContain('missing_scope');
    expect(warnings()[0]).toContain('dnd:read');
    // users.getPresence's answer was kept, dnd.info's wasn't.
    expect(await check(context())).toBe(true);
    expect(slack.callsOf('users.getPresence')).toHaveLength(1);
    expect(slack.callsOf('dnd.info')).toHaveLength(2);
  });

  it('warns once for user_not_found, pointing at people', async () => {
    const check = availability({ people: [UNKNOWN] });
    expect(await check(context())).toBe(false);
    expect(await check(context())).toBe(false);
    expect(slack.callsOf('users.getPresence')).toHaveLength(2);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain('user_not_found');
    expect(warnings()[0]).toContain('`people`');
  });

  it('warns once for invalid_auth', async () => {
    const check = availability({ token: WRONG_TOKEN });
    expect(await check(context())).toBe(false);
    expect(await check(context())).toBe(false);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain('users.getPresence');
    expect(warnings()[0]).toContain('invalid_auth');
    expect(warnings()[0]).toContain('Check the bot token.');
  });
});

describe('slackAvailability: the cache', () => {
  it('keeps the answers of 20 people at once', async () => {
    const people = Array.from({ length: 20 }, (_, index) => `U0PERSON${index}`);
    for (const user of people) slack.presence.set(user, 'away');
    const check = availability({ people });
    expect(await check(context())).toBe(false);
    expect(await check(context())).toBe(false);
    expect(slack.callsOf('users.getPresence')).toHaveLength(20);
  });

  it('makes no call within cacheSeconds, calls again after it, and keeps no failure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.UTC(2026, 11, 25, 10);
    vi.setSystemTime(now);
    const check = availability({ people: [AWAY], cacheSeconds: 30 });
    expect(await check(context())).toBe(false);
    vi.setSystemTime(now + 29_000);
    expect(await check(context())).toBe(false);
    expect(slack.callsOf('users.getPresence')).toHaveLength(1);

    slack.presence.set(AWAY, 'active');
    vi.setSystemTime(now + 30_000);
    expect(await check(context())).toBe(true);
    expect(slack.callsOf('users.getPresence')).toHaveLength(2);
    // A fresh `active` answers with no call.
    expect(await check(context())).toBe(true);
    expect(slack.callsOf('users.getPresence')).toHaveLength(2);

    vi.setSystemTime(now + 60_000);
    slack.script('users.getPresence', 'network');
    expect(await check(context())).toBe(false);
    expect(await check(context())).toBe(true);
    expect(slack.callsOf('users.getPresence')).toHaveLength(4);
  });

  it('fills the cache with a call that lands after its check answered', async () => {
    // AWAY's answer comes 100 ms late, after ACTIVE's settled the first check.
    server.use(
      http.post('https://slack.com/api/users.getPresence', async ({ request }) => {
        const params = new URLSearchParams(await request.clone().text());
        if (params.get('user') === AWAY) await new Promise((resolve) => setTimeout(resolve, 100));
        return undefined;
      }),
    );
    const check = availability({ people: (bot) => (bot === BOT ? [ACTIVE, AWAY] : [AWAY]) });
    expect(await check(context())).toBe(true);
    expect(slack.callsOf('users.getPresence')).toHaveLength(1);
    await vi.waitFor(() => expect(slack.callsOf('users.getPresence')).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await check(context(OTHER_BOT))).toBe(false);
    expect(slack.callsOf('users.getPresence')).toHaveLength(2);
  });
});

describe('slackAvailability: a people function', () => {
  it('asks the people of each bot', async () => {
    const check = availability({ people: (bot) => (bot === BOT ? [ACTIVE] : [AWAY]) });
    expect(await check(context())).toBe(true);
    expect(await check(context(OTHER_BOT))).toBe(false);
    expect(usersAsked('users.getPresence')).toEqual([ACTIVE, AWAY]);
  });

  it.each([
    ['nothing', () => undefined],
    ['an empty list', () => []],
    ['a bad ID', () => [ACTIVE, 'not-an-id-marker']],
    ['21 IDs', () => Array.from({ length: 21 }, (_, index) => `U0PERSON${index}`)],
  ])('rejects with a TypeError naming people when it returns %s', async (_, people) => {
    const check = availability({ people: people as () => readonly string[] });
    const error = await check(context()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TypeError);
    const message = (error as TypeError).message;
    expect(message).toMatch(/^\[askdare\] slackAvailability: `people(\[\d+\])?`/);
    for (const marker of [...MARKERS, 'not-an-id-marker']) expect(message).not.toContain(marker);
    expect(slack.calls).toEqual([]);
  });

  it("lets the app's own error through", async () => {
    const failure = new RangeError('the app failed');
    const check = availability({
      people: () => {
        throw failure;
      },
    });
    await expect(check(context())).rejects.toBe(failure);
  });
});

describe('slackAvailability: options', () => {
  const ids = (count: number): string[] =>
    Array.from({ length: count }, (_, index) => `U0PERSON${String(index).padStart(2, '0')}`);

  it.each([
    ['token', 'empty', { token: '' }],
    ['token', 'with a space', { token: `${BOT_TOKEN} x` }],
    ['token', 'a user token', { token: 'xoxp-user-marker-3f' }],
    ['people', 'empty', { people: [] }],
    ['people', '21 IDs', { people: ids(21) }],
    ['people[1]', 'a bad ID', { people: [ACTIVE, 'bad-id-marker'] }],
    ['people', 'a number', { people: 7 }],
    ['doNotDisturb', 'unknown', { doNotDisturb: 'always' }],
    ['whenUnknown', 'unknown', { whenUnknown: 'maybe' }],
    ['cacheSeconds', '9', { cacheSeconds: 9 }],
    ['cacheSeconds', '601', { cacheSeconds: 601 }],
    ['cacheSeconds', '10.5', { cacheSeconds: 10.5 }],
    ['cacheSeconds', 'NaN', { cacheSeconds: Number.NaN }],
    ['cacheSeconds', "'60'", { cacheSeconds: '60' }],
  ])('refuses %s %s with a TypeError naming it', (name, _, wrong) => {
    const message = thrown(() =>
      createSlackAvailability(
        { token: BOT_TOKEN, people: [ACTIVE], ...wrong } as unknown as SlackAvailabilityOptions,
        FAST,
      ),
    );
    expect(message).toContain(`\`${name}\``);
    for (const value of ['xoxp-user-marker-3f', 'bad-id-marker', 'always', 'maybe']) {
      expect(message).not.toContain(value);
    }
  });

  it('accepts 20 IDs and cacheSeconds 10 and 600', () => {
    expect(() => slackAvailability({ token: BOT_TOKEN, people: ids(20) })).not.toThrow();
    expect(() =>
      slackAvailability({ token: BOT_TOKEN, people: [ACTIVE], cacheSeconds: 10 }),
    ).not.toThrow();
    expect(() =>
      slackAvailability({ token: BOT_TOKEN, people: [ACTIVE], cacheSeconds: 600 }),
    ).not.toThrow();
    expect(slack.calls).toEqual([]);
  });
});

describe('slackAvailability: Do Not Disturb', () => {
  const inside = {
    dnd_enabled: true,
    next_dnd_start_ts: seconds(-30),
    next_dnd_end_ts: seconds(30),
  };

  it("never calls dnd.info with 'ignore', and counts an active person inside a schedule", async () => {
    slack.dnd.set(ACTIVE, inside);
    expect(await availability()(context())).toBe(true);
    expect(await availability({ doNotDisturb: 'ignore' })(context())).toBe(true);
    expect(slack.callsOf('dnd.info')).toEqual([]);
  });

  it.each([
    ['a window that started', inside],
    // The next end comes before the next start: the window that runs now ends first.
    [
      'a window whose end comes before the next start',
      { dnd_enabled: true, next_dnd_start_ts: seconds(600), next_dnd_end_ts: seconds(30) },
    ],
  ])("doesn't count an active person inside %s with 'unavailable'", async (_, dnd) => {
    slack.dnd.set(ACTIVE, dnd);
    expect(await availability({ doNotDisturb: 'unavailable' })(context())).toBe(false);
    await vi.waitFor(() => {
      expect(usersAsked('users.getPresence')).toEqual([ACTIVE]);
      expect(usersAsked('dnd.info')).toEqual([ACTIVE]);
    });
  });

  it.each([
    [
      'outside the schedule',
      { dnd_enabled: true, next_dnd_start_ts: seconds(60), next_dnd_end_ts: seconds(600) },
    ],
    [
      'after a window that ended',
      { dnd_enabled: true, next_dnd_start_ts: seconds(-60), next_dnd_end_ts: seconds(-30) },
    ],
    ['with dnd_enabled false', { dnd_enabled: false }],
  ])("counts an active person %s with 'unavailable'", async (_, dnd) => {
    slack.dnd.set(ACTIVE, dnd);
    expect(await availability({ doNotDisturb: 'unavailable' })(context())).toBe(true);
    expect(usersAsked('dnd.info')).toEqual([ACTIVE]);
  });

  it('counts a snooze with a future end, as a guard', async () => {
    slack.script('dnd.info', {
      status: 200,
      body: { ok: true, dnd_enabled: false, snooze_enabled: true, snooze_endtime: seconds(20) },
    });
    expect(await availability({ doNotDisturb: 'unavailable' })(context())).toBe(false);
  });

  it('asks dnd.info for each person, at the same time as users.getPresence', async () => {
    slack.dnd.set(AWAY, inside);
    const check = availability({ people: [AWAY, AWAY_TOO], doNotDisturb: 'unavailable' });
    expect(await check(context())).toBe(false);
    // Each away answer settles its person, so the other calls may land after the check.
    await vi.waitFor(() => {
      expect(usersAsked('users.getPresence').sort()).toEqual([AWAY, AWAY_TOO].sort());
      expect(usersAsked('dnd.info').sort()).toEqual([AWAY, AWAY_TOO].sort());
    });
  });

  it('treats an active person whose dnd.info fails as unknown', async () => {
    slack.script('dnd.info', 'network', 'network');
    const strict = availability({ doNotDisturb: 'unavailable' });
    expect(await strict(context())).toBe(false);
    const lenient = availability({ doNotDisturb: 'unavailable', whenUnknown: 'available' });
    expect(await lenient(context())).toBe(true);
    expect(logged).toEqual([]);
  });
});

describe('slackAvailability: what Slack gets', () => {
  it('sends the token in the Authorization header only, and only user in the body', async () => {
    const check = availability({
      people: [ACTIVE, AWAY],
      doNotDisturb: 'unavailable',
    });
    await check(context());
    await vi.waitFor(() => expect(slack.calls).toHaveLength(4));
    for (const call of slack.calls) {
      expect(call.headers.get('authorization')).toBe(`Bearer ${BOT_TOKEN}`);
      for (const [name, value] of call.headers) {
        if (name !== 'authorization') expect(value).not.toContain(BOT_TOKEN);
      }
      expect(Object.keys(call.params)).toEqual(['user']);
      expect(call.body).toBe(`user=${String(call.params['user'])}`);
      expect(call.body).not.toContain(BOT);
    }
  });
});

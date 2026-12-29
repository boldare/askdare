import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it } from 'vitest';
import { App } from './app';
import type { DashboardHost } from './host';

const answers: Record<string, unknown> = {
  days: {
    from: '2026-11-24',
    to: '2026-11-25',
    bots: ['support'],
    models: [],
    days: [],
    totals: {
      turns: 0,
      failed: 0,
      unanswered: 0,
      conversations: 0,
      up: 0,
      down: 0,
      leads: 0,
      handoffs: 0,
      resolution: null,
      tokens: { input: 0, cachedInput: 0, output: 0 },
      cost: 0,
      unpriced: [],
      webSearch: { calls: 0, cost: 0 },
    },
  },
  versions: {
    from: '2026-11-24',
    to: '2026-11-25',
    bot: 'support',
    versions: [
      {
        version: 'v1',
        conversations: 400,
        turns: 900,
        failed: 3,
        cost: 12.5,
        costPerConversation: 0.03125,
        webSearch: { calls: 120, cost: 1.2 },
        up: 60,
        down: 15,
        downShare: { rate: 0.2, n: 75 },
        unanswered: { rate: 0.125, n: 900 },
        handoffs: { rate: 0.0525, n: 400 },
        leads: 10,
        leadsPer100: 2.5,
        firstDay: '2026-11-24',
      },
      {
        version: 'shorter',
        conversations: 0,
        turns: 0,
        failed: 0,
        cost: null,
        costPerConversation: null,
        webSearch: { calls: 0, cost: 0 },
        up: 0,
        down: 1,
        downShare: { rate: 1, n: 1 },
        unanswered: { rate: null, n: 0 },
        handoffs: { rate: null, n: 0 },
        leads: 0,
        leadsPer100: null,
        firstDay: null,
      },
    ],
  },
  ratings: {
    items: [
      { ref: 'r1', bot: 'support', at: 0, rating: 'down', comment: '<img src=x onerror=alert(1)>' },
    ],
  },
  transcript: {
    turns: [
      {
        at: 0,
        input: '<script>x</script>',
        attachments: 0,
        answer: '<b>hi</b>',
        ai: true,
        model: 'model-a',
        citations: [],
        reason: 'completed',
      },
    ],
  },
};

const host: DashboardHost = { call: async (action) => answers[action] };
const flush = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
const click = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll('button')]
    .find((button) => button.textContent?.includes(label))
    ?.click();

describe('dashboard app', () => {
  it('renders comments and transcripts as text, never HTML', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    await act(() => render(<App host={host} />, root));
    await flush();
    expect(root.textContent).toContain('Unanswered questions');
    await act(() => click(root, '👎 answers'));
    await flush();
    expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(root.querySelector('img')).toBeNull();
    await act(() => click(root, 'Review'));
    await flush();
    expect(root.textContent).toContain('<script>x</script>');
    expect(root.textContent).toContain('<b>hi</b>');
    expect(root.textContent).toContain('AI-generated · model-a');
    expect(root.querySelector('script, b')).toBeNull();
    render(null, root);
  });

  it('shows web search as its own line of the costs, and flags it without a price', async () => {
    const searched = (cost: number | null) => {
      const row = {
        day: '2026-11-25',
        bot: 'support',
        model: 'model-a',
        turns: 3,
        failed: 0,
        unanswered: 0,
        tokens: { input: 1000, cachedInput: 0, output: 100 },
        cost: 2,
        webSearchCalls: 40,
        webSearchCost: cost,
      };
      const days = answers['days'] as { totals: object };
      return {
        ...days,
        models: [row],
        totals: {
          ...days.totals,
          turns: 3,
          cost: 2 + (cost ?? 0),
          webSearch: { calls: 40, cost },
        },
      };
    };
    const root = document.createElement('div');
    document.body.append(root);
    const tiles = () =>
      [...root.querySelectorAll('.ad-tile')].slice(0, 2).map((tile) => tile.textContent);
    const row = () =>
      [...(root.querySelectorAll('tbody')[1]?.querySelector('tr')?.children ?? [])].map(
        (cell) => cell.textContent,
      );

    const priced: DashboardHost = {
      call: async (action) => (action === 'days' ? searched(0.4) : answers[action]),
    };
    await act(() => render(<App host={priced} />, root));
    await flush();
    await act(() => click(root, 'Overview'));
    await flush();
    expect(tiles()).toEqual(['Cost2.40', 'Web search0.4040 searches']);
    expect(row().slice(-2)).toEqual(['2.00', '0.40 n=40']);
    render(null, root);

    const unpriced: DashboardHost = {
      call: async (action) => (action === 'days' ? searched(null) : answers[action]),
    };
    await act(() => render(<App host={unpriced} />, root));
    await flush();
    expect(tiles()).toEqual(['Cost2.00no price: web search', 'Web searchno price40 searches']);
    expect(row().slice(-2)).toEqual(['2.00', 'no price n=40']);
    render(null, root);
  });

  it('adds the turns that moved to a fallback model to the Turns tile, when there are any', async () => {
    const days = answers['days'] as { totals: object };
    const turnsTile = async (fallbackTurns: number) => {
      const withMoves: DashboardHost = {
        call: async (action) =>
          action === 'days'
            ? { ...days, totals: { ...days.totals, turns: 5, failed: 3, fallbackTurns } }
            : answers[action],
      };
      const root = document.createElement('div');
      document.body.append(root);
      await act(() => render(<App host={withMoves} />, root));
      await flush();
      await act(() => click(root, 'Overview'));
      await flush();
      const tile = [...root.querySelectorAll('.ad-tile')].find((each) =>
        each.textContent?.startsWith('Turns'),
      );
      const text = tile?.textContent;
      render(null, root);
      return text;
    };
    expect(await turnsTile(2)).toBe('Turns53 failed · 2 moved to a fallback model');
    expect(await turnsTile(0)).toBe('Turns53 failed');
  });

  it('shows a cost that may miss a billed call as "at least"', async () => {
    const row = {
      day: '2026-11-25',
      bot: 'support',
      model: 'vendor/model',
      turns: 3,
      failed: 0,
      unanswered: 0,
      tokens: { input: 1000, cachedInput: 0, output: 100 },
      cost: 2,
      webSearchCalls: 0,
      webSearchCost: 0,
    };
    const days = answers['days'] as { from: string; to: string; totals: object };
    const versions = answers['versions'] as { versions: readonly object[] };
    const host: DashboardHost = {
      call: async (action) =>
        action === 'days'
          ? {
              ...days,
              from: '2026-11-24',
              to: '2026-11-25',
              models: [row, { ...row, day: '2026-11-24', cost: 1, costAtLeast: true }],
              totals: { ...days.totals, turns: 6, cost: 3, costAtLeast: true },
            }
          : action === 'versions'
            ? { ...versions, versions: [{ ...versions.versions[0], costAtLeast: true }] }
            : answers[action],
    };
    const root = document.createElement('div');
    document.body.append(root);
    await act(() => render(<App host={host} />, root));
    await flush();
    await act(() => click(root, 'Overview'));
    await flush();
    const table = (index: number) =>
      [...(root.querySelectorAll('tbody')[index]?.querySelectorAll('tr') ?? [])].map(
        (line) => line.textContent,
      );
    expect(root.querySelector('.ad-tile')?.textContent).toBe('Costat least 3.00');
    // Only the day it concerns, and the model's sum over both.
    expect(table(0)[0]).toContain('2026-11-252.00');
    expect(table(0)[1]).toContain('2026-11-24at least 1.00');
    expect(table(1)[0]).toContain('at least 3.00');
    render(null, root);
  });

  it('shows the cache writes of each bot and model, summed over the days', async () => {
    const row = {
      day: '2026-11-25',
      bot: 'support',
      model: 'model-a',
      turns: 3,
      failed: 0,
      unanswered: 0,
      tokens: { input: 4000, cachedInput: 1000, cacheWrite: 1000, output: 100 },
      cost: 2,
      webSearchCalls: 0,
      webSearchCost: 0,
    };
    const days = answers['days'] as { totals: object };
    const host: DashboardHost = {
      call: async (action) =>
        action === 'days'
          ? {
              ...days,
              models: [
                row,
                { ...row, day: '2026-11-24', tokens: { ...row.tokens, cacheWrite: 500 } },
              ],
              totals: { ...days.totals, turns: 6, cost: 4 },
            }
          : answers[action],
    };
    const root = document.createElement('div');
    document.body.append(root);
    await act(() => render(<App host={host} />, root));
    await flush();
    await act(() => click(root, 'Overview'));
    await flush();
    const headers = [...(root.querySelectorAll('thead')[1]?.querySelectorAll('th') ?? [])].map(
      (cell) => cell.textContent,
    );
    expect(headers).toEqual([
      'Bot',
      'Model',
      'Turns',
      'Input tokens',
      'Cached',
      'Cache writes',
      'Output tokens',
      'Cost',
      'Web search',
    ]);
    const rows = [...(root.querySelectorAll('tbody')[1]?.querySelectorAll('tr') ?? [])];
    expect(rows).toHaveLength(1);
    const cells = [...(rows[0]?.children ?? [])].map((cell) => cell.textContent);
    expect(cells[headers.indexOf('Cache writes')]).toBe('1,500');
    render(null, root);
  });

  it('opens the console review when it has one, and comes back to the same view', async () => {
    const reviewed: string[] = [];
    const withReview: DashboardHost = { ...host, review: (ref) => reviewed.push(ref) };
    const root = document.createElement('div');
    document.body.append(root);
    await act(() => render(<App host={withReview} />, root));
    await flush();
    await act(() => click(root, '👎 answers'));
    await flush();
    await act(() => click(root, 'Review'));
    expect(reviewed).toEqual(['r1']);
    // The console unmounts the dashboard for its review, then mounts it again.
    render(null, root);
    await act(() => render(<App host={withReview} />, root));
    await flush();
    const pressed = root.querySelector('button[aria-pressed="true"]');
    expect(pressed?.textContent).toBe('👎 answers');
    render(null, root);
  });

  it('shows a viewer the totals only, whatever view was open (ADR-0034)', async () => {
    const asked: string[] = [];
    const viewer: DashboardHost = {
      role: 'viewer',
      call: async (action) => {
        asked.push(action);
        return answers[action];
      },
    };
    const root = document.createElement('div');
    document.body.append(root);
    await act(() => render(<App host={viewer} />, root));
    await flush();
    const tabs = [...root.querySelectorAll('nav button')].map((button) => button.textContent);
    // The Versions table is daily totals too.
    expect(tabs).toEqual(['Overview', 'Versions']);
    expect(root.textContent).toContain('Unanswered questions');
    expect(asked).toEqual(['days']);
    await act(() => click(root, 'Versions'));
    await flush();
    expect(root.textContent).toContain('Pick a bot to compare its prompt versions.');
    render(null, root);
  });

  it('offers only the bots in scope, and lists one at a time for several', async () => {
    const asked: string[] = [];
    const scoped: DashboardHost = {
      role: 'reviewer',
      bots: ['docs', 'support'],
      call: async (action) => {
        asked.push(action);
        return action === 'conversations' ? { items: [] } : answers[action];
      },
    };
    const root = document.createElement('div');
    document.body.append(root);
    await act(() => render(<App host={scoped} />, root));
    await flush();
    const select = root.querySelectorAll('select')[1] as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual(['', 'docs', 'support']);
    await act(() => click(root, 'Conversations'));
    await flush();
    expect(root.textContent).toContain('Pick a bot to list its conversations.');
    expect(asked).not.toContain('conversations');
    select.value = 'docs';
    await act(() => {
      select.dispatchEvent(new Event('change'));
    });
    await flush();
    expect(asked).toContain('conversations');
    render(null, root);
  });

  it('compares the versions of a scope of one bot without a pick', async () => {
    const asked: [string, unknown][] = [];
    const single: DashboardHost = {
      role: 'viewer',
      bots: ['support'],
      call: async (action, input) => {
        asked.push([action, input]);
        return answers[action];
      },
    };
    const root = document.createElement('div');
    document.body.append(root);
    await act(() => render(<App host={single} />, root));
    await flush();
    await act(() => click(root, 'Versions'));
    await flush();
    expect(root.querySelector('tbody th')?.textContent).toBe('v1');
    expect(asked).toContainEqual(['versions', expect.objectContaining({ bot: 'support' })]);
    const version = root.querySelectorAll('select')[2] as HTMLSelectElement;
    version.value = 'v1';
    await act(() => {
      version.dispatchEvent(new Event('change'));
    });
    await flush();
    expect(asked.at(-1)).toEqual([
      'days',
      expect.objectContaining({ bot: 'support', version: 'v1' }),
    ]);
    // Leaves the tab's remembered version as the tests after expect it.
    version.value = '';
    await act(() => {
      version.dispatchEvent(new Event('change'));
    });
    render(null, root);
  });

  it('drops a bot chosen earlier in the tab that is outside the scope', async () => {
    // The test before left `docs` chosen; this user sees `support` only.
    const asked: unknown[] = [];
    const scoped: DashboardHost = {
      role: 'reviewer',
      bots: ['support'],
      call: async (action, input) => {
        asked.push(input);
        return answers[action];
      },
    };
    const root = document.createElement('div');
    document.body.append(root);
    await act(() => render(<App host={scoped} />, root));
    await flush();
    const select = root.querySelectorAll('select')[1] as HTMLSelectElement;
    expect(select.value).toBe('');
    expect([...select.options].map((option) => option.value)).toEqual(['', 'support']);
    expect(asked[0]).not.toHaveProperty('bot');
    render(null, root);
  });

  it('filters by a version of the chosen bot, and compares its versions', async () => {
    const asked: [string, unknown][] = [];
    const recording: DashboardHost = {
      call: async (action, input) => {
        asked.push([action, input]);
        return answers[action];
      },
    };
    const root = document.createElement('div');
    document.body.append(root);
    await act(() => render(<App host={recording} />, root));
    await flush();
    await act(() => click(root, 'Versions'));
    await flush();
    expect(root.textContent).toContain('Pick a bot to compare its prompt versions.');
    expect(asked.map(([action]) => action)).not.toContain('versions');
    // No version filter without a bot.
    expect(root.querySelectorAll('select')).toHaveLength(2);

    const bot = root.querySelectorAll('select')[1] as HTMLSelectElement;
    bot.value = 'support';
    await act(() => {
      bot.dispatchEvent(new Event('change'));
    });
    await flush();
    const cells = (row: number) =>
      [...(root.querySelectorAll('tbody tr')[row]?.children ?? [])].map((cell) => cell.textContent);
    expect(cells(0)).toEqual([
      'v1',
      '2026-11-24',
      '400',
      '900',
      '3',
      '12.50',
      '0.0313',
      '1.20 n=120',
      '60',
      '15',
      '20% n=75',
      '12.5% n=900',
      '5.3% n=400',
      '2.5',
    ]);
    expect(cells(1)).toEqual([
      'shorter',
      '–',
      '0',
      '0',
      '0',
      '–',
      '–',
      '–',
      '0',
      '1',
      '100% n=1',
      '– n=0',
      '– n=0',
      '–',
    ]);

    const version = root.querySelectorAll('select')[2] as HTMLSelectElement;
    expect([...version.options].map((option) => option.value)).toEqual(['', 'v1', 'shorter']);
    version.value = 'shorter';
    await act(() => {
      version.dispatchEvent(new Event('change'));
    });
    await flush();
    expect(asked.at(-1)).toEqual([
      'days',
      expect.objectContaining({ bot: 'support', version: 'shorter' }),
    ]);
    // The table compares every version, whatever the filter.
    expect(asked.filter(([action]) => action === 'versions').at(-1)?.[1]).not.toHaveProperty(
      'version',
    );

    // Another bot forgets the version: names are per bot.
    bot.value = '';
    await act(() => {
      bot.dispatchEvent(new Event('change'));
    });
    await flush();
    expect(asked.at(-1)?.[1]).not.toHaveProperty('version');
    render(null, root);
  });
});

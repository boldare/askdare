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
    },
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
    expect(root.querySelector('script, b')).toBeNull();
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
    expect(tabs).toEqual(['Overview']);
    expect(root.textContent).toContain('Unanswered questions');
    expect(asked).toEqual(['days']);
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
});

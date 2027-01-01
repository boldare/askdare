import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveEntry, SessionView } from './types';

// Join chat in a conversation's review (ADR-0055, decision 8), through the whole page: the
// button only for a review that offers it, the field that takes the focus, the resend while the
// bot is answering, and where each outcome leads.

interface Call {
  readonly action: string;
  readonly body: Record<string, unknown>;
}

const TARGET = `console:${'a'.repeat(32)}`;
const joinedChat: LiveEntry = {
  reference: 'ref-a',
  target: TARGET,
  bot: 'support',
  state: 'live',
  openedAt: Date.UTC(2026, 11, 31, 10),
  activityAt: Date.UTC(2026, 11, 31, 10),
  by: 'Tom',
};

let calls: Call[];
let session: SessionView & { token: string };
let review: Record<string, unknown>;
let joinAnswer: () => Response;
let listed: LiveEntry[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  calls = [];
  listed = [];
  joinAnswer = () => Response.json({ outcome: 'stored', chat: joinedChat });
  review = {
    source: 'chat',
    bot: 'support',
    messages: [
      { role: 'user', text: 'Where is my parcel?', attachments: 0, citations: [] },
      { role: 'assistant', text: 'It left today.', attachments: 0, citations: [] },
    ],
    join: true,
  };
  session = {
    token: 'token-0',
    expiresAt: Math.floor(Date.now() / 1000) + 900,
    role: 'reviewer',
    bots: ['support'],
    scoped: false,
    store: { name: 'memory', transcripts: false },
    retentionDays: 30,
    dashboard: false,
    live: { bots: ['support'], checkSeconds: 5, name: 'Tom' },
  };
  document.body.innerHTML = '<div id="askdare-console"></div>';
  history.replaceState(null, '', '/admin#identity=signed');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const action = url.slice(url.lastIndexOf('/api/') + 5);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push({ action, body });
      switch (action) {
        case 'session':
          return Response.json(session);
        case 'config':
          return Response.json({ bots: [{ id: 'support', model: 'm', instructions: '' }] });
        case 'conversations':
          return Response.json({
            items: [
              {
                reference: 'ref-a',
                bot: 'support',
                firstAt: Date.now(),
                lastAt: Date.now(),
                turns: 1,
                usage: { inputTokens: 1, outputTokens: 1 },
                up: 0,
                down: 0,
              },
            ],
          });
        case 'conversation':
          return Response.json(review);
        case 'live-join':
          return joinAnswer();
        case 'live':
          return Response.json(
            body['chat']
              ? {
                  chats: listed,
                  chat: {
                    state: 'live',
                    reset: true,
                    messages: [
                      {
                        id: 'p1',
                        role: 'assistant',
                        text: 'Hi, Tom here.',
                        attachments: 0,
                        citations: [],
                        author: 'person',
                        name: 'Tom',
                      },
                    ],
                  },
                }
              : { chats: listed },
          );
        default:
          return Response.json({});
      }
    }),
  );
});

afterEach(async () => {
  const { render } = await import('preact');
  const root = document.getElementById('askdare-console');
  if (root) render(null, root);
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = (ms = 0): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === name);

async function click(element: HTMLElement | undefined): Promise<void> {
  expect(element).toBeDefined();
  await act(() => element?.click());
  await settle();
  await settle();
}

const tab = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Console"] button')].find(
    (item) => item.textContent?.startsWith(name),
  );

/** The console signed in, with the review of the one conversation open. */
async function reviewing(): Promise<void> {
  await import('./live');
  await act(async () => {
    await import('./main');
  });
  await settle();
  await settle();
  await click(tab('Conversations'));
  await click(
    [...document.querySelectorAll('button')].find((item) => item.textContent?.startsWith('Review')),
  );
}

const field = (): HTMLTextAreaElement | null =>
  document.querySelector<HTMLTextAreaElement>('.ac-review textarea');

async function write(text: string): Promise<void> {
  const element = field();
  expect(element).not.toBeNull();
  await act(() => {
    if (!element) return;
    element.value = text;
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(() => {
    element?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle();
  await settle();
}

const joinCalls = () => calls.filter((call) => call.action === 'live-join');
const statusText = (): string =>
  [...document.querySelectorAll('.ac-review [role="status"]')]
    .map((element) => element.textContent ?? '')
    .join(' ');

describe('Join chat in a review', () => {
  it('shows only for a review that offers it', async () => {
    delete review['join'];
    await reviewing();
    expect(document.querySelector('.ac-review h2')?.textContent).toBe('Conversation with support');
    expect(button('Join chat')).toBeUndefined();
    expect(field()).toBeNull();
  });

  it('shows the labelled field under the thread and moves the focus there', async () => {
    await reviewing();
    await click(button('Join chat'));
    const element = field();
    expect(element).not.toBeNull();
    expect(document.activeElement).toBe(element);
    expect(button('Join chat')).toBeUndefined();
    const label = document.querySelector(`label[for="${element?.id}"]`);
    expect(label?.textContent).toBe('Your first message to the visitor');
    const hint = document.getElementById(element?.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain(
      'Sending it joins the chat. The bot stops answering until the chat ends. Enter sends, Shift+Enter adds a line.',
    );
    // The thread comes first, then the field.
    const thread = document.querySelector('.ac-review [aria-label="Transcript"]');
    expect(thread?.compareDocumentPosition(element as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // The count shows near the limit, and a message past it is refused here.
    await act(() => {
      if (!element) return;
      element.value = 'x'.repeat(3_600);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(
      document.getElementById(element?.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toContain('3,600 of 4,000 characters.');
    await write('x'.repeat(4_001));
    expect(joinCalls()).toEqual([]);
    expect(document.querySelector('.ac-review [role="alert"]')?.textContent).toContain(
      'A message can be at most 4,000 characters',
    );
  });

  it('opens the Live view on the chat it joined, with its reply field', async () => {
    await reviewing();
    await click(button('Join chat'));
    await write('Hello, I can help with that.');
    expect(joinCalls()).toEqual([
      {
        action: 'live-join',
        body: {
          reference: 'ref-a',
          id: expect.stringMatching(/^[0-9a-f]{32}$/),
          text: 'Hello, I can help with that.',
        },
      },
    ]);
    await settle();
    expect(tab('Live')?.getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('[aria-label="Chat on support"]')).not.toBeNull();
    // The poll asks for the chat though the list didn't hold it yet.
    expect(calls.some((call) => call.action === 'live' && call.body['chat'] !== undefined)).toBe(
      true,
    );
    const reply = [...document.querySelectorAll('label')].find(
      (label) => label.textContent === 'Reply to the visitor',
    );
    expect(reply).toBeDefined();
    expect(document.body.textContent).toContain('Hi, Tom here.');
  });

  it('says that a resent message was sent, and shows the Live view’s list', async () => {
    joinAnswer = () => Response.json({ outcome: 'stored' });
    await reviewing();
    await click(button('Join chat'));
    await write('Hello again.');
    await settle();
    expect(tab('Live')?.getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('[aria-label="Chat on support"]')).toBeNull();
    expect(document.querySelector('.ac-live-notices')?.textContent).toContain(
      'Your message was sent.',
    );
  });

  it('sends again with the same ID every 3 seconds while the bot answers, then says it failed', async () => {
    joinAnswer = () => Response.json({ outcome: 'busy' });
    await reviewing();
    await click(button('Join chat'));
    await write('Let me take over.');
    expect(statusText()).toContain(
      'The bot is answering. Your message goes out right after the answer.',
    );
    expect(document.activeElement).toBe(field());
    await settle(3_000);
    expect(joinCalls()).toHaveLength(2);
    await settle(30_000);
    expect(joinCalls()).toHaveLength(12);
    await settle(150_000);
    const sent = joinCalls();
    expect(new Set(sent.map((call) => call.body['id'])).size).toBe(1);
    expect(sent.length).toBeGreaterThanOrEqual(60);
    expect(document.querySelector('.ac-review [role="alert"]')?.textContent).toContain(
      'Couldn’t join while the bot was answering. Send it again.',
    );
    expect(field()?.value).toBe('Let me take over.');
    await settle(30_000);
    expect(joinCalls()).toHaveLength(sent.length);
    // Sent again with the same text: the same ID.
    await write('Let me take over.');
    expect(joinCalls().at(-1)?.body['id']).toBe(sent[0]?.body['id']);
  });

  it('stops sending again once the review closes', async () => {
    joinAnswer = () => Response.json({ outcome: 'busy' });
    await reviewing();
    await click(button('Join chat'));
    await write('Let me take over.');
    await settle(3_000);
    expect(joinCalls()).toHaveLength(2);
    await click(button('All conversations'));
    await settle(30_000);
    expect(joinCalls()).toHaveLength(2);
  });

  it('says why it didn’t join while a chat is open, and leads to the Live view', async () => {
    joinAnswer = () => Response.json({ outcome: 'open' });
    await reviewing();
    await click(button('Join chat'));
    await write('Can I help?');
    expect(statusText()).toContain(
      'Someone already answers this chat, or the visitor is waiting for a person.',
    );
    expect(field()?.value).toBe('Can I help?');
    await click(button('Open the Live view'));
    expect(tab('Live')?.getAttribute('aria-current')).toBe('page');
  });

  it('says that the visitor deleted the conversation, and ties an error to the field', async () => {
    joinAnswer = () => Response.json({ outcome: 'deleted' });
    await reviewing();
    await click(button('Join chat'));
    await write('Hello?');
    expect(statusText()).toContain('The visitor deleted this conversation.');
    joinAnswer = () =>
      Response.json({ error: { code: 'not_found', message: 'Not found.' } }, { status: 404 });
    await write('Hello again?');
    const element = field();
    const alert = document.querySelector('.ac-review [role="alert"]');
    expect(alert?.textContent).toContain('That is no longer available.');
    expect(element?.getAttribute('aria-invalid')).toBe('true');
    expect(element?.getAttribute('aria-describedby')?.split(' ')).toContain(alert?.id);
    expect(statusText()).not.toContain('deleted');
  });
});

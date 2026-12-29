/** @jsxImportSource preact */
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Conversations } from './conversations';

// An owner deletes a conversation from its review (0.8-a2, ADR-0034 decision 2), after a
// confirmation that says what goes; the page only hides the button from other roles, and the
// server refuses them whatever it shows.

const item = (reference: string) => ({
  reference,
  bot: 'support',
  firstAt: Date.UTC(2026, 10, 30, 9),
  lastAt: Date.UTC(2026, 10, 30, 10),
  turns: 2,
  usage: { inputTokens: 10, outputTokens: 5 },
  up: 0,
  down: 1,
});

let root: HTMLElement;
let calls: { action: string; body: unknown }[];
let answerDelete: () => Response;
let transcript: readonly object[];

beforeEach(() => {
  calls = [];
  transcript = [{ input: 'Delete my data', answer: 'Sure.', at: 1 }];
  answerDelete = () => new Response(null, { status: 204 });
  // happy-dom's dialog may lack the modal methods: enough of them to open and close it.
  const proto = HTMLDialogElement.prototype as { showModal?: () => void; close?: () => void };
  if (typeof proto.showModal !== 'function') {
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const action = url.slice(url.lastIndexOf('/api/') + 5);
      const body = JSON.parse(String(init.body)) as unknown;
      calls.push({ action, body });
      if (action === 'conversations') {
        return Response.json({ items: [item('ref-a'), item('ref-b')] });
      }
      if (action === 'conversation') {
        return Response.json({ transcript });
      }
      if (action === 'delete-conversation') return answerDelete();
      return Response.json(
        { error: { code: 'not_found', message: 'Not found.' } },
        { status: 404 },
      );
    }),
  );
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function show(canDelete: boolean): Promise<void> {
  await act(() => {
    render(
      <Conversations retentionDays={30} bots={['support']} scoped={false} canDelete={canDelete} />,
      root,
    );
  });
  await settle();
}

const button = (name: RegExp): HTMLButtonElement | undefined =>
  [...root.querySelectorAll('button')].find((candidate) => name.test(candidate.textContent ?? ''));

async function click(element: HTMLElement | undefined): Promise<void> {
  expect(element).toBeDefined();
  await act(() => element?.click());
  await settle();
}

describe('the review of an answer', () => {
  it('says which answers are AI-generated, and names the model when known (ADR-0045)', async () => {
    transcript = [
      { input: 'One', answer: 'Mine.', model: 'model-a', at: 1 },
      { input: 'Two', answer: 'Call [phone].', check: 'replaced', at: 2 },
      { input: 'Three', check: 'withheld', at: 3 },
    ];
    await show(false);
    await click(root.querySelectorAll<HTMLButtonElement>('tbody button')[0]);
    const text = root.querySelector('section.ac-review')?.textContent ?? '';
    expect(text).toContain('AI-generated · model-a');
    expect(text.match(/AI-generated/g)).toHaveLength(2);
  });
});

describe("the review's delete", () => {
  it('is not offered below owner', async () => {
    await show(false);
    await click(root.querySelectorAll<HTMLButtonElement>('tbody button')[0]);
    expect(root.textContent).toContain('Delete my data');
    expect(button(/^Delete$/)).toBeUndefined();
    expect(root.querySelector('dialog')).toBeNull();
  });

  it('asks first, saying what goes, and deletes by reference only once confirmed', async () => {
    await show(true);
    expect(root.querySelectorAll('tbody tr')).toHaveLength(2);
    await click(root.querySelectorAll<HTMLButtonElement>('tbody button')[0]);
    const dialog = root.querySelector('dialog');
    expect(dialog?.open).toBe(false);
    await click(button(/^Delete$/));
    expect(dialog?.open).toBe(true);
    expect(dialog?.textContent).toContain('can’t be undone');
    expect(dialog?.textContent).toContain('its ratings and its stored transcript');
    expect(dialog?.textContent).toContain('the files the visitor attached');

    // Cancel deletes nothing.
    await click(button(/^Cancel$/));
    expect(dialog?.open).toBe(false);
    expect(calls.some((call) => call.action === 'delete-conversation')).toBe(false);

    await click(button(/^Delete$/));
    await click(button(/^Delete conversation$/));
    expect(calls.filter((call) => call.action === 'delete-conversation')).toEqual([
      { action: 'delete-conversation', body: { conversation: 'ref-a' } },
    ]);
    // The review closes, the row goes, and the page says so.
    expect(root.querySelector('section.ac-review')).toBeNull();
    expect(root.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'The conversation was deleted',
    );
  });

  it('opens again after the browser closed it on its own', async () => {
    await show(true);
    await click(root.querySelectorAll<HTMLButtonElement>('tbody button')[0]);
    await click(button(/^Delete$/));
    const dialog = root.querySelector('dialog');
    expect(dialog?.open).toBe(true);
    // As a second Escape without a click between does in Chrome: closed, with no cancel to stop.
    await act(() => dialog?.close());
    await settle();
    expect(dialog?.open).toBe(false);
    await click(button(/^Delete$/));
    expect(dialog?.open).toBe(true);
  });

  it('keeps the review and says why when the server refuses', async () => {
    answerDelete = () =>
      Response.json({ error: { code: 'not_found', message: 'Not found.' } }, { status: 404 });
    await show(true);
    await click(root.querySelectorAll<HTMLButtonElement>('tbody button')[0]);
    await click(button(/^Delete$/));
    await click(button(/^Delete conversation$/));
    expect(root.querySelector('dialog [role="alert"]')?.textContent).toContain(
      'no longer available',
    );
    expect(root.querySelector('section.ac-review')).not.toBeNull();
    expect(root.querySelectorAll('tbody tr')).toHaveLength(2);
  });
});

describe("a live chat's messages in the review (ADR-0055, decision 3)", () => {
  beforeEach(() => {
    transcript = [
      {
        input: 'I want a person',
        answer: 'Someone from the team will join.',
        at: 1,
        itemId: 'msg_1',
        handoff: 'ended',
        live: [
          { author: 'visitor', text: 'Written to the team' },
          { author: 'person', text: 'Hello, how can I help?', name: 'Anna' },
        ],
      },
      {
        input: 'Back to the bot',
        answer: 'A wrong answer.',
        at: 2,
        itemId: 'msg_2',
        rated: 'down',
      },
    ];
  });

  it("shows what the visitor wrote to the team as the visitor's, after the answer", async () => {
    await show(false);
    await click(root.querySelectorAll<HTMLButtonElement>('tbody button')[0]);
    const thread = [...root.querySelectorAll('section.ac-review li.ac-msg')].map((item) => [
      item.querySelector('.ac-meta')?.textContent?.trim(),
      item.querySelector('.ac-bubble')?.textContent?.trim(),
    ]);
    expect(thread).toEqual([
      [expect.stringMatching(/^Visitor · /), 'I want a person'],
      [expect.stringMatching(/^Bot/), 'Someone from the team will join.'],
      ['Visitor', 'Written to the team'],
      ['Team · Anna', 'Hello, how can I help?'],
      [expect.stringMatching(/^Visitor · /), 'Back to the bot'],
      [expect.stringMatching(/^Bot/), 'A wrong answer.'],
    ]);
  });

  it("leaves it out of a draft's turns: the bot never read it", async () => {
    await act(() => {
      render(
        <Conversations
          retentionDays={30}
          bots={['support']}
          scoped={false}
          languages={{ support: 'en' }}
        />,
        root,
      );
    });
    await settle();
    await click(root.querySelectorAll<HTMLButtonElement>('tbody button')[0]);
    await click(button(/Draft a test case/));
    for (
      let tries = 0;
      tries < 50 && !root.querySelector('dialog.ac-dialog-wide pre');
      tries += 1
    ) {
      await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    const file = JSON.parse(root.querySelector('dialog.ac-dialog-wide pre')?.textContent ?? '') as {
      cases: { turns: string[] }[];
    };
    expect(file.cases[0]?.turns).toEqual(['I want a person', 'Back to the bot']);
  });
});

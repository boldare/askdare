/** @jsxImportSource preact */
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Conversations } from './conversations';

// A reviewer turns a 👎 answer into a draft test case in the page (ADR-0035, decision 2; 0.8-q4):
// the visitor's turns up to that answer, scrubbed, with the comment and the answer beside the draft
// and never in it. Nothing is stored or sent.

let root: HTMLElement;
let calls: string[];
let copied: string[];

const review = {
  source: 'chat',
  bot: 'support',
  transcript: [
    { input: 'Hi, I am jan@example.com', answer: 'Hello!', at: 1, itemId: 'msg_1' },
    {
      input: 'Call me at +48 600 123 456 about order 12345678',
      answer: 'Your order shipped to Mars.',
      at: 2,
      itemId: 'msg_2',
      rated: 'down',
      comment: 'Wrong, and my name is Jan',
    },
    { input: 'A later question', answer: 'A later answer', at: 3, itemId: 'msg_3' },
  ],
};

beforeEach(() => {
  calls = [];
  copied = [];
  const proto = HTMLDialogElement.prototype as { showModal?: () => void };
  if (typeof proto.showModal !== 'function') {
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
  }
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: { writeText: async (text: string) => void copied.push(text) },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const action = url.slice(url.lastIndexOf('/api/') + 5);
      calls.push(action);
      if (action === 'conversations') {
        return Response.json({
          items: [
            {
              reference: 'ref-a',
              bot: 'support',
              firstAt: 1,
              lastAt: 3,
              turns: 3,
              usage: { inputTokens: 1, outputTokens: 1 },
              up: 0,
              down: 1,
            },
          ],
        });
      }
      if (action === 'conversation') return Response.json(review);
      return Response.json({ error: { code: 'not_found', message: 'x' } }, { status: 404 });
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

const button = (name: RegExp): HTMLButtonElement | undefined =>
  [...root.querySelectorAll('button')].find((candidate) => name.test(candidate.textContent ?? ''));

async function click(element: HTMLElement | undefined): Promise<void> {
  expect(element).toBeDefined();
  await act(() => element?.click());
  await settle();
}

/** The draft's chunk loads on first use: waits for its dialog. */
async function draftDialog(): Promise<HTMLDialogElement | null> {
  await click(button(/Draft a test case/));
  for (let tries = 0; tries < 50 && !root.querySelector('dialog.ac-dialog-wide'); tries += 1) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  }
  return root.querySelector('dialog.ac-dialog-wide');
}

async function openReview(languages?: Record<string, string>): Promise<void> {
  await act(() => {
    render(
      <Conversations retentionDays={30} bots={['support']} scoped={false} languages={languages} />,
      root,
    );
  });
  await settle();
  await click(root.querySelector<HTMLButtonElement>('tbody button') ?? undefined);
}

describe('a draft test case from a 👎 answer', () => {
  it("marks the rated answer with the visitor's comment", async () => {
    await openReview({ support: 'en' });
    const rated = root.querySelector('.ac-rated');
    expect(rated?.textContent).toContain('Rated 👎 by the visitor');
    expect(rated?.textContent).toContain('Wrong, and my name is Jan');
    expect(root.querySelectorAll('.ac-rated')).toHaveLength(1);
  });

  it('builds the draft from the turns up to the answer, scrubbed, without the comment or answer', async () => {
    await openReview({ support: 'pl' });
    const dialog = await draftDialog();
    expect(dialog?.hasAttribute('open')).toBe(true);
    const pre = dialog?.querySelector('pre');
    const file = JSON.parse(pre?.textContent ?? '') as {
      bot: string;
      language: string;
      cases: { turns: string[]; expect: object; draft: boolean }[];
    };
    expect(file).toMatchObject({ version: 1, bot: 'support', language: 'pl' });
    expect(file.cases[0]).toMatchObject({
      turns: ['Hi, I am [email]', 'Call me at [phone] about order [number]'],
      expect: {},
      draft: true,
    });
    const text = pre?.textContent ?? '';
    for (const leaked of ['Mars', 'Wrong', 'later', 'jan@example.com', '600 123', '12345678']) {
      expect(text).not.toContain(leaked);
    }
    expect([...(pre?.querySelectorAll('mark') ?? [])].map((mark) => mark.textContent)).toEqual([
      '[email]',
      '[phone]',
      '[number]',
    ]);
    // Beside it, for reference: the comment and the answer.
    const reference = dialog?.querySelector('.ac-draft-ref')?.textContent ?? '';
    expect(reference).toContain('Wrong, and my name is Jan');
    expect(reference).toContain('Your order shipped to Mars.');
    expect(dialog?.textContent).toContain(
      'Replaced: 1 email address, 1 phone number, 1 long number.',
    );
  });

  it('copies the draft and sends nothing', async () => {
    await openReview({ support: 'auto' });
    expect((await draftDialog())?.textContent).toContain('check language');
    await click(button(/^Copy$/));
    expect(copied).toHaveLength(1);
    expect(JSON.parse(copied[0] ?? '')).toMatchObject({ language: 'en' });
    expect(root.querySelector('dialog [role="status"]')?.textContent).toBe('Copied.');
    expect(calls).toEqual(['conversations', 'conversation']);
  });

  it('is not offered without the bots’ configuration (below reviewer)', async () => {
    await openReview(undefined);
    expect(root.querySelector('.ac-rated')).not.toBeNull();
    expect(button(/Draft a test case/)).toBeUndefined();
  });
});

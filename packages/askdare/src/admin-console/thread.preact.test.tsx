/** @jsxImportSource preact */
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ResolvedTimes, resolveTimes } from '../times/options';
import { type Message, Thread } from './thread';

// The playground's forms and handoffs (ADR-0032, "As built"): a form shows read-only, since it is
// sent from the chat, and a handoff as what onHandoff would have got.

const forms = {
  offer: {
    fields: {
      email: { type: 'email', required: true, toModel: false },
      topic: { type: 'select', required: false, toModel: true },
      consent: { type: 'consent', required: true, toModel: false },
    },
  },
};

const answer = (change: Partial<Message>): Message[] => [
  { role: 'user', text: 'Hi' },
  { role: 'assistant', text: 'Here you go.', ...change },
];

let root: HTMLElement;
const show = (
  messages: readonly Message[],
  playground = true,
  fromConsole = false,
): HTMLElement => {
  root = document.createElement('div');
  document.body.append(root);
  render(
    <Thread
      label="Test"
      messages={messages}
      playground={playground ? { forms } : undefined}
      fromConsole={fromConsole}
    />,
    root,
  );
  return root;
};

afterEach(() => {
  render(null, root);
  root.remove();
});

describe('the playground thread', () => {
  it('shows a form the bot showed as a disabled form, with a note that the chat sends it', () => {
    const view = show(answer({ forms: [{ name: 'offer', purpose: 'lead', state: 'open' }] }));
    const fieldset = view.querySelector('fieldset');
    expect(fieldset?.disabled).toBe(true);
    expect(fieldset?.querySelector('legend')?.textContent).toBe('Lead form offer');
    expect([...view.querySelectorAll('fieldset label')].map((label) => label.textContent)).toEqual([
      'email email, required',
      'topic select, to the model',
      'consent consent, required',
    ]);
    expect(fieldset?.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(fieldset?.textContent).toContain('forms are filled in and sent from the chat');
  });

  it('shows what onHandoff would get, and says it was not delivered', () => {
    const view = show(
      answer({
        handoff: 'sent',
        preview: {
          trigger: 'model',
          reason: 'complaint',
          available: true,
          summary: '<b>Wants a refund.</b>',
          transcript: 3,
        },
      }),
    );
    expect(view.querySelector('.ac-event-handoff')?.textContent).toBe(
      'Handoff ready to send (not delivered)',
    );
    const preview = view.querySelector('.ac-pg-preview');
    expect([...(preview?.querySelectorAll('dd') ?? [])].map((dd) => dd.textContent)).toEqual([
      'model',
      'complaint',
      'yes',
      '<b>Wants a refund.</b>',
      '3 messages',
    ]);
    // The summary is the model's text, shown as text.
    expect(preview?.querySelector('b')).toBeNull();
    expect(preview?.textContent).toContain('the playground never calls onHandoff');
  });

  it('keeps the review as it was: labels only, and a sent handoff as sent', () => {
    const view = show(
      answer({ handoff: 'sent', forms: [{ name: 'offer', purpose: 'lead', state: 'sent' }] }),
      false,
    );
    expect(view.querySelector('fieldset')).toBeNull();
    expect(view.querySelector('.ac-event-handoff')?.textContent).toBe('Handoff sent to your team');
  });

  it("says a playground conversation's handoff was never delivered in its review", () => {
    const view = show(answer({ handoff: 'sent' }), false, true);
    expect(view.querySelector('fieldset')).toBeNull();
    expect(view.querySelector('.ac-event-handoff')?.textContent).toBe(
      'Handoff ready to send (not delivered)',
    );
  });
});

describe('message times in a thread (ADR-0058)', () => {
  // Local times, so the days and the clock don't depend on the runner's time zone.
  const at = (day: number, hours: number, minutes: number): number =>
    new Date(2026, 11, day, hours, minutes).getTime();
  const timed: Message[] = [
    { role: 'user', text: 'Hi', at: at(29, 9, 0) },
    { role: 'assistant', text: 'Hello.', at: at(29, 9, 1) },
    { role: 'error', text: 'The answer failed.', at: at(31, 14, 4) },
    { role: 'user', text: 'Again', at: at(31, 14, 5) },
  ];
  const showTimes = (messages: readonly Message[], times: ResolvedTimes): HTMLElement => {
    root = document.createElement('div');
    document.body.append(root);
    render(<Thread label="Test" messages={messages} times={times} />, root);
    return root;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 31, 14, 30));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows nothing about times without the option, as in the playground, and no date beside the author', () => {
    const view = show(timed);
    expect(view.querySelector('time, .ac-day, .ac-msg-time')).toBeNull();
    expect([...view.querySelectorAll('.ac-meta')].map((meta) => meta.textContent)).toEqual([
      'Visitor',
      'Bot',
      'Visitor',
    ]);
  });

  it('gives an error no time and no separator', () => {
    const view = showTimes(timed, resolveTimes({ messages: 'each' }, 'times', 'all'));
    const items = [...view.querySelectorAll('.ac-thread > li')];
    expect(items).toHaveLength(4);
    expect(items.map((item) => item.querySelector('.ac-day-label')?.textContent)).toEqual([
      'December 29, 2026',
      undefined,
      undefined,
      'Today',
    ]);
    expect(items.map((item) => item.querySelectorAll('.ac-msg-time').length)).toEqual([1, 1, 0, 1]);
  });

  it('renders a hover time in its place, under the class that hides it only from the eye', () => {
    const view = showTimes(timed, resolveTimes({ messages: 'hover' }, 'times', 'all'));
    const times = [...view.querySelectorAll('.ac-msg-time')];
    expect(times).toHaveLength(3);
    for (const time of times) {
      // console.css gives the class opacity: 0, until the message is pointed at or focused.
      expect(time.classList.contains('ac-msg-time-hover')).toBe(true);
      expect(time.querySelector('time .ac-sr')?.textContent).toMatch(/2026/);
    }
  });

  it('hides a full date on Escape, until the focus leaves its time', async () => {
    const view = showTimes(timed, resolveTimes(true, 'times', 'all'));
    // The listener is an effect, after the first paint.
    await vi.advanceTimersByTimeAsync(100);
    const time = view.querySelector<HTMLElement>('.ac-msg-time time');
    const pressEscape = (): boolean =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    // Nothing to hide: the key is anyone's.
    expect(pressEscape()).toBe(true);
    time?.focus();
    expect(pressEscape()).toBe(false);
    expect(time?.hasAttribute('data-dismissed')).toBe(true);
    expect(pressEscape()).toBe(true);
    time?.blur();
    expect(time?.hasAttribute('data-dismissed')).toBe(false);
  });

  it('shows the 24-hour clock with clock: 24h, and none with messages: false', () => {
    const view = showTimes(timed, resolveTimes({ clock: '24h' }, 'times', 'all'));
    expect(
      [...view.querySelectorAll('.ac-msg-time [aria-hidden]')].map((time) => time.textContent),
    ).toEqual(['09:00', '09:01', '14:05']);
    render(null, root);
    root.remove();
    const none = showTimes(timed, resolveTimes({ messages: false }, 'times', 'all'));
    expect(none.querySelector('.ac-msg-time')).toBeNull();
    expect(none.querySelectorAll('.ac-day')).toHaveLength(2);
  });
});

/** @jsxImportSource preact */
import { render } from 'preact';
import { afterEach, describe, expect, it } from 'vitest';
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

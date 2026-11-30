// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeServer, testConfig } from '../chat/testing/fake-server';
import type { ProtocolEvent } from '../protocol/events';
import { Root } from './headless';
import { DefaultPanel } from './skin';

// The card of a call that waits for the visitor's approval (ADR-0038): `ToolApproval` in the
// default skin, and `actions.approve` over the send path.

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SUMMARY = 'Book a call on Tuesday for ana@example.com';

const asking: readonly ProtocolEvent[] = [
  { type: 'conversation.created', resumeToken: 'resume-1' },
  { type: 'message.start', messageId: 'msg_1' },
  { type: 'text.delta', messageId: 'msg_1', delta: 'Approve it below.' },
  {
    type: 'tool.approval',
    messageId: 'msg_1',
    callId: 'call_1',
    name: 'book_call',
    summary: SUMMARY,
    handle: 'approval-1',
  },
  { type: 'message.end', messageId: 'msg_1', reason: 'completed' },
];

const reply = (id: string, text: string): readonly ProtocolEvent[] => [
  { type: 'message.start', messageId: id },
  { type: 'text.delta', messageId: id, delta: text },
  { type: 'message.end', messageId: id, reason: 'completed' },
];

async function chat(
  answer: (
    text: string,
    body: Readonly<Record<string, unknown>>,
  ) => readonly ProtocolEvent[] | Response,
) {
  const server = fakeServer({ answer });
  vi.stubGlobal('fetch', server.fetch);
  render(
    <Root config={testConfig()}>
      <DefaultPanel />
    </Root>,
  );
  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: 'Book it' } });
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
  );
  fireEvent.keyDown(field, { key: 'Enter' });
  const card = await screen.findByRole('group', { name: SUMMARY });
  return { server, card };
}

const messages = (server: ReturnType<typeof fakeServer>) =>
  server.requests.filter((request) => request.path === '/messages');

describe('ToolApproval', () => {
  it('shows a card under an answer without text', async () => {
    const { card } = await chat(() => asking.filter((event) => event.type !== 'text.delta'));
    expect(card.getAttribute('data-state')).toBe('pending');
  });

  it('shows the summary as plain text with Approve and Decline, and sends the answer alone', async () => {
    const { server, card } = await chat((_text, body) =>
      body['approval'] ? reply('msg_2', 'Booked.') : asking,
    );
    expect(card.getAttribute('data-ask-part')).toBe('tool-approval');
    expect(card.getAttribute('data-state')).toBe('pending');
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText('Booked.', { ignore: '[data-ask-part="announcement"]' });
    expect(messages(server).at(-1)?.body).toMatchObject({
      text: '',
      approval: { handle: 'approval-1', approve: true },
    });
    expect(card.getAttribute('data-state')).toBe('approved');
    expect(card.querySelector('[role="status"]')?.textContent).toBe('Approved.');
    for (const name of ['Approve', 'Decline']) {
      expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(true);
    }
    // No visitor message for an answer to a card.
    expect(document.querySelectorAll('[data-role="user"]')).toHaveLength(1);
  });

  it('declines, and shows a card the server no longer takes as expired', async () => {
    const { card } = await chat((_text, body) =>
      body['approval']
        ? Response.json({ error: { code: 'not_found', message: 'Not found.' } }, { status: 404 })
        : asking,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(card.getAttribute('data-state')).toBe('expired'));
    expect(card.textContent).toContain('This request expired.');
  });

  it('keeps a card waiting when the message is refused, and the choice on a 409', async () => {
    const { card } = await chat((text, body) =>
      body['approval']
        ? Response.json(
            {
              error: {
                code: 'invalid_input',
                message: 'This request was already answered.',
                key: 'error.approvalAnswered',
              },
            },
            { status: 409 },
          )
        : text === 'Book it'
          ? asking
          : Response.json(
              { error: { code: 'rate_limited', message: 'Too many messages.' } },
              { status: 429 },
            ),
    );
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Never mind' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText('Too many messages.', { ignore: '[data-ask-part="announcement"]' });
    expect(card.getAttribute('data-state')).toBe('pending');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText('This request was already answered.', {
      ignore: '[data-ask-part="announcement"]',
    });
    expect(card.getAttribute('data-state')).toBe('approved');
  });

  it('expires a waiting card when the visitor writes instead', async () => {
    const { card } = await chat((text) => (text === 'Book it' ? asking : reply('msg_3', 'Sure.')));
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Never mind' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(card.getAttribute('data-state')).toBe('expired'));
  });
});

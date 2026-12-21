import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { textsFor } from '../i18n/texts';
import type { HistoryMessage } from '../protocol/history';
import {
  activityFor,
  applyEvent,
  applyLive,
  changeForm,
  failStreaming,
  fromHistory,
  translator,
} from './reducer';
import { type ChatMessage, type ChatState, canSend, liveChat } from './state';

const t = translator(textsFor('en'));

describe('applyEvent', () => {
  it('builds an answer from its events', () => {
    let messages: readonly ChatMessage[] = [];
    messages = applyEvent(messages, { type: 'message.start', messageId: 'm' });
    messages = applyEvent(messages, { type: 'text.delta', messageId: 'm', delta: 'Hel' });
    messages = applyEvent(messages, { type: 'text.delta', messageId: 'm', delta: 'lo' });
    messages = applyEvent(messages, {
      type: 'citation',
      messageId: 'm',
      index: 1,
      title: 'Pricing',
      url: 'https://example.com/pricing',
    });
    messages = applyEvent(messages, { type: 'message.end', messageId: 'm', reason: 'completed' });
    expect(messages).toEqual([
      {
        id: 'm',
        role: 'assistant',
        text: 'Hello',
        citations: [{ index: 1, title: 'Pricing', url: 'https://example.com/pricing' }],
        attachments: 0,
        status: 'done',
      },
    ]);
  });

  it('keeps the options offered with an answer, live and from history', () => {
    let messages = applyEvent([], { type: 'message.start', messageId: 'm' });
    messages = applyEvent(messages, { type: 'replies', messageId: 'm', items: ['Yes', 'No'] });
    messages = applyEvent(messages, { type: 'message.end', messageId: 'm', reason: 'completed' });
    expect(messages[0]).toMatchObject({ status: 'done', replies: ['Yes', 'No'] });
    expect(applyEvent(messages, { type: 'replies', messageId: 'other', items: ['Maybe'] })).toEqual(
      messages,
    );
    const restored = fromHistory({
      id: 'm',
      role: 'assistant',
      text: 'Hi',
      citations: [],
      attachments: 0,
      replies: ['Yes'],
    });
    expect(restored.replies).toEqual(['Yes']);
    expect(
      'replies' in
        fromHistory({ id: 'u', role: 'user', text: 'Hi', citations: [], attachments: 0 }),
    ).toBe(false);
  });

  it("keeps each answer's tool UI payloads in call order, live and from history (ADR-0017)", () => {
    const card = (callId: string, data: unknown = { slots: ['9:00'] }) => ({
      type: 'tool.ui' as const,
      messageId: 'm',
      callId,
      name: 'find_slots',
      data,
    });
    let messages = applyEvent([], { type: 'message.start', messageId: 'm' });
    for (const event of [card('c1'), card('c1'), card('c3'), card('c4'), card('c5'), card('c6')]) {
      messages = applyEvent(messages, event);
    }
    // A repeated call is ignored, and an answer keeps four at most (parseEvent checked the rest).
    expect(messages[0]?.ui?.map((item) => item.callId)).toEqual(['c1', 'c3', 'c4', 'c5']);
    expect(messages[0]?.ui?.[0]).toEqual({
      callId: 'c1',
      name: 'find_slots',
      data: { slots: ['9:00'] },
    });
    expect(applyEvent(messages, { ...card('c9'), messageId: 'other' })).toEqual(messages);

    const ui = [{ callId: 'c1', name: 'find_slots', data: { slots: ['9:00'] } }];
    const restored = fromHistory({
      id: 'm',
      role: 'assistant',
      text: 'Hi',
      citations: [],
      attachments: 0,
      ui,
    });
    expect(restored.ui).toEqual(ui);
    expect(
      'ui' in fromHistory({ id: 'u', role: 'user', text: 'Hi', citations: [], attachments: 0 }),
    ).toBe(false);
  });

  it('ignores events of other messages and unknown types', () => {
    const messages = applyEvent([], { type: 'message.start', messageId: 'm' });
    expect(applyEvent(messages, { type: 'text.delta', messageId: 'x', delta: '!' })).toEqual(
      messages,
    );
    expect(applyEvent(messages, { type: 'user.ack', messageId: 'u' })).toBe(messages);
  });

  it('marks only the streaming answer as failed', () => {
    const messages = applyEvent([], { type: 'message.start', messageId: 'm' });
    expect(failStreaming(messages)[0]?.status).toBe('error');
  });
});

describe('handoff and forms', () => {
  const form = {
    type: 'form',
    messageId: 'm',
    callId: 'c1',
    name: 'contact',
    handle: 'h1',
    purpose: 'lead',
  } as const;

  it('keeps the handoff state and each form of an answer, once per call', () => {
    let messages = applyEvent([], { type: 'message.start', messageId: 'm' });
    messages = applyEvent(messages, { type: 'handoff', messageId: 'm', state: 'requested' });
    messages = applyEvent(messages, form);
    messages = applyEvent(messages, form);
    messages = applyEvent(messages, { ...form, callId: 'c2', handle: 'h2' });
    messages = applyEvent(messages, { type: 'handoff', messageId: 'm', state: 'sent' });
    expect(messages[0]).toMatchObject({
      handoff: 'sent',
      forms: [
        { callId: 'c1', name: 'contact', purpose: 'lead', handle: 'h1', state: 'open' },
        { callId: 'c2', handle: 'h2', state: 'open' },
      ],
    });
    // Another answer's form goes nowhere else.
    expect(applyEvent(messages, { ...form, messageId: 'other', callId: 'c3' })).toEqual(messages);
  });

  it('changes one form by its handle', () => {
    let messages = applyEvent([], { type: 'message.start', messageId: 'm' });
    messages = applyEvent(messages, form);
    messages = applyEvent(messages, { ...form, callId: 'c2', handle: 'h2' });
    messages = changeForm(messages, 'h2', { state: 'sent' });
    expect(messages[0]?.forms?.map((item) => item.state)).toEqual(['open', 'sent']);
  });

  it('takes the handoff and the forms from history', () => {
    expect(
      fromHistory({
        id: 'h',
        role: 'assistant',
        text: 'Done.',
        citations: [],
        attachments: 0,
        handoff: { state: 'saved' },
        forms: [{ callId: 'c1', name: 'contact', purpose: 'message', state: 'expired' }],
      }),
    ).toMatchObject({
      status: 'done',
      handoff: 'saved',
      forms: [{ callId: 'c1', state: 'expired' }],
    });
  });
});

describe('a live chat (ADR-0044)', () => {
  const message = (id: string, change: Partial<ChatMessage> = {}): ChatMessage => ({
    id,
    role: 'assistant',
    text: id,
    citations: [],
    attachments: 0,
    status: 'done',
    ...change,
  });
  const person = (id: string, name?: string): HistoryMessage => ({
    id,
    role: 'assistant',
    text: `From ${id}`,
    citations: [],
    attachments: 0,
    author: 'person',
    ...(name ? { name } : {}),
  });
  const asked = [
    message('u1', { role: 'user' }),
    message('a1', { handoff: 'waiting' }),
    message('u2', { role: 'user' }),
  ];

  it('puts the state on the answer that asked for a person, and appends the replies', () => {
    const after = applyLive(asked, { state: 'live', messages: [person('p1', 'Anna')] });
    expect(after.map(({ id, handoff }) => [id, handoff])).toEqual([
      ['u1', undefined],
      ['a1', 'live'],
      ['u2', undefined],
      ['p1', undefined],
    ]);
    expect(after.at(-1)).toEqual({
      id: 'p1',
      role: 'assistant',
      text: 'From p1',
      citations: [],
      attachments: 0,
      author: 'person',
      name: 'Anna',
      status: 'done',
      handoff: undefined,
    });
  });

  it('keeps every message as it was when nothing changed', () => {
    const after = applyLive(asked, { state: 'waiting', messages: [] });
    expect(after).toHaveLength(3);
    for (const [index, item] of after.entries()) expect(item).toBe(asked[index]);
  });

  it('shows each reply once: those up to the last one shown are there already', () => {
    const shown = applyLive(asked, { state: 'live', messages: [person('p1'), person('p2')] });
    // A read without a cursor brings the whole live chat again, after a reload for example.
    const again = applyLive(shown, {
      state: 'live',
      messages: [person('p1'), person('p2'), person('p3')],
    });
    expect(again.map(({ id }) => id)).toEqual(['u1', 'a1', 'u2', 'p1', 'p2', 'p3']);
  });

  it('leaves out replies older than the page shown', () => {
    const page = [...asked, fromHistory(person('p2'))];
    const after = applyLive(page, {
      state: 'live',
      messages: [person('p1'), person('p2'), person('p3')],
    });
    expect(after.map(({ id }) => id)).toEqual(['u1', 'a1', 'u2', 'p2', 'p3']);
  });

  it('puts a live state on the latest answer when none asked for a person, never on the visitor’s', () => {
    const visited = [message('a0'), message('u1', { role: 'user' })];
    expect(
      applyLive(visited, { state: 'live', messages: [] }).map(({ handoff }) => handoff),
    ).toEqual(['live', undefined]);
    // With no answer at all, nothing to put it on.
    const alone = [message('u1', { role: 'user' })];
    expect(applyLive(alone, { state: 'live', messages: [] })[0]).toBe(alone[0]);
    // A chat that is over, or that never was, shows nothing.
    for (const state of ['ended', 'missed'] as const) {
      expect(applyLive(visited, { state, messages: [] })[0]).toBe(visited[0]);
    }
  });

  it("knows a live chat by the latest handoff's state", () => {
    expect(liveChat(asked)).toBe('waiting');
    expect(liveChat(applyLive(asked, { state: 'live', messages: [] }))).toBe('live');
    for (const state of ['ended', 'missed', 'sent', 'requested'] as const) {
      expect(liveChat(applyLive(asked, { state, messages: [] }))).toBeUndefined();
    }
    // An older handoff doesn't count once a newer one ended.
    expect(liveChat([...asked, message('a2', { handoff: 'missed' })])).toBeUndefined();
    expect(liveChat([])).toBeUndefined();
  });

  describe('the lines of its changes', () => {
    const NOW = Date.UTC(2026, 11, 21, 10, 0);
    beforeEach(() => {
      vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const lines = (messages: readonly ChatMessage[]) =>
      messages.flatMap(({ id, notices }) =>
        (notices ?? []).map(({ state, name }) => `${id}:${state}${name ? `:${name}` : ''}`),
      );

    it('says the request reached the team after the latest message, once', () => {
      const before = [message('u1', { role: 'user' }), message('a1', { handoff: 'requested' })];
      const waiting = applyEvent(before, { type: 'handoff', messageId: 'a1', state: 'waiting' });
      expect(lines(waiting)).toEqual(['a1:waiting']);
      expect(waiting[1]?.notices).toEqual([{ state: 'waiting', at: NOW }]);
      // The same state again, or a one-way outcome, says nothing more.
      expect(
        lines(applyEvent(waiting, { type: 'handoff', messageId: 'a1', state: 'waiting' })),
      ).toEqual(['a1:waiting']);
      expect(
        lines(applyEvent(before, { type: 'handoff', messageId: 'a1', state: 'sent' })),
      ).toEqual([]);
    });

    it('puts a person joining before their first reply, and the end after their last', () => {
      const joined = applyLive(asked, { state: 'live', messages: [person('p1', 'Anna')] });
      expect(lines(joined)).toEqual(['u2:live:Anna']);
      const more = applyLive(joined, { state: 'live', messages: [person('p2', 'Anna')] });
      expect(lines(more)).toEqual(['u2:live:Anna']);
      const ended = applyLive(more, { state: 'ended', messages: [person('p3', 'Ola')] });
      expect(lines(ended)).toEqual(['u2:live:Anna', 'p3:ended:Ola']);
      // A read that changes nothing adds nothing, and keeps every message as it was.
      const again = applyLive(ended, { state: 'ended', messages: [] });
      for (const [index, item] of again.entries()) expect(item).toBe(ended[index]);
    });

    it('puts both lines around the replies when a person joined and ended between two reads', () => {
      const after = applyLive(asked, {
        state: 'ended',
        messages: [person('p1', 'Anna'), person('p2', 'Anna')],
      });
      expect(lines(after)).toEqual(['u2:live:Anna', 'p2:ended:Anna']);
    });

    it('names nobody from an earlier chat, and nobody when names are off', () => {
      const earlier = [
        message('a0', { handoff: 'ended' }),
        fromHistory(person('p0', 'Anna')),
        ...asked,
      ];
      expect(lines(applyLive(earlier, { state: 'ended', messages: [] }))).toEqual(['u2:ended']);
      expect(lines(applyLive(asked, { state: 'live', messages: [person('p1')] }))).toEqual([
        'u2:live',
      ]);
    });

    it('says nobody joined when the wait ran out', () => {
      expect(lines(applyLive(asked, { state: 'missed', messages: [] }))).toEqual(['u2:missed']);
    });

    it('says nothing of a chat it knew of no change in: one read on load, or another tab’s', () => {
      const visited = [message('a0'), message('u1', { role: 'user' })];
      for (const state of ['waiting', 'live', 'ended', 'missed'] as const) {
        expect(lines(applyLive(visited, { state, messages: [person('p1', 'Anna')] }))).toEqual([]);
      }
      const over = [message('a0', { handoff: 'ended' }), message('u1', { role: 'user' })];
      expect(lines(applyLive(over, { state: 'live', messages: [] }))).toEqual([]);
    });
  });

  it('sends files only to the bot: with a person, only a draft can go', () => {
    const state = {
      phase: 'ready',
      busy: false,
      draft: '',
      files: [{ key: 'f', name: 'a.pdf', status: 'ready' }],
      messages: asked,
    } as unknown as ChatState;
    expect(canSend(state)).toBe(false);
    expect(canSend({ ...state, draft: 'Hi' })).toBe(true);
    expect(canSend({ ...state, messages: [] })).toBe(true);
  });
});

describe('activityFor', () => {
  it('says what the assistant does while no text streams', () => {
    expect(activityFor({ type: 'reasoning', messageId: 'm', state: 'started' }, t)).toBe(
      'Thinking…',
    );
    expect(
      activityFor(
        { type: 'tool.status', messageId: 'm', callId: 'c', name: 'currentTime', state: 'running' },
        t,
      ),
    ).toContain('currentTime');
    expect(activityFor({ type: 'text.delta', messageId: 'm', delta: 'x' }, t)).toBeNull();
    expect(activityFor({ type: 'user.ack', messageId: 'm' }, t)).toBeUndefined();
  });

  it('names a web search and a document search instead of the tool', () => {
    const running = (name: string) =>
      activityFor({ type: 'tool.status', messageId: 'm', callId: 'c', name, state: 'running' }, t);
    expect(running('web_search')).toBe('Searching the web…');
    expect(running('file_search')).toBe('Searching documents…');
    expect(running('search_knowledge')).toBe('Searching documents…');
    expect(
      activityFor(
        { type: 'tool.status', messageId: 'm', callId: 'c', name: 'web_search', state: 'done' },
        t,
      ),
    ).toBeNull();
    expect(
      activityFor(
        { type: 'tool.status', messageId: 'm', callId: 'c', name: 'web_search', state: 'running' },
        translator(textsFor('de')),
      ),
    ).toBe('Durchsuche das Web…');
  });
});

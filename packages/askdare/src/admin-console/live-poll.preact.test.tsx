import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLivePoll, type LivePoll } from './live-poll';
import type { LiveEntry, LiveMessage, LivePollAnswer } from './types';

// The poll of live chats (ADR-0055, decision 7): its pace, one request at a time, each bounded,
// the open chat's thread merged by ID, the count of waiting chats in the title, and nothing at all
// once stopped.

interface Call {
  readonly action: string;
  readonly body: Record<string, unknown>;
  readonly signal: AbortSignal | undefined;
}

let calls: Call[];
/** The server: what the next `live` answers, or a promise that never settles. */
let answer: (call: Call) => LivePollAnswer | Promise<LivePollAnswer> | 'hang' | 'fail';
let poll: LivePoll | undefined;

const entry = (target: string, state: LiveEntry['state'] = 'waiting', reference = target) => ({
  reference: `ref-${reference}`,
  target,
  bot: 'support',
  state,
  openedAt: 0,
  activityAt: 0,
});
const message = (id: string, extra: Partial<LiveMessage> = {}): LiveMessage => ({
  id,
  role: 'user',
  text: id,
  attachments: 0,
  citations: [],
  ...extra,
});
const chatOf = (call: Call | undefined): unknown => call?.body['chat'];

beforeEach(() => {
  vi.useFakeTimers();
  document.title = 'askdare console';
  calls = [];
  answer = () => ({ chats: [] });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      const call = {
        action: url.slice(url.lastIndexOf('/api/') + 5),
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
        signal: init.signal ?? undefined,
      };
      calls.push(call);
      const result = answer(call);
      if (result === 'fail') return Promise.reject(new TypeError('Failed to fetch'));
      if (result === 'hang') {
        return new Promise((_resolve, reject) => {
          call.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
        });
      }
      return Promise.resolve(result).then((value) => Response.json(value));
    }),
  );
});

afterEach(() => {
  poll?.stop();
  poll = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const tick = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

async function started(checkSeconds = 5): Promise<LivePoll> {
  poll = createLivePoll(checkSeconds);
  poll.start();
  await tick();
  return poll;
}

describe('the live poll', () => {
  it('runs every 15 s without an open chat, and every checkSeconds with one, after the last message', async () => {
    answer = (call) =>
      call.body['chat']
        ? {
            chats: [entry('a')],
            chat: {
              state: 'waiting',
              messages: [message('m1'), message('m2')],
              reset: true,
              before: 'older',
            },
          }
        : { chats: [entry('a')] };
    const live = await started(5);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({});
    await tick(14_999);
    expect(calls).toHaveLength(1);
    await tick(1);
    expect(calls).toHaveLength(2);

    live.show(true);
    live.open('a');
    await tick();
    expect(calls).toHaveLength(3);
    expect(chatOf(calls[2])).toEqual({ reference: 'ref-a', target: 'a' });
    expect(live.chat()?.messages.map((item) => item.id)).toEqual(['m1', 'm2']);
    await tick(4_999);
    expect(calls).toHaveLength(3);
    await tick(1);
    expect(chatOf(calls[3])).toEqual({ reference: 'ref-a', target: 'a', after: 'm2' });
  });

  it('never sends two at once: a poll asked for meanwhile follows the answer', async () => {
    let release: ((value: LivePollAnswer) => void) | undefined;
    answer = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const live = await started();
    live.now();
    live.open('a');
    await tick(10_000);
    expect(calls).toHaveLength(1);
    answer = () => ({ chats: [] });
    release?.({ chats: [] });
    await tick();
    expect(calls).toHaveLength(2);
    // Then the pace again, from that answer.
    await tick(14_999);
    expect(calls).toHaveLength(2);
    await tick(1);
    expect(calls).toHaveLength(3);
  });

  it('aborts a request that hangs after 20 s, and the next one follows at its pace', async () => {
    answer = () => 'hang';
    const live = await started();
    expect(calls).toHaveLength(1);
    live.now();
    live.now();
    await tick(19_999);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal?.aborted).toBe(false);
    await tick(1);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(live.failed()).toBe(true);
    // The polls asked for while it hung become one, right after it.
    await tick(1);
    expect(calls).toHaveLength(2);
    await tick(14_999);
    expect(calls).toHaveLength(2);
    // That one hangs too: aborted after 20 s, then the next at the idle pace.
    await tick(5_001);
    expect(calls[1]?.signal?.aborted).toBe(true);
    await tick(15_000);
    expect(calls).toHaveLength(3);
  });

  it('replaces the thread on reset, and otherwise merges by ID', async () => {
    const answers: LivePollAnswer['chat'][] = [
      { state: 'waiting', messages: [message('m1'), message('m2')], reset: true, before: 'c1' },
      {
        state: 'live',
        messages: [
          message('m2', { notices: [{ state: 'live', at: 1, name: 'Tom' }] }),
          message('m3', { role: 'assistant', author: 'person', name: 'Tom' }),
        ],
      },
      { state: 'live', messages: [message('m9')], reset: true },
    ];
    answer = (call) =>
      call.body['chat'] ? { chats: [entry('a')], chat: answers.shift() } : { chats: [entry('a')] };
    const live = await started();
    live.show(true);
    live.open('a');
    await tick();
    expect(live.chat()).toMatchObject({ loaded: true, before: 'c1', state: 'waiting', added: [] });
    await tick(5_000);
    const chat = live.chat();
    expect(chat?.messages.map((item) => item.id)).toEqual(['m1', 'm2', 'm3']);
    expect(chat?.messages[1]?.notices).toEqual([{ state: 'live', at: 1, name: 'Tom' }]);
    expect(chat?.added.map((item) => item.id)).toEqual(['m3']);
    expect(chat?.state).toBe('live');
    expect(chatOf(calls.at(-1))).toMatchObject({ after: 'm2' });
    await tick(5_000);
    expect(live.chat()?.messages.map((item) => item.id)).toEqual(['m9']);
    expect(live.chat()?.before).toBeUndefined();
  });

  it('keeps the last reference once the target leaves the list, and stops asking once it ended', async () => {
    let lists: LiveEntry[][] = [[entry('a', 'live', 'a1')], [entry('a', 'live', 'a2')], []];
    let state: 'live' | 'ended' = 'live';
    answer = (call) => ({
      chats: lists.length > 1 ? (lists.shift() ?? []) : (lists[0] ?? []),
      ...(call.body['chat'] ? { chat: { state, messages: [message('m1')] } } : {}),
    });
    const live = await started();
    live.show(true);
    live.open('a');
    await tick();
    expect(chatOf(calls[1])).toMatchObject({ reference: 'ref-a1' });
    await tick(5_000);
    expect(chatOf(calls[2])).toMatchObject({ reference: 'ref-a2' });
    // The list no longer holds it: the last reference stays.
    await tick(5_000);
    expect(chatOf(calls[3])).toMatchObject({ reference: 'ref-a2', target: 'a' });
    state = 'ended';
    await tick(5_000);
    expect(live.chat()?.state).toBe('ended');
    await tick(15_000);
    expect(calls.at(-1)?.body).toEqual({});
    lists = [[]];
  });

  it('stops asking for a deleted chat', async () => {
    answer = (call) => ({
      chats: [entry('a')],
      ...(call.body['chat'] ? { chat: { state: 'deleted', messages: [] } } : {}),
    });
    const live = await started();
    live.show(true);
    live.open('a');
    await tick();
    expect(live.chat()?.state).toBe('deleted');
    await tick(15_000);
    expect(calls.at(-1)?.body).toEqual({});
  });

  it('asks for no chat outside the Live view', async () => {
    answer = () => ({ chats: [entry('a')] });
    const live = await started();
    live.open('a');
    await tick();
    expect(calls.at(-1)?.body).toEqual({});
    live.show(true);
    await tick();
    expect(chatOf(calls.at(-1))).toMatchObject({ target: 'a' });
    live.show(false);
    await tick(15_000);
    expect(calls.at(-1)?.body).toEqual({});
  });

  it('keeps the list on a failure, tells its listeners, and tries again at the same pace', async () => {
    const heard = vi.fn();
    answer = () => ({ chats: [entry('a'), entry('b')] });
    const live = await started();
    live.subscribe(heard);
    answer = () => 'fail';
    await tick(15_000);
    expect(live.failed()).toBe(true);
    expect(live.chats()?.map((item) => item.target)).toEqual(['a', 'b']);
    expect(heard).toHaveBeenCalledTimes(1);
    answer = () => ({ chats: [entry('a')] });
    await tick(15_000);
    expect(live.failed()).toBe(false);
    expect(live.chats()?.map((item) => item.target)).toEqual(['a']);
  });

  it('sends nothing once stopped, and a late answer changes nothing', async () => {
    let release: ((value: LivePollAnswer) => void) | undefined;
    answer = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const live = await started();
    const heard = vi.fn();
    live.subscribe(heard);
    live.stop();
    expect(calls[0]?.signal?.aborted).toBe(true);
    release?.({ chats: [entry('a')] });
    await tick();
    expect(live.chats()).toBeUndefined();
    expect(heard).not.toHaveBeenCalled();
    live.now();
    live.show(true);
    await tick(60_000);
    expect(calls).toHaveLength(1);
  });

  it('counts the waiting chats in the title, and gives the title back at 0 and when stopped', async () => {
    answer = () => ({ chats: [entry('a'), entry('b'), entry('c', 'live'), entry('d', 'missed')] });
    const live = await started();
    expect(live.count()).toBe(2);
    expect(document.title).toBe('(2) askdare console');
    answer = () => ({ chats: [entry('c', 'live')] });
    await tick(15_000);
    expect(live.count()).toBe(0);
    expect(document.title).toBe('askdare console');
    answer = () => ({ chats: [entry('a')] });
    await tick(15_000);
    expect(document.title).toBe('(1) askdare console');
    live.stop();
    expect(document.title).toBe('askdare console');
  });

  it('tells its hook of each chat that waits now and was not on the previous list, from the second list on', async () => {
    const hook = vi.fn();
    answer = () => ({ chats: [entry('a')] });
    const live = await started();
    live.whenWaiting(hook);
    answer = () => ({ chats: [entry('a'), entry('b'), entry('c', 'live')] });
    await tick(15_000);
    expect(hook.mock.calls.map(([chat]) => chat.target)).toEqual(['b']);
    await tick(15_000);
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('fires no hook for the first list', async () => {
    const hook = vi.fn();
    poll = createLivePoll(5);
    poll.whenWaiting(hook);
    answer = () => ({ chats: [entry('a')] });
    poll.start();
    await tick();
    expect(hook).not.toHaveBeenCalled();
  });
});

import { ERROR_CODES, MESSAGE_END_REASONS, PROTOCOL_EVENT_TYPES } from '@boldare/askdare-client';
import {
  endStream,
  errorStream,
  fakeServer,
  recordedEvents,
  recordedServer,
  recordedStream,
  streamResponse,
} from '@boldare/askdare-client/testing';
import { describe, expect, it } from 'vitest';
import { AskdareError } from './askdare-error';
import { MAPPED_EVENT_TYPES } from './mapped-events';
import { build, collect, send, setup, user } from './test-support';
import type { AskdareUIMessage } from './types';

/** The answer a recorded stream builds, and its chunks. */
async function answer(name: string) {
  const { transport } = setup(recordedServer(name));
  const read = await collect(await send(transport, [user('Hi')]));
  return { ...read, message: read.error ? undefined : await build(read.chunks) };
}

const types = (message: AskdareUIMessage | undefined): string[] =>
  message?.parts.map((part) => part.type) ?? [];

const textOf = (message: AskdareUIMessage | undefined): string =>
  message?.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('') ?? '';

describe('the AI SDK table (ADR-0043, decision 4)', () => {
  it('maps every recorded stream through readUIMessageStream, every end reason and error code included', async () => {
    const text = await answer('text');
    expect(types(text.message)).toEqual(['step-start', 'text']);
    expect(text.message?.parts[1]).toMatchObject({ state: 'done' });
    expect(textOf(text.message)).toBe('You said: Hello from the recorder (in conv_1)');
    expect(text.message?.id).toBe('msg-2');
    expect(text.message?.metadata).toEqual({
      askdare: {
        reason: 'completed',
        ai: true,
        feedback: { handle: 'feedback-1', key: '1e2ebba68024db823b9becd6b89251b0' },
      },
    });
    expect(text.chunks.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' });

    const reasoning = await answer('reasoning');
    expect(types(reasoning.message)).toEqual(['step-start', 'reasoning', 'text']);
    expect(reasoning.message?.parts[1]).toMatchObject({ text: '', state: 'done' });
    expect(reasoning.chunks.some((chunk) => chunk.type === 'reasoning-delta')).toBe(false);

    const citations = await answer('citations');
    expect(types(citations.message)).toEqual([
      'step-start',
      'text',
      'source-url',
      'source-document',
    ]);
    expect(textOf(citations.message)).toContain('[1]');
    expect(citations.message?.parts.slice(2)).toEqual([
      expect.objectContaining({
        sourceId: '1',
        url: 'https://example.com/pricing',
        title: 'Brightloop pricing',
      }),
      expect.objectContaining({
        sourceId: '2',
        mediaType: 'application/octet-stream',
        title: 'plans-guide.md',
      }),
    ]);

    const card = await answer('tool-card');
    expect(types(card.message)).toEqual(['step-start', 'tool-get_current_time', 'text']);
    expect(card.message?.parts[1]).toMatchObject({
      toolCallId: 'call_1',
      state: 'output-available',
      input: {},
      output: { timeZone: 'Europe/Warsaw', now: expect.any(String) },
    });

    const status = await answer('tool-status');
    expect(types(status.message)).toEqual(['step-start', 'tool-file_search', 'text']);
    expect(status.message?.parts[1]).toMatchObject({ state: 'output-available', output: null });

    const failed = await answer('tool-error');
    expect(types(failed.message)).toEqual(['step-start', 'tool-get_exchange_rate', 'text']);
    expect(failed.message?.parts[1]).toMatchObject({
      state: 'output-error',
      errorText: 'The tool failed.',
    });

    const replies = await answer('replies');
    expect(types(replies.message)).toEqual(['step-start', 'text', 'data-askdare-replies']);
    expect(replies.message?.parts[2]).toEqual({
      type: 'data-askdare-replies',
      id: 'msg-2:replies',
      data: { items: ['**Show** prices', 'Talk to a person'] },
    });

    const handoff = await answer('handoff');
    expect(types(handoff.message)).toEqual([
      'step-start',
      'data-askdare-handoff',
      'data-askdare-form',
      'text',
    ]);
    expect(handoff.message?.parts.slice(1, 3)).toEqual([
      { type: 'data-askdare-handoff', id: 'msg-2:handoff', data: { state: 'requested' } },
      {
        type: 'data-askdare-form',
        id: 'call_1',
        data: {
          callId: 'call_1',
          name: 'handoff',
          handle: 'form-1',
          purpose: 'handoff',
          state: 'open',
        },
      },
    ]);

    const form = await answer('form');
    expect(types(form.message)).toEqual(['step-start', 'text', 'data-askdare-form']);
    expect(form.message?.parts[2]).toMatchObject({ data: { name: 'contact', purpose: 'lead' } });

    const approval = await answer('approval');
    expect(types(approval.message)).toEqual(['step-start', 'text', 'tool-book_call']);
    expect(approval.message?.parts[2]).toMatchObject({
      toolCallId: 'call_1',
      state: 'approval-requested',
      approval: {
        id: 'approval-1',
        requestReason: 'Book a 30-minute call on Tuesday at 10:00 for ana@example.com',
      },
    });

    const finishReasons: Record<string, string> = {
      completed: 'stop',
      max_steps: 'other',
      max_output_tokens: 'length',
      timeout: 'other',
      content_filter: 'content-filter',
      aborted: 'other',
    };
    for (const reason of MESSAGE_END_REASONS) {
      const ended = await answer(endStream(reason));
      expect(ended.chunks.slice(-2)).toEqual([
        { type: 'finish-step' },
        expect.objectContaining({ type: 'finish', finishReason: finishReasons[reason] }),
      ]);
      expect(ended.message?.metadata?.askdare?.reason).toBe(reason);
    }

    for (const code of ERROR_CODES) {
      const { error } = await answer(errorStream(code));
      const sent = recordedEvents(errorStream(code)).at(-1);
      expect(error, code).toBeInstanceOf(AskdareError);
      expect(error).toMatchObject({
        code,
        message: expect.any(String),
        ...(sent?.type === 'error' && sent.key ? { key: sent.key } : {}),
      });
    }
    const limited = await answer(errorStream('rate_limited'));
    expect(limited.error).toMatchObject({ key: 'error.rate_limited', retryAfterMs: 30000 });
    const long = await answer(errorStream('invalid_input'));
    expect(long.error).toMatchObject({
      message: 'Messages can be up to 4000 characters.',
      params: { max: 4000 },
    });
  });

  it('fails the stream on a refused request, and on an answer lost on the way', async () => {
    const refused = setup(
      fakeServer({
        answer: () =>
          Response.json(
            {
              error: {
                code: 'budget_exceeded',
                message: 'Daily budget used.',
                key: 'error.budget_exceeded',
              },
            },
            { status: 429 },
          ),
      }),
    );
    const { error } = await collect(await send(refused.transport, [user('Hi')]));
    expect(error).toMatchObject({
      name: 'AskdareError',
      code: 'budget_exceeded',
      message: 'The assistant is unavailable for the rest of the day.',
    });

    // While a person is asked or writing (ADR-0044): a JSON 409 before any stream.
    const live = setup(
      fakeServer({
        answer: () =>
          Response.json(
            {
              error: {
                code: 'live_chat',
                message: 'A person from the team is handling this chat. Your message goes to them.',
              },
            },
            { status: 409 },
          ),
      }),
    );
    expect((await collect(await send(live.transport, [user('Hi')]))).error).toMatchObject({
      name: 'AskdareError',
      code: 'live_chat',
      message: 'A person from the team is handling this chat. Your message goes to them.',
    });

    // Cut before the answer started: nothing to resume, so the answer is lost.
    const cut = recordedStream('text').split('id: 3')[0] ?? '';
    const lost = setup(fakeServer({ answer: () => streamResponse(cut) }));
    const failed = await collect(await send(lost.transport, [user('Hi')]));
    expect(failed.error).toMatchObject({ code: 'upstream_error', key: 'error.connection' });
  });

  it('keeps the server’s message for a key without a text, and only the fields the error has', async () => {
    const refusing = (error: Record<string, unknown>) =>
      setup(fakeServer({ answer: () => Response.json({ error }, { status: 500 }) }));
    const newer = refusing({
      code: 'internal_error',
      message: 'A newer server says no.',
      key: 'error.fromALaterVersion',
    });
    expect((await collect(await send(newer.transport, [user('Hi')]))).error).toMatchObject({
      code: 'internal_error',
      message: 'A newer server says no.',
      key: 'error.fromALaterVersion',
    });
    const bare = refusing({ code: 'internal_error', message: 'Something broke.' });
    const { error } = await collect(await send(bare.transport, [user('Hi')]));
    expect(error).toMatchObject({ code: 'internal_error', message: 'Something broke.' });
    expect(['key', 'params', 'retryAfterMs'].filter((field) => field in Object(error))).toEqual([]);
  });

  it('ignores event types it doesn’t know', async () => {
    const future = recordedStream('text').replace(
      'id: 3\n',
      'id: 3\nevent: future.thing\ndata: {"type":"future.thing"}\n\nid: 3\n',
    );
    const { transport } = setup(fakeServer({ answer: () => streamResponse(future) }));
    const { chunks, error } = await collect(await send(transport, [user('Hi')]));
    expect(error).toBeUndefined();
    expect(textOf(await build(chunks))).toBe('You said: Hello from the recorder (in conv_1)');
  });

  it('coverage: maps every type in PROTOCOL_EVENT_TYPES', () => {
    const missing = PROTOCOL_EVENT_TYPES.filter((type) => !MAPPED_EVENT_TYPES.includes(type));
    expect(missing, 'protocol event types without a deliberate mapping').toEqual([]);
  });
});

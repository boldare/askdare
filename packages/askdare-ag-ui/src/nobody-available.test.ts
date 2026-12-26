import { type BaseEvent, EventType } from '@ag-ui/client';
import type { HistoryResponse } from '@boldare/askdare-client';
import { fakeServer, recordedStream, streamResponse } from '@boldare/askdare-client/testing';
import { describe, expect, it } from 'vitest';
import { say, setup, types } from './test-support';

// ADR-0056: the site's words while nobody is available, and whether a person is offered, don't
// reach the app through the agent. `askdare.handoff` stays `{ messageId, state }`.

const WORDS = {
  message: 'We answer on weekdays from 9:00.',
  link: { url: 'https://example.com/book', label: 'Book a call' },
};

/** The recorded handoff, with the words on its `handoff` event and a `handoff.offer` before the end. */
const withWords = recordedStream('handoff')
  .replace(
    '"state":"requested"}',
    `"state":"requested","message":${JSON.stringify(WORDS.message)},"link":${JSON.stringify(WORDS.link)}}`,
  )
  .replace(
    'id: 17\n',
    'id: 17\nevent: handoff.offer\ndata: {"type":"handoff.offer","messageId":"msg-2","offered":false}\n\nid: 18\n',
  );

async function run(body: string) {
  const { agent } = setup(fakeServer({ answer: () => streamResponse(body) }));
  const ran = await say(agent, 'Hi', 'user-1');
  return { ...ran, messages: agent.messages };
}

const customs = (events: readonly BaseEvent[]): unknown[] =>
  events
    .filter((event) => event.type === EventType.CUSTOM)
    .map((event) => ({ name: event['name'], value: event['value'] }));

describe('the agent while nobody is available (ADR-0056)', () => {
  it('maps a handoff event with message and link, and handoff.offer, as the plain stream', async () => {
    expect(withWords).toContain('"message":"We answer');
    expect(withWords).toContain('event: handoff.offer');
    const plain = await run(recordedStream('handoff'));
    const worded = await run(withWords);
    expect(worded.error).toBeUndefined();
    expect(types(worded.events)).toEqual(types(plain.events));
    expect(customs(worded.events)).toEqual(customs(plain.events));
    expect(customs(worded.events)).toContainEqual({
      name: 'askdare.handoff',
      value: { messageId: 'msg-2', state: 'requested' },
    });
    expect(worded.messages).toEqual(plain.messages);
    expect(JSON.stringify(worded.events)).not.toContain('example.com/book');
  });

  it('reads a history page with the new fields as before, without an error', async () => {
    const page = (words: boolean): HistoryResponse => ({
      messages: [
        { id: 'q1', role: 'user', text: 'A person, please.', citations: [], attachments: 0 },
        {
          id: 'a1',
          role: 'assistant',
          text: 'Nobody is there right now.',
          citations: [],
          attachments: 0,
          handoff: words ? { state: 'unavailable', ...WORDS } : { state: 'unavailable' },
        },
      ],
      ...(words ? { handoff: { offered: false } } : {}),
    });
    const load = async (words: boolean) => {
      const { agent, storage } = setup(fakeServer({ historyPage: () => page(words) }));
      storage.set('askdare:support:resume', 'resume-1');
      return agent.loadHistory();
    };
    const plain = await load(false);
    const worded = await load(true);
    expect(worded).toEqual(plain);
    expect(worded.messages[1]).toMatchObject({
      metadata: { askdare: { handoff: { state: 'unavailable' } } },
    });
  });
});

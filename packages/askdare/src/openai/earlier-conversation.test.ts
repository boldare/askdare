import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  formSentNote,
  formValuesItem,
  liveStateNote,
  personItems,
  visitorItems,
} from '../conversations/handoff-notes';
import type { StoredItem } from '../conversations/port';
import { historyReader } from '../conversations/provider-history';
import type { LiveEarlierMessage } from '../handoff/live';
import {
  earlierConversation,
  type OpenRead,
  type TranscriptReader,
} from '../server/earlier-conversation';
import { capTranscript } from '../server/handoff';
import { testConversations } from './testing/conversations';
import { OPENAI_TEST_BASE_URL } from './testing/msw';

// The whole conversation when a live chat starts (ADR-0044, as built in 0.10-l2) on the OpenAI
// Conversations store: the reader of server/earlier-conversation.ts over its history pages, read
// with items.list cursors, as the handler's transcript reader reads them.

const server = setupServer();
const conversations = testConversations();
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const TEAM_TEXT = 'team-private-reply-63';
const LATE_TEXT = 'late-private-words-28';

/** A stored item as the Conversations API lists it. */
function conversationItem(item: StoredItem): Record<string, unknown> {
  switch (item.type) {
    case 'message': {
      const text = item.parts.map((part) => ('text' in part ? part.text : '')).join('');
      return {
        id: item.id,
        type: 'message',
        role: item.role,
        status: 'completed',
        content: [
          item.role === 'assistant'
            ? { type: 'output_text', text, annotations: [], logprobs: [] }
            : { type: 'input_text', text },
        ],
      };
    }
    case 'call':
      return {
        id: item.id,
        type: 'function_call',
        call_id: item.callId,
        name: item.name,
        arguments: item.arguments,
        status: 'completed',
      };
    case 'call_output':
      return {
        id: item.id,
        type: 'function_call_output',
        call_id: item.callId,
        output: item.output,
        status: 'completed',
      };
    default:
      throw new Error(`no ${item.type} items here`);
  }
}

/** Lists the items as the API does at the time of each request: newest first, after `after`. */
function serve(id: string, items: StoredItem[], lists: string[]): void {
  server.use(
    http.get(`${OPENAI_TEST_BASE_URL}/conversations/${id}/items`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      const newestFirst = items.toReversed().map(conversationItem);
      const limit = Number(query.get('limit'));
      const after = query.get('after');
      lists.push(after ?? 'latest');
      const start = after ? newestFirst.findIndex((item) => item['id'] === after) + 1 : 0;
      const data = newestFirst.slice(start, start + limit);
      return HttpResponse.json({
        object: 'list',
        data,
        first_id: data[0]?.['id'] ?? null,
        last_id: data.at(-1)?.['id'] ?? null,
        has_more: start + limit < newestFirst.length,
      });
    }),
  );
}

let sequence = 0;
const message = (role: 'user' | 'assistant', text: string): StoredItem => {
  sequence += 1;
  return { id: `msg_${sequence}`, type: 'message', role, parts: [{ type: 'text', text }] };
};
/** Gives each note and helper item an ID the fake API can page by. */
const numbered = (items: readonly StoredItem[]): StoredItem[] =>
  items.map((item) => {
    sequence += 1;
    return { ...item, id: `itm_${sequence}` };
  });

describe('the whole conversation on openaiConversations', () => {
  const read = historyReader(conversations.store);
  if (!read) throw new Error('no history reader');

  it('reads every visible message back to the first, ending with the report', async () => {
    const items: StoredItem[] = [];
    const visible: LiveEarlierMessage[] = [];
    for (let turn = 1; turn <= 70; turn += 1) {
      items.push(message('user', `Question ${turn}`));
      visible.push({ role: 'user', text: `Question ${turn}` });
      if (turn % 4 === 0) {
        items.push(
          ...numbered([
            { id: '', type: 'call', callId: `call_${turn}`, name: 'find', arguments: '{}' },
            { id: '', type: 'call_output', callId: `call_${turn}`, output: 'tool-output-text' },
          ]),
        );
      }
      items.push(message('assistant', `Answer ${turn}`));
      visible.push({ role: 'assistant', text: `Answer ${turn}` });
      if (turn % 9 === 0) {
        items.push(
          ...numbered([
            formSentNote('contact', `call_form_${turn}`),
            formValuesItem([['Email', 'form-value@example.com']]),
          ]),
        );
      }
      if (turn === 20) {
        items.push(
          ...numbered([
            liveStateNote('waiting', 1_000, 'C0SUPPORT1:1.1'),
            ...visitorItems('Is anyone there?', 1_001),
            liveStateNote('live', 1_002, 'C0SUPPORT1:1.1'),
            ...personItems(TEAM_TEXT, 1_002, 'Anna'),
            liveStateNote('ended', 1_003, 'C0SUPPORT1:1.1'),
          ]),
        );
        visible.push(
          { role: 'user', text: 'Is anyone there?' },
          { role: 'assistant', author: 'person', text: TEAM_TEXT },
        );
      }
    }
    const lists: string[] = [];
    serve('conv_whole', items, lists);
    const transcript: TranscriptReader = async ({ before, signal }) => {
      const page = await read('conv_whole', { before, signal });
      return {
        messages: page.messages.map(({ role, text, author }) => ({
          role,
          text,
          ...(author === 'person' ? { author } : {}),
        })),
        ...(page.next ? { next: page.next } : {}),
      };
    };

    // The open's single read of the latest page, kept as the handoff keeps it.
    const latest = await transcript({});
    const reported = capTranscript(latest.messages);
    const opened: OpenRead = {
      reported,
      older: latest.messages.slice(0, latest.messages.length - reported.length),
      ...(latest.next ? { next: latest.next } : {}),
    };
    expect(opened.next).toBeDefined();
    // The visitor writes once the chat is open.
    items.push(
      ...visitorItems(LATE_TEXT, 2_000).map((item) => ({ ...item, id: `late_${item.id}` })),
    );

    const found = await earlierConversation(
      transcript,
      opened,
      { maxMessages: 200, maxCharacters: 100_000 },
      new AbortController().signal,
    );
    expect(found).toEqual({ messages: visible, omitted: { messages: 0, exact: true } });
    expect(found.messages.slice(-reported.length)).toEqual(reported);
    expect(reported.length).toBeLessThan(visible.length);
    const texts = found.messages.map(({ text }) => text).join('\n');
    for (const hidden of [LATE_TEXT, '[askdare', 'tool-output-text', 'form-value@example.com']) {
      expect(texts).not.toContain(hidden);
    }
    expect(found.messages.filter((each) => each.author === 'person')).toEqual([
      { role: 'assistant', author: 'person', text: TEAM_TEXT },
    ]);
    // More than one history page, each read with the API's cursor.
    expect(lists.filter((list) => list !== 'latest').length).toBeGreaterThan(0);
  });
});

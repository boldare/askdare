import type { ResponseStreamEvent } from 'openai/resources/responses/responses';
import { describe, expect, it } from 'vitest';
import type { CitedSource, SearchedSource, TurnObserver } from '../gateway';
import type { KnowledgeIndex, Passage } from '../knowledge/port';
import type { ProtocolEvent } from '../protocol/events';
import { CitationRegistry, ResponseStreamMapper } from './stream-mapper';

const added = (id: string, phase: 'commentary' | 'final_answer' | null): ResponseStreamEvent =>
  ({
    type: 'response.output_item.added',
    output_index: 0,
    sequence_number: 1,
    item: { type: 'message', id, role: 'assistant', status: 'in_progress', content: [], phase },
  }) as ResponseStreamEvent;

const completed = {
  type: 'response.completed',
  sequence_number: 9,
  response: { model: 'test-model-2026', usage: undefined, incomplete_details: null },
} as unknown as ResponseStreamEvent;

describe('ResponseStreamMapper', () => {
  it('takes the last visible message as the answer, never commentary', () => {
    const mapper = new ResponseStreamMapper('msg_local', () => {}, new CitationRegistry());
    mapper.handle(added('msg_final', 'final_answer'));
    mapper.handle(added('msg_note', 'commentary'));
    mapper.handle(completed);
    expect(mapper.outcome()).toMatchObject({
      answerItemId: 'msg_final',
      model: 'test-model-2026',
    });
  });

  it('has no answer when the step only called tools', () => {
    const mapper = new ResponseStreamMapper('msg_local', () => {}, new CitationRegistry());
    mapper.handle(completed);
    expect(mapper.outcome().answerItemId).toBeUndefined();
  });

  it('counts missing usage details as zero instead of failing the turn', () => {
    // Spike S6b: Open Responses servers may leave out the optional details objects.
    const mapper = new ResponseStreamMapper('msg_local', () => {}, new CitationRegistry());
    mapper.handle({
      type: 'response.completed',
      sequence_number: 9,
      response: {
        model: 'test-model-2026',
        usage: { input_tokens: 21, output_tokens: 13, total_tokens: 34 },
        incomplete_details: null,
      },
    } as unknown as ResponseStreamEvent);
    expect(mapper.outcome().usage).toEqual({
      inputTokens: 21,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 13,
      reasoningTokens: 0,
    });
  });
});

describe('the eval observer (ADR-0035)', () => {
  const observer = () => {
    const searched: SearchedSource[] = [];
    const cited: CitedSource[] = [];
    const observe: TurnObserver = {
      searched: (source) => searched.push(source),
      cited: (citation) => cited.push(citation),
      dropped: () => {},
    };
    return { searched, cited, observe };
  };

  const fileSearch = {
    type: 'response.output_item.done',
    output_index: 0,
    sequence_number: 2,
    item: {
      type: 'file_search_call',
      id: 'fs_1',
      status: 'completed',
      queries: ['team price'],
      results: [
        {
          file_id: 'file-a',
          filename: 'pricing.md',
          attributes: { path: 'docs/pricing.md', title: 'Pricing' },
          text: 'Team: 8 €',
        },
        {
          file_id: 'file-a',
          filename: 'pricing.md',
          attributes: { path: 'docs/pricing.md', title: 'Pricing' },
          text: 'Yearly: 6 €',
        },
        { file_id: 'file-b', filename: 'manual.md', attributes: {}, text: 'Untracked' },
      ],
    },
  } as unknown as ResponseStreamEvent;

  const annotation = (value: Record<string, unknown>): ResponseStreamEvent =>
    ({
      type: 'response.output_text.annotation.added',
      sequence_number: 3,
      annotation: value,
    }) as unknown as ResponseStreamEvent;

  it("reports a file search's results and the files the answer cites, once each", () => {
    const { searched, cited, observe } = observer();
    const events: ProtocolEvent[] = [];
    const mapper = new ResponseStreamMapper(
      'msg_local',
      (event) => events.push(event),
      new CitationRegistry(undefined, observe),
    );
    mapper.handle(fileSearch);
    mapper.handle(
      annotation({ type: 'file_citation', file_id: 'file-a', filename: 'pricing.md', index: 0 }),
    );
    mapper.handle(
      annotation({ type: 'file_citation', file_id: 'file-a', filename: 'pricing.md', index: 5 }),
    );
    mapper.handle(
      annotation({ type: 'file_citation', file_id: 'file-z', filename: 'old.md', index: 9 }),
    );
    mapper.handle(
      annotation({ type: 'url_citation', url: 'https://example.com/', title: 'Example' }),
    );
    expect(searched).toEqual([
      { key: 'file:file-a', path: 'docs/pricing.md', text: 'Team: 8 €' },
      { key: 'file:file-a', path: 'docs/pricing.md', text: 'Yearly: 6 €' },
      { key: 'file:file-b', path: undefined, text: 'Untracked' },
    ]);
    expect(cited).toEqual([
      {
        index: 1,
        key: 'file:file-a',
        kind: 'file',
        path: 'docs/pricing.md',
        text: 'Team: 8 €\nYearly: 6 €',
      },
      // A file no search of this turn returned: the route decides whether it is invented.
      { index: 2, key: 'file:file-z', kind: 'file', path: undefined, text: undefined },
      { index: 3, key: 'url:https://example.com/', kind: 'web', path: undefined, text: undefined },
    ]);
    // The protocol's citations stay as they were: no paths, no text.
    expect(events.filter((event) => event.type === 'citation')).toEqual([
      { type: 'citation', messageId: 'msg_local', index: 1, title: 'Pricing', url: undefined },
      { type: 'citation', messageId: 'msg_local', index: 2, title: 'old.md', url: undefined },
      {
        type: 'citation',
        messageId: 'msg_local',
        index: 3,
        title: 'Example',
        url: 'https://example.com/',
      },
    ]);
  });

  it('reports searched and cited passages of an own index', async () => {
    const { searched, cited, observe } = observer();
    const passage: Passage = {
      sourceId: 'k0123456789ab',
      path: 'help/refunds.md',
      title: 'Refunds',
      url: undefined,
      section: undefined,
      text: 'Refunds within 14 days.',
    };
    const index = { passage: async () => undefined } as unknown as KnowledgeIndex;
    const registry = new CitationRegistry(index, observe);
    registry.addPassages([passage]);
    const mapper = new ResponseStreamMapper('msg_local', () => {}, registry);
    await mapper.handle({
      type: 'response.output_text.delta',
      sequence_number: 4,
      delta: 'Within 14 days [k0123456789ab] and [k111111111111]. ',
    } as unknown as ResponseStreamEvent);
    expect(searched).toEqual([
      { key: 'passage:k0123456789ab', path: 'help/refunds.md', text: 'Refunds within 14 days.' },
    ]);
    expect(cited).toEqual([
      {
        index: 1,
        key: 'passage:k0123456789ab',
        kind: 'passage',
        path: 'help/refunds.md',
        text: 'Refunds within 14 days.',
      },
    ]);
    expect(registry.passages?.unknown).toBe(1);
  });

  it('reports nothing without an observer', () => {
    const registry = new CitationRegistry();
    const mapper = new ResponseStreamMapper('msg_local', () => {}, registry);
    mapper.handle(fileSearch);
    mapper.handle(
      annotation({ type: 'file_citation', file_id: 'file-a', filename: 'pricing.md', index: 0 }),
    );
    expect(registry.sources.get('file-a')).toEqual({ title: 'Pricing', url: undefined });
  });
});

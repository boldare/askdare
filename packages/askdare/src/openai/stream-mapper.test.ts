import type { ResponseStreamEvent } from 'openai/resources/responses/responses';
import { describe, expect, it } from 'vitest';
import type { CitedSource, SearchedSource, TurnObserver } from '../gateway';
import type { KnowledgeIndex, Passage } from '../knowledge/port';
import type { ProtocolEvent } from '../protocol/events';
import { CitationRegistry } from '../turn/citation-registry';
import { ZERO_USAGE } from '../usage';
import { resolveProvider } from './profiles/model-provider';
import { openRouter } from './profiles/open-router';
import { ResponseStreamMapper } from './stream-mapper';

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

describe('what another provider may send', () => {
  const { profile } = resolveProvider(openRouter());
  const outcomeOf = (usage: unknown, provider: typeof profile | undefined = profile) => {
    const args = ['msg_local', () => {}, new CitationRegistry(), undefined, undefined] as const;
    const mapper = new ResponseStreamMapper(...args, provider);
    mapper.handle({ type: 'response.completed', response: { usage } } as ResponseStreamEvent);
    return mapper.outcome();
  };

  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['null', null],
    ['no counts', { cost: 0.01 }],
    ['a negative count', { input_tokens: -5_000, output_tokens: 3 }],
    ['a count as text', { input_tokens: '21', output_tokens: 3 }],
    ['a fraction', { input_tokens: 21, output_tokens: 0.5 }],
    ['a count past exact numbers', { input_tokens: 1e300, output_tokens: 3 }],
    ['a count no single call can use', { input_tokens: 9_007_199_254_740_991, output_tokens: 3 }],
    ['the same for the output', { input_tokens: 21, output_tokens: 2_500_001 }],
    ['NaN', { input_tokens: Number.NaN, output_tokens: 3 }],
  ])('takes %s for unknown usage, not for zero', (_, usage) => {
    expect(outcomeOf(usage)).toMatchObject({ usage: ZERO_USAGE, usageKnown: false });
  });

  it('keeps an OpenAI turn without usage as it was: nothing used', () => {
    const mapper = new ResponseStreamMapper('msg_local', () => {}, new CitationRegistry());
    mapper.handle(completed);
    expect(mapper.outcome()).toMatchObject({ usage: ZERO_USAGE, usageKnown: true });
  });

  it('leaves out only the details that make no sense', () => {
    const usage = {
      input_tokens: 100,
      output_tokens: 10,
      input_tokens_details: { cached_tokens: 5_000, cache_write_tokens: -1 },
      output_tokens_details: { reasoning_tokens: '4' },
    };
    expect(outcomeOf(usage)).toMatchObject({
      usage: { ...ZERO_USAGE, inputTokens: 100, outputTokens: 10 },
      usageKnown: true,
    });
  });

  it('reads each message from its start when it takes markers out', () => {
    const texts: string[] = [];
    const mapper = new ResponseStreamMapper(
      'msg_local',
      (event) => {
        if (event.type === 'text.delta') texts.push(event.delta);
      },
      new CitationRegistry(),
      undefined,
      undefined,
      profile,
    );
    const say = (item_id: string, delta: string) =>
      mapper.handle({
        type: 'response.output_text.delta',
        item_id,
        content_index: 0,
        delta,
      } as ResponseStreamEvent);
    // The first message leaves a code span open, which the second one is not in.
    say('msg_1', 'Checking `a. ');
    say('msg_2', 'Yes【4†source】.');
    mapper.handle(completed);
    expect(texts.join('')).toBe('Checking `a. Yes.');
  });

  it('keeps output items by position, however far apart the positions are', () => {
    const mapper = new ResponseStreamMapper('msg_local', () => {}, new CitationRegistry());
    const done = (id: string, output_index?: number) =>
      mapper.handle({
        type: 'response.output_item.done',
        ...(output_index === undefined ? {} : { output_index }),
        item: { type: 'reasoning', id, summary: [] },
      } as unknown as ResponseStreamEvent);
    const started = performance.now();
    done('rs_last', 50_000_000);
    done('rs_first', 0);
    done('rs_after');
    mapper.handle(completed);
    const items = mapper.outcome().output as readonly { id: string }[];
    expect(items.map((item) => item.id)).toEqual(['rs_first', 'rs_last', 'rs_after']);
    expect(performance.now() - started).toBeLessThan(100);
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

/*
 * Test code only, never exported: what the package's tests share. An adapter on the fake API, a
 * model call as core makes one, and the events a call yields.
 */
import type { ModelAdapter, ModelCall, ModelEvent, StoredItem } from '@boldare/askdare';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { anthropicAdapter } from './adapter';
import {
  FAKE_BASE_URL,
  FAKE_MODEL,
  type FakeAnthropic,
  type FakeOptions,
  fakeAnthropic,
} from './fake-anthropic';
import { type AnthropicOptions, checkedOptions } from './options';

/** The key the app gives, which every test looks for where it must not be. */
export const KEY = 'sk-ant-api03-given-key-7Rw2Qx9Lm4';

export type Done = Extract<ModelEvent, { readonly type: 'done' }>;

/**
 * An msw server with a fresh fake for each test. After each test, nothing the adapter sent broke
 * the fake's rules, and nothing went to another origin.
 */
export function useFakeAnthropic(options: FakeOptions = {}): () => FakeAnthropic {
  const server = setupServer();
  let current = fakeAnthropic(options);
  beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
  beforeEach(() => {
    current = fakeAnthropic(options);
    server.resetHandlers(...current.handlers);
  });
  afterEach(() => {
    expect({ refusals: current.refusals, stray: current.stray }).toEqual({
      refusals: [],
      stray: [],
    });
  });
  afterAll(() => server.close());
  return () => current;
}

/** The adapter `anthropic()` builds, with the test key and the fake's address unless given. */
export function testAdapter(options: AnthropicOptions = {}): ModelAdapter {
  return anthropicAdapter(checkedOptions({ apiKey: KEY, baseURL: FAKE_BASE_URL, ...options }));
}

export const INSTRUCTIONS = 'You answer questions about cities. Be brief.';

export const TOOLS: ModelCall['tools'] = ['get_weather', 'get_time'].map((name) => ({
  name,
  description: name === 'get_weather' ? 'The weather in a city.' : 'The local time in a city.',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
    additionalProperties: false,
  },
}));

let counter = 0;

/** A visitor's message. */
export function visitor(text: string): StoredItem {
  counter += 1;
  return {
    id: `itm_visitor_${counter}`,
    type: 'message',
    role: 'user',
    parts: [{ type: 'text', text }],
  };
}

/** A note of askdare's, as core words and places it. */
export function note(text: string): StoredItem {
  counter += 1;
  return {
    id: `itm_note_${counter}`,
    type: 'message',
    role: 'developer',
    parts: [{ type: 'text', text }],
  };
}

/** A model call as core makes one, with a visitor's question unless `items` are given. */
export function modelCall(fields: Partial<ModelCall> = {}): ModelCall {
  return {
    model: FAKE_MODEL,
    settings: {},
    instructions: INSTRUCTIONS,
    note: undefined,
    items: [visitor('What is the weather in Oslo?')],
    files: new Map(),
    tools: TOOLS,
    toolChoice: 'auto',
    maxOutputTokens: undefined,
    endUser: 'e1'.repeat(32),
    signal: new AbortController().signal,
    ...fields,
  };
}

export interface Played {
  readonly events: readonly ModelEvent[];
  readonly done: Done | undefined;
  readonly error: unknown;
  /** The text events joined. */
  readonly text: string;
}

/** Every event of one call, and what it threw. */
export async function played(adapter: ModelAdapter, call: ModelCall): Promise<Played> {
  const events: ModelEvent[] = [];
  let error: unknown;
  try {
    for await (const event of adapter.respond(call)) events.push(event);
  } catch (thrown) {
    error = thrown;
  }
  return {
    events,
    done: events.find((event): event is Done => event.type === 'done'),
    error,
    text: events.map((event) => (event.type === 'text' ? event.delta : '')).join(''),
  };
}

/** The items core gives the next call for a call's answer: its own, then an output per call. */
export function answeredItems(done: Done | undefined): StoredItem[] {
  const items = done?.items ?? [];
  const outputs = items.flatMap((item): StoredItem[] =>
    item.type === 'call'
      ? [
          {
            id: `${item.id}_output`,
            type: 'call_output',
            callId: item.callId,
            output: '{"city":"Oslo","tempC":12}',
          },
        ]
      : [],
  );
  // Core stores the native item after the messages and calls it covers.
  return [
    ...items.filter((item) => item.type !== 'native'),
    ...items.filter((item) => item.type === 'native'),
    ...outputs,
  ];
}

/** Keys in the order Postgres `jsonb` keeps them: shorter first, then by bytes. */
export function jsonbOrder<T>(value: T): T {
  if (Array.isArray(value)) return value.map(jsonbOrder) as T;
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value).sort(([a], [b]) =>
    a.length === b.length ? (a < b ? -1 : a > b ? 1 : 0) : a.length - b.length,
  );
  return Object.fromEntries(entries.map(([key, each]) => [key, jsonbOrder(each)])) as T;
}

import { readFileSync } from 'node:fs';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { memoryConversations } from '../conversations/memory';
import type { StepRecord } from '../gateway';
import type { ProtocolEvent } from '../protocol/events';
import { createProfileGateway } from './profiles/gateway';
import { resolveProvider } from './profiles/model-provider';
import { openRouter } from './profiles/open-router';
import {
  liveFixtures,
  OPENROUTER_QUESTION,
  openRouterBot,
  redactStream,
} from './testing/openrouter';

/*
 * Streams recorded from OpenRouter, replayed through the whole turn: tool calls, then the answer.
 *
 * - "S6b" is spike S6b's run of 2026-11-21, before the profile existed: the events as they came, in
 *   SSE frames written anew. It proves the wire format of that day, not the profile's requests.
 * - "live" is what `SMOKE_RECORD=1 pnpm smoke openrouter` wrote (openrouter.smoke.ts). There is no
 *   such recording yet, so it is skipped.
 */
const RECORDINGS: readonly (readonly [string, readonly string[]])[] = [
  ['S6b', ['openrouter-function-calls.sse', 'openrouter-text-after-tools.sse']],
  ['live', liveFixtures()],
];

const BASE_URL = 'https://openrouter.test/api/v1';
const read = (name: string): string =>
  readFileSync(new URL(`./testing/fixtures/${name}`, import.meta.url), 'utf8');

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe.each(RECORDINGS)('a turn recorded from OpenRouter (%s)', (_, files) => {
  it.skipIf(files.length === 0)('calls tools, answers, and reports what it cost', async () => {
    const inputs: { type?: string; call_id?: string }[][] = [];
    server.use(
      http.post(`${BASE_URL}/responses`, async ({ request }) => {
        const body = (await request.json()) as { input: { type?: string }[] };
        inputs.push(body.input);
        const file = files[inputs.length - 1];
        if (file === undefined) throw new Error('The turn made more calls than were recorded.');
        return new HttpResponse(read(file), { headers: { 'Content-Type': 'text/event-stream' } });
      }),
    );
    const { profile } = resolveProvider(openRouter({ baseURL: BASE_URL }));
    const gateway = createProfileGateway({ profile, apiKey: 'sk-or-test', maxRetries: 0 });
    const conversations = memoryConversations();
    const bot = openRouterBot('vendor/model');
    const events: ProtocolEvent[] = [];
    const steps: StepRecord[] = [];
    const result = await gateway.runTurn({
      bot,
      conversationId: await conversations.create({ botId: bot.id, owner: 'visitor:test' }),
      conversations,
      text: OPENROUTER_QUESTION,
      context: { locale: 'en' },
      safetyIdentifier: 'a'.repeat(64),
      visitorId: `v_${'0f'.repeat(16)}`,
      messageId: 'msg_r',
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
      onStep: (step) => steps.push(step),
    });

    expect(result.reason).toBe('completed');
    expect(inputs).toHaveLength(files.length);
    const text = events.flatMap((event) => (event.type === 'text.delta' ? [event.delta] : []));
    expect(text.join('').length).toBeGreaterThan(20);
    expect(text.join('')).not.toMatch(/【/);
    // Every call was answered, and the next request carried both.
    const last = inputs.at(-1) ?? [];
    const ids = (type: string) =>
      last.flatMap((item) => (item.type === type ? [item.call_id] : [])).toSorted();
    expect(ids('function_call').length).toBeGreaterThan(1);
    expect(ids('function_call_output')).toEqual(ids('function_call'));
    for (const step of steps) {
      expect(step.costUsd).toBeGreaterThan(0);
      expect(step.usage.inputTokens).toBeGreaterThan(0);
      expect(step.usage.outputTokens).toBeGreaterThan(0);
    }
  });
});

describe('redactStream', () => {
  it('leaves out what ties a recording to a caller or an account', () => {
    const sse =
      'data: {"id":"gen-179543-AbC","safety_identifier":"abc","prompt_cache_key": "k","session_id":"s","user":"u","text":"Hi"}\n\n';
    expect(redactStream(sse)).toBe(
      'data: {"id":"gen-redacted","safety_identifier":"redacted","prompt_cache_key":"askdare:smoke","session_id":null,"user":null,"text":"Hi"}\n\n',
    );
  });
});

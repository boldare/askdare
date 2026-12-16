import { AbstractAgent, EventType } from '@ag-ui/client';
import { memoryStorage } from '@boldare/askdare-client';
import { recordedServer, testConfig } from '@boldare/askdare-client/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AskdareAgent } from './askdare-agent';
import { run, say, setup } from './test-support';

const humanCheck = { provider: 'turnstile', siteKey: 'site-key' } as const;

describe('AskdareAgent', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws without humanToken for a bot with a human check, and for a basePath that isn’t a path', () => {
    expect(() => new AskdareAgent({ config: testConfig({ humanCheck }) })).toThrow(TypeError);
    expect(
      () =>
        new AskdareAgent({ config: testConfig({ humanCheck }), humanToken: async () => 'token' }),
    ).not.toThrow();
    for (const basePath of ['https://other.example/api/chat', 'api/chat', '//other.example']) {
      expect(() => new AskdareAgent({ config: testConfig({ basePath }) })).toThrow(TypeError);
    }
  });

  it('is an AbstractAgent, takes AgentConfig, and touches no browser global until used', () => {
    // Node has no window: the default storage must wait for a request.
    const agent = new AskdareAgent({
      config: testConfig(),
      agentId: 'support',
      description: 'Brightloop support',
      threadId: 'thread-9',
      initialMessages: [{ id: 'u', role: 'user', content: 'Hi' }],
    });
    expect(agent).toBeInstanceOf(AbstractAgent);
    expect(agent.agentId).toBe('support');
    expect(agent.description).toBe('Brightloop support');
    expect(agent.threadId).toBe('thread-9');
    expect(agent.messages).toHaveLength(1);
  });

  it('asks humanToken for a new session of a bot with a human check, and sends its token', async () => {
    const server = recordedServer('text');
    const humanToken = vi.fn(async () => 'turnstile-token');
    const { agent } = setup(server, { humanCheck }, { humanToken });
    await say(agent, 'Hi', 'user-1');
    expect(humanToken).toHaveBeenCalledOnce();
    expect(server.requests[0]).toMatchObject({
      path: '/session',
      body: { botId: 'support', humanToken: 'turnstile-token' },
    });
  });

  it('keeps the conversation in the page’s localStorage under askdare’s own keys by default', async () => {
    const entries = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => void entries.set(key, value),
        removeItem: (key: string) => void entries.delete(key),
      },
    });
    const server = recordedServer('text');
    const agent = new AskdareAgent({ config: testConfig(), fetch: server.fetch });
    await say(agent, 'Hi', 'user-1');
    expect(Object.fromEntries(entries)).toEqual({ 'askdare:support:resume': 'resume-1' });
  });

  it('clone() shares the conversation, the thread and the record of sent messages', async () => {
    const storage = memoryStorage();
    const { agent, server } = setup(recordedServer('text'), {}, { storage });
    await say(agent, 'One', 'user-1');
    const copy = agent.clone();
    expect(copy).toBeInstanceOf(AskdareAgent);
    expect(copy.threadId).toBe(agent.threadId);
    // The original's message, sent again from the copy, is refused.
    const again = await run(copy);
    expect(again.events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, code: 'invalid_input' });
    const next = await say(copy, 'Two', 'user-2');
    expect(next.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(server.requests.at(-1)?.body).toMatchObject({ text: 'Two', resumeToken: 'resume-1' });
    // Its methods work on the same conversation.
    await copy.deleteConversation();
    expect(storage.get('askdare:support:resume')).toBeUndefined();
  });
});

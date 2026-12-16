import { fakeServer, recordedEvents } from '@boldare/askdare-client/testing';
import { describe, expect, it } from 'vitest';
import { say, setup } from './test-support';

const UNAVAILABLE = 'The assistant is temporarily unavailable. Please try again.';

describe('the methods beside running', () => {
  it('rate resolves to the error to show, or undefined', async () => {
    const accepted = setup(fakeServer());
    expect(await accepted.agent.rate('feedback-1', 'up')).toBeUndefined();
    expect(accepted.server.requests.at(-1)?.body).toEqual({
      botId: 'support',
      feedback: 'feedback-1',
      rating: 'up',
    });
    expect(await accepted.agent.rate('feedback-1', 'down', 'Wrong price.')).toBeUndefined();
    expect(accepted.server.requests.at(-1)?.body).toMatchObject({ comment: 'Wrong price.' });
    const refused = setup(fakeServer({ refuseFeedback: true }));
    expect(await refused.agent.rate('feedback-1', 'down')).toBe(
      'Too many messages. Please wait a moment.',
    );
    // No ratings entry in storage.
    expect(accepted.storage.get('askdare:support:ratings')).toBeUndefined();
  });

  it('submitForm: sent, sent before, expired, field errors and other errors', async () => {
    const answers: unknown[] = [
      { state: 'sent', handoff: 'sent' },
      Response.json({ error: { code: 'invalid_input' } }, { status: 409 }),
      Response.json({ error: { code: 'not_found' } }, { status: 404 }),
      Response.json(
        { error: { code: 'invalid_input', fields: { email: 'error.form.email' } } },
        { status: 400 },
      ),
      { state: 'unheard-of' },
    ];
    const { agent, server, storage } = setup(fakeServer({ submitForm: () => answers.shift() }));
    storage.set('askdare:support:resume', 'resume-1');
    const values = { email: 'ana@example.com', consent: true };
    expect(await agent.submitForm('form-1', values)).toStrictEqual({
      state: 'sent',
      handoff: 'sent',
    });
    expect(server.requests.at(-1)?.body).toEqual({
      botId: 'support',
      resumeToken: 'resume-1',
      form: 'form-1',
      values,
    });
    expect(await agent.submitForm('form-1', values)).toStrictEqual({ state: 'sent' });
    expect(await agent.submitForm('form-1', values)).toStrictEqual({ state: 'expired' });
    expect(await agent.submitForm('form-1', values)).toStrictEqual({
      state: 'open',
      errors: { email: 'error.form.email' },
    });
    expect(await agent.submitForm('form-1', values)).toStrictEqual({
      state: 'open',
      error: UNAVAILABLE,
    });
  });

  it('handoff resolves to the state with its form, each with an ID of its own, or an error', async () => {
    const answers: unknown[] = [
      { state: 'requested', form: { name: 'handoff', handle: 'form-2', purpose: 'handoff' } },
      { state: 'requested', form: { name: 'handoff', handle: 'form-3', purpose: 'message' } },
      { state: 'unavailable' },
      Response.json(
        { error: { code: 'rate_limited', message: 'Slow down.', key: 'error.rate_limited' } },
        { status: 429 },
      ),
    ];
    const { agent } = setup(fakeServer({ handoff: () => answers.shift() }));
    expect(await agent.handoff()).toStrictEqual({
      state: 'requested',
      form: {
        callId: 'handoff-1',
        name: 'handoff',
        handle: 'form-2',
        purpose: 'handoff',
        state: 'open',
      },
    });
    expect(await agent.handoff()).toMatchObject({ form: { callId: 'handoff-2' } });
    expect(await agent.handoff()).toStrictEqual({ state: 'unavailable' });
    expect(await agent.handoff()).toStrictEqual({
      error: 'Too many messages. Please wait a moment.',
    });
  });

  it('setLocale loads the new texts, and later errors come in the new language', async () => {
    const { agent, server } = setup(
      fakeServer({
        answer: () =>
          Response.json(
            { error: { code: 'rate_limited', message: 'Slow down.', key: 'error.rate_limited' } },
            { status: 429 },
          ),
      }),
    );
    const switched = await agent.setLocale('pl');
    expect(switched?.widget.locale).toBe('pl');
    const ran = await say(agent, 'Cześć', 'user-1');
    expect(ran.events.at(-1)).toMatchObject({ message: 'Zbyt wiele wiadomości. Poczekaj chwilę.' });
    expect(server.requests.at(-1)?.body).toMatchObject({ locale: 'pl' });
    expect(await setup(fakeServer({ failConfig: true })).agent.setLocale('pl')).toBeUndefined();
  });

  it('setLocale resolves to undefined when a later switch overtook it', async () => {
    const server = fakeServer({ holdConfig: true });
    const { agent } = setup(server);
    const first = agent.setLocale('pl');
    const second = agent.setLocale('de');
    server.release();
    expect(await first).toBeUndefined();
    expect((await second)?.widget.locale).toBe('de');
  });

  it('identify, when the conversation is gone, and deleteConversation end runs and history loads under way', async () => {
    for (const end of ['identify', 'delete'] as const) {
      // The fake route answers the history only when the test says, whatever the signal says.
      let answerHistory = (): void => {};
      const server = fakeServer({
        answer: () => recordedEvents('text').slice(0, 5),
        holdAnswer: true,
        historyPage: () =>
          new Promise((resolve) => {
            answerHistory = () => resolve({ messages: [] });
          }),
        identityKey: (token) => `key-${token}`,
      });
      const { agent, storage } = setup(server);
      storage.set('askdare:support:resume', 'resume-1');
      agent.addMessage({ id: 'user-1', role: 'user', content: 'Hi' });
      const events: string[] = [];
      let streaming = (): void => {};
      const started = new Promise<void>((resolve) => {
        streaming = resolve;
      });
      const running = agent.runAgent(
        {},
        {
          onEvent: ({ event }) => {
            events.push(event.type);
            if (event.type === 'TEXT_MESSAGE_CONTENT') streaming();
          },
        },
      );
      await started;
      const loading = agent.loadHistory();
      if (end === 'identify') expect(await agent.identify('visitor-token')).toBe(true);
      else await agent.deleteConversation();
      answerHistory();
      await expect(running).resolves.toBeDefined();
      await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
      expect(events).not.toContain('RUN_FINISHED');
      expect(events).not.toContain('RUN_ERROR');
    }
  });

  it('identify says when the stored conversation is gone, and deleteConversation forgets it', async () => {
    const signedIn = setup(fakeServer({ identityKey: (token) => `key-${token}` }));
    signedIn.storage.set('askdare:support:resume', 'resume-1');
    expect(await signedIn.agent.identify('visitor-token')).toBe(true);
    expect(await signedIn.agent.identify('visitor-token')).toBe(false);

    const { agent, server, storage } = setup(fakeServer({ answer: () => recordedEvents('text') }));
    storage.set('askdare:support:resume', 'resume-1');
    await agent.deleteConversation();
    expect(server.requests.at(-1)).toMatchObject({
      path: '/conversation',
      method: 'DELETE',
      body: { botId: 'support', resumeToken: 'resume-1' },
    });
    expect(storage.get('askdare:support:resume')).toBeUndefined();
  });
});

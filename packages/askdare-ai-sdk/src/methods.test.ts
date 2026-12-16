import { fakeServer } from '@boldare/askdare-client/testing';
import { describe, expect, it } from 'vitest';
import { collect, send, setup, user } from './test-support';

describe('the methods beside sending', () => {
  it('rate resolves to the error to show, or undefined', async () => {
    const accepted = setup(fakeServer());
    expect(await accepted.transport.rate('feedback-1', 'up')).toBeUndefined();
    expect(accepted.server.requests.at(-1)?.body).toEqual({
      botId: 'support',
      feedback: 'feedback-1',
      rating: 'up',
    });
    expect(await accepted.transport.rate('feedback-1', 'down', 'Wrong price.')).toBeUndefined();
    expect(accepted.server.requests.at(-1)?.body).toEqual({
      botId: 'support',
      feedback: 'feedback-1',
      rating: 'down',
      comment: 'Wrong price.',
    });
    const refused = setup(fakeServer({ refuseFeedback: true }));
    expect(await refused.transport.rate('feedback-1', 'down', 'Wrong')).toBe(
      'Too many messages. Please wait a moment.',
    );
  });

  it('submitForm: sent, with a known handoff state only, sent before (409), expired (404), field errors and other errors', async () => {
    const answers: unknown[] = [
      { state: 'sent', handoff: 'sent' },
      { state: 'sent' },
      { state: 'sent', handoff: 'everywhere' },
      Response.json({ error: { code: 'invalid_input' } }, { status: 409 }),
      Response.json({ error: { code: 'not_found' } }, { status: 404 }),
      Response.json(
        { error: { code: 'invalid_input', fields: { email: 'error.form.email' } } },
        { status: 400 },
      ),
      Response.json(
        { error: { code: 'invalid_input', message: 'Not a form.', fields: null } },
        { status: 400 },
      ),
      Response.json(
        { error: { code: 'rate_limited', message: 'Slow down.', key: 'error.rate_limited' } },
        { status: 429 },
      ),
      // Field errors that aren't text keys are no field errors.
      Response.json(
        { error: { code: 'invalid_input', message: 'Not a form.', fields: { email: { a: 1 } } } },
        { status: 400 },
      ),
      // A failed request isn't sent, whatever its body says.
      Response.json({ state: 'sent' }, { status: 500 }),
      { state: 'unheard-of' },
    ];
    const { transport, server, storage } = setup(fakeServer({ submitForm: () => answers.shift() }));
    storage.set('askdare:support:resume', 'resume-1');
    const values = { email: 'ana@example.com', consent: true };
    const submit = () => transport.submitForm('form-1', values);
    const unavailable = 'The assistant is temporarily unavailable. Please try again.';
    expect(await submit()).toStrictEqual({ state: 'sent', handoff: 'sent' });
    expect(server.requests.at(-1)?.body).toEqual({
      botId: 'support',
      resumeToken: 'resume-1',
      form: 'form-1',
      values,
    });
    expect(await submit()).toStrictEqual({ state: 'sent' });
    expect(await submit()).toStrictEqual({ state: 'sent' });
    expect(await submit()).toStrictEqual({ state: 'sent' });
    expect(await submit()).toStrictEqual({ state: 'expired' });
    expect(await submit()).toStrictEqual({ state: 'open', errors: { email: 'error.form.email' } });
    expect(await submit()).toStrictEqual({ state: 'open', error: 'Not a form.' });
    expect(await submit()).toStrictEqual({
      state: 'open',
      error: 'Too many messages. Please wait a moment.',
    });
    expect(await submit()).toStrictEqual({ state: 'open', error: 'Not a form.' });
    expect(await submit()).toStrictEqual({ state: 'open', error: unavailable });
    expect(await submit()).toStrictEqual({ state: 'open', error: unavailable });
  });

  it('handoff resolves to the state with its form, or an error, checked as the stream’s events are', async () => {
    const answers: unknown[] = [
      { state: 'requested', form: { name: 'handoff', handle: 'form-2', purpose: 'handoff' } },
      { state: 'requested', form: { name: 'contact', handle: 'form-3', purpose: 'message' } },
      { state: 'unavailable' },
      { state: 'everywhere' },
      { state: 'requested', form: { name: 'Not a name!', handle: 'form-4', purpose: 'handoff' } },
      Response.json(
        { error: { code: 'rate_limited', message: 'Slow down.', key: 'error.rate_limited' } },
        { status: 429 },
      ),
    ];
    const { transport } = setup(fakeServer({ handoff: () => answers.shift() }));
    const unavailable = { error: 'The assistant is temporarily unavailable. Please try again.' };
    expect(await transport.handoff()).toStrictEqual({
      state: 'requested',
      form: {
        callId: 'handoff-1',
        name: 'handoff',
        handle: 'form-2',
        purpose: 'handoff',
        state: 'open',
      },
    });
    // Each form gets an id of its own, for the app's data part.
    expect(await transport.handoff()).toMatchObject({
      form: { callId: 'handoff-2', name: 'contact', handle: 'form-3', purpose: 'message' },
    });
    expect(await transport.handoff()).toStrictEqual({ state: 'unavailable' });
    expect(await transport.handoff()).toStrictEqual(unavailable);
    expect(await transport.handoff()).toStrictEqual(unavailable);
    expect(await transport.handoff()).toStrictEqual({
      error: 'Too many messages. Please wait a moment.',
    });
  });

  it('setLocale loads the new texts, and errors come in the new language', async () => {
    const { transport, server } = setup(
      fakeServer({
        answer: () =>
          Response.json(
            { error: { code: 'rate_limited', message: 'Slow down.', key: 'error.rate_limited' } },
            { status: 429 },
          ),
      }),
    );
    const switched = await transport.setLocale('pl');
    expect(switched?.widget.locale).toBe('pl');
    expect(switched && 'forms' in switched).toBe(false);
    const stream = await transport.sendMessages({
      trigger: 'submit-message',
      chatId: 'chat-1',
      messageId: undefined,
      messages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'Cześć' }] }],
      abortSignal: undefined,
    });
    await expect(stream.getReader().read()).rejects.toMatchObject({
      message: 'Zbyt wiele wiadomości. Poczekaj chwilę.',
    });
    expect(server.requests.at(-1)?.body).toMatchObject({ locale: 'pl' });
    expect(await setup(fakeServer({ failConfig: true })).transport.setLocale('pl')).toBeUndefined();
  });

  it('setLocale sends the language of the loaded texts with messages, not the tag asked for', async () => {
    const server = fakeServer();
    const polish = {
      ...server,
      fetch: (async (input, init) =>
        server.fetch(String(input).replace('lang=pl-PL', 'lang=pl'), init)) as typeof fetch,
    };
    const { transport } = setup(polish);
    expect((await transport.setLocale('pl-PL'))?.widget.locale).toBe('pl');
    await collect(await send(transport, [user('Cześć')]));
    expect(server.requests.at(-1)?.body).toMatchObject({ locale: 'pl' });
  });

  it('setLocale resolves to the bot’s forms in the new language too', async () => {
    const forms = [
      {
        name: 'contact',
        title: 'Zapytaj o ofertę',
        fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
      },
    ];
    const { transport } = setup(fakeServer({ forms: () => forms }));
    expect((await transport.setLocale('pl'))?.forms).toEqual(forms);
  });

  it('setLocale resolves to undefined when a later switch overtook it, and the later one wins', async () => {
    const server = fakeServer({ holdConfig: true });
    const { transport } = setup(server);
    const first = transport.setLocale('pl');
    const second = transport.setLocale('de');
    server.release();
    expect(await first).toBeUndefined();
    expect((await second)?.widget.locale).toBe('de');
    await collect(await send(transport, [user('Hallo')]));
    expect(server.requests.at(-1)?.body).toMatchObject({ locale: 'de' });
  });

  it('identify says when the stored conversation is gone, and deleteConversation forgets it', async () => {
    const signedIn = setup(fakeServer({ identityKey: (token) => `key-${token}` }));
    signedIn.storage.set('askdare:support:resume', 'resume-1');
    // The anonymous conversation isn't the signed-in visitor's: the app clears its messages.
    expect(await signedIn.transport.identify('visitor-token')).toBe(true);
    expect(await signedIn.transport.identify('visitor-token')).toBe(false);

    const { transport, server, storage } = setup(fakeServer());
    storage.set('askdare:support:resume', 'resume-1');
    await transport.deleteConversation();
    expect(server.requests.at(-1)).toMatchObject({
      path: '/conversation',
      method: 'DELETE',
      body: { botId: 'support', resumeToken: 'resume-1' },
    });
    expect(storage.get('askdare:support:resume')).toBeUndefined();
  });
});

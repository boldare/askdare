import { describe, expect, it } from 'vitest';
import { readFormReply, readHandoffReply } from './post-replies';

const UNAVAILABLE = 'Unavailable.';

describe('readFormReply', () => {
  it('reads sent, sent before (409), expired (404), field errors and other errors', () => {
    const read = (status: number, body?: unknown, error?: string) =>
      readFormReply({ status, body, ...(error ? { error } : {}) }, UNAVAILABLE);
    expect(read(200, { state: 'sent', handoff: 'sent' })).toStrictEqual({
      state: 'sent',
      handoff: 'sent',
    });
    expect(read(200, { state: 'sent' })).toStrictEqual({ state: 'sent' });
    // A handoff state the protocol doesn't know is left out.
    expect(read(200, { state: 'sent', handoff: 'everywhere' })).toStrictEqual({ state: 'sent' });
    expect(read(409, {}, 'Sent.')).toStrictEqual({ state: 'sent' });
    expect(read(404, {}, 'Gone.')).toStrictEqual({ state: 'expired' });
    expect(
      read(400, { error: { fields: { email: 'error.form.email' } } }, 'Invalid.'),
    ).toStrictEqual({ state: 'open', errors: { email: 'error.form.email' } });
    // Field errors the protocol doesn't describe are no field errors.
    expect(read(400, { error: { fields: { email: 42 } } }, 'Invalid.')).toStrictEqual({
      state: 'open',
      error: 'Invalid.',
    });
    expect(read(400, { error: { fields: null } }, 'Not a form.')).toStrictEqual({
      state: 'open',
      error: 'Not a form.',
    });
    // A failed request isn't sent, whatever its body says.
    expect(read(500, { state: 'sent' }, 'Broken.')).toStrictEqual({
      state: 'open',
      error: 'Broken.',
    });
    expect(read(200, { state: 'unheard-of' })).toStrictEqual({
      state: 'open',
      error: UNAVAILABLE,
    });
  });
});

describe('readHandoffReply', () => {
  it('reads the state with its form, checked as the stream’s events are, or the error', () => {
    const read = (body: unknown, error?: string) =>
      readHandoffReply(
        { status: 200, body, ...(error ? { error } : {}) },
        'handoff-1',
        UNAVAILABLE,
      );
    expect(
      read({ state: 'requested', form: { name: 'handoff', handle: 'form-2', purpose: 'handoff' } }),
    ).toStrictEqual({
      state: 'requested',
      form: {
        callId: 'handoff-1',
        name: 'handoff',
        handle: 'form-2',
        purpose: 'handoff',
        state: 'open',
      },
    });
    expect(read({ state: 'unavailable' })).toStrictEqual({ state: 'unavailable' });
    expect(read({ state: 'everywhere' })).toStrictEqual({ error: UNAVAILABLE });
    expect(
      read({ state: 'requested', form: { name: 'Not a name!', handle: 'f', purpose: 'handoff' } }),
    ).toStrictEqual({ error: UNAVAILABLE });
    expect(read(undefined, 'Slow down.')).toStrictEqual({ error: 'Slow down.' });
  });
});

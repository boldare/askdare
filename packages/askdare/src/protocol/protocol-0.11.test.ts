import { describe, expect, it } from 'vitest';
import type { ProtocolEvent } from './events';
import { decodeEvent as decodeEvent09, SseParser as SseParser09 } from './fixtures/0.9/sse';
import {
  parseEvent as parseEvent09,
  parseFormResponse as parseFormResponse09,
  parseHandoffResponse as parseHandoffResponse09,
} from './fixtures/0.9/validate';
import { formResponseSchema, handoffResponseSchema, protocolEventSchema } from './schemas';
import { encodeEvent } from './sse';
import { parseEvent } from './validate';

/*
 * Consent before the chat is additive in protocol version 1 (ADR-0050): the error code
 * `consent_required` (403), and a `resumeToken` beside the answers of `POST /forms` and
 * `POST /handoff` once they stored the note of the visitor's consent. A 0.9 client, whose validator
 * ./fixtures/0.9 keeps as released, drops the error as one it doesn't know, and keeps the rest of
 * each answer. It never meets them from a bot without the setting.
 */

const REFUSED = {
  type: 'error',
  code: 'consent_required',
  message: 'This chat needs your consent first.',
  key: 'error.consent_required',
} as const satisfies ProtocolEvent;

const FORM = { name: 'contact', handle: 'form.handle', purpose: 'handoff' } as const;

describe('the 0.11 server', () => {
  it('sends the code and the answers with a resume token within the protocol', () => {
    expect(protocolEventSchema.parse(REFUSED)).toEqual(REFUSED);
    expect(parseEvent(REFUSED)).toEqual(REFUSED);
    for (const answer of [
      { state: 'sent', resumeToken: 'resume.noted' },
      { state: 'sent', handoff: 'sent', resumeToken: 'resume.noted' },
    ]) {
      expect(formResponseSchema.parse(answer)).toEqual(answer);
    }
    for (const answer of [
      { state: 'sent', resumeToken: 'resume.noted' },
      { state: 'requested', form: FORM, resumeToken: 'resume.noted' },
    ]) {
      expect(handoffResponseSchema.parse(answer)).toEqual(answer);
    }
    expect(formResponseSchema.safeParse({ state: 'sent', resumeToken: '' }).success).toBe(false);
  });
});

describe('a 0.9 client', () => {
  it('drops an error with consent_required, in a stream and as a JSON answer', () => {
    const parser = new SseParser09();
    const [raw] = parser.push(encodeEvent(REFUSED, 1));
    if (!raw) throw new Error('no event');
    expect(decodeEvent09(raw)).toEqual({ ok: false, reason: 'invalid_payload', type: 'error' });
    expect(parseEvent09(REFUSED)).toBeUndefined();
  });

  it("keeps the rest of /forms's and /handoff's answers with a resume token", () => {
    expect(parseFormResponse09({ state: 'sent', resumeToken: 'resume.noted' })).toEqual({
      state: 'sent',
    });
    expect(
      parseFormResponse09({ state: 'sent', handoff: 'saved', resumeToken: 'resume.noted' }),
    ).toEqual({ state: 'sent', handoff: 'saved' });
    expect(
      parseHandoffResponse09({ state: 'requested', form: FORM, resumeToken: 'resume.noted' }),
    ).toEqual({ state: 'requested', form: FORM });
    expect(parseHandoffResponse09({ state: 'sent', resumeToken: 'resume.noted' })).toEqual({
      state: 'sent',
    });
  });
});

import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, MESSAGE_END_REASONS } from './index';
import {
  endStream,
  errorStream,
  RECORDED_STREAMS,
  recordedEvents,
  recordedFrames,
  recordedStream,
} from './testing';

describe('recorded streams', () => {
  it('lists every file in streams/, and nothing else', () => {
    const files = readdirSync(new URL('../streams', import.meta.url)).map((file) =>
      file.replace(/\.sse$/, ''),
    );
    expect([...RECORDED_STREAMS].sort()).toEqual(files.sort());
  });

  it.each(RECORDED_STREAMS)('%s decodes without a dropped event, ids 1, 2, 3…', (name) => {
    expect(recordedStream(name).startsWith(': ok\n\n')).toBe(true);
    const frames = recordedFrames(name);
    expect(frames.filter((frame) => 'dropped' in frame)).toEqual([]);
    expect(frames.map((frame) => frame.id)).toEqual(frames.map((_, index) => String(index + 1)));
  });

  it('carries placeholders, never a real token or handle', () => {
    for (const name of RECORDED_STREAMS) {
      for (const event of recordedEvents(name)) {
        if (event.type === 'conversation.created') expect(event.resumeToken).toBe('resume-1');
        if (event.type === 'message.end' && event.resumeToken)
          expect(event.resumeToken).toBe('resume-1');
        if (event.type === 'message.end' && event.feedback)
          expect(event.feedback.handle).toBe('feedback-1');
        if (event.type === 'tool.approval') expect(event.handle).toBe('approval-1');
        if (event.type === 'form') expect(event.handle).toBe('form-1');
      }
    }
  });

  it('has a stream for every end reason and every error code', () => {
    for (const reason of MESSAGE_END_REASONS) {
      expect(recordedEvents(endStream(reason)).at(-1)).toMatchObject({
        type: 'message.end',
        reason,
      });
    }
    for (const code of ERROR_CODES) {
      expect(recordedEvents(errorStream(code)).at(-1)).toMatchObject({ type: 'error', code });
    }
  });
});

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAT_TIMES, checkTimes, resolveTimes } from './options';

const OPTION = 'admin.console.times';
const DEFAULTS = { messages: 'group', days: true, groupMinutes: 5, clock: 'auto' } as const;

describe('resolveTimes', () => {
  it('gives the defaults with the given show when unset', () => {
    expect(resolveTimes(undefined, OPTION, 'all')).toEqual({ show: 'all', ...DEFAULTS });
    expect(resolveTimes(undefined, 'widget.times', 'live')).toEqual({ show: 'live', ...DEFAULTS });
  });

  it('reads true, false, live and all as where times show', () => {
    expect(resolveTimes(true, OPTION, 'live')).toEqual({ show: 'all', ...DEFAULTS });
    expect(resolveTimes('all', OPTION, 'live')).toEqual({ show: 'all', ...DEFAULTS });
    expect(resolveTimes('live', OPTION, 'all')).toEqual({ show: 'live', ...DEFAULTS });
    expect(resolveTimes(false, OPTION, 'all')).toEqual({ show: false, ...DEFAULTS });
  });

  it('overrides the defaults key by key, with show: true as all', () => {
    expect(resolveTimes({ messages: 'each', clock: '24h' }, OPTION, 'all')).toEqual({
      ...DEFAULTS,
      show: 'all',
      messages: 'each',
      clock: '24h',
    });
    expect(
      resolveTimes(
        { show: true, messages: false, days: false, groupMinutes: 60, clock: '12h' },
        OPTION,
        'live',
      ),
    ).toEqual({ show: 'all', messages: false, days: false, groupMinutes: 60, clock: '12h' });
    expect(resolveTimes({ show: false, messages: 'hover' }, OPTION, 'all')).toMatchObject({
      show: false,
      messages: 'hover',
    });
    expect(resolveTimes({ show: 'live', groupMinutes: 1 }, OPTION, 'all')).toMatchObject({
      show: 'live',
      groupMinutes: 1,
    });
    expect(resolveTimes({ show: undefined }, OPTION, 'live')).toEqual({
      show: 'live',
      ...DEFAULTS,
    });
  });

  it.each([
    [null, `[askdare] ${OPTION} must be true, false, 'live', 'all' or an object of options.`],
    ['each', `[askdare] ${OPTION} must be true, false, 'live', 'all' or an object of options.`],
    [5, `[askdare] ${OPTION} must be true, false, 'live', 'all' or an object of options.`],
    [[], `[askdare] ${OPTION} must be true, false, 'live', 'all' or an object of options.`],
    [
      { format: 'short' },
      `[askdare] ${OPTION}.format is not an option. The options are show, messages, days, groupMinutes, clock.`,
    ],
    [{ show: 'some' }, `[askdare] ${OPTION}.show must be true, false, 'live' or 'all'.`],
    [{ show: null }, `[askdare] ${OPTION}.show must be true, false, 'live' or 'all'.`],
    [{ messages: true }, `[askdare] ${OPTION}.messages must be 'group', 'each', 'hover' or false.`],
    [{ days: 'yes' }, `[askdare] ${OPTION}.days must be true or false.`],
    [{ days: null }, `[askdare] ${OPTION}.days must be true or false.`],
    [{ groupMinutes: 0 }, `[askdare] ${OPTION}.groupMinutes must be a whole number from 1 to 60.`],
    [{ groupMinutes: 61 }, `[askdare] ${OPTION}.groupMinutes must be a whole number from 1 to 60.`],
    [
      { groupMinutes: 2.5 },
      `[askdare] ${OPTION}.groupMinutes must be a whole number from 1 to 60.`,
    ],
    [
      { groupMinutes: '5' },
      `[askdare] ${OPTION}.groupMinutes must be a whole number from 1 to 60.`,
    ],
    [{ clock: '12' }, `[askdare] ${OPTION}.clock must be 'auto', '12h' or '24h'.`],
  ])('refuses %j with a TypeError that names the option', (value, message) => {
    const resolve = (): unknown => resolveTimes(value, OPTION, 'all');
    expect(resolve).toThrow(TypeError);
    expect(resolve).toThrow(message);
  });
});

describe('the chat’s defaults', () => {
  it('are what widget.times resolves to when a bot sets none', () => {
    expect(CHAT_TIMES).toEqual(resolveTimes(undefined, 'widget.times', 'live'));
  });
});

describe('checkTimes', () => {
  it('gives the key and the rule of a problem apart, without a final period', () => {
    expect(checkTimes({ groupMinutes: 0 }, 'live')).toEqual({
      key: 'groupMinutes',
      rule: 'must be a whole number from 1 to 60',
    });
    expect(checkTimes(null, 'live')).toEqual({
      key: '',
      rule: "must be true, false, 'live', 'all' or an object of options",
    });
    expect(checkTimes('all', 'live')).toEqual(resolveTimes('all', OPTION, 'live'));
  });
});

describe("messages: 'hover' in the chat", () => {
  it('hides a time only from the eye, in its place', async () => {
    const css = await readFile(join(import.meta.dirname, '../react/skin/askdare.css'), 'utf8');
    const time = '[data-ask-part="message-time"][data-hover]:where([data-ask-skin] *)';
    const flat = css.replace(/\s+/g, ' ');
    expect(flat).toContain(` ${time} { opacity: 0; } `);
    expect(flat).toContain(
      ` [data-ask-part="message"]:is(:hover, :focus-within) ${time} { opacity: 1; } `,
    );
  });
});

describe("messages: 'hover' in the admin console", () => {
  it('hides a time only from the eye, in its place', async () => {
    // Any other way to hide it would take it from screen readers or move the thread.
    const css = await readFile(join(import.meta.dirname, '../admin-console/console.css'), 'utf8');
    expect(css).toMatch(/\n\.ac-msg-time-hover \{\s*opacity: 0;\s*\}/);
    expect(css).toMatch(
      /\n\.ac-msg:is\(:hover, :focus-within\) \.ac-msg-time-hover \{\s*opacity: 1;\s*\}/,
    );
  });
});

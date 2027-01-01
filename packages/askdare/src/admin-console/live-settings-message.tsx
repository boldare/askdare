/** @jsxImportSource preact */
/**
 * The message while nobody is available (ADR-0056, ADR-0057 decision 4), as rows of a language and
 * a text. One row without a language is one text for every language. Two or more make a map by
 * language. Plain text only: the page checks what it can, and the server checks the tags and
 * control characters.
 */
import { useEffect, useRef } from 'preact/hooks';
import { formatNumber, Icon } from './ui';

export interface MessageRow {
  /** Keeps a row's controls when a row before it goes. */
  readonly key: number;
  readonly lang: string;
  readonly text: string;
}

/** A page-side problem, with the row and the control at fault. */
export interface MessageProblem {
  readonly message: string;
  readonly row?: number | undefined;
  readonly part?: 'lang' | 'text' | undefined;
}

/** As `handoff.unavailable.message` takes it: up to 20 languages, 500 characters each. */
const MAX_LANGUAGES = 20;
const MAX_TEXT = 500;

let keys = 0;
const row = (lang = '', text = ''): MessageRow => ({ key: keys++, lang, text });

/** The rows of a string or a map. Anything else, a function or none, is one empty row. */
export function rowsOf(value: unknown): readonly MessageRow[] {
  if (typeof value === 'string') return [row('', value)];
  const entries = typeof value === 'object' && value !== null ? Object.entries(value) : [];
  return entries.length > 0 ? entries.map(([lang, text]) => row(lang, String(text))) : [row()];
}

/** The rows as the save takes them, trimmed, or the first problem. */
export function readMessage(
  rows: readonly MessageRow[],
): { readonly value: string | Record<string, string> } | { readonly problem: MessageProblem } {
  if (rows.length > MAX_LANGUAGES) {
    return { problem: { message: `A message can have at most ${MAX_LANGUAGES} languages.` } };
  }
  const many = rows.length > 1;
  const seen = new Set<string>();
  for (const [index, { lang, text }] of rows.entries()) {
    const tag = lang.trim();
    const fail = (part: 'lang' | 'text', message: string) => ({
      problem: { message, row: index, part },
    });
    if (many && tag === '') return fail('lang', 'With more than one row, each needs a language.');
    if (seen.has(tag.toLowerCase())) return fail('lang', `The language ${tag} is there twice.`);
    seen.add(tag.toLowerCase());
    const length = text.trim().length;
    if (length === 0) return fail('text', 'The text can’t be empty.');
    if (length > MAX_TEXT) {
      return fail(
        'text',
        `A text can be at most ${MAX_TEXT} characters. This one has ${formatNumber(length)}.`,
      );
    }
  }
  const [only] = rows;
  return {
    value:
      !many && only && only.lang.trim() === ''
        ? only.text.trim()
        : Object.fromEntries(rows.map((each) => [each.lang.trim(), each.text.trim()])),
  };
}

export function MessageEditor(props: {
  readonly id: string;
  readonly rows: readonly MessageRow[];
  readonly onChange: (rows: readonly MessageRow[]) => void;
  /** A page-side problem names its control. Without one, every control is at fault. */
  readonly problem?: MessageProblem | undefined;
}) {
  const { id, rows, problem } = props;
  const fieldset = useRef<HTMLFieldSetElement>(null);
  /** The row whose language gets the focus after the next draw. */
  const focusRow = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (focusRow.current === undefined) return;
    fieldset.current?.querySelectorAll('input')[focusRow.current]?.focus();
    focusRow.current = undefined;
  });
  const help = `${id}-help`;
  const error = `${id}-error`;
  const faulty = (index: number, part: 'lang' | 'text'): boolean =>
    problem !== undefined &&
    (problem.row === undefined || (problem.row === index && problem.part === part));
  const control = (index: number, part: 'lang' | 'text') => ({
    id: `${id}-${index}-${part}`,
    'aria-invalid': faulty(index, part) ? ('true' as const) : undefined,
    'aria-describedby': `${part === 'text' ? help : `${id}-lang`}${faulty(index, part) ? ` ${error}` : ''}`,
  });
  const change = (index: number, part: 'lang' | 'text', value: string): void =>
    props.onChange(rows.map((each, at) => (at === index ? { ...each, [part]: value } : each)));

  return (
    <fieldset ref={fieldset} class="ac-ls-message">
      <legend>Message while nobody is available</legend>
      <p id={help} class="ac-hint">
        Plain text, up to 500 characters per language. It replaces the bot’s own words while nobody
        is available.
      </p>
      {rows.map((each, index) => (
        <div key={each.key} class="ac-ls-lang">
          <div class="ac-field">
            <label for={`${id}-${index}-lang`}>Language, such as en or pl-PL</label>
            <input
              type="text"
              autocomplete="off"
              spellcheck={false}
              value={each.lang}
              {...control(index, 'lang')}
              onInput={(event) => change(index, 'lang', event.currentTarget.value)}
            />
          </div>
          <div class="ac-field">
            <label for={`${id}-${index}-text`}>Text</label>
            <textarea
              rows={3}
              value={each.text}
              {...control(index, 'text')}
              onInput={(event) => change(index, 'text', event.currentTarget.value)}
            />
          </div>
          {rows.length > 1 && (
            <button
              type="button"
              class="ac-btn ac-ghost ac-small"
              onClick={() => {
                focusRow.current = Math.max(0, index - 1);
                props.onChange(rows.filter((_, at) => at !== index));
              }}
            >
              Remove<span class="ac-sr"> the language in row {index + 1}</span>
            </button>
          )}
        </div>
      ))}
      <p id={`${id}-lang`} class="ac-hint">
        {rows.length === 1
          ? 'Leave the language empty for one text in every language.'
          : 'Each row needs a language.'}
      </p>
      {rows.length < MAX_LANGUAGES ? (
        <button
          type="button"
          class="ac-btn ac-ghost ac-small"
          onClick={() => {
            focusRow.current = rows.length;
            props.onChange([...rows, row()]);
          }}
        >
          <Icon name="plus" />
          Add a language
        </button>
      ) : (
        <p class="ac-hint">{MAX_LANGUAGES} languages, the most a message can have.</p>
      )}
      {problem && (
        <p id={error} class="ac-ls-error">
          {problem.message}
        </p>
      )}
    </fieldset>
  );
}

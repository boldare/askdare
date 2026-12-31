/** @jsxImportSource preact */
/**
 * One bot's live chat settings as a form (ADR-0057, decision 2). Save sends only the fields that
 * changed, over the version the page read. Use the code's value saves at once. A save by someone
 * else since the read is a conflict: nothing is written, their change shows first, and the user's
 * edits stay for the next Save.
 */
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { ConsoleError } from './api';
import {
  applied,
  FieldLines,
  HELP,
  LABELS,
  NAMES,
  namesOf,
  OffNotice,
  PLACES,
  valueText,
  When,
} from './live-settings-field';
import {
  MessageEditor,
  type MessageProblem,
  type MessageRow,
  readMessage,
  rowsOf,
} from './live-settings-message';
import type { LiveBotSettings, LiveSettingName, LiveSettingsSaveAnswer } from './types';
import { describeError, ErrorNotice } from './ui';

/** Saves changes to a bot's settings over the version the page read. `null` is the code's value. */
export type SaveSettings = (
  bot: string,
  version: number,
  changes: Readonly<Partial<Record<LiveSettingName, unknown>>>,
) => Promise<LiveSettingsSaveAnswer>;

/** What the controls hold: the boxes, a place, the minutes as typed and the message's rows. */
interface Form {
  readonly enabled: boolean;
  readonly answerIn: string;
  readonly waitMinutes: string;
  readonly idleMinutes: string;
  readonly names: boolean;
  readonly message: readonly MessageRow[];
}

type Problems = Readonly<Partial<Record<LiveSettingName, MessageProblem>>>;

/** As the code's options: `waitMinutes` from 1 to 120, `idleMinutes` from 1 to 240. */
const MAX_MINUTES = { waitMinutes: 120, idleMinutes: 240 } as const;

/** The controls as the values that apply fill them. An ignored stored value never does. */
function formOf(settings: LiveBotSettings, editable: ReadonlySet<LiveSettingName>): Form {
  const value = (name: LiveSettingName): unknown => {
    const entry = settings.fields[name];
    return entry && applied(entry, editable.has(name));
  };
  const minutes = (name: 'waitMinutes' | 'idleMinutes'): string => {
    const given = value(name);
    return typeof given === 'number' ? String(given) : '';
  };
  const place = value('answerIn');
  return {
    enabled: value('enabled') !== false,
    answerIn: typeof place === 'string' ? place : 'both',
    waitMinutes: minutes('waitMinutes'),
    idleMinutes: minutes('idleMinutes'),
    names: value('names') === true,
    message: rowsOf(value('message')),
  };
}

/** A control's state, to tell an edit. Rows count without their keys. */
const raw = (form: Form, name: LiveSettingName): string =>
  JSON.stringify(
    name === 'message' ? form.message.map((each) => [each.lang, each.text]) : form[name],
  );

/** A control's value as the save sends it, numbers as numbers, or why it can't be sent. */
function read(
  form: Form,
  name: LiveSettingName,
): { readonly value: unknown } | { readonly problem: MessageProblem } {
  if (name === 'message') return readMessage(form.message);
  if (name === 'waitMinutes' || name === 'idleMinutes') {
    const max = MAX_MINUTES[name];
    const text = form[name].trim();
    const minutes = Number(text);
    return text !== '' && Number.isInteger(minutes) && minutes >= 1 && minutes <= max
      ? { value: minutes }
      : { problem: { message: `Use a whole number from 1 to ${max}.` } };
  }
  return { value: form[name] };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function LiveSettingsBot(props: {
  readonly settings: LiveBotSettings;
  /** The fields the console may change. */
  readonly fields: readonly LiveSettingName[];
  readonly save: SaveSettings;
}) {
  const id = useId();
  const editable: ReadonlySet<LiveSettingName> = new Set(props.fields);
  const [settings, setSettings] = useState(props.settings);
  const [start, setStart] = useState(() => formOf(props.settings, editable));
  const [form, setForm] = useState(start);
  const [problems, setProblems] = useState<Problems>({});
  const [failure, setFailure] = useState<string>();
  const [status, setStatus] = useState('');
  const [conflict, setConflict] = useState<readonly LiveSettingName[]>();
  const [busy, setBusy] = useState(false);
  /** Set at once, so a second press before the next draw sends nothing. */
  const running = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  /** What gets the focus once the next draw is on screen. */
  const focus = useRef<(() => HTMLElement | null | undefined) | undefined>(undefined);
  useEffect(() => {
    const target = focus.current?.();
    focus.current = undefined;
    target?.focus();
  });
  const names = namesOf(settings);

  /** A field's first control, or the message's control at fault. */
  const controlOf = (name: LiveSettingName, problem?: MessageProblem): HTMLElement | null =>
    problem?.row === undefined
      ? (formRef.current?.querySelector<HTMLElement>(
          `[data-field="${name}"] input, [data-field="${name}"] textarea`,
        ) ?? null)
      : document.getElementById(`${id}-message-${problem.row}-${problem.part}`);

  const edit = (changed: Partial<Form>): void => {
    setStatus('');
    setForm((current) => ({ ...current, ...changed }));
  };

  const run = async (
    changes: Readonly<Partial<Record<LiveSettingName, unknown>>>,
    reset?: LiveSettingName,
  ): Promise<void> => {
    running.current = true;
    setBusy(true);
    setStatus('');
    setFailure(undefined);
    try {
      const { outcome, settings: next } = await props.save(settings.bot, settings.version, changes);
      const fresh = formOf(next, editable);
      setSettings(next);
      setStart(fresh);
      setProblems({});
      if (outcome === 'saved') {
        setConflict(undefined);
        // A reset leaves the form's other edits as they are.
        setForm((current) => (reset ? { ...current, [reset]: fresh[reset] } : fresh));
        setStatus('Saved. New requests use it within 30 seconds.');
        focus.current = () => (reset ? controlOf(reset) : saveButton.current);
        return;
      }
      setConflict(
        namesOf(next).filter((name) => {
          const before = settings.fields[name];
          const after = next.fields[name];
          return !same(before?.value, after?.value) || before?.at !== after?.at;
        }),
      );
      // Edited fields keep the user's value, so the next Save sends only those, over the new
      // version. The others show what applies now.
      setForm(
        (current) =>
          Object.fromEntries(
            NAMES.map((name) => [
              name,
              raw(current, name) === raw(start, name) ? fresh[name] : current[name],
            ]),
          ) as unknown as Form,
      );
      focus.current = () => conflictRef.current;
    } catch (error) {
      // The server's refusal of a value starts with the field's name.
      const refused =
        error instanceof ConsoleError && error.code === 'invalid_input' ? error.message : '';
      const name = names.find((each) => refused.startsWith(`${each} `));
      if (name) {
        setProblems({ [name]: { message: refused } });
        focus.current = () => controlOf(name);
      } else {
        setFailure(describeError(error));
        focus.current = () => failureRef.current;
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const submit = (): void => {
    if (running.current) return;
    const changes: Partial<Record<LiveSettingName, unknown>> = {};
    const found: Partial<Record<LiveSettingName, MessageProblem>> = {};
    for (const name of names) {
      if (!editable.has(name) || raw(form, name) === raw(start, name)) continue;
      const next = read(form, name);
      if ('problem' in next) {
        found[name] = next.problem;
        continue;
      }
      const before = read(start, name);
      if (!('value' in before) || !same(before.value, next.value)) changes[name] = next.value;
    }
    setProblems(found);
    setFailure(undefined);
    const first = names.find((name) => found[name]);
    if (first) {
      setStatus('');
      focus.current = () => controlOf(first, found[first]);
    } else if (Object.keys(changes).length === 0) {
      setStatus('Nothing has changed.');
    } else {
      void run(changes);
    }
  };

  const reset = (name: LiveSettingName) => (): void => {
    if (!running.current) void run({ [name]: null }, name);
  };

  const help = (name: LiveSettingName): string => `${id}-${name}-help`;
  const control = (name: LiveSettingName, also = '') => ({
    'aria-invalid': problems[name] ? ('true' as const) : undefined,
    'aria-describedby': `${help(name)}${problems[name] ? ` ${id}-${name}-error` : ''}${also}`,
  });
  const below = (name: LiveSettingName) => (
    <>
      <p id={help(name)} class="ac-hint">
        {HELP[name]}
      </p>
      {problems[name] && (
        <p id={`${id}-${name}-error`} class="ac-ls-error">
          {problems[name]?.message}
        </p>
      )}
    </>
  );

  const row = (name: LiveSettingName) => {
    const entry = settings.fields[name];
    if (!entry) return null;
    const lines = (
      <FieldLines
        name={name}
        entry={entry}
        editable={editable.has(name)}
        busy={busy}
        reset={reset(name)}
      />
    );
    if (!editable.has(name)) {
      return (
        <div key={name} class="ac-ls-row">
          <p class="ac-ls-name">{LABELS[name]}</p>
          {lines}
          {name === 'enabled' && applied(entry, false) === false && <OffNotice />}
        </div>
      );
    }
    switch (name) {
      case 'enabled':
      case 'names': {
        const off = name === 'enabled' && !form.enabled;
        return (
          <div key={name} class="ac-ls-row" data-field={name}>
            <label class="ac-ls-check ac-ls-name">
              <input
                type="checkbox"
                checked={form[name]}
                {...control(name, off ? ` ${id}-off` : '')}
                onChange={(event) => edit({ [name]: event.currentTarget.checked })}
              />
              {LABELS[name]}
            </label>
            {below(name)}
            {lines}
            {off && <OffNotice id={`${id}-off`} />}
          </div>
        );
      }
      case 'answerIn':
        return (
          <fieldset key={name} class="ac-ls-row" data-field={name}>
            <legend>{LABELS[name]}</legend>
            {(entry.allowed ?? []).map((place) => (
              <label key={place} class="ac-ls-check">
                <input
                  type="radio"
                  name={`${id}-answerIn`}
                  value={place}
                  checked={form.answerIn === place}
                  {...control(name)}
                  onChange={() => edit({ answerIn: place })}
                />
                {PLACES[place]}
              </label>
            ))}
            {below(name)}
            {lines}
          </fieldset>
        );
      case 'waitMinutes':
      case 'idleMinutes':
        return (
          <div key={name} class="ac-ls-row" data-field={name}>
            <label class="ac-ls-name" for={`${id}-${name}`}>
              {LABELS[name]}
            </label>
            <input
              id={`${id}-${name}`}
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_MINUTES[name]}
              step={1}
              value={form[name]}
              {...control(name)}
              onInput={(event) => edit({ [name]: event.currentTarget.value })}
            />
            {below(name)}
            {lines}
          </div>
        );
      case 'message':
        return (
          <div key={name} class="ac-ls-row" data-field={name}>
            <MessageEditor
              id={`${id}-message`}
              rows={form.message}
              problem={problems.message}
              onChange={(rows) => edit({ message: rows })}
            />
            {lines}
          </div>
        );
    }
  };

  return (
    <section class="ac-card ac-ls-bot" aria-labelledby={`${id}-bot`}>
      <h3 id={`${id}-bot`}>{settings.bot}</h3>
      <form
        ref={formRef}
        class="ac-ls-form"
        noValidate
        onSubmit={(event) => {
          // The console's policy has `form-action 'none'`.
          event.preventDefault();
          submit();
        }}
      >
        {conflict && (
          <div ref={conflictRef} tabIndex={-1} class="ac-notice ac-live-warn">
            <div>
              <p>
                Someone else saved these settings after you opened them. Nothing was saved. Their
                change is below. Save again to replace it.
              </p>
              <ul>
                {conflict.map((name) => {
                  const entry = settings.fields[name];
                  return (
                    entry && (
                      <li key={name}>
                        {LABELS[name]}:{' '}
                        {Object.hasOwn(entry, 'value')
                          ? valueText(name, entry.value)
                          : 'the code’s value'}
                        {entry.by === undefined ? '' : `, by ${entry.by}`}
                        {entry.at !== undefined && (
                          <>
                            , <When at={entry.at} />
                          </>
                        )}
                      </li>
                    )
                  );
                })}
              </ul>
            </div>
          </div>
        )}
        {names.map(row)}
        {failure && (
          <div ref={failureRef} tabIndex={-1}>
            <ErrorNotice>{failure}</ErrorNotice>
          </div>
        )}
        <div class="ac-ls-actions">
          <button ref={saveButton} type="submit" class="ac-btn ac-primary" disabled={busy}>
            Save
          </button>
          <p role="status" class="ac-hint">
            {status}
          </p>
        </div>
      </form>
    </section>
  );
}

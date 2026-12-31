/** @jsxImportSource preact */
/**
 * How each live chat setting reads (ADR-0057, decision 2): its label, its help line, its values in
 * words, and the lines under it: the code's value, the saved one, and who changed it and when.
 * Every value renders as text, `message` included.
 */
import type { LiveBotSettings, LivePlace, LiveSettingEntry, LiveSettingName } from './types';
import { formatDate } from './ui';

export const NAMES: readonly LiveSettingName[] = [
  'enabled',
  'answerIn',
  'waitMinutes',
  'idleMinutes',
  'names',
  'message',
];

export const LABELS: Readonly<Record<LiveSettingName, string>> = {
  enabled: 'Live chat on',
  answerIn: 'Where chats are answered',
  waitMinutes: 'Minutes a visitor waits',
  idleMinutes: 'Minutes before a quiet chat ends',
  names: 'Show colleagues’ names to visitors',
  message: 'Message while nobody is available',
};

// What `waitMinutes` and `idleMinutes` mean follows ADR-0044's state table.
export const HELP: Readonly<Record<LiveSettingName, string>> = {
  enabled:
    'Off, a visitor who asks for a person gets what they get while nobody is available. Open chats go on.',
  answerIn: 'For new requests. An open chat stays where it began.',
  waitMinutes: 'Then the request counts as missed. From 1 to 120.',
  idleMinutes: 'Without a message from either side. From 1 to 240.',
  names: 'Off, visitors see the bot’s word for the team instead.',
  message:
    'Plain text, up to 500 characters per language. It replaces the bot’s own words while nobody is available.',
};

export const PLACES: Readonly<Record<LivePlace, string>> = {
  both: 'Wherever the app has set up',
  channel: 'Only in the channel, such as Slack',
  console: 'Only in this console',
};

/** The fields a bot shows, in the order the server lists them. */
export const namesOf = (settings: LiveBotSettings): LiveSettingName[] =>
  Object.keys(settings.fields).filter((key): key is LiveSettingName =>
    NAMES.includes(key as LiveSettingName),
  );

/**
 * Whether the stored value applies: one is stored, it passes its check, and the field is one the
 * console may change. The server ignores a stored value outside `fields` without saying so.
 */
export const applies = (entry: LiveSettingEntry, editable: boolean): boolean =>
  editable && Object.hasOwn(entry, 'value') && !entry.ignored;

/** The value that applies: the stored one, else the code's. Undefined for a function in code. */
export const applied = (entry: LiveSettingEntry, editable: boolean): unknown =>
  applies(entry, editable) ? entry.value : entry.code;

/** A value in words, as text. */
export function valueText(name: LiveSettingName, value: unknown): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (name === 'answerIn' && typeof value === 'string' && Object.hasOwn(PLACES, value)) {
    return PLACES[value as LivePlace];
  }
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value)
      .map(([tag, text]) => `${tag}: ${String(text)}`)
      .join(' · ');
  }
  return name === 'message' ? 'the chat’s usual words' : 'none';
}

export const codeText = (name: LiveSettingName, entry: LiveSettingEntry): string =>
  entry.codeFunction ? 'a function' : valueText(name, entry.code);

/** The value that applies, in words. */
export const appliedText = (
  name: LiveSettingName,
  entry: LiveSettingEntry,
  editable: boolean,
): string => (applies(entry, editable) ? valueText(name, entry.value) : codeText(name, entry));

/** ` by Tom, <time>`, or ` on <time>` without a name. */
function Who(props: { readonly by?: string | undefined; readonly at: number }) {
  return (
    <>
      {props.by === undefined ? ' on ' : ` by ${props.by}, `}
      <When at={props.at} />
    </>
  );
}

export function When(props: { readonly at: number }) {
  return <time dateTime={new Date(props.at).toISOString()}>{formatDate(props.at)}</time>;
}

/**
 * The lines under a field. Outside `fields` only the code's value, marked as set in code. With
 * `reset`, a stored value offers Use the code's value.
 */
export function FieldLines(props: {
  readonly name: LiveSettingName;
  readonly entry: LiveSettingEntry;
  readonly editable: boolean;
  readonly busy?: boolean | undefined;
  readonly reset?: (() => void) | undefined;
}) {
  const { name, entry, editable } = props;
  const { at } = entry;
  return (
    <>
      <p class="ac-hint">
        In code: {codeText(name, entry)}
        {!editable && (
          <>
            {' '}
            <span class="ac-pill">Set in code</span>
          </>
        )}
      </p>
      {editable && Object.hasOwn(entry, 'value') ? (
        <div class="ac-ls-saved">
          <p class="ac-hint">
            {entry.ignored ? (
              'The saved value no longer passes its check, so the code’s value applies.'
            ) : (
              <>
                Saved in the console: {valueText(name, entry.value)}.
                {at !== undefined && (
                  <>
                    {' '}
                    Changed
                    <Who by={entry.by} at={at} />.
                  </>
                )}
              </>
            )}
          </p>
          {props.reset && (
            <button
              type="button"
              class="ac-btn ac-ghost ac-small"
              disabled={props.busy}
              onClick={props.reset}
            >
              Use the code’s value
            </button>
          )}
        </div>
      ) : (
        editable &&
        at !== undefined && (
          <p class="ac-hint">
            Reset to the code’s value
            <Who by={entry.by} at={at} />.
          </p>
        )
      )}
    </>
  );
}

/** What visitors get while live chat is off (ADR-0057 "As built in 0.10-r2", ADR-0056). */
export function OffNotice(props: { readonly id?: string }) {
  return (
    <p id={props.id} class="ac-notice ac-live-warn">
      While live chat is off, visitors who ask for a person get what they get while nobody is
      available: the bot’s form, message or link for that time. A handoff form they send is kept as
      a message. Chats already open go on.
    </p>
  );
}

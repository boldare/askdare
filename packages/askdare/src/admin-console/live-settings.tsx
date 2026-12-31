/** @jsxImportSource preact */
/**
 * Settings in the Live view (ADR-0057, decision 2), from a chunk of its own that the Live view loads
 * the first time Settings opens: each live bot's settings in the session's scope, read anew each
 * time. Of the page's modules it imports only `api` and `ui`, so the page and its chunks keep one
 * shared chunk. The server decides who may change what, and checks every save.
 */
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { send } from './api';
import { LiveSettingsBot, type SaveSettings } from './live-settings-bot';
import { LiveSettingsRead } from './live-settings-read';
import type { LiveSettingsAnswer, LiveSettingsSaveAnswer } from './types';
import { describeError, ErrorNotice, Icon, Spinner } from './ui';

/** How long a request may take. The server gives its read of the store 10 seconds. */
const REQUEST_MS = 20_000;

/** A request with a deadline of its own: its JSON answer, or the API's error. */
async function ask<T>(action: string, body: unknown): Promise<T> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), REQUEST_MS);
  try {
    const response = await send(action, body, false, controller.signal);
    return (await response.json()) as T;
  } finally {
    clearTimeout(deadline);
  }
}

const save: SaveSettings = (bot, version, changes) =>
  ask<LiveSettingsSaveAnswer>('live-settings-save', { bot, version, changes });

export function LiveSettings() {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [answer, setAnswer] = useState<LiveSettingsAnswer>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  // The chunk loads after the toggle was pressed, so the focus moves here once it has.
  useEffect(() => heading.current?.focus(), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads again on each Try again
  useEffect(() => {
    let live = true;
    ask<LiveSettingsAnswer>('live-settings', {}).then(
      (read) => live && setAnswer(read),
      (failure: unknown) => live && setError(describeError(failure)),
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  return (
    <section class="ac-ls" aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>
        Live chat settings
      </h2>
      <p class="ac-hint">
        The code gives each value. One saved here replaces it for new requests within 30 seconds.
      </p>
      {error ? (
        <div class="ac-ls-actions">
          <ErrorNotice>{error}</ErrorNotice>
          <button
            type="button"
            class="ac-btn ac-ghost ac-small"
            onClick={() => {
              setError(undefined);
              setAttempt((count) => count + 1);
              heading.current?.focus();
            }}
          >
            <Icon name="again" />
            Try again
          </button>
        </div>
      ) : !answer ? (
        <Spinner label="Loading the settings…" />
      ) : (
        <>
          {!answer.canEdit && (
            <p class="ac-notice">Your role can read these settings but not change them.</p>
          )}
          {answer.bots.map((bot) =>
            answer.canEdit ? (
              <LiveSettingsBot key={bot.bot} settings={bot} fields={answer.fields} save={save} />
            ) : (
              <LiveSettingsRead key={bot.bot} settings={bot} fields={answer.fields} />
            ),
          )}
        </>
      )}
    </section>
  );
}

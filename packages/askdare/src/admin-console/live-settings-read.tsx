/** @jsxImportSource preact */
/**
 * One bot's live chat settings for a user whose role may read them but not change them (ADR-0057,
 * decision 2): the same lines as the form, with no control.
 */
import { useId } from 'preact/hooks';
import {
  applied,
  appliedText,
  FieldLines,
  LABELS,
  namesOf,
  OffNotice,
} from './live-settings-field';
import type { LiveBotSettings, LiveSettingName } from './types';

export function LiveSettingsRead(props: {
  readonly settings: LiveBotSettings;
  readonly fields: readonly LiveSettingName[];
}) {
  const id = useId();
  const { settings } = props;
  return (
    <section class="ac-card ac-ls-bot" aria-labelledby={id}>
      <h3 id={id}>{settings.bot}</h3>
      <dl class="ac-fields">
        {namesOf(settings).map((name) => {
          const entry = settings.fields[name];
          const editable = props.fields.includes(name);
          return (
            entry && (
              <div key={name}>
                <dt>{LABELS[name]}</dt>
                <dd class="ac-ls-lines">
                  <p>In use: {appliedText(name, entry, editable)}</p>
                  <FieldLines name={name} entry={entry} editable={editable} />
                  {name === 'enabled' && applied(entry, editable) === false && <OffNotice />}
                </dd>
              </div>
            )
          );
        })}
      </dl>
    </section>
  );
}

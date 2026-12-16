'use client';

import type { ChatConfig } from '@boldare/askdare/next';
import type { AskdareTransport, AskdareUIMessage } from '@boldare/askdare-ai-sdk';
import { type FormEvent, useId, useState } from 'react';
import type { Translate } from './texts';

export type FormData = Extract<
  AskdareUIMessage['parts'][number],
  { type: 'data-askdare-form' }
>['data'];
export type FormResult = Awaited<ReturnType<AskdareTransport['submitForm']>>;

type Field = NonNullable<ChatConfig['forms']>[number]['fields'][number];

/**
 * A form under an answer (ADR-0031), drawn from `config.forms` by name. Every text is plain text.
 * Field errors are text keys from the server.
 */
export function ChatForm({
  form,
  config,
  t,
  submit,
}: {
  readonly form: FormData;
  readonly config: ChatConfig;
  readonly t: Translate;
  readonly submit: (
    handle: string,
    values: Record<string, string | boolean>,
  ) => Promise<FormResult>;
}) {
  const id = useId();
  const described = config.forms?.find((candidate) => candidate.name === form.name);
  const [state, setState] = useState<'open' | 'sending' | 'sent' | 'expired'>(form.state);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState<string>();
  if (!described) return null;
  if (state === 'sent') return <p className="aie-note">{described.done ?? t('form.done')}</p>;
  if (state === 'expired' || !form.handle) return <p className="aie-note">{t('form.expired')}</p>;
  const handle = form.handle;

  const errorText = (field: Field): string | undefined => {
    const key = errors[field.name];
    if (!key) return undefined;
    return config.widget.texts[key] === undefined
      ? t('error.form.invalid')
      : t(key, { max: field.maxLength ?? '' });
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const data = new window.FormData(event.currentTarget);
    const values: Record<string, string | boolean> = {};
    for (const field of described.fields) {
      values[field.name] =
        field.type === 'consent'
          ? data.get(field.name) === 'on'
          : String(data.get(field.name) ?? '');
    }
    setState('sending');
    setError(undefined);
    const result = await submit(handle, values);
    if (result.state === 'open') {
      setState('open');
      setErrors(result.errors ?? {});
      setError(result.error);
    } else {
      setState(result.state);
    }
  };

  return (
    <form className="ai-sdk-form" aria-labelledby={`${id}-title`} onSubmit={onSubmit} noValidate>
      <p id={`${id}-title`} className="ai-sdk-form-title">
        {described.title}
      </p>
      {described.fields.map((field) => {
        const fieldId = `${id}-${field.name}`;
        const message = errorText(field);
        const label = (
          <>
            {field.label}
            {field.required ? null : ` ${t('form.optional')}`}
          </>
        );
        const common = {
          id: fieldId,
          name: field.name,
          'aria-invalid': message ? true : undefined,
          'aria-describedby': message ? `${fieldId}-error` : undefined,
        };
        return (
          <div key={field.name} className="ai-sdk-field" data-type={field.type}>
            {field.type === 'consent' ? (
              <label htmlFor={fieldId}>
                <input type="checkbox" {...common} /> {label}
              </label>
            ) : (
              <>
                <label htmlFor={fieldId}>{label}</label>
                {field.type === 'select' ? (
                  <select {...common} defaultValue="">
                    <option value="">{t('form.choose')}</option>
                    {field.options?.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : field.type === 'textarea' ? (
                  <textarea {...common} rows={3} maxLength={field.maxLength} />
                ) : (
                  <input
                    {...common}
                    type={field.type === 'phone' ? 'tel' : field.type}
                    maxLength={field.maxLength}
                    placeholder={field.placeholder}
                  />
                )}
              </>
            )}
            {message ? (
              <p id={`${fieldId}-error`} className="ai-sdk-field-error">
                {message}
              </p>
            ) : null}
          </div>
        );
      })}
      {error ? <p role="alert">{error}</p> : null}
      <button type="submit" disabled={state === 'sending'}>
        {described.submit ?? t('form.submit')}
      </button>
    </form>
  );
}

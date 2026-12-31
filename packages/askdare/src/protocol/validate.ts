import { APPROVAL_STATES, isApprovalSummary, MAX_APPROVAL_HANDLE } from './approval';
import { ERROR_CODES, MESSAGE_END_REASONS, type ProtocolEvent } from './events';
import {
  type ChatForm,
  type ChatFormField,
  FORM_ERROR_KEY,
  FORM_FIELD_MAX_LENGTH,
  FORM_FIELD_NAME,
  FORM_NAME,
  FORM_PURPOSES,
  FORM_STATES,
  type FormFieldErrors,
  type FormResponse,
  MAX_FORM_DONE,
  MAX_FORM_FIELDS,
  MAX_FORM_HANDLE,
  MAX_FORM_LABEL,
  MAX_FORM_OPTION_VALUE,
  MAX_FORM_OPTIONS,
  MAX_FORMS,
  MAX_MESSAGE_FORMS,
  MIN_FORM_OPTIONS,
} from './forms';
import {
  HANDOFF_STATES,
  type HandoffResponse,
  type HandoffState,
  isHandoffLink,
  isHandoffLinkLabel,
  isHandoffLinkUrl,
  isHandoffMessage,
} from './handoff';
import {
  HISTORY_CURSOR_MAX,
  type HistoryMessage,
  type HistoryResponse,
  MAX_INSTANT,
  MAX_NOTICES,
} from './history';
import {
  isAvatarUrl,
  isPersonName,
  LIVE_CURSOR_MAX,
  type LiveResponse,
  MAX_LIVE_TEXT,
} from './live';
import { isReplyList } from './replies';
import { isToolUiData, MAX_TOOL_UI, TOOL_NAME } from './tool-ui';

/*
 * The browser's protocol check: the rules of ./schemas.ts (zod, for the server and tests), at a
 * fraction of the size in the widget bundle, and never more lenient but for `ai` (ADR-0045), whose
 * other values are dropped rather than refused. validate.test.ts checks it.
 * Each function returns a fresh object with the known fields only, or undefined.
 */

type Fields = Record<string, unknown>;

const record = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, min = 0, max = Number.POSITIVE_INFINITY): value is string =>
  typeof value === 'string' && value.length >= min && value.length <= max;
const integer = (value: unknown, min: number, max?: number): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= min &&
  !(max !== undefined && value > max);
const oneOf = <T extends string>(value: unknown, options: readonly T[]): value is T =>
  options.includes(value as T);
const handoffState = (value: unknown): value is HandoffState => oneOf(value, HANDOFF_STATES);
const formName = (value: unknown): value is string =>
  typeof value === 'string' && FORM_NAME.test(value);
const formHandle = (value: unknown): value is string => text(value, 1, MAX_FORM_HANDLE);
const fieldName = (value: unknown): value is string =>
  typeof value === 'string' && FORM_FIELD_NAME.test(value);
/** Form texts count characters (code points), as the server does: an emoji is one. */
const chars = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max * 2 &&
  [...value].length <= max;
const label = (value: unknown): value is string => chars(value, MAX_FORM_LABEL);

/** Each item mapped, or undefined when one is invalid, the count is off or a `key` field repeats. */
function listOf<T>(
  value: unknown,
  min: number,
  max: number,
  item: (value: unknown) => T | undefined,
  key?: keyof T & string,
): T[] | undefined {
  if (!Array.isArray(value) || value.length < min || value.length > max) return undefined;
  const items: T[] = [];
  for (const entry of value) {
    const parsed = item(entry);
    if (parsed === undefined) return undefined;
    items.push(parsed);
  }
  return !key || new Set(items.map((parsed) => parsed[key])).size === items.length
    ? items
    : undefined;
}

/*
 * Events and history are read by tables of fields: each field's parser returns what to keep (a
 * fresh copy of objects and lists) or undefined to refuse the whole value.
 */
type Parse = (value: unknown) => unknown;

/** Keeps a value that passes `test`, as it is. */
const is =
  (test: (value: unknown) => boolean): Parse =>
  (value) =>
    test(value) ? value : undefined;
const string = (min: number, max?: number): Parse => is((value) => text(value, min, max));
const among = (options: readonly string[]): Parse =>
  is((value) => options.includes(value as string));
const pattern = (regex: RegExp): Parse =>
  is((value) => typeof value === 'string' && regex.test(value));
const list =
  (item: Parse, min: number, max = Number.POSITIVE_INFINITY, unique?: string): Parse =>
  (value) =>
    listOf(value, min, max, item as (value: unknown) => Fields | undefined, unique);

/**
 * A fresh object with the fields that pass their parsers and no others, or undefined when one
 * doesn't pass. A field whose name ends in `?` may be missing (but not null); then it stays out. One
 * that ends in `~` also stays out when it doesn't pass.
 */
function shape(value: unknown, fields: Readonly<Record<string, Parse>>): Fields | undefined {
  if (!record(value)) return undefined;
  const parsed: Fields = {};
  for (const [key, parse] of Object.entries(fields)) {
    const name = key.replace(/[?~]/, '');
    if (name !== key && value[name] === undefined) continue;
    const kept = parse(value[name]);
    if (kept !== undefined) parsed[name] = kept;
    else if (!key.endsWith('~')) return undefined;
  }
  return parsed;
}
const object =
  (fields: Readonly<Record<string, Parse>>): Parse =>
  (value) =>
    shape(value, fields);

/** A message ID or a call ID. */
const id = string(1, 128);
/** A rating handle. */
const feedback = object({
  handle: string(1, 4096),
  key: pattern(/^[0-9a-f]{16,64}$/),
});
/** The mark of an answer generated by AI (ADR-0045). */
const ai = is((value) => value === true);
/** An absolute http(s) URL as the server sends it; stricter than a browser's lenient parsing. */
const httpUrl = is((value) => {
  if (typeof value !== 'string' || !/^https?:\/\/[^\s/?#]+[^\s]*$/i.test(value)) return false;
  // It starts with http(s)://, so a URL that parses has that protocol.
  try {
    return Boolean(new URL(value));
  } catch {
    return false;
  }
});
const CITATION = { index: is((value) => integer(value, 1)), title: string(1), 'url?': httpUrl };
/** A tool UI payload; `isToolUi` (./tool-ui.ts) for the server. */
const TOOL_UI = { callId: id, name: pattern(TOOL_NAME), data: is(isToolUiData) };
const replies: Parse = (value) => (isReplyList(value) ? [...value] : undefined);
const handoff = among(HANDOFF_STATES);
/** The site's words while nobody is available (ADR-0056), by the rules of ./handoff.ts. */
const WORDS = {
  'message?': is(isHandoffMessage),
  'link?': object({ url: is(isHandoffLinkUrl), label: is(isHandoffLinkLabel) }),
};
/** A card's fields, but its state and handle (ADR-0038). */
const APPROVAL = { callId: id, name: pattern(TOOL_NAME), summary: is(isApprovalSummary) };
const approvalHandle = string(1, MAX_APPROVAL_HANDLE);

/** Error parameters: up to 32-character keys, short texts and finite numbers. */
const params: Parse = (value) => {
  if (!record(value)) return undefined;
  const checked: Fields = {};
  for (const [key, item] of Object.entries(value)) {
    if (
      key.length > 32 ||
      !(text(item, 0, 200) || (typeof item === 'number' && Number.isFinite(item)))
    )
      return undefined;
    checked[key] = item;
  }
  return checked;
};

/** The fields of each event type, but `type`. */
const EVENTS: Readonly<Record<ProtocolEvent['type'], Readonly<Record<string, Parse>>>> = {
  'conversation.created': { resumeToken: string(1) },
  'user.ack': { messageId: id },
  'message.start': { messageId: id },
  reasoning: { messageId: id, state: among(['started', 'done']) },
  'text.delta': { messageId: id, delta: string(0) },
  citation: { messageId: id, ...CITATION },
  'tool.status': {
    messageId: id,
    callId: id,
    name: string(1, 64),
    state: among(['running', 'done', 'error']),
  },
  'tool.ui': { messageId: id, ...TOOL_UI },
  replies: { messageId: id, items: replies },
  handoff: { messageId: id, state: handoff, ...WORDS },
  'handoff.offer': { messageId: id, offered: is((value) => typeof value === 'boolean') },
  form: {
    messageId: id,
    callId: id,
    name: pattern(FORM_NAME),
    handle: string(1, MAX_FORM_HANDLE),
    purpose: among(FORM_PURPOSES),
  },
  'tool.approval': { messageId: id, ...APPROVAL, handle: approvalHandle },
  'message.end': {
    messageId: id,
    reason: among(MESSAGE_END_REASONS),
    'resumeToken?': string(1),
    'feedback?': feedback,
    'ai~': ai,
  },
  error: {
    code: among(ERROR_CODES),
    message: string(0, 500),
    'retryAfterMs?': is((value) => integer(value, 0)),
    'key?': string(0, 64),
    'params?': params,
  },
};

/** One field of a form's description; fields that don't belong to its type are dropped. */
function formFieldOf(value: unknown): ChatFormField | undefined {
  if (!record(value)) return undefined;
  const { name, type, required, placeholder, maxLength } = value;
  if (!fieldName(name) || !label(value['label']) || typeof required !== 'boolean') return undefined;
  const field = { name, label: value['label'], required };
  if (type === 'consent') return { ...field, type };
  if (type === 'select') {
    const options = listOf(
      value['options'],
      MIN_FORM_OPTIONS,
      MAX_FORM_OPTIONS,
      (option) =>
        record(option) && chars(option['value'], MAX_FORM_OPTION_VALUE) && label(option['label'])
          ? { value: option['value'], label: option['label'] }
          : undefined,
      'value',
    );
    return options ? { ...field, type, options } : undefined;
  }
  if (!oneOf(type, ['text', 'email', 'phone', 'textarea'] as const)) return undefined;
  if (placeholder !== undefined && !label(placeholder)) return undefined;
  if (
    maxLength !== undefined &&
    !(integer(maxLength, 1) && maxLength <= FORM_FIELD_MAX_LENGTH[type])
  ) {
    return undefined;
  }
  return {
    ...field,
    type,
    ...(placeholder === undefined ? {} : { placeholder }),
    ...(maxLength === undefined ? {} : { maxLength }),
  };
}

function formOf(value: unknown): ChatForm | undefined {
  if (!record(value) || !formName(value['name']) || !label(value['title'])) {
    return undefined;
  }
  const { submit, done } = value;
  if (submit !== undefined && !label(submit)) return undefined;
  if (done !== undefined && !chars(done, MAX_FORM_DONE)) return undefined;
  const fields = listOf(value['fields'], 1, MAX_FORM_FIELDS, formFieldOf, 'name');
  return fields
    ? {
        name: value['name'],
        title: value['title'],
        fields,
        ...(submit === undefined ? {} : { submit }),
        ...(done === undefined ? {} : { done }),
      }
    : undefined;
}

/** The `forms` of a bot's public configuration, or undefined when they break the protocol. */
export function parseForms(value: unknown): readonly ChatForm[] | undefined {
  return listOf(value, 1, MAX_FORMS, formOf, 'name');
}

/** The answer of `POST /handoff`, or undefined when it breaks the protocol. */
export function parseHandoffResponse(value: unknown): HandoffResponse | undefined {
  if (!record(value) || !handoffState(value['state'])) return undefined;
  const { state, form, message, link } = value;
  if (message !== undefined && !isHandoffMessage(message)) return undefined;
  if (link !== undefined && !isHandoffLink(link)) return undefined;
  const words = {
    ...(message === undefined ? {} : { message }),
    ...(link === undefined ? {} : { link: { url: link.url, label: link.label } }),
  };
  if (form === undefined) return { state, ...words };
  return state === 'requested' &&
    record(form) &&
    formName(form['name']) &&
    formHandle(form['handle']) &&
    oneOf(form['purpose'], ['handoff', 'message'] as const)
    ? {
        state,
        form: { name: form['name'], handle: form['handle'], purpose: form['purpose'] },
        ...words,
      }
    : undefined;
}

/** The answer of `POST /forms` when the form was sent, or undefined when it breaks the protocol. */
export function parseFormResponse(value: unknown): FormResponse | undefined {
  if (!record(value) || value['state'] !== 'sent') return undefined;
  const { handoff } = value;
  if (handoff === undefined) return { state: 'sent' };
  return handoffState(handoff) && handoff !== 'requested' ? { state: 'sent', handoff } : undefined;
}

/** `fields` of a refused `POST /forms`, or undefined when they break the protocol. */
export function parseFormFieldErrors(value: unknown): FormFieldErrors | undefined {
  if (!record(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > MAX_FORM_FIELDS) return undefined;
  const fields: Record<string, string> = {};
  for (const [name, key] of entries) {
    if (!fieldName(name) || typeof key !== 'string' || !FORM_ERROR_KEY.test(key)) return undefined;
    fields[name] = key;
  }
  return fields;
}

/** Whether a type is one of the protocol's events (`PROTOCOL_EVENT_TYPES`). */
export const isEventType = (type: string): type is ProtocolEvent['type'] =>
  Object.hasOwn(EVENTS, type);

/** A protocol event received over the wire, or undefined when it breaks the protocol. */
export function parseEvent(value: unknown): ProtocolEvent | undefined {
  const type = record(value) ? value['type'] : undefined;
  const fields =
    typeof type === 'string' && Object.hasOwn(EVENTS, type)
      ? shape(value, EVENTS[type as ProtocolEvent['type']])
      : undefined;
  return fields && ({ type, ...fields } as ProtocolEvent);
}

const HISTORY_MESSAGE = object({
  id: string(1, 256),
  role: among(['user', 'assistant']),
  text: string(0),
  citations: list(object(CITATION), 0),
  attachments: is((value) => integer(value, 0)),
  'feedback?': feedback,
  'ai~': ai,
  'replies?': replies,
  'ui?': list(object(TOOL_UI), 1, MAX_TOOL_UI, 'callId'),
  'handoff?': object({ state: handoff, ...WORDS }),
  'forms?': list(
    object({
      callId: id,
      name: pattern(FORM_NAME),
      purpose: among(FORM_PURPOSES),
      state: among(FORM_STATES),
      'handle?': string(1, MAX_FORM_HANDLE),
    }),
    1,
    MAX_MESSAGE_FORMS,
    'callId',
  ),
  'approval?': object({ ...APPROVAL, state: among(APPROVAL_STATES), 'handle?': approvalHandle }),
  // A person's message in a live chat (ADR-0044), and what happened in the chat after a message.
  'author?': among(['person']),
  'name?': is(isPersonName),
  'avatar?': is(isAvatarUrl),
  'notices?': list(
    object({
      state: among(['waiting', 'live', 'ended', 'missed']),
      at: is((value) => integer(value, 0, MAX_INSTANT)),
      'name?': is(isPersonName),
    }),
    1,
    MAX_NOTICES,
  ),
  // When the store wrote the message (ADR-0058).
  'at?': is((value) => integer(value, 1, MAX_INSTANT)),
});

/**
 * One history message. A person's is an answer with text only, and only it may have a name and a
 * picture: the fields kept are the five every message has, `author`, maybe `name` and `avatar`,
 * and the notices and time any message may have.
 */
const historyMessage: Parse = (value) => {
  const message = HISTORY_MESSAGE(value) as HistoryMessage | undefined;
  return message &&
    (message.author
      ? message.role === 'assistant' &&
        message.citations.length + message.attachments === 0 &&
        Object.keys(message).every((key) =>
          /^(id|role|text|citations|attachments|author|name|avatar|notices|at)$/.test(key),
        )
      : !('name' in message || 'avatar' in message))
    ? message
    : undefined;
};

/** The answer of `POST /history`, or undefined when it breaks the protocol. */
export function parseHistory(value: unknown): HistoryResponse | undefined {
  return shape(value, {
    messages: list(historyMessage, 0),
    'before?': string(1, HISTORY_CURSOR_MAX),
    'handoff?': object({ offered: is((value) => typeof value === 'boolean') }),
  }) as HistoryResponse | undefined;
}

/** The answer of `POST /live` (ADR-0044), or undefined when it breaks the protocol. */
export function parseLive(value: unknown): LiveResponse | undefined {
  return shape(value, {
    state: handoff,
    // Only a person's messages.
    messages: list((message) => {
      const parsed = historyMessage(message) as HistoryMessage | undefined;
      return parsed?.author && parsed.text.length <= MAX_LIVE_TEXT ? parsed : undefined;
    }, 0),
    'after?': string(1, LIVE_CURSOR_MAX),
    ...WORDS,
  }) as LiveResponse | undefined;
}

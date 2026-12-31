import type { TextKey } from '../i18n/texts';
import type { ApprovalState } from '../protocol/approval';
import type { ErrorCode, ProtocolEvent } from '../protocol/events';
import type { FormFieldErrors } from '../protocol/forms';
import { type HandoffState, isLiveHandoff } from '../protocol/handoff';
import type { LiveNotice } from '../protocol/history';
import { parseEvent, parseHistory, parseLive } from '../protocol/validate';
import { ChatClient, type OutgoingMessage, type Place, SessionRefused } from './chat-client';
import type { ChatConfig } from './config';
import { type ChatEvent, type ChatEventListener, eventListeners } from './events';
import type { PageOptions } from './page-options';
import { prepareFile } from './prepare-file';
import { canRecord, MicrophoneError, type Recording, startRecording } from './recorder';
import {
  activityFor,
  applyEvent,
  applyLive,
  changeForm,
  failStreaming,
  fromHistory,
  type Translate,
  translator,
} from './reducer';
import {
  type ChatState,
  canSend,
  handoffWaits,
  liveChat,
  type MessageForm,
  type PendingFile,
  type Rating,
  type SentFile,
} from './state';
import { browserStorage } from './storage';

/** What visitors can do in the chat; the same for every UI on top of the store. */
export interface ChatActions {
  /**
   * Sends the draft with the files that are ready, or `text` (a starter, or one of the latest
   * answer's `replies`) on its own.
   */
  send(text?: string): Promise<void>;
  setDraft(text: string): void;
  /** Uploads files for the next message, as many as the bot allows. */
  addFiles(files: readonly File[]): void;
  removeFile(key: string): void;
  startDictation(): Promise<void>;
  /** Stops the dictation and puts the transcript into the draft. */
  finishDictation(): Promise<void>;
  cancelDictation(): void;
  /** Deletes the conversation and starts with an empty chat. */
  newConversation(): Promise<void>;
  /**
   * Loads the page of older messages before those shown, while `state.earlier` is `more`, and
   * puts it above them.
   */
  loadEarlier(): Promise<void>;
  /**
   * Rates an answer by its message id: 👍, 👎, or null to take the rating back. After 👎 the chat
   * asks what went wrong (`state.commenting`); pass the answer as `comment` with the same rating.
   */
  rate(messageId: string, rating: Rating | null, comment?: string): Promise<void>;
  /**
   * Asks for a person (ADR-0030), for the latest answer: its `handoff` is `requested` while the
   * request runs, then the final state, or `requested` with a form to fill in under it first.
   * While nobody is available, the answer may get the site's `handoffMessage` and `handoffLink`
   * (ADR-0056). While the newest handoff form is open, it moves focus to that form's first field
   * and sends nothing. Does nothing before the first answer, while a request or that form is on
   * its way, or during a live chat. The server decides every press, whatever `handoffOffered` says.
   */
  handoff(): Promise<void>;
  /**
   * Sends the values of an open form by its `handle` (ADR-0031): text by field name, `true` or
   * `false` for a `consent`. The form is `submitting`, then `sent`, or `open` again with `errors`
   * per field or an `error`.
   */
  submitForm(handle: string, values: Readonly<Record<string, string | boolean>>): Promise<void>;
  /**
   * Answers a pending approval card by its `handle` (ADR-0038): approves the tool call, or
   * declines it. The card shows the answer at once, and the bot writes a new answer, as for a
   * message. Does nothing while a turn runs. A card the server no longer takes is `expired`.
   */
  approve(handle: string, approve: boolean): Promise<void>;
  /** Closes the question after 👎 without a comment. */
  dismissComment(): void;
  /** Moves keyboard focus to the message field, wherever focus is now. */
  focus(): void;
}

/**
 * Where the chat wants keyboard focus: the message field, the dictation's Done button, or the
 * first field of the form with this handle.
 */
export type FocusTarget = 'input' | 'dictation' | `form:${string}`;

export interface StartOptions {
  /** Settles when the page's identity is known; the first request waits for it. */
  readonly handshake?: Promise<void>;
}

export interface ChatStore {
  readonly config: ChatConfig;
  readonly actions: ChatActions;
  readonly t: Translate;
  subscribe(listener: () => void): () => void;
  getSnapshot(): ChatState;
  /** The state rendered on the server and while hydrating: always the initial one. */
  getServerSnapshot(): ChatState;
  /** Connects the chat: reads storage, signs in, loads the stored conversation. Idempotent. */
  start(options?: StartOptions): void;
  /**
   * Stops anything live: the turn being answered, uploads, a dictation and a live chat's reads.
   * `start()` may run again.
   */
  stop(): void;
  /** Signs the visitor in with a token from the site's backend, or out with null (ADR-0009). */
  identify(token: string | null): void;
  configure(page: PageOptions): void;
  /**
   * Switches the chat's language in place (ADR-0014, step 2): new texts and locale, while the
   * messages, the draft and an answer under way stay. Uses the texts of `config` when given (a
   * chat inside a page gets them from `getChatConfig`), else fetches them from the route. Resolves
   * false, keeping the current texts, when they can't be loaded or a later switch overtook it.
   */
  setLocale(locale: string, config?: ChatConfig): Promise<boolean>;
  /** The language the chat's texts are written in, for a document's `lang`; set by `setLocale`. */
  readonly language: string | undefined;
  /** The chat was hidden: the microphone goes off. */
  hide(): void;
  /**
   * Hands the human check's token to the session waiting for it, or null when the challenge
   * failed. Called by `HumanCheck`.
   */
  answerHumanCheck(token: string | null): void;
  /** `HumanCheck` registers while mounted; returns an unregister. */
  attachHumanCheck(): () => void;
  /** The microphone's loudness from 0 to 1 while recording. */
  level(): number | undefined;
  /**
   * Registers what takes focus for `target`. The listener focuses its element and returns whether
   * it could; a request nobody could take yet goes to the next listener. Returns an unsubscribe.
   */
  onFocus(target: FocusTarget, listener: FocusListener): () => void;
  /** Calls the listener with each chat event (ADR-0013); returns an unsubscribe. */
  onEvent(listener: ChatEventListener): () => void;
}

export interface Recorder {
  canRecord(): boolean;
  startRecording(maxSeconds: number): Promise<Recording>;
}

export interface ChatStoreOptions {
  /** Defaults to a client on `localStorage`. */
  readonly client?: ChatClient;
  readonly recorder?: Recorder;
  /** The page's greeting, starters and context from the start, so the server renders them. */
  readonly page?: PageOptions;
}

/** A message with a live chat's lines, as the history and the state both have them. */
type ChatNoticed = { readonly notices?: readonly Pick<LiveNotice, 'state'>[] | undefined };

/** How long a focus request waits for its element to appear, such as the field after a dictation. */
const FOCUS_WAIT_MS = 2_000;
/** How long after the last message the chat looks for a person who joined (ADR-0055, decision 8). */
const WATCH_MS = 10 * 60_000;

/**
 * Focuses its element and says whether it handled the request; false when the element is gone.
 * `explicit` is a request of the page or the visitor; otherwise the chat follows its own work
 * (an answer, a transcript) and must not take focus from the page around it.
 */
export type FocusListener = (explicit: boolean) => boolean;

/**
 * Where the chat wants focus next. A request stays pending until a listener for its target really
 * takes it: the message field comes back only after a dictation ends, and a listener whose element
 * has just unmounted must not swallow the request. Only the latest request is kept.
 */
export function focusRequests(): {
  focus(target: FocusTarget, explicit?: boolean): void;
  onFocus(target: FocusTarget, listener: FocusListener): () => void;
} {
  const listeners = new Map<FocusTarget, Set<FocusListener>>();
  let pending:
    | { readonly target: FocusTarget; readonly explicit: boolean; readonly at: number }
    | undefined;
  const deliver = (target: FocusTarget, explicit: boolean): boolean => {
    let taken = false;
    for (const listener of listeners.get(target) ?? []) taken = listener(explicit) || taken;
    return taken;
  };
  return {
    focus(target, explicit = false) {
      pending = deliver(target, explicit) ? undefined : { target, explicit, at: Date.now() };
    },
    onFocus(target, listener) {
      const mine = listeners.get(target) ?? new Set();
      listeners.set(target, mine.add(listener));
      // Only while it is fresh: an element that appears much later must not grab focus.
      const fresh = pending?.target === target && Date.now() - pending.at < FOCUS_WAIT_MS;
      if (fresh && listener(pending?.explicit ?? false)) pending = undefined;
      return () => mine.delete(listener);
    },
  };
}

/** As the server's limit for a rating's comment. */
const MAX_COMMENT = 500;

function revokePreviews(files: readonly { readonly previewUrl?: string | undefined }[]): void {
  for (const file of files) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
}

/** The chat's state and actions for one bot, without any UI (ADR-0011). */
export function createChatStore(
  initialConfig: ChatConfig,
  options: ChatStoreOptions = {},
): ChatStore {
  // Both change when the language switches in place; everything reads the current ones.
  let config = initialConfig;
  let t = translator(config.widget.texts);
  /**
   * The session waiting for the visitor to pass the human check, if any (ADR-0019). It is rejected
   * without a reason: the client shows its own text for any rejection (`error.humanCheck`).
   */
  let humanCheck: { resolve(token: string): void; reject(): void } | undefined;
  /** Mounted `HumanCheck` components; without one, the check can never be passed. */
  let checkers = 0;
  const requestHumanCheck = (): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      humanCheck?.reject();
      humanCheck = { resolve, reject };
      if (checkers === 0) {
        console.warn('[askdare] Render <HumanCheck />: this bot needs a human check to connect.');
      }
      set({ humanCheck: true });
    });
  const answerHumanCheck = (token: string | null): void => {
    const waiting = humanCheck;
    humanCheck = undefined;
    if (state.humanCheck) set({ humanCheck: false });
    if (token) waiting?.resolve(token);
    else waiting?.reject();
  };
  const client =
    options.client ??
    new ChatClient({
      basePath: config.basePath,
      botId: config.botId,
      locale: config.widget.locale,
      storage: browserStorage(),
      translate: (key, params) =>
        config.widget.texts[key] === undefined ? undefined : t(key as TextKey, params),
      ...(config.humanCheck ? { humanToken: requestHumanCheck } : {}),
    });
  const recorder = options.recorder ?? { canRecord, startRecording };
  const voice = config.voice;
  const allowed = config.attachments;

  const initial: ChatState = {
    phase: 'starting',
    busy: false,
    messages: [],
    earlier: 'none',
    draft: '',
    error: undefined,
    activity: null,
    files: [],
    dictation: 'idle',
    elapsed: 0,
    canDictate: false,
    page: options.page ?? {},
    ratings: {},
    commenting: undefined,
    humanCheck: false,
    handoffOffered: undefined,
  };
  let state = initial;
  const listeners = new Set<() => void>();
  const set = (change: Partial<ChatState>): void => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
    sync();
  };
  const events = eventListeners<ChatEvent>();
  const bot = config.botId;
  /** `ready` fires once per chat, not again when a sign-in reloads the conversation. */
  let announced = false;
  const announce = (): void => {
    if (announced) return;
    announced = true;
    events.emit({ type: 'ready', bot });
  };
  const { focus, onFocus } = focusRequests();
  const apply = (event: ProtocolEvent): void =>
    set({ messages: applyEvent(state.messages, event) });

  let localId = 0;
  const nextLocalId = (): string => `local_${++localId}`;

  /** How a request to `POST /live` went: `ended` is a `409`, the chat over before it arrived. */
  type LiveOutcome =
    | { readonly kind: 'sent' | 'ended' | 'dropped' }
    | { readonly kind: 'failed'; readonly error: string };

  /** The current run between start() and stop(); async work of an earlier run stops there. */
  let run: object | undefined;
  /** Signed in (or anonymous) for good: requests may go out. */
  let identityReady = false;
  /** The visible conversation is the one this browser should show. */
  let loaded = false;
  let identities = Promise.resolve();
  let history: AbortController | undefined;
  /** Loads the page of older messages, while `state.earlier` is `loading`. */
  let older: AbortController | undefined;
  /** The server's cursor to the page before the oldest shown; opaque, never in the state. */
  let before: string | undefined;
  /*
   * A live chat (ADR-0044) is read through `POST /live` while its state is `waiting` or `live` and
   * the page is visible: every 3 s, every 15 s after 20 reads in a row that brought nothing.
   */
  /** The next read's timer, while one is planned. */
  let reader: ReturnType<typeof setTimeout> | undefined;
  /** A read is under way: the next one is planned when it ends. */
  let reading = false;
  /** Reads in a row that brought nothing. */
  let quiet = 0;
  /*
   * Before any chat, for a bot whose conversations a person may join though nobody asked
   * (`liveJoin`, ADR-0055 decision 8), `POST /live` is read every `checkSeconds` while the page is
   * visible and no answer streams, for 10 minutes after the last message.
   */
  /** When the page last loaded the conversation, sent a message or received one. */
  let seen = 0;
  /** The server's cursor: the newest item the last read saw. Opaque, never in the state. */
  let cursor: string | undefined;
  /** Aborted, and replaced, when the chat stops or shows another conversation. */
  let live = new AbortController();
  /**
   * Stands for the conversation shown: another object once another one shows. `over` when its texts
   * must not go back to the field: a new one began, or a signed-in person left.
   */
  let conversation: { over?: boolean } = {};
  /** Whose conversation it is, as an opaque key; undefined while anonymous. */
  let user: string | undefined;
  /** Stands for the person here: another object once a signed-in one left. */
  let person = {};
  /**
   * Ties what the visitor does to them. An action that waits before it sends or shows something
   * asks whether they are still here: what a signed-in person did is never the next one's. An
   * anonymous visitor who signs in is still the same.
   */
  const present = (): (() => boolean) => {
    const who = person;
    return () => who === person;
  };
  /** Reads of a live chat in a row that found the sign-in lapsed. */
  let lapses = 0;
  /** Identity changes under way: what the visitor sends waits to learn whose it is. */
  let switching = 0;
  /** What the draft starts with since messages came back to it, unless the visitor changed it. */
  let returned = '';
  /** The visitor's last message on its way, while there is one. */
  let sending: Promise<void> | undefined;
  /** Per message on its way: lets the one that waits for it go. */
  const nexts = new Set<() => void>();
  /** The page or the chat goes away: a message arriving out of order is better than none. */
  const onLeave = (): void => {
    for (const next of nexts) next();
  };
  /**
   * Sends one message after the ones before it, delivered or not: the server's checks take
   * varying time, so two at once could reach the person in the wrong order. `next` lets the
   * following one go before this one is done.
   */
  const inOrder = async (send: (next: () => void) => Promise<void>): Promise<void> => {
    const earlier = sending;
    let next = (): void => {};
    const mine = new Promise<void>((resolve) => {
      next = resolve;
    });
    sending = mine;
    nexts.add(next);
    try {
      if (earlier) await earlier;
      await send(next);
    } finally {
      next();
      nexts.delete(next);
      if (sending === mine) sending = undefined;
    }
  };
  const endLive = (): void => {
    live.abort();
    live = new AbortController();
  };
  /**
   * One request to `POST /live`: a read, or with `text` the visitor's message to the person. Puts
   * in the state and the person's new messages, each a `message.received` for the page. `loaded`
   * is the read of a conversation that just loaded without its live chat's request in view: it
   * takes the state and the cursor, and replies only where they go on from the page shown, since
   * the others are older than the page. A message goes to the `place` it was written in. Resolves
   * to how the request went.
   */
  const talk = async (text?: string, loaded = false, place?: Place): Promise<LiveOutcome> => {
    const { signal } = live;
    // The language is for the bot's own check of the message (`onInput`).
    const locale = text === undefined ? undefined : config.widget.locale;
    const { status, body, error } = await client.post(
      '/live',
      { after: cursor, text, locale },
      // A message to the person arrives although the visitor leaves; a read has no use then.
      text === undefined ? signal : undefined,
      place,
    );
    const reply = error ? undefined : parseLive(body);
    // Another conversation shows, or the chat stopped: the answer isn't for this one, except that
    // a message didn't arrive.
    if (signal.aborted && (reply || text === undefined)) return { kind: 'dropped' };
    if (!reply) {
      // A read that failed counts as a quiet one, so a chat that can't be read backs off too.
      quiet += 1;
      if (status === 409) return { kind: 'ended' };
      return { kind: 'failed', error: error ?? t('error.connection') };
    }
    const shown = (id: string): boolean => state.messages.some((message) => message.id === id);
    // A person may have joined though nobody asked: the chat knows of no live chat yet.
    const watching =
      config.liveJoin !== undefined && !loaded && liveChat(state.messages) === undefined;
    const messages = applyLive(
      state.messages,
      loaded && !reply.messages.some((message) => shown(message.id))
        ? { ...reply, messages: [] }
        : reply,
      { watching },
    );
    const fresh = messages.length - state.messages.length;
    quiet = fresh > 0 || text !== undefined ? 0 : quiet + 1;
    if (fresh > 0) seen = Date.now();
    cursor = reply.after ?? cursor;
    // Read where it is set, so two reads that both learn of it read the offer once.
    const missed = liveChat(state.messages) === 'waiting' && reply.state === 'missed';
    set({ messages });
    if (missed && config.handoffUnavailable?.afterMissed) void offerAfterMissed(signal);
    for (let index = 0; index < fresh; index += 1) {
      events.emit({
        type: 'message.received',
        bot,
        outcome: 'completed',
        durationMs: 0,
        citations: 0,
        from: 'person',
      });
    }
    return { kind: 'sent' };
  };
  /**
   * After a live chat nobody joined, for a bot with `handoffUnavailable.afterMissed` (ADR-0056,
   * decision 4): the offer the server stored with the `missed` note, from the latest history page,
   * since `POST /live` carries no words. It goes in right after the message with the newest missed
   * line, once. A failed read, or a page without the offer yet, changes nothing: a reload shows it.
   */
  const offerAfterMissed = async (signal: AbortSignal): Promise<void> => {
    // The page of the conversation shown, as `POST /live` read it: another tab may have stored
    // its own since, and `loadHistory` would read that one and show it from then on.
    const { body, error } = await client.post('/history', {}, signal);
    const page = error ? undefined : parseHistory(body);
    if (!page || signal.aborted) return;
    const missedLine = (list: readonly ChatNoticed[]): number =>
      list.findLastIndex((message) => message.notices?.some((notice) => notice.state === 'missed'));
    const found = missedLine(page.messages);
    const entry = found === -1 ? undefined : page.messages[found + 1];
    const offered =
      entry?.role === 'assistant' &&
      entry.author === undefined &&
      entry.text === '' &&
      entry.handoff !== undefined &&
      !isLiveHandoff(entry.handoff.state);
    if (!entry || !offered) return;
    const { messages } = state;
    const at = missedLine(messages);
    if (at === -1 || messages.some((message) => message.id === entry.id)) return;
    set({
      messages: [...messages.slice(0, at + 1), fromHistory(entry), ...messages.slice(at + 1)],
    });
  };
  /** The last message the page knows: the newest time shown, or when it was last `seen`. */
  const lastMessage = (): number =>
    state.messages.reduce((latest, message) => Math.max(latest, message.at ?? 0), seen);
  /** Whether the chat looks for a person who joined though nobody asked, the ten minutes aside. */
  const looking = (): boolean =>
    config.liveJoin?.checkSeconds !== undefined &&
    run !== undefined &&
    loaded &&
    !state.busy &&
    liveChat(state.messages) === undefined &&
    client.hasConversation() &&
    !document.hidden;
  /** `shown`: the page showed again, which reads once before a chat, also after the ten minutes. */
  const poll = async (shown = false): Promise<void> => {
    reader = undefined;
    const late = Date.now() - lastMessage() >= WATCH_MS;
    if (liveChat(state.messages) === undefined && late && !shown) {
      sync();
      return;
    }
    reading = true;
    await talk();
    reading = false;
    // The page may renew the sign-in a moment late, so the first one says nothing.
    lapses = client.lapsed ? lapses + 1 : 0;
    if (lapses === 2) set({ error: t('error.signInExpired') });
    sync();
  };
  /**
   * Starts or stops the reads as the chat changes, one at a time. `now` reads at once, and
   * `shown` says it is for a page that shows again.
   */
  function sync(now = false, shown = false): void {
    const known = run !== undefined && liveChat(state.messages) !== undefined && !document.hidden;
    const before = !known && looking() && (shown || Date.now() - lastMessage() < WATCH_MS);
    const on = known || before;
    if (!on || now) {
      clearTimeout(reader);
      reader = undefined;
    }
    // Reads before a chat never slow down the reads of a chat once it is known.
    if (!known) quiet = 0;
    if (!on) return;
    const wait = now
      ? 0
      : known
        ? quiet < 20
          ? 3_000
          : 15_000
        : (config.liveJoin?.checkSeconds ?? 0) * 1_000;
    if (!reading) reader ??= setTimeout(() => void poll(now && shown), wait);
  }
  /** Another conversation shows: its older pages, and its live chat's cursor, are not this one's. */
  const forgetEarlier = (): void => {
    older?.abort();
    older = undefined;
    before = undefined;
    endLive();
    conversation = {};
    sending = undefined;
    cursor = undefined;
  };
  /** The turn being answered, aborted when the chat stops. */
  let turn: AbortController | undefined;
  /** Reports how the turn being answered ended; stop() calls it before anyone stops listening. */
  let endTurn: ((outcome: 'completed' | 'stopped' | 'failed') => void) | undefined;
  /**
   * Per rating key: what the server confirmed, and the latest request. Ratings of one answer go out
   * one at a time, so the server ends with the latest that succeeded and a failure rolls back to it.
   */
  const rated = new Map<
    string,
    { confirmed: Rating | undefined; latest: number; queue: Promise<unknown> }
  >();
  /** In-flight uploads by pending file key, cancelled when the file is removed. */
  const uploads = new Map<string, AbortController>();

  let recording: Recording | undefined;
  /** Set while the browser asks for the microphone, so a double click starts one recording. */
  let starting = false;
  /** Ends the dictation at maxSeconds; a timer, because animation frames stop in hidden frames. */
  let limit: ReturnType<typeof setTimeout> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;

  /** Stops a dictation and throws the audio away. */
  const discardRecording = (): void => {
    clearTimeout(limit);
    clearInterval(clock);
    recording?.cancel();
    recording = undefined;
    if (state.dictation !== 'idle') set({ dictation: 'idle' });
  };

  /** Restores the stored conversation (about 2 s upstream, so the chat shows a loading state). */
  const loadHistory = (): void => {
    history?.abort();
    if (!client.hasConversation()) {
      history = undefined;
      loaded = true;
      set({ phase: 'ready' });
      announce();
      return;
    }
    const controller = new AbortController();
    history = controller;
    set({ phase: 'loading' });
    client
      .loadHistory(controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        loaded = true;
        seen = Date.now();
        before = page.before;
        set({
          messages: page.messages.map(fromHistory),
          earlier: before ? 'more' : 'none',
          handoffOffered: page.handoff?.offered,
        });
        // A long live chat can push the answer that asked for a person off the latest page, and
        // its state with it: read it once (ADR-0044).
        if (config.handoff && before && !page.messages.some((message) => message.handoff)) {
          void talk(undefined, true);
        }
      })
      .catch((error: unknown) => {
        // A refused session says why (explained in development); anything else is generic.
        if (!controller.signal.aborted) {
          set({ error: error instanceof SessionRefused ? error.message : t('error.history') });
        }
      })
      .finally(() => {
        if (history !== controller) return;
        history = undefined;
        set({ phase: 'ready' });
        // Not when loading failed: a refused session can't take messages.
        if (loaded) announce();
      });
  };

  /**
   * After an answer was lost on the way: puts the latest turn in as the history has it, once its
   * answer is there. Only what follows the visitor's last message changes, so older pages and the
   * oldest message shown stay. The history's turn must be this one, not the one before: it starts
   * with the visitor's message, and its answer isn't the one shown before it.
   */
  const recover = async (signal: AbortSignal): Promise<boolean> => {
    try {
      const latest = await client.loadHistory(signal);
      const page = latest.messages;
      const { messages } = state;
      const after = (list: readonly { readonly role: string }[]): number =>
        list.findLastIndex((message) => message.role === 'user') + 1;
      const mine = after(messages);
      const theirs = after(page);
      const answer = page.at(-1);
      if (
        signal.aborted ||
        page[theirs - 1]?.text !== messages[mine - 1]?.text ||
        answer?.role !== 'assistant' ||
        answer.text === messages[mine - 2]?.text
      ) {
        return false;
      }
      set({
        messages: [
          ...messages.slice(0, mine),
          ...page.slice(theirs, -1).map(fromHistory),
          // Under the id it streamed with: the same element, announced once done, found by `end`.
          { ...fromHistory(answer), id: messages[mine]?.id ?? answer.id },
        ],
        // In place of the `handoff.offer` the lost answer would have ended with.
        handoffOffered: latest.handoff?.offered,
      });
      return true;
    } catch {
      return false;
    }
  };

  const onVisibility = (): void => {
    // Never keep the microphone on in a chat the visitor can't see.
    if (document.visibilityState === 'hidden') discardRecording();
    // A live chat isn't read while the page is hidden, and is read at once when it shows again.
    sync(true, true);
  };

  const cancelUploads = (keys: Iterable<string>): void => {
    for (const key of [...keys]) {
      uploads.get(key)?.abort();
      uploads.delete(key);
    }
  };

  const attach = async (file: File): Promise<void> => {
    if (!allowed) return;
    const key = nextLocalId();
    const update = (change: Partial<PendingFile>): void =>
      set({ files: state.files.map((item) => (item.key === key ? { ...item, ...change } : item)) });
    const controller = new AbortController();
    uploads.set(key, controller);
    set({ files: [...state.files, { key, name: file.name, status: 'uploading' }] });
    const fail = (error: string): void => {
      uploads.delete(key);
      if (!controller.signal.aborted) update({ status: 'error', error });
    };
    let prepared: Awaited<ReturnType<typeof prepareFile>>;
    try {
      prepared = await prepareFile(file, allowed);
    } catch {
      fail(t('attachment.unsupported'));
      return;
    }
    if (prepared.blob.size > allowed.maxBytes) {
      fail(t('attachment.tooLarge', { size: `${Math.floor(allowed.maxBytes / 100_000) / 10} MB` }));
      return;
    }
    if (controller.signal.aborted) return;
    const previewUrl = prepared.kind === 'image' ? URL.createObjectURL(prepared.blob) : undefined;
    update({ name: prepared.name, kind: prepared.kind, previewUrl });
    const result = await client.upload(prepared.blob, prepared.name, controller.signal);
    uploads.delete(key);
    if (controller.signal.aborted) {
      // Removed while uploading: the preview may not have reached the rendered list yet.
      revokePreviews([{ previewUrl }]);
      return;
    }
    update(
      result.ok
        ? { status: 'ready', handle: result.file.id, name: result.file.name }
        : { status: 'error', error: result.message },
    );
  };

  /**
   * Runs one turn: the visitor's message, or their answer to a card, and the answer to it. Resolves
   * to the error when the turn failed before an answer started.
   */
  const converse = async (
    message: OutgoingMessage,
  ): Promise<{ readonly code: ErrorCode; readonly key?: string | undefined } | undefined> => {
    const controller = new AbortController();
    turn = controller;
    const begun = Date.now();
    let failed: { readonly code: ErrorCode; readonly key?: string | undefined } | undefined;
    let answer: string | undefined;
    /**
     * The server refused the turn because a person is asked or writing in a live chat this tab
     * didn't know of (ADR-0044): the message goes to them instead, so the turn didn't fail.
     */
    const handedOver = (): boolean => failed?.code === 'live_chat' && answer === undefined;
    const end = (outcome: 'completed' | 'stopped' | 'failed'): void => {
      if (endTurn !== end) return;
      endTurn = undefined;
      if (handedOver()) return;
      const received = state.messages.find((item) => item.id === answer);
      events.emit({
        type: 'message.received',
        bot,
        outcome,
        durationMs: Date.now() - begun,
        citations: received?.citations.length ?? 0,
      });
    };
    endTurn = end;
    const fail = (problem: {
      readonly code: ErrorCode;
      readonly message: string;
      readonly key?: string | undefined;
    }): void => {
      failed = problem;
      if (handedOver()) return;
      events.emit({ type: 'error', bot, code: problem.code });
      set({ error: problem.message, messages: failStreaming(state.messages) });
    };
    const lost = await client.send(
      message,
      (event) => {
        const next = activityFor(event, t);
        if (next !== undefined) set({ activity: next });
        if (event.type === 'message.start') {
          answer = event.messageId;
          // A card still waiting when the next answer starts was not approved: the server answered
          // it so (ADR-0038).
          set({
            messages: state.messages.map((item) =>
              item.approval?.state === 'pending'
                ? { ...item, approval: { ...item.approval, state: 'expired' } }
                : item,
            ),
          });
        }
        if (event.type === 'error') fail(event);
        else if (event.type === 'handoff.offer') set({ handoffOffered: event.offered });
        else apply(event);
      },
      controller.signal,
      // Quietly, in the status, until the answer goes on.
      (reconnecting) => set({ activity: reconnecting ? t('status.reconnecting') : null }),
    );
    // The answer couldn't be resumed: the history has it once it is done.
    if (lost && !(await recover(controller.signal)) && !controller.signal.aborted) fail(lost);
    if (turn === controller) turn = undefined;
    seen = Date.now();
    end(failed ? 'failed' : controller.signal.aborted ? 'stopped' : 'completed');
    if (controller.signal.aborted) {
      // The chat stopped mid-answer: nothing streams into it any more.
      set({ activity: null, busy: false, messages: failStreaming(state.messages) });
      return;
    }
    set({ activity: null, busy: false });
    focus('input');
    return answer ? undefined : failed;
  };

  // Signed in, out or as someone else: shows that person's conversation, if any. Nothing of the
  // previous one goes on: an answer still streaming is finished by the server and never resumed.
  client.onPerson = () => {
    endTurn?.('stopped');
    turn?.abort();
    turn = undefined;
    loaded = false;
    if (user) conversation.over = true;
    forgetEarlier();
    // What a signed-in person typed, said or attached is theirs alone. An anonymous visitor who
    // signs in keeps it, as they keep the conversation.
    if (user) {
      discardRecording();
      cancelUploads(uploads.keys());
      revokePreviews(state.files);
      person = {};
      set({ draft: '', files: [] });
    }
    ({ user } = client);
    set({
      messages: [],
      earlier: 'none',
      error: undefined,
      commenting: undefined,
      activity: null,
      busy: false,
      handoffOffered: undefined,
    });
    if (identityReady && run) loadHistory();
  };

  const actions: ChatActions = {
    async send(picked) {
      // Until it is known whose conversation this is, the text stays in the field.
      if (state.phase === 'ready' && (switching > 0 || client.unsettled)) {
        const here = present();
        await identities;
        const problem = await client.settle();
        if (!here()) return;
        if (problem) {
          set({ error: problem.message });
          return;
        }
      }
      const text = (picked ?? state.draft).trim();
      if (
        picked === undefined
          ? !canSend(state)
          : state.phase !== 'ready' || state.busy || text === ''
      ) {
        return;
      }
      // While a person is asked or writing, the message goes to them, with no turn (ADR-0044).
      const toTeam = liveChat(state.messages) !== undefined;
      // A picked text goes on its own: the files and the draft wait for the visitor's own message.
      // Files never go to a person: they stay for the bot.
      const ready =
        picked === undefined && !toTeam
          ? state.files.filter((file) => file.status === 'ready')
          : [];
      const files: SentFile[] = ready.flatMap(({ name, kind, previewUrl }) =>
        kind ? [{ name, kind, previewUrl }] : [],
      );
      const handles = ready.flatMap((file) => (file.handle ? [file.handle] : []));
      const latest = state.messages.at(-1);
      const source =
        picked === undefined
          ? 'typed'
          : latest?.role === 'assistant' && latest.replies?.includes(text)
            ? 'reply'
            : 'starter';
      if (picked === undefined && !toTeam)
        revokePreviews(state.files.filter((file) => file.status !== 'ready'));
      const id = nextLocalId();
      const mine = conversation;
      const author = present();
      const { place } = client;
      seen = Date.now();
      if (picked === undefined) returned = '';
      set({
        ...(picked === undefined ? { draft: '', ...(toTeam ? {} : { files: [] }) } : {}),
        error: undefined,
        busy: !toTeam,
        messages: [
          ...state.messages,
          {
            id,
            role: 'user',
            text,
            citations: [],
            attachments: files.length,
            files,
            status: 'done',
            at: Date.now(),
          },
        ],
      });
      events.emit({
        type: 'message.sent',
        bot,
        length: [...text].length,
        attachments: files.length,
        source,
      });
      /**
       * Nothing was stored: the message leaves the list and goes back to the field, before what
       * the visitor typed meanwhile and after the messages that came back before it. Never
       * after a new conversation began or a signed-in person left.
       */
      const takeBack = (error: string, back: readonly PendingFile[] = []): void => {
        if (mine.over || !author()) return;
        const { draft } = state;
        const earlier = returned && `${draft}\n`.startsWith(`${returned}\n`) ? returned : '';
        const typed = earlier ? draft.slice(earlier.length + 1) : draft;
        returned = earlier ? `${earlier}\n${text}` : text;
        set({
          error,
          messages: state.messages.filter((message) => message.id !== id),
          files: [...back, ...state.files],
          draft: typed ? `${returned}\n${typed}` : returned,
        });
      };
      const toBot = async (attachments: readonly string[]) => {
        const failed = await converse({
          text,
          attachments,
          context: config.pageContext ? state.page.context : undefined,
        });
        // Refused before anything went out: the files go back too.
        if (failed?.key === 'error.signInExpired') takeBack(t(failed.key), ready);
        return failed;
      };
      await inOrder(async (next) => {
        if (mine !== conversation) {
          takeBack(t('error.connection'));
          return;
        }
        if (!toTeam) {
          // The bot may just have answered an earlier message whose live chat ended.
          if (!state.busy) set({ busy: true });
          // The server may know of a live chat the chat didn't (another tab opened it, or its
          // request is on an older page): the message goes to the person after all.
          if ((await toBot(handles))?.code !== 'live_chat' || mine !== conversation) return;
        }
        // A request that may never settle holds the others back for 15 s: most checks take less.
        let late = false;
        const timer = setTimeout(() => {
          late = true;
          next();
        }, 15_000);
        const outcome = await talk(text, false, place);
        clearTimeout(timer);
        if (outcome.kind === 'failed') takeBack(outcome.error);
        if (outcome.kind !== 'ended') return;
        // The chat ended before the message reached the person: the chat shows how, and the bot
        // answers the message instead. Not when it was the bot that sent it here, nobody is there
        // to read the answer, or later messages went ahead: the visitor sends it once more.
        const here = (): boolean => run !== undefined && mine === conversation;
        if (toTeam && !late && here()) {
          await talk();
          if (here()) {
            set({ busy: true });
            await toBot([]);
            return;
          }
        }
        takeBack(t('handoff.ended'));
      });
    },

    setDraft(text) {
      set({ draft: text });
    },

    addFiles(files) {
      if (!allowed || files.length === 0) return;
      const room = allowed.maxPerMessage - state.files.length;
      if (files.length > room) {
        set({ error: t('attachment.tooMany', { count: allowed.maxPerMessage }) });
      }
      for (const file of files.slice(0, Math.max(0, room))) void attach(file);
    },

    removeFile(key) {
      cancelUploads([key]);
      revokePreviews(state.files.filter((item) => item.key === key));
      set({ files: state.files.filter((item) => item.key !== key) });
    },

    async startDictation() {
      // Not while the last dictation is still being transcribed: its result would end this one.
      if (!voice || recording || starting || state.dictation !== 'idle') return;
      set({ error: undefined });
      starting = true;
      const here = present();
      let started: Recording;
      try {
        started = await recorder.startRecording(voice.maxSeconds);
      } catch (error) {
        set({
          error: t(`microphone.${error instanceof MicrophoneError ? error.reason : 'failed'}`),
        });
        return;
      } finally {
        starting = false;
      }
      // Stopped, or someone else is here, since the browser asked for the microphone.
      if (!run || !here()) {
        started.cancel();
        return;
      }
      recording = started;
      set({ elapsed: 0, dictation: 'recording' });
      focus('dictation');
      limit = setTimeout(() => void actions.finishDictation(), voice.maxSeconds * 1000);
      const begun = Date.now();
      clock = setInterval(() => {
        const elapsed = Math.min(voice.maxSeconds, Math.floor((Date.now() - begun) / 1000));
        if (elapsed !== state.elapsed) set({ elapsed });
      }, 250);
    },

    async finishDictation() {
      const current = recording;
      if (!current) return;
      recording = undefined;
      clearTimeout(limit);
      clearInterval(clock);
      set({ dictation: 'transcribing' });
      const here = present();
      const audio = await current.stop();
      if (!here()) return;
      if (audio.size < 1_000) {
        set({ dictation: 'idle', error: t('dictation.empty') });
        return;
      }
      const languages = [...navigator.languages.slice(0, 2), config.widget.locale];
      const result = await client.transcribe(audio, languages);
      if (!here()) return;
      set({ dictation: 'idle' });
      if (!result.ok) {
        set({ error: result.message });
      } else if (result.text) {
        // Into the field, not sent: the visitor checks the transcript first.
        const draft = state.draft;
        set({ draft: draft.trim() ? `${draft.trimEnd()} ${result.text}` : result.text });
      }
      focus('input');
    },

    cancelDictation() {
      discardRecording();
      focus('input');
    },

    async newConversation() {
      set({ busy: true });
      // What is on its way belongs to the old one from here on.
      conversation.over = true;
      forgetEarlier();
      const mine = conversation;
      await client.deleteConversation().catch(() => undefined);
      // Someone signed in or out meanwhile: their conversation shows, not this one.
      if (mine !== conversation) return;
      revokePreviews(state.messages.flatMap((message) => message.files ?? []));
      cancelUploads(uploads.keys());
      revokePreviews(state.files);
      forgetEarlier();
      set({
        files: [],
        messages: [],
        earlier: 'none',
        error: undefined,
        busy: false,
        commenting: undefined,
        handoffOffered: undefined,
      });
      events.emit({ type: 'conversation.reset', bot });
      focus('input');
    },

    async rate(messageId, rating, comment) {
      const feedback = state.messages.find((message) => message.id === messageId)?.feedback;
      if (!feedback) return;
      const { key } = feedback;
      const before = state.ratings[key];
      const text = comment?.trim().slice(0, MAX_COMMENT);
      const commented = rating === 'down' && Boolean(text);
      const ratings = (value: Rating | null | undefined): ChatState['ratings'] => {
        const { [key]: _previous, ...others } = state.ratings;
        return value ? { ...others, [key]: value } : others;
      };
      const entry = rated.get(key) ?? { confirmed: before, latest: 0, queue: Promise.resolve() };
      rated.set(key, entry);
      const request = ++entry.latest;
      // Shown at once; taken back if the server refuses it.
      set({
        ratings: ratings(rating),
        error: undefined,
        // A fresh 👎 asks what went wrong, and the question stays open until its comment is sent;
        // any other rating ends it.
        commenting: commented || (rating === 'down' && before !== 'down') ? messageId : undefined,
      });
      const here = present();
      const sent = entry.queue.then(() =>
        here() ? client.rate(feedback.handle, rating, rating === null ? undefined : text) : '',
      );
      entry.queue = sent;
      const problem = await sent;
      if (!here()) return;
      if (!problem) {
        entry.confirmed = rating ?? undefined;
        client.rememberRating(key, rating);
        events.emit({ type: 'feedback', bot, rating, commented });
      }
      // A later rating of the same answer decides what the chat shows.
      if (entry.latest !== request) return;
      if (problem) {
        // A comment that didn't go out stays in its form, so the visitor can send it again.
        set({
          ratings: ratings(entry.confirmed),
          error: problem,
          ...(commented ? {} : { commenting: undefined }),
        });
      } else if (commented && state.commenting === messageId) {
        set({ commenting: undefined });
      }
    },

    async loadEarlier() {
      const cursor = before;
      if (!cursor || state.earlier !== 'more') return;
      const controller = new AbortController();
      older = controller;
      // Only the chat's own earlier failure goes: an error the visitor hasn't acted on stays.
      if (state.error === t('error.earlier')) set({ error: undefined });
      set({ earlier: 'loading' });
      let next: Partial<ChatState>;
      let after: string | undefined = cursor;
      try {
        const page = await client.loadHistory(controller.signal, cursor);
        after = page.before;
        // Pages are whole turns, so the older one goes above without merging.
        next = { messages: [...page.messages.map(fromHistory), ...state.messages] };
      } catch (error) {
        // A refused cursor (expired, say) can't work again, and a gone conversation has no pages.
        const cause = error instanceof Error ? error.cause : undefined;
        if (cause === 400 || cause === 404) after = undefined;
        next = {
          error:
            cause === 404
              ? t('error.conversationGone')
              : error instanceof SessionRefused
                ? error.message
                : t('error.earlier'),
        };
      }
      // Stopped, or another conversation shows now: nothing of this one goes in.
      if (older !== controller) return;
      older = undefined;
      before = after;
      set({ ...next, earlier: after ? 'more' : 'none' });
    },

    async handoff() {
      // Not while a person is asked or writing.
      if (state.phase !== 'ready' || liveChat(state.messages)) return;
      const waits = handoffWaits(state.messages);
      // The handoff's form is still open: the visitor goes back to it, and nothing is asked again
      // (ADR-0056, decision 2). Nothing either while it, or a request, is on its way.
      if (waits !== true && waits?.state === 'open') focus(`form:${waits.handle}`, true);
      const answer = state.messages.findLast((message) => message.role === 'assistant');
      if (waits || !answer) return;
      const messageId = answer.id;
      apply({ type: 'handoff', messageId, state: 'requested' });
      set({ error: undefined });
      const here = present();
      // Only a bot with `handoff.unavailable` gets the language, for its check, words and form.
      const { body, error } = await client.post('/handoff', {
        locale: config.handoffUnavailable && config.widget.locale,
      });
      if (!here()) return;
      // Checked as the stream's own events would be, the site's words included.
      const reply = body as { form?: object } | undefined;
      const final = error ? undefined : parseEvent({ ...reply, type: 'handoff', messageId });
      const form =
        reply?.form &&
        parseEvent({ ...reply.form, type: 'form', messageId, callId: nextLocalId() });
      if (final && (form || !reply?.form)) {
        apply(final);
        if (form) apply(form);
      } else {
        // Back to what the answer showed before (undefined: nothing), its words included.
        apply({
          type: 'handoff',
          messageId,
          state: answer.handoff as HandoffState,
          message: answer.handoffMessage,
          link: answer.handoffLink,
        });
        set({ error: error ?? t('error.upstream_error') });
      }
    },

    async submitForm(handle, values) {
      const message = state.messages.find((item) =>
        item.forms?.some((form) => form.handle === handle && form.state === 'open'),
      );
      if (!message) return;
      const update = (change: Partial<MessageForm>): void =>
        set({ messages: changeForm(state.messages, handle, change) });
      update({ state: 'submitting', errors: undefined, error: undefined });
      const { status, body, error } = await client.post('/forms', { form: handle, values });
      const reply = body as
        | { state?: unknown; handoff?: unknown; error?: { fields?: FormFieldErrors } }
        | undefined;
      if (!error && reply?.state === 'sent') {
        update({ state: 'sent' });
        // A handoff's form: the handoff's final state.
        const handoff = parseEvent({
          type: 'handoff',
          messageId: message.id,
          state: reply.handoff,
        });
        if (handoff) apply(handoff);
        return;
      }
      // Error keys by field name; the chat looks them up with `t` and shows them as plain text.
      const errors = reply?.error?.fields;
      // Sent before (409), or a handle the server no longer takes (404): it can't go out again.
      update(
        status === 409
          ? { state: 'sent' }
          : status === 404
            ? { state: 'expired' }
            : typeof errors === 'object'
              ? { state: 'open', errors }
              : { state: 'open', error: error ?? t('error.upstream_error') },
      );
    },

    async approve(handle, approve) {
      const message = state.messages.find((item) => item.approval?.handle === handle);
      const card = message?.approval;
      if (!message || card?.state !== 'pending' || state.phase !== 'ready' || state.busy) return;
      const mark = (to: ApprovalState): void =>
        set({
          messages: state.messages.map((item) =>
            item.id === message.id ? { ...item, approval: { ...card, state: to } } : item,
          ),
        });
      mark(approve ? 'approved' : 'declined');
      set({ error: undefined, busy: true });
      const failed = await converse({ text: '', approval: { handle, approve } });
      // Refused before the answer started: gone (404), or still waiting. One answered before (409)
      // keeps what this visitor chose.
      if (failed?.code === 'not_found') mark('expired');
      else if (failed && failed.key !== 'error.approvalAnswered') mark('pending');
    },

    dismissComment() {
      if (state.commenting !== undefined) set({ commenting: undefined });
    },

    focus() {
      focus('input', true);
    },
  };

  /** Counts language switches, so only the latest one applies. */
  let switches = 0;
  let language: string | undefined;

  return {
    get config() {
      return config;
    },
    actions,
    get t() {
      return t;
    },
    get language() {
      return language;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
    getServerSnapshot: () => initial,

    start(startOptions = {}) {
      if (run) return;
      const current = {};
      run = current;
      set({
        ratings: client.ratings(),
        canDictate: voice !== undefined && recorder.canRecord(),
        // The stored conversation shows as loading from the first paint.
        ...(state.phase === 'starting' && client.hasConversation()
          ? { phase: 'loading' as const }
          : {}),
      });
      document.addEventListener('visibilitychange', onVisibility);
      document.defaultView?.addEventListener('pagehide', onLeave);
      // The first request waits for the page's identity, so a signed-in visitor gets theirs.
      void (startOptions.handshake ?? Promise.resolve())
        // A handshake that fails is like none: the chat starts without the page's identity.
        .then(
          () => identities,
          () => identities,
        )
        .finally(() => {
          if (run !== current) return;
          identityReady = true;
          if (!loaded) loadHistory();
          else {
            if (state.phase !== 'ready') set({ phase: 'ready' });
            announce();
          }
        });
    },

    stop() {
      if (!run) return;
      run = undefined;
      document.removeEventListener('visibilitychange', onVisibility);
      document.defaultView?.removeEventListener('pagehide', onLeave);
      onLeave();
      history?.abort();
      history = undefined;
      // The cursor stays: the same page can load after start().
      older?.abort();
      older = undefined;
      if (state.earlier === 'loading') set({ earlier: 'more' });
      endTurn?.('stopped');
      turn?.abort();
      turn = undefined;
      endLive();
      sync();
      discardRecording();
      // A session waiting for the human check gives up; the next request asks again.
      answerHumanCheck(null);
      // Uploads still running stop with their files; files already uploaded stay for the next run.
      if (uploads.size > 0) {
        cancelUploads(uploads.keys());
        set({ files: state.files.filter((file) => file.status !== 'uploading') });
      }
    },

    identify(token) {
      switching += 1;
      identities = identities.then(async () => {
        await client.identify(token);
        switching -= 1;
        // The same person's next token: the chat goes on where it stopped.
        if (client.lapsed || client.unsettled || state.error !== t('error.signInExpired')) return;
        set({ error: undefined });
        if (run && !loaded) loadHistory();
        sync(true);
      });
    },

    configure(page) {
      set({ page });
    },

    async setLocale(locale, next) {
      const id = ++switches;
      const fetched = next
        ? { widget: next.widget, language: undefined, forms: next.forms }
        : await client.fetchWidget(locale);
      if (id !== switches || fetched === undefined) return false;
      const { widget, forms } = fetched;
      language = fetched.language;
      // Only what depends on the language; the look and the rest stay as they are.
      const { title, greeting, placeholder, launcherLabel, texts } = widget;
      config = {
        ...config,
        widget: {
          ...config.widget,
          locale: widget.locale,
          title,
          greeting,
          placeholder,
          launcherLabel,
          texts,
        },
        // Open forms follow the language with the rest of the chat.
        ...(forms ? { forms } : {}),
      };
      t = translator(texts);
      client.setLocale(widget.locale);
      // A new snapshot, so every part of the chat renders the new texts.
      set({});
      return true;
    },

    hide() {
      discardRecording();
    },

    answerHumanCheck,

    attachHumanCheck() {
      checkers += 1;
      return () => {
        checkers -= 1;
      };
    },

    level: () => recording?.level(),

    onFocus,

    onEvent: (listener: ChatEventListener) => events.on('*', listener),
  };
}

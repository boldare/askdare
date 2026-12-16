import { AbstractAgent, type BaseEvent, type Message, type RunAgentInput } from '@ag-ui/client';
import type { ChatConfig } from '@boldare/askdare/next';
import { readFormReply, readHandoffReply } from '@boldare/askdare-client';
import { Observable } from 'rxjs';
import { type Core, createCore, historyError, textFor } from './core';
import { historyMessages } from './history';
import { restore } from './restore';
import { runTurn } from './turn';
import type { AskdareAgentOptions, AskdareFormResult, AskdareHandoffResult } from './types';

type Run = ReturnType<AbstractAgent['run']>;

// Kept beside the agent rather than in fields: `clone()` copies only AbstractAgent's own fields.
const cores = new WeakMap<AbstractAgent, Core>();
const stops = new WeakMap<AbstractAgent, Set<() => void>>();

function coreOf(agent: AbstractAgent): Core {
  const core = cores.get(agent);
  if (!core) throw new TypeError('[askdare] Not an AskdareAgent made with new or clone().');
  return core;
}

/** Runs `work` as an `Observable` that a stop or an unsubscribe ends with no further event. */
function stoppable(
  agent: AbstractAgent,
  work: (emit: (event: BaseEvent) => void, signal: AbortSignal) => Promise<void>,
): Run {
  return new Observable<BaseEvent>((subscriber) => {
    const controller = new AbortController();
    let running = stops.get(agent);
    if (!running) {
      running = new Set();
      stops.set(agent, running);
    }
    const stop = (): void => {
      controller.abort();
      subscriber.complete();
    };
    running.add(stop);
    work((event) => {
      if (!controller.signal.aborted) subscriber.next(event);
    }, controller.signal).then(
      () => subscriber.complete(),
      (error: unknown) => subscriber.error(error),
    );
    return () => {
      running.delete(stop);
      controller.abort();
    };
  });
}

/**
 * askdare's backend behind AG-UI clients such as assistant-ui and CopilotKit (ADR-0043): pass what
 * `getChatConfig` returns. It runs in the browser. Each run sends only the visitor's newest
 * message or their answer to an approval interrupt, and askdare's events arrive as AG-UI events.
 * Same origin only. Touches no browser global until used.
 */
export class AskdareAgent extends AbstractAgent {
  constructor(options: AskdareAgentOptions) {
    const {
      config: _config,
      storage: _storage,
      humanToken: _human,
      fetch: _fetch,
      ...agent
    } = options;
    const core = createCore(options);
    super(agent);
    cores.set(this, core);
  }

  run(input: RunAgentInput): Run {
    const core = coreOf(this);
    const pending = this.pendingInterrupts;
    return stoppable(this, (emit, signal) => runTurn({ core, input, pending, emit, signal }));
  }

  /** Restores the stored conversation for `connectAgent()`, with the interrupt of a waiting card. */
  protected override connect(input: RunAgentInput): Run {
    const core = coreOf(this);
    return stoppable(this, (emit, signal) => restore(core, input, emit, signal));
  }

  /** Stops this agent's runs: their requests and uploads are aborted. */
  override abortRun(): void {
    for (const stop of stops.get(this) ?? []) stop();
    super.abortRun();
  }

  /** A copy on the same conversation, thread and record of sent messages. */
  override clone(): AskdareAgent {
    const clone: AskdareAgent = super.clone();
    cores.set(clone, coreOf(this));
    return clone;
  }

  /**
   * A page of the stored conversation as AG-UI messages, the way `connectAgent()` restores it: the
   * latest, or with `before` the page before the one that gave it. Rejects with an `Error` whose
   * message is the text to show.
   */
  async loadHistory(
    options: { readonly before?: string; readonly signal?: AbortSignal } = {},
  ): Promise<{ messages: Message[]; before?: string }> {
    const core = coreOf(this);
    try {
      const page = await core.client.loadHistory(options.signal, options.before);
      for (const message of page.messages) {
        if (message.role === 'user') core.sent.add(message.id);
      }
      return {
        messages: historyMessages(page.messages),
        ...(page.before ? { before: page.before } : {}),
      };
    } catch (error) {
      throw new Error(historyError(core, error).message, { cause: error });
    }
  }

  /**
   * Rates an answer by its `RUN_FINISHED.result.feedback.handle`, and null takes the rating back.
   * Resolves to the error to show, or undefined. Nothing is kept in storage: to show a rating again
   * after a reload, keep it by `feedback.key`.
   */
  rate(
    handle: string,
    rating: 'up' | 'down' | null,
    comment?: string,
  ): Promise<string | undefined> {
    return coreOf(this).client.rate(handle, rating, comment);
  }

  /** Sends a form's values by its handle: text by field name, `true` or `false` for a consent. */
  async submitForm(
    handle: string,
    values: Readonly<Record<string, string | boolean>>,
  ): Promise<AskdareFormResult> {
    const core = coreOf(this);
    const reply = await core.client.post('/forms', { form: handle, values });
    return readFormReply(reply, textFor(core, 'error.upstream_error'));
  }

  /** Asks for a person, as the chat's "Talk to a person" button does. */
  async handoff(): Promise<AskdareHandoffResult> {
    const core = coreOf(this);
    const reply = await core.client.post('/handoff');
    // The form has no call: an ID of its own, for the app's UI.
    core.handoffs += 1;
    return readHandoffReply(
      reply,
      `handoff-${core.handoffs}`,
      textFor(core, 'error.upstream_error'),
    );
  }

  /**
   * Signs the visitor in with a token from the app's backend, or out with null. Resolves to true
   * when the stored conversation is gone from this browser: clear the messages then.
   */
  identify(token: string | null): Promise<boolean> {
    return coreOf(this).client.identify(token);
  }

  /**
   * Switches the language of answers and errors. Resolves to the widget's texts and forms in it,
   * or undefined when they can't be loaded or a later switch overtook this one.
   */
  async setLocale(
    tag: string,
  ): Promise<{ widget: ChatConfig['widget']; forms?: ChatConfig['forms'] } | undefined> {
    const core = coreOf(this);
    const current = ++core.switches;
    const loaded = await core.client.fetchWidget(tag);
    if (!loaded || current !== core.switches) return undefined;
    core.texts = loaded.widget.texts;
    core.client.setLocale(loaded.widget.locale);
    return {
      widget: loaded.widget as ChatConfig['widget'],
      ...(loaded.forms ? { forms: loaded.forms } : {}),
    };
  }

  /** Deletes the conversation on the server and forgets it in this browser. */
  deleteConversation(): Promise<void> {
    const core = coreOf(this);
    core.card = undefined;
    return core.client.deleteConversation();
  }
}

import { AbstractAgent, type BaseEvent, type Message, type RunAgentInput } from '@ag-ui/client';
import type { ChatConfig } from '@boldare/askdare/next';
import { readFormReply, readHandoffReply, SessionRefused } from '@boldare/askdare-client';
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
  core: Core,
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
    core.running.set(controller.signal, stop);
    work((event) => {
      if (!controller.signal.aborted) subscriber.next(event);
    }, controller.signal).then(
      () => subscriber.complete(),
      (error: unknown) => subscriber.error(error),
    );
    return () => {
      running.delete(stop);
      core.running.delete(controller.signal);
      controller.abort();
    };
  });
}

/** Makes `agent` one of those that share `core`. */
function share(agent: AbstractAgent, core: Core): void {
  cores.set(agent, core);
  core.agents.add(new WeakRef(agent));
}

/** Ends what is under way: it belongs to a conversation that is gone, as do its approval cards. */
function drop(core: Core, running: Iterable<() => void>): void {
  core.card = undefined;
  for (const stop of running) stop();
  for (const reference of core.agents) {
    const agent = reference.deref();
    if (agent) agent.pendingInterrupts = [];
    else core.agents.delete(reference);
  }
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
    share(this, core);
  }

  run(input: RunAgentInput): Run {
    const core = coreOf(this);
    const pending = this.pendingInterrupts;
    return stoppable(this, core, (emit, signal) => runTurn({ core, input, pending, emit, signal }));
  }

  /** Restores the stored conversation for `connectAgent()`, with the interrupt of a waiting card. */
  protected override connect(input: RunAgentInput): Run {
    const core = coreOf(this);
    return stoppable(this, core, (emit, signal) => restore(core, input, emit, signal));
  }

  /** Stops this agent's runs: their requests and uploads are aborted. */
  override abortRun(): void {
    for (const stop of stops.get(this) ?? []) stop();
    super.abortRun();
  }

  /** A copy on the same conversation, thread and record of sent messages. */
  override clone(): AskdareAgent {
    const clone: AskdareAgent = super.clone();
    share(clone, coreOf(this));
    return clone;
  }

  /**
   * A page of the stored conversation as AG-UI messages, the way `connectAgent()` restores it: the
   * latest, or with `before` the page before the one that gave it. Rejects with an `Error` whose
   * message is the text to show, or with an `AbortError` when `identify` or `deleteConversation`
   * ended the conversation it was loading.
   */
  async loadHistory(
    options: { readonly before?: string; readonly signal?: AbortSignal } = {},
  ): Promise<{ messages: Message[]; before?: string }> {
    const core = coreOf(this);
    const controller = new AbortController();
    const abort = (): void => controller.abort(options.signal?.reason);
    if (options.signal?.aborted) abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    const stop = (): void => controller.abort();
    core.running.set(controller.signal, stop);
    const dropped = (): boolean => controller.signal.aborted && !options.signal?.aborted;
    try {
      const problem = await core.client.settle();
      if (problem) throw new SessionRefused(problem);
      const page = await core.client.loadHistory(controller.signal, options.before);
      if (dropped()) throw controller.signal.reason;
      for (const message of page.messages) {
        if (message.role === 'user') core.sent.add(message.id);
      }
      return {
        messages: historyMessages(page.messages),
        ...(page.before ? { before: page.before } : {}),
      };
    } catch (error) {
      if (dropped()) throw controller.signal.reason;
      throw new Error(historyError(core, error).message, { cause: error });
    } finally {
      core.running.delete(controller.signal);
      options.signal?.removeEventListener('abort', abort);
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
   * when the stored conversation is gone from this browser, or the session request failed and
   * nobody knows yet whose it is: clear the messages then, and load the history again. Runs and
   * history loads under way belonged to it, so they have ended with no further event.
   */
  async identify(token: string | null): Promise<boolean> {
    const core = coreOf(this);
    // What starts while the session changes already goes out as the next person.
    const previous = [...core.running.values()];
    // While the session request fails, nobody knows whose conversation it is: gone, to be safe.
    const gone = (await core.client.identify(token)) || core.client.unsettled;
    if (gone) drop(core, previous);
    return gone;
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

  /**
   * Deletes the conversation on the server and forgets it in this browser. Runs and history loads
   * under way end first, with no further event.
   */
  deleteConversation(): Promise<void> {
    const core = coreOf(this);
    // Before the request: an answer's end would store the conversation's token again.
    drop(core, [...core.running.values()]);
    return core.client.deleteConversation();
  }
}

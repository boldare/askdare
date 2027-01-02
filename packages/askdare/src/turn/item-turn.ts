import {
  compactionStopNote,
  compactionStopped,
  firstAfterCompaction,
  floorTooHigh,
} from '../conversations/compaction';
import { isConsentNote } from '../conversations/consent-notes';
import { declinedNote, withoutDeclined } from '../conversations/declined-notes';
import { blockedNote, withoutBlocked } from '../conversations/guard-notes';
import { isFormValues, isVisitorMessage, storedHandoffNote } from '../conversations/handoff-notes';
import { contextWindow, newItemId, visitorItem } from '../conversations/items';
import { conversationBusy, storeFailure } from '../conversations/owner';
import {
  type ConversationContext,
  type PositionedItem,
  type StoredItem,
  VersionConflictError,
} from '../conversations/port';
import { AskdareError } from '../errors';
import type { InlineFile, TurnRequest, TurnResult } from '../gateway';
import { SEARCH_KNOWLEDGE } from '../knowledge/tool';
import { needsApproval } from '../tools/define-tool';
import { configuredBot } from '../tools/load';
import { APPROVAL_OUTPUTS } from '../tools/outputs';
import { SHOW_FORM } from '../tools/show-form';
import { SUGGEST_REPLIES } from '../tools/suggest-replies';
import { readStoredFiles, storedFileIds } from './files';
import type { CallOutput, PortRecord, PortStep, TurnPort } from './port';

/** Calls that act on nothing outside the chat, which a declined turn's note doesn't count. */
const PASSIVE_CALLS: ReadonlySet<string> = new Set([SUGGEST_REPLIES, SHOW_FORM, SEARCH_KNOWLEDGE]);

/** Function call outputs as stored items. */
export function storedOutputs(outputs: readonly CallOutput[]): StoredItem[] {
  return outputs.map(
    (output): StoredItem => ({
      id: newItemId(),
      type: 'call_output',
      callId: output.callId,
      output: output.output,
    }),
  );
}

/**
 * The outputs for the calls of tools that need approval still waiting in an item store's window
 * when the visitor writes instead of answering the card: `not_approved` (ADR-0038, decision 4).
 * Only such calls can wait there: every other call is stored with its output.
 */
function unapproved(request: TurnRequest, items: readonly StoredItem[]): StoredItem[] {
  const answered = new Set(
    items.flatMap((item) => (item.type === 'call_output' ? [item.callId] : [])),
  );
  return items.flatMap((item): StoredItem[] =>
    item.type === 'call' &&
    !answered.has(item.callId) &&
    // The configured tools: one that couldn't be loaded for this turn still waited for approval.
    needsApproval(configuredBot(request.bot).tools.find((tool) => tool.name === item.name))
      ? [
          {
            id: newItemId(),
            type: 'call_output',
            callId: item.callId,
            output: APPROVAL_OUTPUTS.notApproved,
          },
        ]
      : [],
  );
}

/**
 * A conversation an item store keeps (ADR-0024, decision 3): every request replays the whole
 * history, and the turn appends what it produces in an order that never stores a call without its
 * output.
 */
export class ItemTurn {
  readonly #request: TurnRequest;
  readonly #model: TurnPort['model'];
  /** The replayed window: the stored items from the latest compaction on, and the turn's own. */
  #items: StoredItem[];
  /** The items the turn opened with (`start`). */
  #opening: readonly StoredItem[] = [];
  /** The file store's files the window sends, read once per turn (ADR-0037). */
  #files: ReadonlyMap<string, InlineFile | undefined> = new Map();
  #version: number;
  /**
   * Set while the first step after a compaction is still to be stored, when the bot compacts: its
   * input is the conversation's new floor (ADR-0029, decision 7).
   */
  #floorAt: number | undefined;
  /** Whether the conversation stopped compacting (ADR-0029, decision 7). */
  #stopped = false;

  private constructor(request: TurnRequest, model: TurnPort['model'], version: number) {
    this.#request = request;
    this.#model = model;
    this.#items = [];
    this.#version = version;
  }

  /**
   * Appends the visitor's message before the first model call, at the version the context was
   * read at: of two turns started on the same version, exactly one gets this far.
   */
  static async start(
    request: TurnRequest,
    context: Extract<ConversationContext, { kind: 'items' }>,
    answer: () => Promise<readonly CallOutput[]>,
    port: Pick<TurnPort, 'model' | 'inlineFiles'>,
  ): Promise<ItemTurn> {
    const { model } = port;
    const replay = new ItemTurn(request, model, context.version);
    // The store starts at the latest compaction item; this cut is for one that ignores `model`.
    // Without what a provider's guardrail blocked and the turns a model declined, so neither their
    // text nor their files are sent again.
    const items = withoutDeclined(withoutBlocked(contextWindow(context.items, { model })));
    const { compactAt } = request.bot.limits;
    if (compactAt !== undefined && firstAfterCompaction(items, model)) replay.#floorAt = compactAt;
    replay.#stopped = compactionStopped(items);
    const visitor = request.approval ? undefined : visitorItem(request);
    const sent = visitor ? [...items, visitor] : items;
    // Before anything runs or is stored: the cap on the conversation's files, and the files
    // themselves, so a store that fails neither leaves a message behind nor runs an approved tool
    // whose output it then couldn't store (ADR-0037).
    request.files?.admit(sent, request.attachments?.length ?? 0);
    // A provider that reads no files gets a placeholder for those an earlier turn attached.
    const files = port.inlineFiles ? request.files : undefined;
    const read = await readStoredFiles(files, sent, request.signal);
    if (visitor && storedFileIds([visitor]).some((id) => read.get(id) === undefined)) {
      // Just attached and already gone: the visitor attaches it again, as with an expired handle.
      throw new AskdareError('invalid_input', {
        message: 'An attachment expired or is invalid. Please attach it again.',
        key: 'error.attachmentExpired',
      });
    }
    replay.#files = read;
    // A visitor's answer to a card opens the turn with the call's output; a message, with the
    // outputs of calls still waiting for approval, which it leaves unapproved (ADR-0038), and the
    // note of an acceptance right before it (ADR-0050).
    const note = visitor ? request.consentNote : undefined;
    const opening = visitor
      ? [...unapproved(request, items), ...(note ? [note] : []), visitor]
      : storedOutputs(await answer());
    replay.#items.push(...items);
    await replay.#append(opening);
    replay.#items.push(...opening);
    replay.#opening = opening;
    return replay;
  }

  /** What the turn's result says about the store: its version, and whether it stopped compacting. */
  get state(): Pick<TurnResult, 'version' | 'compactionStopped'> {
    return { version: this.#version, ...(this.#stopped ? { compactionStopped: true } : {}) };
  }

  /**
   * What the next model call sends: the window so far. An append-only port gets it as
   * `appendOnlyItems` shapes it.
   */
  get items(): readonly StoredItem[] {
    return [...this.#items];
  }

  /** The items the turn appended first. */
  get opening(): readonly StoredItem[] {
    return this.#opening;
  }

  /** The file store's files the window sends, as read at the start of the turn. */
  get files(): ReadonlyMap<string, InlineFile | undefined> {
    return this.#files;
  }

  /**
   * Notes that the provider blocked the visitor's message, so later turns leave it out: it checks
   * the whole conversation again with each one. Best effort: the turn has failed anyway.
   */
  async block(): Promise<void> {
    try {
      await this.#append([blockedNote()]);
    } catch (error) {
      console.error(
        `[askdare] could not note a blocked message, so it stays in the conversation: ${error instanceof AskdareError ? error.code : 'internal_error'}`,
      );
    }
  }

  /**
   * Notes that the model declined to answer, so later requests leave the turn out: some providers
   * keep refusing a conversation while such a turn stays in it (ADR-0047, decision 4). The note
   * says when a call since the visitor's latest message may have acted. Best effort, like `block`.
   */
  async decline(): Promise<void> {
    let acted = false;
    for (const [index, item] of this.#items.entries()) {
      if (isVisitorMessage(item, this.#items[index - 1])) acted = false;
      else if (item.type === 'call' && !PASSIVE_CALLS.has(item.name)) acted = true;
    }
    try {
      await this.#append([declinedNote(acted)]);
    } catch (error) {
      console.error(
        `[askdare] could not note a declined turn, so it stays in the conversation: ${error instanceof AskdareError ? error.code : 'internal_error'}`,
      );
    }
  }

  /**
   * Stores one step: its output items together with the outputs of its calls, in one append, so
   * a crash loses at most the step in flight. Resolves to a lookup of each output item's stored ID.
   */
  async record(
    step: PortStep,
    stored: PortRecord,
    outputs: readonly CallOutput[],
  ): Promise<(providerId: string) => string | undefined> {
    const items: StoredItem[] = [...stored.items];
    const lastMessage = stored.items.findLast((item) => item.type === 'message')?.id;
    items.push(...storedOutputs(outputs));
    const compactAt = this.#floorAt;
    this.#floorAt = undefined;
    if (compactAt !== undefined && floorTooHigh(step.usage.inputTokens, compactAt)) {
      // Compacting again would soon run every turn; this conversation replays in full from here.
      items.push(compactionStopNote(step.usage.inputTokens, compactAt));
      this.#stopped = true;
    }
    await this.#append(items);
    this.#items.push(...items);
    // A server whose streamed IDs differ from its final ones: the answer is the last message.
    return (providerId) => stored.ids.get(providerId) ?? lastMessage;
  }

  /** Cuts the window at a compaction that landed after the context was read. */
  #rewindow(): void {
    this.#items = [...contextWindow(this.#items, { model: this.#model })];
    const { compactAt } = this.#request.bot.limits;
    if (compactAt !== undefined && firstAfterCompaction(this.#items, this.#model)) {
      this.#floorAt = compactAt;
    }
  }

  /**
   * Appends at the version the turn last wrote. A handoff or form note the server appended
   * meanwhile (ADR-0030, ADR-0031) is not another turn: the turn reads it into its window, so the
   * rest of the turn and every later one replay the same order, and appends once more after it.
   * Nor is a compaction that landed right before the turn's first append (ADR-0029, decision 4):
   * the window starts at it, as it will in every later turn.
   */
  async #append(items: readonly StoredItem[]): Promise<void> {
    const { conversations, conversationId, signal } = this.#request;
    for (let retried = false; ; retried = true) {
      try {
        this.#version = await conversations.append(conversationId, items, {
          expect: this.#version,
          signal,
        });
        return;
      } catch (error) {
        if (!(error instanceof VersionConflictError)) {
          throw await storeFailure(conversations, conversationId, error, signal);
        }
        // A note between a call and its output would be an invalid sequence for the model.
        const notes =
          retried || answersEarlierCall(items) ? undefined : await notesSince(this.#request, error);
        // Another turn wrote first: this one stores nothing more (ADR-0024, decision 3).
        if (!notes) throw conversationBusy(error);
        this.#items.push(...notes.items);
        this.#version = notes.version;
        if (notes.items.some(isCompactionItem)) this.#rewindow();
      }
    }
  }
}

const isCompactionItem = (item: StoredItem): boolean =>
  item.type === 'native' && item.kind === 'compaction';

/** Whether these items answer a call stored before them, as an approval's opening does. */
function answersEarlierCall(items: readonly StoredItem[]): boolean {
  const calls = new Set(items.flatMap((item) => (item.type === 'call' ? [item.callId] : [])));
  return items.some((item) => item.type === 'call_output' && !calls.has(item.callId));
}

/** The most items `notesSince` reads: a button's two notes and a form's three, with room. */
const MAX_NOTES = 8;

/**
 * The items appended since the turn's last write, when every one is a handoff, form or consent
 * note (ADR-0030, ADR-0031, ADR-0050), the form values that follow a form's, or a compaction, and
 * the version they leave. Undefined when anything else landed: a visitor's message, another turn's step, or more
 * than `MAX_NOTES`.
 * Notes are only ever appended whole and on their own, so they never split a call from its output,
 * and a compaction only when nothing was written since the turn it follows.
 */
async function notesSince(
  request: TurnRequest,
  conflict: VersionConflictError,
): Promise<{ readonly items: readonly StoredItem[]; readonly version: number } | undefined> {
  const gap = conflict.actual - conflict.expected;
  if (gap < 1 || gap > MAX_NOTES) return undefined;
  let items: readonly PositionedItem[];
  try {
    ({ items } = await request.conversations.page(request.conversationId, {
      limit: gap,
      signal: request.signal,
    }));
  } catch {
    // The store can't say what landed: the conflict stands.
    return undefined;
  }
  // Exactly the items after the turn's last write: one more since the conflict, and it's busy.
  if (items.some((item, index) => item.seq !== conflict.expected + 1 + index)) return undefined;
  if (items.length !== gap) return undefined;
  let afterSent = false;
  for (const item of items) {
    const followsSent = afterSent;
    const note = storedHandoffNote(item);
    afterSent = note?.kind === 'form' && note.state === 'sent';
    if (
      !note &&
      !(followsSent && isFormValues(item)) &&
      !isCompactionItem(item) &&
      !isConsentNote(item)
    ) {
      return undefined;
    }
  }
  return { items, version: conflict.actual };
}

import { mergeRepeatedMarkers } from '../citation-markers';
import type { StoredCall, UiReader } from '../gateway';
import { rewriteMarkers } from '../knowledge/markers';
import { citationKey } from '../knowledge/passages';
import type { ApprovalState } from '../protocol/approval';
import type { FormPurpose, HistoryForm } from '../protocol/forms';
import type { HandoffState, HandoffWords } from '../protocol/handoff';
import {
  type HistoryCitation,
  type HistoryMessage,
  isInstant,
  type LiveNotice,
  MAX_NOTICES,
} from '../protocol/history';
import { normalizeReplies } from '../protocol/replies';
import { isToolUiList, MAX_TOOL_UI, type ToolUi } from '../protocol/tool-ui';
import {
  HANDOFF,
  type HandoffArguments,
  handoffArguments,
  readHandoffOutput,
} from '../tools/handoff';
import {
  APPROVAL_OUTPUTS,
  isApprovalOutput,
  isFailedOutput,
  unwrapToolOutput,
} from '../tools/outputs';
import { formShown, SHOW_FORM, showFormName } from '../tools/show-form';
import { isConsentNote } from './consent-notes';
import { storedGuardNote } from './guard-notes';
import {
  type HandoffNote,
  isFormValues,
  type LiveNote,
  type LiveState,
  type MissedRequest,
  storedHandoffNote,
  storedLiveNote,
} from './handoff-notes';
import { storeFailure } from './owner';
import type { ConversationStore, StoredCitation, StoredItem } from './port';
import type {
  ApprovalReader,
  HistoryPosition,
  HistoryReader,
  HistoryRequest,
} from './provider-history';

/**
 * Items read per store page of history. A history page is about this many items, extended back to
 * the start of its oldest turn.
 */
export const HISTORY_ITEMS = 100;

/**
 * Store pages one history page reads at most. A turn longer than this (about 800 items, hundreds
 * of tool calls) is shown split rather than read without end: the newer page then starts inside
 * it. `maxSteps` keeps real turns far below it. docs/protocol.md names the exception.
 */
const MAX_READS = 8;

/** One store page, newest items last, and the cursor of the page before it. */
export interface RawPage<Item> {
  readonly items: readonly Item[];
  readonly before?: string | undefined;
}

/**
 * Reads one page of whole turns, oldest first: the newest store page before `from`, extended back
 * to the visitor message that starts its oldest turn, so a turn's cards, options and guardrail
 * notes are always read together (ADR-0024, decision 7). `read` returns the newest `limit` items
 * before a store cursor (a store may cap `limit`), the same ones each time for the same cursor:
 * stores are append-only. `next` is where the following older page ends; absent at the
 * conversation's start.
 *
 * With `leads`, an item it accepts right before a turn's start belongs to that turn, so no page
 * starts between the two. That takes one more read, of a single item, when a store page starts at
 * the turn's own start.
 */
export async function pageOfTurns<Item>(
  read: (before: string | undefined, limit: number) => Promise<RawPage<Item>>,
  startsTurn: (item: Item) => boolean,
  from: HistoryPosition | undefined,
  leads?: (item: Item) => boolean,
): Promise<{ readonly items: readonly Item[]; readonly next?: HistoryPosition | undefined }> {
  const skip = from?.skip ?? 0;
  // A full page past the items already shown, where the store's own page limit allows it.
  let page = await read(from?.before, HISTORY_ITEMS + skip);
  let items = page.items.slice(0, Math.max(0, page.items.length - skip));
  const after = (before: string | undefined): HistoryPosition | undefined =>
    before === undefined ? undefined : { before, skip: 0 };
  /** The page that starts at a store page's oldest item, whose lead may be on the page before. */
  const fromEdge = async (whole: readonly Item[], before: string | undefined) => {
    if (leads && before !== undefined) {
      const older = await read(before, 1);
      const lead = older.items.at(-1);
      if (lead !== undefined && leads(lead)) {
        return { items: [lead, ...whole], next: after(older.before) };
      }
    }
    return { items: whole, next: after(before) };
  };
  for (let reads = 1; ; reads += 1) {
    const [oldest] = items;
    if (oldest !== undefined && startsTurn(oldest)) return fromEdge(items, page.before);
    const cursor = page.before;
    if (cursor === undefined) return { items };
    if (reads >= MAX_READS) return { items, next: after(cursor) };
    page = await read(cursor, HISTORY_ITEMS);
    let start = page.items.findLastIndex(startsTurn);
    if (start === -1) {
      items = [...page.items, ...items];
      continue;
    }
    if (start === 0) return fromEdge([...page.items, ...items], page.before);
    const lead = page.items[start - 1];
    if (lead !== undefined && leads?.(lead)) start -= 1;
    // The items older than the turn's start stay for the next page, read again from this cursor.
    return {
      items: [...page.items.slice(start), ...items],
      next: start === 0 ? after(page.before) : { before: cursor, skip: page.items.length - start },
    };
  }
}

const startsStoredTurn = (item: StoredItem): boolean =>
  item.type === 'message' && item.role === 'user';

/** The note before a visitor's message to a person, which marks that message (ADR-0044). */
export const leadsToPerson = (item: StoredItem): boolean =>
  storedLiveNote(item)?.kind === 'visitor';

/**
 * What `pageOfTurns` keeps with the turn after it, as a request asks: the note before a visitor's
 * message to a person (`toPerson`), and a consent note (`consentNotes`). Undefined for neither.
 */
export function turnLeads(
  request: Pick<HistoryRequest, 'toPerson' | 'consentNotes'>,
): ((item: StoredItem) => boolean) | undefined {
  const { toPerson = false, consentNotes = false } = request;
  if (!toPerson && !consentNotes) return undefined;
  return (item) => (toPerson && leadsToPerson(item)) || (consentNotes && isConsentNote(item));
}

type StoredMessage = Extract<StoredItem, { type: 'message' }>;

/** A stored item, maybe with the time a store's `page()` gives it (`PositionedItem.at`). */
type TimedItem = StoredItem & { readonly at?: number | undefined };

/**
 * A store's time, when it is one (ADR-0058). A custom store's 0, fraction, negative number,
 * `NaN` or instant no `Date` holds is left out, so it can't make a client refuse the page.
 */
const storedTime = (at: number | undefined): number | undefined =>
  at !== undefined && isInstant(at) ? at : undefined;

/**
 * Maps one stored message to a visible message: visitors' and assistants' messages only, without
 * the page's description, with the citations stored on its text (ADR-0024, decision 8). An
 * answer's `[id]` markers of the bot's own index become `[n]` through the citations stored with
 * them, as they did while it streamed (ADR-0025); with `knowledge`, markers no citation resolves
 * are dropped, as they were then.
 */
export function historyMessage(item: StoredMessage, knowledge = false): HistoryMessage | undefined {
  if (item.role !== 'user' && item.role !== 'assistant') return undefined;
  let text = '';
  let attachments = 0;
  const citations: HistoryCitation[] = [];
  const numbers = new Map<string, number>();
  const add = (citation: StoredCitation): number => {
    const index = citations.length + 1;
    citations.push({ index, title: citation.title, url: citation.url });
    if (!numbers.has(citationKey(citation))) numbers.set(citationKey(citation), index);
    return index;
  };
  for (const part of item.parts) {
    switch (part.type) {
      case 'text': {
        const passages = new Map<string, StoredCitation>();
        for (const citation of part.citations ?? []) {
          if (citation.sourceId !== undefined) passages.set(citation.sourceId, citation);
        }
        if (item.role === 'assistant' && (knowledge || passages.size > 0)) {
          text += rewriteMarkers(part.text, (id) => {
            const citation = passages.get(id);
            if (!citation) return undefined;
            return numbers.get(citationKey(citation)) ?? add(citation);
          });
        } else {
          text += part.text;
        }
        // A part's file citations were told apart when they were stored, by the file they came
        // from, which two sources with the same title don't share: only another part's repeat one.
        const files = (part.citations ?? []).filter((citation) => citation.sourceId === undefined);
        const before = new Set(numbers.keys());
        for (const citation of files) {
          if (!before.has(citationKey(citation))) add(citation);
        }
        break;
      }
      case 'refusal':
        text += part.text;
        break;
      case 'file':
        attachments += 1;
        break;
      default:
        // The page's description travels in the visitor's turn but is not something they wrote.
        break;
    }
  }
  if (text === '' && attachments === 0) return undefined;
  return {
    id: item.id,
    role: item.role,
    // The same markers as the streamed answer showed.
    text: mergeRepeatedMarkers(text, (index) => index >= 1 && index <= citations.length),
    citations,
    attachments,
  };
}

/** One turn of the loaded page: its calls with their outputs, and its last visible answer. */
interface Turn {
  readonly calls: StoredCall[];
  /** Index in the messages, oldest first. */
  answer: number | undefined;
  /** False once a guardrail replaced or withheld its answer: it then offers no cards or options. */
  plain: boolean;
  /** Handoff and form notes in this turn, oldest first (ADR-0030, ADR-0031). */
  readonly notes: HandoffNote[];
  /** Live chat states noted in this turn, oldest first (ADR-0044). */
  readonly live: TurnLive[];
  /**
   * The call its answer asked the visitor to approve (ADR-0038), and how it ended once answered;
   * `null` once its card couldn't be shown, which still takes the turn's one card.
   */
  approval?: TurnApproval | null;
  /**
   * Set on the turn that a missed chat's offer starts (ADR-0056, decision 4): the request nobody
   * joined. Its answer is the offer's entry, which is never rated and never has cards or options.
   */
  readonly offer?: MissedRequest | undefined;
}

/** A live chat's state note in a turn. */
interface TurnLive {
  readonly state: LiveState;
  /**
   * A `live` note that a person's note of the same time follows: a person's first message, which
   * opens a chat when none is open (ADR-0055, decision 8). A long chat's copy comes while one is.
   */
  joins: boolean;
}

interface TurnApproval {
  readonly callId: string;
  readonly name: string;
  readonly summary: string;
  readonly arguments: string;
  /** The call's stored item, whose ID a card without text takes. */
  readonly itemId: string;
  state?: Exclude<ApprovalState, 'pending'>;
}

/** The state an answered card shows, from its call's output (ADR-0038, decision 4). */
function approvalState(output: string): Exclude<ApprovalState, 'pending'> {
  if (output === APPROVAL_OUTPUTS.declined) return 'declined';
  if (output === APPROVAL_OUTPUTS.notApproved) return 'expired';
  // The tool ran: whatever it returned, failures included.
  return 'approved';
}

/** A form under an answer in the history, before the server gives an open one a fresh handle. */
export type ShownForm = Omit<HistoryForm, 'handle'>;

/**
 * What re-issuing a form's handle after a reload needs: the visitor's language when it was shown,
 * and for a handoff's form the handoff it continues. The handoff's ID is derived from the
 * conversation and the call by the server, so it stays the same on every retry.
 */
export interface FormOrigin {
  readonly locale?: string | undefined;
  readonly handoff?:
    | {
        readonly reason: 'visitor_asked' | 'cannot_help' | 'complaint' | 'sensitive' | 'sales';
        readonly trigger: 'model' | 'visitor';
        readonly summary?: string | undefined;
        /** The `id` of the live chat request nobody joined, for the form offered after it. */
        readonly missed?: string | undefined;
      }
    | undefined;
}

/**
 * Splits the items, oldest first, into turns at each visitor message and at each missed chat's offer
 * (ADR-0056, decision 4), and maps the visible ones to messages. A call that failed while running
 * has no output, as in the live turn, where only successful calls define options and payloads. The
 * oldest turn may start before the page does.
 *
 * Guardrail notes (ADR-0022) settle the answers before them in their turn: `allowed` shows them,
 * `withheld` hides them, `replaced` hides them and shows the assistant message after the note.
 * With `checked` (bots with output checks), answers no note settled stay hidden: an answer
 * still being checked, or one whose check never finished, never shows.
 */
function readTurns(
  oldestFirst: readonly StoredItem[],
  checked: boolean,
  knowledge: boolean,
  approve: ApprovalReader | undefined,
  names: boolean,
): { messages: HistoryMessage[]; turns: Turn[]; toPerson: Set<string> } {
  const messages: HistoryMessage[] = [];
  const turns: Turn[] = [];
  // The visitor's messages to a person, each after a `visitor` note (ADR-0044).
  const toPerson = new Set<string>();
  let visitor = false;
  const outputs = new Map<string, string>();
  const newTurn = (): Turn => ({ calls: [], answer: undefined, plain: true, notes: [], live: [] });
  // A person's message follows its note (ADR-0044): theirs, not an answer of the turn.
  let person:
    | { readonly name?: string | undefined; readonly avatar?: string | undefined }
    | undefined;
  // A form's values follow its sent note; anywhere else, the same text is a visitor's message.
  let afterSentNote = false;
  // The state note right before this item, while it is a `live` one, with its time.
  let opening: { readonly entry: TurnLive; readonly at: number } | undefined;
  let turn = newTurn();
  const hidden = new Set<number>();
  // The turn's answers since its last note, and whether the next answer is a replacement.
  let unsettled: number[] = [];
  let replacing = false;
  const settle = (show: boolean): void => {
    if (!show) for (const index of unsettled) hidden.add(index);
    unsettled = [];
  };
  const pending: { name: string; arguments: string; callId: string }[] = [];
  // Text marked as commentary that no later answer replaced: then it was the answer, written
  // before the reply options.
  let unanswered: HistoryMessage | undefined;
  // Makes that commentary the turn's answer, unsettled like any other, so a note or `checked`
  // decides whether it shows: a withheld or unchecked answer never does (ADR-0022).
  const promote = (): void => {
    if (unanswered && turn.answer === undefined) {
      messages.push(unanswered);
      turn.answer = messages.length - 1;
      unsettled.push(turn.answer);
    }
    unanswered = undefined;
  };
  const close = (): void => {
    promote();
    // A card without text before it still needs an answer to show under (ADR-0038).
    if (turn.approval && turn.answer === undefined && turn.plain) {
      messages.push({
        id: turn.approval.itemId,
        role: 'assistant',
        text: '',
        citations: [],
        attachments: 0,
      });
      turn.answer = messages.length - 1;
    }
    for (const call of pending) turn.calls.push({ ...call, output: outputs.get(call.callId) });
    pending.length = 0;
    settle(!checked);
    replacing = false;
    turns.push(turn);
  };
  for (const item of oldestFirst) {
    const before = opening;
    opening = undefined;
    const followsSent = afterSentNote;
    afterSentNote = false;
    if (followsSent && isFormValues(item)) continue;
    const author = person;
    person = undefined;
    const toTeam = visitor;
    visitor = false;
    const live = storedLiveNote(item);
    if (live) {
      if (live.kind === 'state') {
        const entry: TurnLive = { state: live.state, joins: false };
        turn.live.push(entry);
        if (live.state === 'live') opening = { entry, at: live.at };
      } else if (live.kind === 'person') {
        person = live;
        if (before?.at === live.at) before.entry.joins = true;
      } else {
        visitor = true;
      }
      continue;
    }
    if (toTeam && item.type === 'message' && item.role === 'user') toPerson.add(item.id);
    if (author && item.type === 'message' && item.role === 'assistant') {
      // Never rated, never settled by a guardrail, never carrying the turn's cards or options.
      const message = historyMessage(item, false);
      if (message) {
        messages.push({
          ...message,
          citations: [],
          attachments: 0,
          author: 'person',
          ...(names && author.name ? { name: author.name } : {}),
          ...(names && author.avatar ? { avatar: author.avatar } : {}),
        });
      }
      continue;
    }
    const handoff = storedHandoffNote(item);
    if (handoff?.kind === 'handoff' && handoff.missed) {
      // The offer is the latest answer once it shows, as in askdare's chat: a press before the
      // visitor's next message, and a live chat it opens, go with it. The missed chat's own notes
      // came before it.
      close();
      turn = { ...newTurn(), offer: handoff.missed };
      messages.push({ id: item.id, role: 'assistant', text: '', citations: [], attachments: 0 });
      // Never unsettled: no output check hides it.
      turn.answer = messages.length - 1;
      turn.notes.push(handoff);
      continue;
    }
    if (handoff) {
      turn.notes.push(handoff);
      afterSentNote = handoff.kind === 'form' && handoff.state === 'sent';
      continue;
    }
    if (item.type === 'message' && item.role === 'user') {
      close();
      turn = newTurn();
    }
    const note = storedGuardNote(item);
    if (note) {
      promote();
      settle(note === 'allowed');
      if (note !== 'allowed') {
        turn.plain = false;
        replacing = note === 'replaced';
      }
      continue;
    }
    if (item.type === 'call_output') {
      const output = unwrapToolOutput(item.output);
      const card = turn.approval;
      if (card?.callId === item.callId && item.output === APPROVAL_OUTPUTS.unavailable) {
        turn.approval = null;
      } else if (card?.callId === item.callId && card.state === undefined) {
        // The visitor's answer starts an answer of its own, as it did live: the card stays under
        // the answer that asked, and what the approved call defines goes under the new one.
        card.state = approvalState(item.output);
        close();
        turn = newTurn();
        if (card.state === 'approved') {
          pending.push({ name: card.name, arguments: card.arguments, callId: card.callId });
        }
      }
      if (!isFailedOutput(output) && !isApprovalOutput(output)) outputs.set(item.callId, output);
      continue;
    }
    if (item.type === 'call') {
      const call = { name: item.name, arguments: item.arguments, callId: item.callId };
      pending.push(call);
      // The turn's first call that could be approved is its card, as in the live turn.
      const summary = turn.approval !== undefined || !approve ? undefined : approve(call);
      if (summary !== undefined) turn.approval = { ...call, summary, itemId: item.id };
      continue;
    }
    if (item.type !== 'message') continue;
    if (item.role === 'assistant' && item.phase === 'commentary') {
      unanswered = historyMessage(item, knowledge);
      continue;
    }
    const message = historyMessage(item, knowledge);
    if (!message) continue;
    if (message.role === 'assistant') unanswered = undefined;
    messages.push(message);
    if (message.role === 'assistant') {
      turn.answer = messages.length - 1;
      // The replacement is settled by the note before it.
      if (replacing) replacing = false;
      else unsettled.push(turn.answer);
    }
  }
  close();
  if (hidden.size === 0) return { messages, turns, toPerson };
  // Indices shift once hidden answers go; a turn whose answer went has none.
  const kept: HistoryMessage[] = [];
  const moved = new Map<number, number>();
  for (const [index, message] of messages.entries()) {
    if (hidden.has(index)) continue;
    moved.set(index, kept.length);
    kept.push(message);
  }
  for (const each of turns) {
    each.answer = each.answer === undefined ? undefined : moved.get(each.answer);
  }
  return { messages: kept, turns, toPerson };
}

/**
 * Each turn's handoff state and forms, from its `handoff` and `show_form` calls and from the notes
 * the server wrote (ADR-0030, ADR-0031). A note that names a form's call settles that form, and a
 * handoff state that names one goes to the answer the form is under. The site's words while nobody
 * was available (ADR-0056) go with the state: a later note of the same handoff keeps them, such as
 * its form's `saved`, and a newer handoff on that answer replaces them. A missed chat's offer
 * (ADR-0056, decision 4) is read as a press while nobody is available, on the turn it starts. Its
 * form finds that turn by call ID, in whatever order the offer's notes were stored.
 */
function readHandoffs(
  turns: readonly Turn[],
  current: LiveState | undefined,
): {
  readonly states: (HandoffState | undefined)[];
  readonly words: (HandoffWords | undefined)[];
  readonly forms: ShownForm[][];
  readonly origins: Map<string, FormOrigin>;
  /** The arguments of each turn's handoff call that ran. */
  readonly asked: (HandoffArguments | undefined)[];
} {
  const states: (HandoffState | undefined)[] = turns.map(() => undefined);
  const asked: (HandoffArguments | undefined)[] = turns.map(() => undefined);
  const words: (HandoffWords | undefined)[] = turns.map(() => undefined);
  // The call of the handoff each turn's words came with.
  const wordsCall: (string | undefined)[] = turns.map(() => undefined);
  const forms: ShownForm[][] = turns.map(() => []);
  const origins = new Map<string, FormOrigin>();
  const owner = new Map<string, { turn: number; form: number }>();
  // Each offer's call, with the turn it starts and the request nobody joined.
  const offers = new Map<string, { readonly turn: number; readonly missed: MissedRequest }>();
  turns.forEach((turn, index) => {
    const [first] = turn.notes;
    if (turn.offer && first?.kind === 'handoff' && first.callId !== undefined) {
      if (!offers.has(first.callId)) offers.set(first.callId, { turn: index, missed: turn.offer });
    }
  });
  const show = (turn: number, callId: string, name: string, purpose: FormPurpose): void => {
    if (owner.has(callId)) return;
    const list = forms[turn];
    if (!list) return;
    owner.set(callId, { turn, form: list.length });
    list.push({ callId, name, purpose, state: 'open' });
  };
  // The calls first: every note was written after the call it settles.
  turns.forEach((turn, index) => {
    // A turn runs one handoff; a later call in it was answered without running (`limited`).
    let handedOff = false;
    for (const call of turn.calls) {
      if (call.output === undefined || call.callId === undefined) continue;
      const shown = call.name === SHOW_FORM ? formShown(call.output) : undefined;
      if (shown) {
        const name = showFormName(call.arguments);
        if (name === undefined) continue;
        show(index, call.callId, name, 'lead');
        origins.set(call.callId, shown.locale ? { locale: shown.locale } : {});
      } else if (call.name === HANDOFF && !handedOff) {
        const result = readHandoffOutput(call);
        if (!result) continue;
        handedOff = true;
        states[index] = result.state;
        words[index] = result.words;
        wordsCall[index] = call.callId;
        const args = handoffArguments(call.arguments);
        asked[index] = args;
        if (result.form && result.purpose) {
          show(index, call.callId, result.form, result.purpose);
          origins.set(call.callId, {
            ...(result.locale ? { locale: result.locale } : {}),
            handoff: {
              reason: args.reason,
              trigger: 'model',
              ...(args.summary ? { summary: args.summary } : {}),
            },
          });
        }
      }
    }
  });
  turns.forEach((turn, index) => {
    for (const note of turn.notes) {
      const offer = note.kind === 'form' ? offers.get(note.callId) : undefined;
      if (offer && note.kind === 'form' && note.state === 'shown' && note.purpose !== undefined) {
        show(offer.turn, note.callId, note.name, note.purpose);
        const { id, reason, trigger } = offer.missed;
        origins.set(note.callId, {
          ...(note.locale ? { locale: note.locale } : {}),
          handoff: { reason, trigger, missed: id },
        });
        continue;
      }
      if (note.kind === 'handoff') {
        const target = note.callId === undefined ? undefined : owner.get(note.callId);
        const at = target?.turn ?? index;
        states[at] = note.state;
        if (note.words) {
          words[at] = note.words;
          wordsCall[at] = note.callId;
        } else if (note.callId === undefined || note.callId !== wordsCall[at]) {
          words[at] = undefined;
        }
      } else if (note.state === 'shown' && note.purpose !== undefined) {
        show(index, note.callId, note.name, note.purpose);
        origins.set(note.callId, {
          ...(note.locale ? { locale: note.locale } : {}),
          ...(note.purpose === 'lead'
            ? {}
            : { handoff: { reason: 'visitor_asked', trigger: 'visitor' } }),
        });
      } else if (note.state === 'sent') {
        const at = owner.get(note.callId);
        const list = at && forms[at.turn];
        const form = at && list?.[at.form];
        if (at && list && form) list[at.form] = { ...form, state: 'sent' };
      }
    }
  });
  // A live chat's states go to the answer under which it was asked (ADR-0044): the turn whose
  // handoff is `waiting`, or the turn its first note is in when the visitor's button asked. A
  // chat a colleague joined though nobody asked (ADR-0055, decision 8) goes to the newest answer
  // before its first note, as a press of the button would.
  let chat: number | undefined;
  // Whether a chat is open as the notes go: none before the first, nor once it ended or was missed.
  let open = false;
  turns.forEach((turn, index) => {
    for (const { state, joins } of turn.live) {
      if (state === 'waiting') {
        // The newest turn up to here whose own handoff waits: the model's call, or the form's note.
        const asked = states.slice(0, index + 1).lastIndexOf('waiting');
        chat = asked === -1 ? index : asked;
      } else if (state === 'live' && joins && !open) {
        const answered = turns
          .slice(0, index + 1)
          .findLastIndex((each) => each.answer !== undefined);
        chat = answered === -1 ? index : answered;
      }
      open = state === 'waiting' || state === 'live';
      if (chat !== undefined) {
        states[chat] = state;
        // A live chat needed someone available: words from before it no longer apply.
        words[chat] = undefined;
      }
    }
  });
  // Only one live chat can be going on, the newest: one this page shows as going on while a newer
  // page ended it, or as waiting while a newer page has a person writing, takes the state read.
  const active = (state: HandoffState | undefined): boolean =>
    state === 'waiting' || state === 'live';
  const newest = states.findLastIndex(active);
  states.forEach((state, index) => {
    if (!active(state)) return;
    if (index !== newest) states[index] = 'ended';
    else if (current !== undefined) states[index] = current;
  });
  return { states, words, forms, origins, asked };
}

/**
 * A live chat's state changes on the page (ADR-0044), each after the visible message before its
 * note, by that message's ID. A long chat copies its state note forward with a message, unchanged
 * (`server/live.ts`): a copy changed nothing, so it shows nothing. It has the time of the note it
 * copies: the same as a state note before it on the page, or older than the live notes before it,
 * or, for `live`, not the time of the message's note it comes with (a person's first message
 * comes with the `live` note, at the same time). With `names`, a person joining has the name of their first message, and an end the name
 * of the last one.
 */
function liveNotices(
  oldestFirst: readonly StoredItem[],
  shown: ReadonlySet<string>,
  names: boolean,
): Map<string, LiveNotice[]> {
  const notices = new Map<string, LiveNotice[]>();
  let after: string | undefined;
  /** The page's latest state note, the newest time of any live note, and who wrote last. */
  let previous: LiveNote | undefined;
  let latest = 0;
  let last: string | undefined;
  oldestFirst.forEach((item, index) => {
    if (shown.has(item.id)) after = item.id;
    const note = storedLiveNote(item);
    if (!note) return;
    const newest = latest;
    latest = Math.max(latest, note.at);
    if (note.kind === 'person') last = note.name;
    if (note.kind !== 'state') return;
    const before = previous;
    previous = note;
    const next = oldestFirst[index + 1];
    const along = next && storedLiveNote(next);
    const copy =
      (before?.kind === 'state' && before.state === note.state && before.at === note.at) ||
      (note.state === 'waiting' && note.at < newest) ||
      (note.state === 'live' &&
        along !== undefined &&
        along.kind !== 'state' &&
        along.at !== note.at);
    if (note.state === 'waiting') last = undefined;
    if (copy || after === undefined) return;
    const name = !names
      ? undefined
      : note.state === 'live'
        ? along?.kind === 'person'
          ? along.name
          : undefined
        : note.state === 'ended'
          ? last
          : undefined;
    const list = notices.get(after) ?? [];
    list.push({ state: note.state, at: note.at, ...(name ? { name } : {}) });
    notices.set(after, list.slice(-MAX_NOTICES));
  });
  return notices;
}

/** The payloads a turn's calls define, within the limits; none when the reader fails. */
function turnUi(reader: UiReader, calls: readonly StoredCall[]): readonly ToolUi[] | undefined {
  if (calls.length === 0) return undefined;
  try {
    const ui = reader(calls).slice(0, MAX_TOOL_UI);
    return isToolUiList(ui) ? ui : undefined;
  } catch {
    // A reader that can't read its calls loses the cards, never the conversation.
    return undefined;
  }
}

/**
 * The visible part of stored items, oldest first: messages with their citations, each answer's
 * cards (ADR-0017), and the latest answer's options (ADR-0015). Provider-neutral: it reads the
 * stored items of any store, OpenAI's mapped through `fromConversationItem`.
 */
export function historyFromItems(
  oldestFirst: readonly TimedItem[],
  request: Omit<HistoryRequest, 'signal'>,
): HistoryMessage[] {
  return historyPageFromItems(oldestFirst, request).messages;
}

/**
 * `historyFromItems` with the answers that may be rated: as while it streamed, only each turn's
 * final answer, and not one a guardrail replaced (ADR-0022): the visitor never saw the original,
 * and the replacement isn't the model's own. `generated` has every answer with the model's text, a
 * redacted one included (ADR-0045).
 */
export function historyPageFromItems(
  oldestFirst: readonly TimedItem[],
  {
    replies,
    ui,
    checked = false,
    knowledge,
    approval,
    names = false,
    live,
  }: Omit<HistoryRequest, 'signal'>,
): {
  readonly messages: HistoryMessage[];
  readonly rated: string[];
  readonly generated: string[];
  readonly origins?: ReadonlyMap<string, FormOrigin> | undefined;
  readonly waiting?: ReadonlyMap<string, string> | undefined;
  readonly asked?: ReadonlyMap<string, HandoffArguments> | undefined;
  readonly toPerson?: ReadonlySet<string> | undefined;
} {
  const { messages, turns, toPerson } = readTurns(
    oldestFirst,
    checked,
    knowledge !== undefined,
    approval,
    names,
  );
  const handoffs = readHandoffs(turns, live);
  const asked = new Map<string, HandoffArguments>();
  turns.forEach(({ answer }, index) => {
    const message = answer === undefined ? undefined : messages[answer];
    const args = handoffs.asked[index];
    if (message && args) asked.set(message.id, args);
  });
  turns.forEach(({ answer }, index) => {
    const message = answer === undefined ? undefined : messages[answer];
    const state = handoffs.states[index];
    const forms = handoffs.forms[index] ?? [];
    if (answer === undefined || !message || (state === undefined && forms.length === 0)) return;
    messages[answer] = {
      ...message,
      ...(state === undefined ? {} : { handoff: { state, ...handoffs.words[index] } }),
      ...(forms.length > 0 ? { forms } : {}),
    };
  });
  // The entries of missed chats' offers: a handoff and a form only, never rated or with options.
  const offerIds = new Set(
    turns.flatMap(({ answer, offer }) => {
      const message = offer && answer !== undefined ? messages[answer] : undefined;
      return message ? [message.id] : [];
    }),
  );
  // What happened in a live chat, after the message it followed (ADR-0044).
  const notices = liveNotices(oldestFirst, new Set(messages.map(({ id }) => id)), names);
  messages.forEach((message, index) => {
    const list = notices.get(message.id);
    if (list) messages[index] = { ...message, notices: list };
  });
  // Each card under the answer that asked; a waiting one's arguments, for its fresh handle.
  const waiting = new Map<string, string>();
  for (const { answer, approval: card, plain } of turns) {
    const message = answer === undefined || !card || !plain ? undefined : messages[answer];
    if (answer === undefined || !card || !message) continue;
    const { callId, name, summary, state = 'pending' } = card;
    if (state === 'pending') waiting.set(callId, card.arguments);
    messages[answer] = { ...message, approval: { callId, name, summary, state } };
  }
  // An answer that asks for approval is a question, not one to rate.
  const rated = turns.flatMap(({ answer, plain, approval: card }) => {
    const message = answer === undefined || !plain || card ? undefined : messages[answer];
    return message && !offerIds.has(message.id) ? [message.id] : [];
  });
  // A redacted answer is still the model's (ADR-0045); a card without text has nothing to mark.
  const generated = messages.flatMap(({ id, role, author, text }) =>
    role === 'assistant' && !author && text !== '' ? [id] : [],
  );
  // Every answer shows its turn's cards (ADR-0017).
  if (ui) {
    for (const { answer, calls, plain } of turns) {
      // A replaced answer shows no cards: they came from the turn the checks rejected.
      const message = answer === undefined || !plain ? undefined : messages[answer];
      const payloads = message && turnUi(ui, calls);
      if (answer !== undefined && message && payloads)
        messages[answer] = { ...message, ui: payloads };
    }
  }
  // Only the latest answer offers options, and only while the visitor hasn't replied yet.
  const latest = messages.at(-1);
  const last = turns.at(-1);
  if (
    replies &&
    latest?.role === 'assistant' &&
    latest.author === undefined &&
    !offerIds.has(latest.id) &&
    last?.plain &&
    !last.approval
  ) {
    let items: readonly string[] | undefined;
    try {
      items = replies(last.calls);
    } catch {
      // A source that can't read its call loses the options, never the conversation.
      items = undefined;
    }
    const offered = items && normalizeReplies(items);
    if (offered) messages[messages.length - 1] = { ...latest, replies: offered };
  }
  // Each message has the time of the item whose ID it carries (ADR-0058).
  const times = new Map<string, number>();
  for (const item of oldestFirst) {
    const at = storedTime(item.at);
    if (at !== undefined) times.set(item.id, at);
  }
  messages.forEach((message, index) => {
    const at = times.get(message.id);
    if (at !== undefined) messages[index] = { ...message, at };
  });
  return {
    messages,
    rated,
    generated,
    ...(handoffs.origins.size > 0 ? { origins: handoffs.origins } : {}),
    ...(waiting.size > 0 ? { waiting } : {}),
    ...(asked.size > 0 ? { asked } : {}),
    ...(toPerson.size > 0 ? { toPerson } : {}),
  };
}

/**
 * The history reader of an item store: one page of whole turns, read with `page()`. A conversation
 * the store no longer has answers as one that belongs to someone else, so the two can't be told
 * apart.
 */
export function itemHistory(store: ConversationStore): HistoryReader {
  return async (
    conversationId,
    { signal, before, replies, toPerson, consentNotes, ...request },
  ) => {
    try {
      const { items, next } = await pageOfTurns(
        (cursor, limit) => store.page(conversationId, { before: cursor, limit, signal }),
        startsStoredTurn,
        before,
        turnLeads({ toPerson, consentNotes }),
      );
      // Options belong to the latest answer, which only the latest page has.
      const page = historyPageFromItems(items, {
        ...request,
        replies: before ? undefined : replies,
      });
      return next ? { ...page, next } : page;
    } catch (error) {
      throw await storeFailure(store, conversationId, error, signal);
    }
  };
}

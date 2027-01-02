import { instructionsFor } from '../bot/versions';
import { visitorItem } from '../conversations/items';
import { storeFailure } from '../conversations/owner';
import type { StoredCitation, StoredItem } from '../conversations/port';
import { AskdareError } from '../errors';
import type { InlineFile, TokenUsage, TurnRequest, TurnResult } from '../gateway';
import type { Passage } from '../knowledge/port';
import { callOutputTokens } from '../limits/call-output-tokens';
import type { ProtocolEvent } from '../protocol/events';
import { handoffWordsOf } from '../protocol/handoff';
import type { ToolUi } from '../protocol/tool-ui';
import { needsApproval } from '../tools/define-tool';
import { HANDOFF, handoffOutput } from '../tools/handoff';
import { APPROVAL_OUTPUTS } from '../tools/outputs';
import {
  modelForms,
  SHOW_FORM,
  SHOW_FORM_REFUSED,
  showFormName,
  showFormOutput,
} from '../tools/show-form';
import { SUGGEST_REPLIES, suggestedReplies } from '../tools/suggest-replies';
import { addUsage, ZERO_USAGE } from '../usage';
import { appendOnlyItems } from './append-only';
import { triageApprovals } from './approvals';
import { answerSuggestions, executeCalls } from './calls';
import { CitationRegistry, storedCitation } from './citation-registry';
import { fallbackPort } from './fallback';
import { guardedInstructions } from './instructions';
import { ItemTurn, storedOutputs } from './item-turn';
import type { CallOutput, FunctionCall, PortStep, StepOffer, TurnPort } from './port';
import {
  callsFunctions,
  functionNames,
  LAST_STEP_REFUSED,
  lastStepRule,
  NOT_OFFERED,
  withHiddenHandoff,
} from './step-offer';
import { WebSearchSteps } from './web-search-steps';

/** A provider store's calls send no file store's files. */
const NO_FILES: ReadonlyMap<string, InlineFile | undefined> = new Map();

function isDeadline(signal: AbortSignal): boolean {
  return (
    signal.aborted && signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
  );
}

/**
 * Stores the answer to a `suggest_replies` call that came after the answer, without another model
 * call (ADR-0015). Best effort: if it fails, the next turn answers the call before it starts.
 * Provider stores only; an item store writes them with the step.
 */
async function storeOutputs(request: TurnRequest, outputs: readonly CallOutput[]): Promise<void> {
  try {
    await request.conversations.append(request.conversationId, storedOutputs(outputs), {
      signal: request.signal,
    });
  } catch (error) {
    // The answer is complete: only a visitor who left ends the turn here, not the deadline.
    if (request.signal.aborted && !isDeadline(request.signal)) throw error;
    console.error("[askdare] could not store the outputs of the step's calls; the next turn will.");
  }
}

/**
 * Shows the files the turn's earlier steps found under an answer whose own step searched nothing
 * and cites no file: OpenAI annotates only an answer written in the response that ran the search,
 * so an answer after another tool's step comes without annotations (task 0.8.x-p5). Returns them
 * as stored with the answer; undefined when there are none.
 */
function consultedCitations(
  outcome: PortStep,
  citations: CitationRegistry,
  request: TurnRequest,
): StoredCitation[] | undefined {
  if (outcome.searchedFiles || outcome.citedFiles) return undefined;
  const consulted = citations.consulted();
  for (const source of consulted) {
    const { index, isNew } = citations.register(source.key);
    if (isNew) {
      request.emit({
        type: 'citation',
        messageId: request.messageId,
        index,
        title: source.title,
        url: source.url,
      });
    }
  }
  return consulted.length > 0 ? consulted.map(storedCitation) : undefined;
}

/**
 * Runs one chat turn through a provider's port (ADR-0047, decision 1): the model may call the
 * bot's tools for up to `maxSteps - 1` rounds, and the last step must answer in text. In a
 * conversation the provider keeps, or statelessly from an item store's items. All request
 * parameters are server-controlled.
 */
export async function runTurn<Step extends PortStep>(
  port: TurnPort<Step>,
  request: TurnRequest,
): Promise<TurnResult> {
  const { bot } = request;
  const citations = new CitationRegistry(bot.knowledge?.index, request.observe);
  try {
    return await turn(port, request, citations);
  } finally {
    const unknown = citations.passages?.unknown ?? 0;
    if (unknown > 0) request.observe?.dropped(unknown);
    // Counted, never logged with the text around them (ADR-0025, decision 5).
    if (unknown > 0) {
      console.warn(`[askdare] dropped ${unknown} citation(s) of passages the index doesn't have.`);
    }
  }
}

async function turn(
  port: TurnPort,
  request: TurnRequest,
  citations: CitationRegistry,
): Promise<TurnResult> {
  const { bot } = request;
  // What every call after the first reads: the bot's port, or its fallback's once the turn moved
  // (ADR-0047, decision 10). A turn moves at most once.
  let active = port;
  let moved = false;
  let usage: TokenUsage = ZERO_USAGE;
  // Options the bot's tools defined in this turn; a later call's replace an earlier one's.
  let toolReplies: readonly string[] | undefined;
  // Options the model suggested in this turn; it may do so once (ADR-0015).
  let replies: readonly string[] | undefined;
  // A turn hands off once, and only while the conversation has handoffs left (ADR-0030).
  let handedOff = request.handoff?.offered !== true;
  // A turn shows one form at most (ADR-0031).
  let formShown = request.showForm === undefined;
  const web = new WebSearchSteps(request);
  // The server keeps at most four per answer (server/stream-turn.ts).
  const onUi = (ui: ToolUi): void =>
    request.emit({ type: 'tool.ui', messageId: request.messageId, ...ui });
  // A turn shows one approval card at most (ADR-0038, decision 4).
  let carded = false;
  const callHandlers = {
    onReplies: (items: readonly string[]) => {
      toolReplies = items;
    },
    onUi,
    onPassages: (passages: readonly Passage[]) => {
      citations.addPassages(passages);
      web.searchedKnowledge(passages.length);
    },
  };
  /**
   * The output of the call the visitor answered (ADR-0038): the tool's, run with the stored
   * arguments, when they approved; askdare's `declined` otherwise.
   */
  const answer = async (): Promise<CallOutput[]> => {
    const { approval } = request;
    if (!approval) return [];
    approval.answering?.();
    if (!approval.approve) {
      return [{ callId: approval.callId, output: APPROVAL_OUTPUTS.declined }];
    }
    const { callId, name, arguments: args } = approval;
    return executeCalls([{ callId, name, arguments: args }], request, callHandlers);
  };
  // Model calls the budget holds. A step may call tools only when the call after it is held too.
  let covered = 1;
  const covers = async (call: number): Promise<boolean> => {
    if (covered >= call) return true;
    if (
      request.reserveCall &&
      !(await request.reserveCall(callOutputTokens(bot, active.defaultMaxOutputTokens, call)))
    ) {
      return false;
    }
    covered = call;
    return true;
  };
  try {
    const context = await request.conversations
      .context(request.conversationId, {
        model: port.model,
        signal: request.signal,
      })
      .catch(async (error: unknown) => {
        throw await storeFailure(
          request.conversations,
          request.conversationId,
          error,
          request.signal,
        );
      });
    if (
      context.kind === 'provider' &&
      request.attachments?.some((file) => file.location === 'file-store')
    ) {
      // createChatHandler refuses a file store with a provider store (ADR-0037, decision 3).
      throw new AskdareError('bot_unavailable', {
        cause: "A file store's attachments need a conversation store that keeps items.",
      });
    }
    port.accept(context);
    if (port.appendOnly && context.kind === 'provider') {
      // Its requests are shaped from the stored items (`appendOnlyItems`), which a provider store
      // keeps to itself.
      throw new AskdareError('bot_unavailable', {
        cause:
          'A provider that checks that a conversation is append-only needs a conversation store that keeps items.',
      });
    }
    const replay =
      context.kind === 'items' ? await ItemTurn.start(request, context, answer, port) : undefined;
    // With a provider store, each request sends only what is new since the last one. An
    // acceptance's note goes in right before the visitor's message (ADR-0050, decision 4).
    let input: readonly StoredItem[] = replay
      ? replay.items
      : request.approval
        ? storedOutputs(await answer())
        : [...(request.consentNote ? [request.consentNote] : []), visitorItem(request)];
    // Read once, before the first model call, and kept for the whole turn (ADR-0056): with the
    // tool hidden, no step offers it, and every step's instructions say why. A check still running
    // leaves the tool offered, and a call takes the steps of a handoff as without `hide`.
    const hidden = request.handoff?.offered === true && request.handoff.hidden?.() === true;
    if (hidden) handedOff = true;
    const instructionsNow = (): string =>
      withHiddenHandoff(
        guardedInstructions(bot, instructionsFor(bot, request.promptVersion)(request.context)),
        hidden,
      );
    // Once per turn on an append-only port: during a tool loop the turn's own reasoning goes back,
    // and instructions that changed before it, such as a clock, fail the call (ADR-0047, decision 3).
    let turnInstructions = port.appendOnly ? instructionsNow() : undefined;
    for (let step = 1; step <= bot.limits.maxSteps; step += 1) {
      // The model suggests once, and not after a tool defined options, which win anyway.
      const offer: StepOffer = {
        suggest: replies === undefined && toolReplies === undefined,
        handoff: !handedOff,
        form: !formShown,
        webSearch: (await web.prepare()) > 0,
      };
      const offers = callsFunctions(bot, offer, active.replies);
      const last = step === bot.limits.maxSteps || (offers && !(await covers(step + 1)));
      let outcome: PortStep;
      try {
        outcome = await active.step({
          context,
          items:
            active.appendOnly && replay ? appendOnlyItems(input, active.model.provider) : input,
          opening: replay?.opening ?? [],
          files: replay?.files ?? NO_FILES,
          instructions: turnInstructions ?? instructionsNow(),
          rule: lastStepRule(bot, last, offer, active.replies),
          last,
          offer,
          webSearches: web.allowed,
          webSearch: {
            started: () => web.started(),
            ended: (call) => request.onToolCall?.(call),
          },
          citations,
        });
      } catch (error) {
        // Only the visitor's own message: after a tool call, the block can be about its result, and
        // the tool may have acted.
        if (replay && step === 1 && !request.approval && active.blocked(error)) {
          await replay.block();
        }
        const recovery = await active.recover(error);
        if (!recovery) {
          const next = moved
            ? undefined
            : await fallbackPort(request, {
                port: active,
                error,
                step,
                covered,
                context,
                window: replay?.items,
              });
          if (!next) throw error;
          moved = true;
          active = next;
          turnInstructions = active.appendOnly ? instructionsNow() : undefined;
          step -= 1;
          continue;
        }
        input = replay ? replay.items : [...storedOutputs(recovery.outputs), ...input];
        step -= 1;
        continue;
      }
      usage = addUsage(usage, outcome.usage);
      request.onStep?.({
        model: outcome.model,
        usage: outcome.usage,
        ...(outcome.webSearchCalls > 0 ? { webSearchCalls: outcome.webSearchCalls } : {}),
        ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
        ...(outcome.lostAttempt ? { costPartial: true } : {}),
        ...(outcome.usageKnown ? {} : { usageMissing: true }),
        ...(outcome.byModel ? { byModel: outcome.byModel } : {}),
      });
      // Claude, the reason for append-only ports, keeps refusing a conversation while a declined
      // turn stays in it. So on such a port none of the step's calls run, nothing of it is stored,
      // and a note keeps the turn out of later requests (ADR-0047, decision 4).
      if (active.appendOnly && outcome.reason === 'content_filter') {
        await replay?.decline();
        return { reason: 'content_filter', usage, ...replay?.state };
      }
      // The last step allows no function, but a provider may not hold its model to that. Such a call
      // never runs, and no step follows, so the turn stays within its limits and budget (T51). The
      // same goes for a call on a step that offered no function, when the budget doesn't hold the
      // step it asks for: nothing asked before, since no call was expected.
      const needsStep = outcome.functionCalls.some(
        (call) => call.name !== SUGGEST_REPLIES || !outcome.textItemId,
      );
      if (needsStep && (last || (!offers && !(await covers(step + 1))))) {
        const refused = outcome.functionCalls.map(
          (call): CallOutput => ({ callId: call.callId, output: LAST_STEP_REFUSED }),
        );
        if (replay) await replay.record(outcome, active.stored(outcome, undefined), refused);
        else await storeOutputs(request, refused);
        return { reason: 'max_steps', usage, ...replay?.state };
      }
      const suggestions: FunctionCall[] = [];
      const shows: FunctionCall[] = [];
      const handoffs: FunctionCall[] = [];
      const approvals: FunctionCall[] = [];
      const calls: FunctionCall[] = [];
      for (const call of outcome.functionCalls) {
        if (call.name === SUGGEST_REPLIES) suggestions.push(call);
        else if (call.name === SHOW_FORM && request.showForm) shows.push(call);
        else if (call.name === HANDOFF && request.handoff) handoffs.push(call);
        else if (needsApproval(bot.tools.find((tool) => tool.name === call.name))) {
          approvals.push(call);
        } else calls.push(call);
      }
      // A port that sends every function may get a call the step doesn't offer, such as a second
      // one in the turn, or one on a bot whose replies are off: it changes no options.
      const suggesting =
        !active.sendsEveryTool ||
        functionNames(bot, offer, active.replies).includes(SUGGEST_REPLIES);
      const latest = suggesting ? suggestions.at(-1) : undefined;
      if (latest) replies = suggestedReplies(latest.arguments) ?? [];
      // Forms go out once the step's calls are done, in call order, like cards (ADR-0031).
      const forms: Extract<ProtocolEvent, { type: 'form' }>[] = [];
      const answered = suggesting
        ? [...answerSuggestions(suggestions)]
        : suggestions.map((call): CallOutput => ({ callId: call.callId, output: NOT_OFFERED }));
      // The model hears how a handoff went, and answers around it: one more step. Handoffs go
      // first: a handoff that asks for its contact form is the answer's one form, so a `show_form`
      // in the same answer is refused instead of drawing a second form under it.
      const handedBack: CallOutput[] = [];
      for (const call of handoffs) {
        let output: string;
        if (hidden) {
          // An adapter sends every tool, so a call can come though no step offered it.
          output = NOT_OFFERED;
        } else if (handedOff || !request.handoff) {
          output = handoffOutput('limited');
        } else {
          handedOff = true;
          const { messageId } = request;
          request.emit({ type: 'handoff', messageId, state: 'requested' });
          const result = await request.handoff.run({
            callId: call.callId,
            arguments: call.arguments,
          });
          const { state, form, ...rest } = result;
          const words = handoffWordsOf(rest);
          const spoken = words.message !== undefined || words.link !== undefined;
          // A message form's words come with a second `requested`, before the form.
          if (state !== 'requested' || spoken) {
            request.emit({ type: 'handoff', messageId, state, ...words });
          }
          if (form) {
            formShown = true;
            forms.push({ type: 'form', messageId, callId: call.callId, ...form });
          }
          output = handoffOutput(state, form, request.context.locale, words);
        }
        handedBack.push({ callId: call.callId, output });
      }
      for (const call of shows) {
        const name = showFormName(call.arguments);
        const offered = modelForms(bot.forms).some((form) => form.name === name);
        const shown =
          !formShown && name !== undefined && offered
            ? await request.showForm?.(name, call.callId)
            : undefined;
        if (shown && name !== undefined) {
          formShown = true;
          forms.push({
            type: 'form',
            messageId: request.messageId,
            callId: call.callId,
            name,
            handle: shown.handle,
            purpose: 'lead',
          });
        }
        answered.push({
          callId: call.callId,
          output: shown ? showFormOutput(request.context.locale) : SHOW_FORM_REFUSED,
        });
      }
      // Calls that wait for the visitor's approval don't run (ADR-0038, decision 4). A card ends the
      // turn once the step's other calls are done and stored; its call stays open until the
      // visitor answers it.
      const triaged =
        approvals.length > 0 ? await triageApprovals(approvals, request, carded) : undefined;
      if (triaged?.card) {
        carded = true;
        const outputs = [
          ...answered,
          ...handedBack,
          ...triaged.outputs,
          ...(calls.length > 0 ? await executeCalls(calls, request, callHandlers) : []),
        ];
        for (const form of forms) request.emit(form);
        if (replay) await replay.record(outcome, active.stored(outcome, undefined), outputs);
        else if (outputs.length > 0) await storeOutputs(request, outputs);
        // Once the conversation holds the call, so the visitor can't answer it before.
        request.emit({ type: 'tool.approval', messageId: request.messageId, ...triaged.card });
        // No options and no rating: the card is what the visitor answers.
        return { reason: outcome.reason, usage, ...replay?.state };
      }
      if (triaged) answered.push(...triaged.outputs);
      // Options after the answer end the turn: their call is answered without the model. Models
      // mark text written before any call as commentary, options included, so text followed only
      // by options is the answer; taking another step made the model write it a second time.
      // A call before any text takes one more step.
      const answerItemId =
        outcome.answerItemId ??
        (calls.length === 0 &&
        handoffs.length === 0 &&
        approvals.length === 0 &&
        answered.length > 0
          ? outcome.textItemId
          : undefined);
      if (
        calls.length === 0 &&
        handoffs.length === 0 &&
        approvals.length === 0 &&
        (answered.length === 0 || answerItemId)
      ) {
        for (const form of forms) request.emit(form);
        const consulted = answerItemId
          ? consultedCitations(outcome, citations, request)
          : undefined;
        // The last step's items go in with the answers to its `suggest_replies` calls.
        const storedId = replay
          ? await replay.record(
              outcome,
              active.stored(
                outcome,
                answerItemId && consulted ? new Map([[answerItemId, consulted]]) : undefined,
              ),
              answered,
            )
          : undefined;
        if (!replay && answered.length > 0) await storeOutputs(request, answered);
        // Visitors rate the answer by its stored ID in an item store (ADR-0024).
        const rated = answerItemId && storedId ? storedId(answerItemId) : answerItemId;
        const offered = toolReplies ?? replies;
        return {
          reason: outcome.reason,
          usage,
          ...(rated ? { answerItemId: rated } : {}),
          // A tool's own options win over the model's suggestion (ADR-0015).
          ...(offered ? { replies: offered } : {}),
          ...replay?.state,
        };
      }
      const outputs = [
        ...answered,
        ...handedBack,
        ...(calls.length > 0 ? await executeCalls(calls, request, callHandlers) : []),
      ];
      for (const form of forms) request.emit(form);
      if (replay) {
        // The step's calls are stored only with their outputs, after every call has one.
        await replay.record(outcome, active.stored(outcome, undefined), outputs);
        input = replay.items;
      } else {
        input = storedOutputs(outputs);
      }
    }
    return { reason: 'max_steps', usage, ...replay?.state };
  } catch (error) {
    throw active.failure(error, isDeadline(request.signal));
  } finally {
    await web.settled();
  }
}

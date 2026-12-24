import { type BaseEvent, EventType, type Interrupt, type RunAgentInput } from '@ag-ui/client';
import { type ErrorEvent, prepareUploads, UploadRefused } from '@boldare/askdare-client';
import { adoptThread, type Core, clientError, runError, settled } from './core';
import { EventMapper } from './event-mapper';
import { DECLINED, EXPIRED, resultId } from './interrupt';
import { pickOutgoing, uploadSources } from './outgoing';

/** One run of the agent: its input, where its events go, and what stops it. */
export interface Turn {
  readonly core: Core;
  readonly input: RunAgentInput;
  /** The agent's `pendingInterrupts` when the run started. */
  readonly pending: readonly Interrupt[];
  readonly emit: (event: BaseEvent) => void;
  readonly signal: AbortSignal;
}

const result = (callId: string, content: string): BaseEvent => ({
  type: EventType.TOOL_CALL_RESULT,
  messageId: resultId(callId),
  toolCallId: callId,
  content,
});

/** Reads, checks and uploads the files. Undefined when the run stopped meanwhile. */
async function upload(
  { core, signal }: Turn,
  sources: () => ReturnType<typeof uploadSources>,
): Promise<{ readonly handles: string[] } | { readonly error: ErrorEvent } | undefined> {
  let files: Awaited<ReturnType<typeof prepareUploads>>;
  try {
    files = await prepareUploads(sources(), core.config.attachments);
  } catch (error) {
    if (!(error instanceof UploadRefused)) throw error;
    return { error: clientError(core, 'invalid_input', error.key, error.params) };
  }
  const handles: string[] = [];
  for (const file of files) {
    const uploaded = await core.client.upload(file.blob, file.name, signal);
    if (signal.aborted) return undefined;
    if (!uploaded.ok) {
      return { error: { type: 'error', code: 'upstream_error', message: uploaded.message } };
    }
    handles.push(uploaded.file.id);
  }
  return { handles };
}

/**
 * Sends what the run's input holds for askdare (ADR-0043, decision 1) and emits its answer as
 * AG-UI events, from `RUN_STARTED` to `RUN_FINISHED` or `RUN_ERROR`. Nothing more goes out once
 * the run is stopped.
 */
export async function runTurn(turn: Turn): Promise<void> {
  const { core, input, emit, signal } = turn;
  const ids = { threadId: input.threadId, runId: input.runId };
  emit({ type: EventType.RUN_STARTED, ...ids });
  if (!(await settled(core, emit, signal))) return;
  adoptThread(core, input.threadId, signal);
  // Once compiled, this is the literal `process.env.NODE_ENV`, the only form bundlers replace: a
  // browser has no `process`.
  if (
    input.tools.length > 0 &&
    !core.warned &&
    (process.env as { readonly NODE_ENV?: string }).NODE_ENV !== 'production'
  ) {
    core.warned = true;
    console.warn(
      '[askdare] AskdareAgent ignores the client’s tools: the bot’s tools are defined on the server (ADR-0004).',
    );
  }
  const outgoing = pickOutgoing(input, core.sent);
  if (!outgoing) {
    emit(runError(clientError(core, 'invalid_input', 'error.invalid_input')));
    return;
  }
  const handle = outgoing.kind === 'approval' ? outgoing.handle : outgoing.cancels;
  const card =
    handle === undefined
      ? undefined
      : (turn.pending.find((interrupt) => interrupt.id === handle)?.toolCallId ??
        (core.card?.handle === handle ? core.card.callId : undefined));
  const declined = outgoing.kind === 'approval' && !outgoing.approve;
  if (card && declined) emit(result(card, DECLINED));

  let attachments: string[] = [];
  if (outgoing.kind === 'message') {
    const uploaded = await upload(turn, () => uploadSources(outgoing.parts));
    if (!uploaded || signal.aborted) return;
    if ('error' in uploaded) {
      emit(runError(uploaded.error));
      return;
    }
    attachments = uploaded.handles;
    // Writing instead of answering: the server expires the card.
    if (card) emit(result(card, EXPIRED));
    core.sent.add(outgoing.id);
  }
  if (handle !== undefined) core.card = undefined;

  const mapper = new EventMapper(
    ids,
    outgoing.kind === 'approval' && card ? { callId: card, approved: outgoing.approve } : undefined,
  );
  let ended = false;
  const lost = await core.client.send(
    outgoing.kind === 'message'
      ? { text: outgoing.text, attachments }
      : { text: '', approval: { handle: outgoing.handle, approve: outgoing.approve } },
    (event) => {
      if (ended || signal.aborted) return;
      if (event.type !== 'error') {
        for (const mapped of mapper.push(event)) emit(mapped);
        if (event.type === 'message.end') {
          ended = true;
          core.card = mapper.card;
        }
        return;
      }
      ended = true;
      // A card past its time: a decline has nothing left to do, and must get past it.
      if (declined && event.code === 'not_found') {
        if (card) emit(result(card, EXPIRED));
        emit({ type: EventType.RUN_FINISHED, ...ids });
        return;
      }
      emit(runError(event));
    },
    signal,
  );
  if (ended || signal.aborted) return;
  emit(runError(lost ?? clientError(core, 'upstream_error', 'error.upstream_error')));
}

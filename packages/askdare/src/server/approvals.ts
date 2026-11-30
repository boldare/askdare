import type { Bot } from '../bot/define-bot';
import type { ConversationStore } from '../conversations/port';
import type { ApprovalReader } from '../conversations/provider-history';
import type { ApprovalCall } from '../gateway';
import type { Limits } from '../limits/limits';
import type { HistoryMessage } from '../protocol/history';
import { APPROVAL_TTL_SECONDS, type TokenService } from '../security/tokens';
import { approvalSummary, needsApproval } from '../tools/define-tool';

/*
 * Approving a tool call in the chat (ADR-0038, decision 4), on the server's side: the handle of a
 * card, the card's 10 minutes, and the stored call an answer acts on.
 */

/** Who a card's handle is bound to: the session's visitor, or signed-in user. */
export interface ApprovalOwner {
  readonly visitorId: string;
  readonly key: string | undefined;
}

/** How far back an answer looks for its call: the latest items of the conversation. */
const CALL_LOOKBACK = 100;

/** SHA-256 of a call's arguments as stored, hex: what a card's handle is bound to. */
export async function argumentsHash(args: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(args));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The key of one call's card in the limits store: a pseudonym, never the IDs themselves. */
export const approvalKey = (
  tokens: TokenService,
  conversationId: string,
  callId: string,
): Promise<string> => tokens.pseudonym(`approval:${conversationId}:${callId}`);

/**
 * Issues a card's handle and opens its 10 minutes. With `ttlSeconds`, a reload's handle for the
 * rest of them.
 */
export async function issueApproval(
  tokens: TokenService,
  limits: Limits,
  bot: Bot,
  owner: ApprovalOwner,
  conversationId: string,
  call: ApprovalCall,
  ttlSeconds?: number,
): Promise<string> {
  const grant = {
    visitorId: owner.visitorId,
    identityKey: owner.key,
    conversationId,
    callId: call.callId,
    name: call.name,
    hash: await argumentsHash(call.arguments),
  };
  if (ttlSeconds === undefined) {
    await limits.openApproval(await approvalKey(tokens, conversationId, call.callId));
  }
  return (await tokens.issueApproval(bot.id, grant, ttlSeconds ?? APPROVAL_TTL_SECONDS)).token;
}

/** Rebuilds cards from stored calls (ADR-0038); undefined for a bot without approval tools. */
export function approvalReader(bot: Bot): ApprovalReader | undefined {
  if (!bot.tools.some((tool) => tool.approval)) return undefined;
  return (call) => {
    const tool = bot.tools.find((each) => each.name === call.name);
    return needsApproval(tool)
      ? approvalSummary(tool, call.arguments, () =>
          console.error(
            `[askdare] approval summary of tool "${tool.name}" failed while reading the history.`,
          ),
        )
      : undefined;
  };
}

/**
 * Gives each waiting card in the history a handle for the rest of its 10 minutes, or shows it as
 * `expired` once they are over. The limits store keeps when they end; without it (another instance
 * with an in-memory store, or a store that fails), the card shows as expired.
 */
export async function withApprovalHandles(
  tokens: TokenService,
  limits: Limits,
  bot: Bot,
  owner: ApprovalOwner,
  conversationId: string,
  messages: readonly HistoryMessage[],
  waiting: ReadonlyMap<string, string> | undefined,
): Promise<HistoryMessage[]> {
  return Promise.all(
    messages.map(async (message): Promise<HistoryMessage> => {
      const card = message.approval;
      if (card?.state !== 'pending') return message;
      const args = waiting?.get(card.callId);
      const left =
        args === undefined
          ? 0
          : await limits
              .approvalLeft(await approvalKey(tokens, conversationId, card.callId))
              .catch(() => 0);
      if (args === undefined || left < 1000) {
        return { ...message, approval: { ...card, state: 'expired' } };
      }
      const handle = await issueApproval(
        tokens,
        limits,
        bot,
        owner,
        conversationId,
        { callId: card.callId, name: card.name, arguments: args },
        Math.floor(left / 1000),
      );
      return { ...message, approval: { ...card, handle } };
    }),
  );
}

/**
 * The stored call a card's answer acts on, read from the conversation's latest items, never from
 * the request: `missing` when it isn't there, `answered` once it has an output.
 */
export async function storedCall(
  conversations: ConversationStore,
  conversationId: string,
  callId: string,
  signal: AbortSignal,
): Promise<
  | { readonly kind: 'waiting'; readonly call: ApprovalCall }
  | { readonly kind: 'answered' | 'missing' }
> {
  const { items } = await conversations.page(conversationId, { limit: CALL_LOOKBACK, signal });
  let call: ApprovalCall | undefined;
  for (const item of items) {
    if (item.type === 'call_output' && item.callId === callId) return { kind: 'answered' };
    if (item.type === 'call' && item.callId === callId) {
      call = { callId, name: item.name, arguments: item.arguments };
    }
  }
  return call ? { kind: 'waiting', call } : { kind: 'missing' };
}

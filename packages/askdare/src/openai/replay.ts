import { toResponseInputItem } from 'openai/lib/responses/ResponseInputItems';
import type {
  ResponseInputItem,
  ResponseOutputItem,
  ResponseOutputMessage,
} from 'openai/resources/responses/responses';
import type { Bot } from '../bot/define-bot';
import { newItemId } from '../conversations/items';
import type { CompactionModel, StoredItem, StoredPart } from '../conversations/port';
import { withConsulted } from '../turn/consulted';
import { type CitationContext, textCitations } from './citations';
import { type InlineFiles, type MissingFiles, toResponseInput } from './items';
import type { ProviderProfile } from './profiles/profile';

/** The `provider` of native items written by OpenAI models. */
const PROVIDER = 'openai';

/**
 * The family a model's reasoning carries over within: `gpt-5.6-sol`, `gpt-5.6-terra` and
 * `gpt-5.6-luna` reuse each other's reasoning, the GPT-5.6 and GPT-5.5 families don't
 * (https://developers.openai.com/api/docs/guides/reasoning#preserve-reasoning-across-calls).
 * A dated snapshot belongs to its model's family. A wrong guess costs tokens only: the API leaves
 * out reasoning it can't use.
 */
export function modelFamily(model: string): string {
  return model.replace(/-\d{4}-\d{2}-\d{2}$/, '').replace(/-[a-z]+$/, '');
}

/**
 * The model a bot's conversations are replayed to, for `context()`, reasoning and compaction items.
 * On another provider the family is the whole model ID: OpenAI's families say nothing there, and
 * reasoning that one model wrote may be refused by the next.
 */
export function compactionModel(
  model: string,
  profile?: ProviderProfile | undefined,
): CompactionModel {
  return profile
    ? { provider: profile.id, family: model }
    : { provider: PROVIDER, family: modelFamily(model) };
}

/**
 * The bot's prompt cache key: every request of its turns, and the compactions after them, share
 * a prefix.
 */
export function promptCacheKey(bot: Bot): string {
  return `askdare:${bot.id}`;
}

/**
 * An assistant message's ID as another provider gets it: OpenAI's `msg_` form, which OpenRouter's
 * examples use, from the stored ID, so every replay sends the same bytes. The item goes back in
 * its output form rather than as a plain string: S6b replayed that form with every upstream it
 * tried, it is the one OpenRouter documents, and it can carry a refusal.
 */
function outputMessageId(stored: string): string {
  return `msg_${stored
    .replace(/^(?:itm|msg)_/, '')
    .replace(/\W/g, '')
    .slice(0, 60)}`;
}

/** Whether a stored part gives an output message any text. */
const hasText = (part: StoredPart): boolean =>
  (part.type === 'text' || part.type === 'refusal') && part.text.trim() !== '';

/**
 * A stored item as input for a stateless request (`store: false`), or nothing when the model
 * mustn't see it. Deterministic, so a replayed turn renders the same tokens every time and the
 * prompt cache keeps matching (ADR-0024, decision 3):
 * - assistant messages go back in their output form, with their phase;
 * - native items go back as they came, only to the provider that wrote them, and reasoning only to
 *   its model family;
 * - everything else as `toResponseInput` writes it for an OpenAI conversation, with a placeholder
 *   for each file in `missing`, and the file store's files inline from `inline`.
 */
export function toReplayInput(
  item: StoredItem,
  model: CompactionModel,
  missing?: MissingFiles,
  inline?: InlineFiles,
): ResponseInputItem | undefined {
  if (item.type === 'native') {
    if (item.provider !== model.provider) return undefined;
    if (item.family !== undefined && item.family !== model.family) return undefined;
    return item.data as ResponseInputItem;
  }
  if (item.type === 'message' && item.role === 'assistant') {
    const elsewhere = model.provider !== PROVIDER;
    const parts = elsewhere ? item.parts.filter(hasText) : item.parts;
    // An answer can end up empty, as when it was only a marker; OpenRouter refuses such a message.
    if (elsewhere && parts.length === 0) return undefined;
    return {
      type: 'message',
      // OpenAI doesn't need the output message's ID in a stateless request, whatever the SDK types
      // say. OpenRouter documents it as required.
      ...(elsewhere ? { id: outputMessageId(item.id) } : {}),
      role: 'assistant',
      status: 'completed',
      ...(item.phase ? { phase: item.phase } : {}),
      content: parts.flatMap((part): Record<string, unknown>[] =>
        part.type === 'refusal'
          ? [{ type: 'refusal', refusal: part.text }]
          : part.type === 'text'
            ? [{ type: 'output_text', text: part.text, annotations: [] }]
            : [],
      ),
    } as unknown as ResponseInputItem;
  }
  return toResponseInput(item, missing, inline);
}

/** Stored items as the input of a stateless request, oldest first. */
export function replayInput(
  items: readonly StoredItem[],
  model: CompactionModel,
  missing?: MissingFiles,
  inline?: InlineFiles,
): ResponseInputItem[] {
  return items.flatMap((item) => toReplayInput(item, model, missing, inline) ?? []);
}

function messageParts(message: ResponseOutputMessage, context: CitationContext): StoredPart[] {
  return message.content.flatMap((part): StoredPart[] => {
    if (part.type === 'refusal') return [{ type: 'refusal', text: part.refusal }];
    if (part.type !== 'output_text') return [];
    // Titles and URLs are stored with the text, so history needs neither the search nor its
    // results (ADR-0024, decision 8).
    const citations = textCitations(part.text, part.annotations, context);
    return [
      citations.length > 0
        ? { type: 'text', text: part.text, citations }
        : { type: 'text', text: part.text },
    ];
  });
}

/**
 * Output items kept as native state: the model's encrypted reasoning, and the searches it ran
 * (file search with its results, web search with its action), as an OpenAI conversation keeps
 * them. Nothing else is replayed: a type askdare doesn't request can't become input that the model
 * reads with more authority.
 */
const NATIVE: ReadonlySet<string> = new Set(['reasoning', 'file_search_call', 'web_search_call']);

/**
 * One output item of a stateless response as stored, with a new ID. Messages become assistant
 * messages and function calls calls; reasoning becomes native state tagged with the model family,
 * and searches native state for any OpenAI model. Other items are left out.
 */
export function fromResponseOutput(
  output: ResponseOutputItem,
  model: CompactionModel,
  context: CitationContext,
): StoredItem | undefined {
  const id = newItemId();
  if (output.type === 'message') {
    return {
      id,
      type: 'message',
      role: 'assistant',
      ...(output.phase ? { phase: output.phase } : {}),
      parts: withConsulted(messageParts(output, context), context.consulted?.get(output.id)),
    };
  }
  if (output.type === 'function_call') {
    return {
      id,
      type: 'call',
      callId: output.call_id,
      name: output.name,
      arguments: output.arguments,
    };
  }
  if (!NATIVE.has(output.type)) return undefined;
  const data = toResponseInputItem(output);
  if (!data) return undefined;
  return output.type === 'reasoning'
    ? { id, type: 'native', provider: model.provider, family: model.family, data }
    : { id, type: 'native', provider: model.provider, data };
}

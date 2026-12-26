import type { ConversationItem } from 'openai/resources/conversations/items';
import type { ResponseInputContent, ResponseInputItem } from 'openai/resources/responses/responses';
import { missingAttachmentText } from '../attachments/missing';
import { newItemId } from '../conversations/items';
import { PAGE_CONTEXT_MARKER } from '../conversations/page-context';
import type { StoredItem, StoredPart } from '../conversations/port';
import type { InlineFile } from '../gateway';
import { withConsulted } from '../turn/consulted';
import { type CitationContext, textCitations } from './citations';
import { pageContextPart } from './page-context';

/** What `pageContextPart` puts before the page's description. */
const PAGE_CONTEXT_PREFIX = (pageContextPart('') as { text: string }).text;

/** File IDs that OpenAI no longer has, which a request sends as a placeholder instead. */
export type MissingFiles = ReadonlySet<string>;

/** A file from the app's file store, as a request sends it: its bytes as a Base64 data URL. */
export interface InlineInput {
  readonly url: string;
  readonly filename: string;
}

/**
 * The file store's files a request sends inline (ADR-0037, decision 2), by ID. A file part kept
 * in the file store that isn't here, or is here as `undefined`, goes in as a placeholder.
 */
export type InlineFiles = ReadonlyMap<string, InlineInput | undefined>;

const NONE: MissingFiles = new Set();
const NO_INLINE: InlineFiles = new Map();

/** A file's bytes as a data URL, once per turn: the same bytes always give the same string. */
export function inlineInput(file: InlineFile): InlineInput {
  return {
    url: `data:${file.mime};base64,${Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength).toString('base64')}`,
    filename: file.filename,
  };
}

/** The file store's files as read for a request or turn, each encoded once. */
export function encodeFiles(files: ReadonlyMap<string, InlineFile | undefined>): InlineFiles {
  return new Map(
    [...files].map(([id, file]): [string, InlineInput | undefined] => [
      id,
      file ? inlineInput(file) : undefined,
    ]),
  );
}

/**
 * The detail images are sent with. `high` caps an image at 2,500 patches on current models, so
 * `IMAGE_TOKENS` covers it; `auto` reads newer models' images at full size, up to 30,000 patches
 * (https://developers.openai.com/api/docs/guides/images-vision#model-sizing-behavior).
 * PDFs are sent without one: see `PDF_PAGE_TOKENS`.
 */
export const IMAGE_DETAIL = 'high';

function inputContent(
  part: StoredPart,
  missing: MissingFiles,
  inline: InlineFiles,
): ResponseInputContent | undefined {
  switch (part.type) {
    case 'text':
    case 'refusal':
      return { type: 'input_text', text: part.text };
    case 'page_context':
      return pageContextPart(part.text);
    case 'file': {
      if (part.location === 'file-store') {
        // The bytes themselves, in the same JSON on every replay (ADR-0037, decision 2).
        const file = inline.get(part.fileId);
        if (!file) return { type: 'input_text', text: missingAttachmentText(part) };
        return part.kind === 'image'
          ? { type: 'input_image', image_url: file.url, detail: IMAGE_DETAIL }
          : { type: 'input_file', filename: file.filename, file_data: file.url };
      }
      if (missing.has(part.fileId))
        return { type: 'input_text', text: missingAttachmentText(part) };
      return part.kind === 'image'
        ? { type: 'input_image', file_id: part.fileId, detail: IMAGE_DETAIL }
        : { type: 'input_file', file_id: part.fileId };
    }
    default:
      return undefined;
  }
}

/**
 * A stored item as Responses API input, for appending to an OpenAI conversation. Deterministic:
 * the same item always gives the same JSON. A message of one plain text part is sent as a string,
 * as askdare always has. Another provider's native items have no OpenAI form. A file in `missing`,
 * or a file-store file that `inline` doesn't have, goes in as a text placeholder (ADR-0037,
 * decision 6).
 */
export function toResponseInput(
  item: StoredItem,
  missing: MissingFiles = NONE,
  inline: InlineFiles = NO_INLINE,
): ResponseInputItem | undefined {
  switch (item.type) {
    case 'message': {
      const [only, ...rest] = item.parts;
      if (only?.type === 'text' && rest.length === 0 && !only.citations?.length) {
        return { role: item.role, content: only.text };
      }
      if (item.role === 'assistant') {
        // An assistant message replayed as input, as spike S7 sent it; the SDK types want an ID.
        return {
          type: 'message',
          role: 'assistant',
          status: 'completed',
          ...(item.phase ? { phase: item.phase } : {}),
          content: item.parts.flatMap((part): Record<string, unknown>[] =>
            part.type === 'refusal'
              ? [{ type: 'refusal', refusal: part.text }]
              : part.type === 'text'
                ? [{ type: 'output_text', text: part.text, annotations: [] }]
                : [],
          ),
        } as unknown as ResponseInputItem;
      }
      return {
        type: 'message',
        role: item.role,
        content: item.parts.flatMap((part) => inputContent(part, missing, inline) ?? []),
      };
    }
    case 'call':
      return {
        type: 'function_call',
        call_id: item.callId,
        name: item.name,
        arguments: item.arguments,
      };
    case 'call_output':
      return { type: 'function_call_output', call_id: item.callId, output: item.output };
    case 'native':
      return item.provider === 'openai' ? (item.data as ResponseInputItem) : undefined;
    default:
      return undefined;
  }
}

function storedParts(
  content: Extract<ConversationItem, { type: 'message' }>['content'],
  context: CitationContext,
): StoredPart[] {
  return content.flatMap((part): StoredPart[] => {
    switch (part.type) {
      case 'input_text':
        if (part.text.startsWith(PAGE_CONTEXT_MARKER)) {
          const text = part.text.startsWith(PAGE_CONTEXT_PREFIX)
            ? part.text.slice(PAGE_CONTEXT_PREFIX.length)
            : part.text.slice(PAGE_CONTEXT_MARKER.length).trimStart();
          return [{ type: 'page_context', text }];
        }
        return [{ type: 'text', text: part.text }];
      case 'output_text': {
        const citations = textCitations(part.text, part.annotations, context);
        return [
          citations.length > 0
            ? { type: 'text', text: part.text, citations }
            : { type: 'text', text: part.text },
        ];
      }
      case 'refusal':
        return [{ type: 'refusal', text: part.refusal }];
      case 'input_image':
        return part.file_id ? [{ type: 'file', fileId: part.file_id, kind: 'image' }] : [];
      case 'input_file':
        return part.file_id ? [{ type: 'file', fileId: part.file_id, kind: 'pdf' }] : [];
      default:
        // New content types appear in SDK minor releases.
        return [];
    }
  });
}

/**
 * An item of an OpenAI conversation as a stored item. Items askdare doesn't model (reasoning,
 * search calls, and types the SDK adds later) are kept as native OpenAI state.
 */
export function fromConversationItem(
  item: ConversationItem,
  context: CitationContext = { sources: new Map() },
): StoredItem {
  const id = 'id' in item && typeof item.id === 'string' ? item.id : newItemId();
  if (
    item.type === 'message' &&
    (item.role === 'user' || item.role === 'assistant' || item.role === 'developer')
  ) {
    return {
      id,
      type: 'message',
      role: item.role,
      ...(item.phase ? { phase: item.phase } : {}),
      parts: withConsulted(storedParts(item.content, context), context.consulted?.get(id)),
    };
  }
  if (item.type === 'function_call') {
    return {
      id,
      type: 'call',
      callId: item.call_id,
      name: item.name,
      arguments: item.arguments,
    };
  }
  if (
    item.type === 'function_call_output' &&
    typeof item.output === 'string' &&
    typeof item.call_id === 'string'
  ) {
    return { id, type: 'call_output', callId: item.call_id, output: item.output };
  }
  return { id, type: 'native', provider: 'openai', data: item };
}

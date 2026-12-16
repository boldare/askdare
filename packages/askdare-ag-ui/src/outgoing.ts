import type { ContentPart, RunAgentInput } from '@ag-ui/client';
import { UploadRefused, type UploadSource } from '@boldare/askdare-client';

/** What one run sends: the visitor's newest message, or their answer to an approval card. */
export type Outgoing =
  | {
      readonly kind: 'message';
      readonly id: string;
      readonly text: string;
      readonly parts: readonly ContentPart[];
      /** The card the message cancels: the server expires it, as when a visitor writes instead. */
      readonly cancels?: string;
    }
  | {
      readonly kind: 'approval';
      readonly handle: string;
      readonly approve: boolean;
    };

const approvedOf = (payload: unknown): unknown =>
  typeof payload === 'object' && payload !== null
    ? (payload as { approved?: unknown }).approved
    : undefined;

/**
 * Picks what leaves the browser (ADR-0043, decision 1): the answer in `resume`, else the last
 * message when it is the visitor's new one. Everything else in the input stays here. Undefined
 * when there is nothing to send: no message, a last message that isn't the visitor's, a message
 * already sent (`sent` holds their IDs), or a `resume` that isn't one answer.
 */
export function pickOutgoing(
  input: RunAgentInput,
  sent: ReadonlySet<string>,
): Outgoing | undefined {
  const last = input.messages.at(-1);
  const newest =
    last?.role === 'user' && !sent.has(last.id)
      ? {
          kind: 'message' as const,
          id: last.id,
          text:
            typeof last.content === 'string'
              ? last.content
              : last.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(''),
          parts:
            typeof last.content === 'string'
              ? []
              : last.content.filter((part) => part.type !== 'text'),
        }
      : undefined;
  if (input.resume !== undefined) {
    const [answer, ...others] = input.resume;
    if (!answer || others.length > 0) return undefined;
    if (answer.status === 'cancelled') {
      // Steering away: a new message instead of an answer.
      return newest
        ? { ...newest, cancels: answer.interruptId }
        : { kind: 'approval', handle: answer.interruptId, approve: false };
    }
    const approved = approvedOf(answer.payload);
    return answer.status === 'resolved' && typeof approved === 'boolean'
      ? { kind: 'approval', handle: answer.interruptId, approve: approved }
      : undefined;
  }
  if (!newest || (newest.text === '' && newest.parts.length === 0)) return undefined;
  return newest;
}

const NAMES = { image: 'image', document: 'document' } as const;

/**
 * The message's files as the page holds them: `image` parts as images and `document` parts as
 * PDFs, from inline data or a `data:` or `blob:` URL. Throws `UploadRefused` for any other part or
 * source, such as a provider's file ID (ADR-0004), audio or video.
 */
export function uploadSources(parts: readonly ContentPart[]): UploadSource[] {
  return parts.map((part) => {
    if (part.type !== 'image' && part.type !== 'document') {
      throw new UploadRefused('attachment.unsupported');
    }
    const { source } = part;
    const url =
      source.type === 'data'
        ? `data:${source.mimeType};base64,${source.value}`
        : source.type === 'url' && /^(data|blob):/.test(source.value)
          ? source.value
          : undefined;
    if (url === undefined) throw new UploadRefused('attachment.unsupported');
    const name = (part.metadata as { filename?: unknown } | undefined)?.filename;
    return {
      url,
      name: typeof name === 'string' && name !== '' ? name : NAMES[part.type],
      mediaType: source.mimeType ?? '',
      kind: part.type === 'image' ? 'image' : 'pdf',
    };
  });
}

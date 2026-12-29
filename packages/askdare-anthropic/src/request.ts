import type Anthropic from '@anthropic-ai/sdk';
import type { ModelCall, StoredItem, StoredPart } from '@boldare/askdare';
import { canonicalJson, sha256 } from './canonical-json';
import { isFallback } from './fallback';
import { type Block, isThinking, type NativeData, nativeData, thinkingHash } from './native-data';

/** The `id` of this adapter, which marks its native items. */
export const PROVIDER = 'anthropic';

/** The output limit of a call whose bot sets none, thinking included (ADR-0047, decision 4). */
export const DEFAULT_MAX_TOKENS = 4_096;

/**
 * What a file part becomes when the call holds no bytes for it, or bytes of a type Claude doesn't
 * take inline. Core sends its own placeholder text for a file that is gone.
 */
export const FILE_PLACEHOLDER = '[The visitor attached a file here, which this chat cannot read.]';

/** The image types Claude takes inline (`Base64ImageSource.media_type`). */
const IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);
const PDF_TYPE = 'application/pdf';

/** The efforts Claude takes (`OutputConfig.effort`). */
export const CLAUDE_EFFORTS: readonly ('low' | 'medium' | 'high' | 'xhigh' | 'max')[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

type Role = 'user' | 'assistant' | 'system';

/** Content from one source: an item, or a native item's content in place of what it covers. */
interface Part {
  readonly blocks: readonly Block[];
  /** For a native item's content, whose thinking may go back. */
  readonly native?: { readonly data: NativeData; readonly stripped: boolean } | undefined;
}

interface Segment {
  readonly role: Role;
  readonly parts: Part[];
}

/** A native item that can stand for the items it covers. */
interface Replay {
  readonly data: NativeData;
  /** Its own place in the items, for rule 6's boundary. */
  readonly index: number;
}

/** A request as sent, with what its answer's native item keeps. */
export interface BuiltRequest {
  /** `fallbacks` is a field of the beta API only, set only when `fallback` is. */
  readonly body: Anthropic.MessageStreamParams & { readonly fallbacks?: 'default' };
  /** The hash of the whole request, its note included. */
  readonly prefix: string;
  /** The hash of the last thinking block it sends, or null. */
  readonly previous: string | null;
  /** The request goes to the beta API, with the beta of the retry after a refusal. */
  readonly fallback: boolean;
}

export interface BuildOptions {
  /**
   * Leaves out the thinking of every native item before the last visitor message: the one retry
   * after Claude's prefix check refused a request (ADR-0047, decision 3, rule 6).
   */
  readonly stripEarlierTurns?: boolean;
  /** The bot's model has `refusalFallback`: Anthropic may retry a refusal on another model. */
  readonly refusalFallback?: boolean;
}

const byName = (a: { readonly name: string }, b: { readonly name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

const isUserMessage = (item: StoredItem): boolean =>
  item.type === 'message' && item.role === 'user';

/** A call's arguments as `tool_use` input: an object, or `{}` when they don't parse to one. */
function input(text: string): Readonly<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Readonly<Record<string, unknown>>)
      : {};
  } catch {
    return {};
  }
}

/** Claude refuses empty text blocks. */
const textBlock = (text: string): Block[] => (text.trim() === '' ? [] : [{ type: 'text', text }]);

type CallFiles = ModelCall['files'];

/**
 * A file part as Claude reads it (ADR-0047, decision 4): its bytes inline, from the app's file
 * store, never through Anthropic's Files API. Only the five types core detects from the bytes go
 * out, with no Claude citations, so knowledge keeps askdare's markers.
 */
function fileBlocks(fileId: string, files: CallFiles): Block[] {
  const file = files.get(fileId);
  if (file === undefined) return textBlock(FILE_PLACEHOLDER);
  const { bytes, mime } = file;
  const data = (): string =>
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  if (IMAGE_TYPES.has(mime)) {
    return [{ type: 'image', source: { type: 'base64', media_type: mime, data: data() } }];
  }
  if (mime === PDF_TYPE) {
    // The name as OpenAI's requests send it: core's sanitized name with the type's extension.
    return [
      {
        type: 'document',
        source: { type: 'base64', media_type: PDF_TYPE, data: data() },
        title: file.filename,
      },
    ];
  }
  return textBlock(FILE_PLACEHOLDER);
}

function partBlocks(part: StoredPart, files: CallFiles): Block[] {
  switch (part.type) {
    case 'text':
    case 'refusal':
      return textBlock(part.text);
    case 'file':
      return fileBlocks(part.fileId, files);
    default:
      return [];
  }
}

/**
 * The native items that can stand for what they cover, by the place of the first item they cover:
 * their data is this adapter's, every covered item is there and is part of an answer, and the calls
 * it covers are those its `tool_use` blocks name. Content with a `fallback` block goes back only
 * with the beta, which Anthropic requires for it, so a call without `refusalFallback` sends what
 * it covers instead.
 */
function replays(
  items: readonly StoredItem[],
  fallback: boolean,
): {
  readonly byPlace: ReadonlyMap<number, Replay>;
  readonly covered: ReadonlySet<string>;
} {
  const places = new Map<string, number>();
  items.forEach((item, index) => {
    if (!places.has(item.id)) places.set(item.id, index);
  });
  const byPlace = new Map<number, Replay>();
  const covered = new Set<string>();
  items.forEach((item, index) => {
    if (item.type !== 'native' || item.provider !== PROVIDER) return;
    const data = nativeData(item.data);
    // An item that covers nothing gets no place: Math.min() of no places is Infinity.
    const covers = item.covers ?? [];
    if (data === undefined || (!fallback && data.content.some(isFallback))) return;
    const found = covers.map((id) => {
      const place = places.get(id);
      return place === undefined ? undefined : { place, item: items[place] };
    });
    const answer = found.every(
      (each) =>
        each?.item !== undefined &&
        !covered.has(each.item.id) &&
        (each.item.type === 'call' ||
          (each.item.type === 'message' && each.item.role === 'assistant')),
    );
    if (!answer || new Set(covers).size !== covers.length) return;
    const callIds = found
      .flatMap((each) => (each?.item?.type === 'call' ? [each.item.callId] : []))
      .sort();
    const toolUses = data.content
      .flatMap((block) => (block.type === 'tool_use' ? [String(block['id'])] : []))
      .sort();
    if (callIds.join('\n') !== toolUses.join('\n')) return;
    const at = Math.min(...found.map((each) => each?.place ?? index));
    for (const id of covers) covered.add(id);
    byPlace.set(at, { data, index });
  });
  return { byPlace, covered };
}

/**
 * Where thinking stops going back: native items at or before this place send none. A native item
 * with `strip` keeps out the turns before its own, as the retry that wrote it did, and the retry
 * itself keeps out every turn before the visitor's latest message.
 */
function stripBoundary(items: readonly StoredItem[], retry: boolean): number {
  let boundary = -1;
  let lastUser = -1;
  items.forEach((item, index) => {
    if (isUserMessage(item)) lastUser = index;
    if (item.type === 'native' && item.provider === PROVIDER && nativeData(item.data)?.strip) {
      boundary = Math.max(boundary, lastUser);
    }
  });
  return retry ? Math.max(boundary, lastUser) : boundary;
}

/** The items as messages, oldest first, each native item's content in place of what it covers. */
function segmentsOf(
  items: readonly StoredItem[],
  files: CallFiles,
  boundary: number,
  fallback: boolean,
): Segment[] {
  const { byPlace, covered } = replays(items, fallback);
  const segments: Segment[] = [];
  items.forEach((item, index) => {
    const replay = byPlace.get(index);
    if (replay !== undefined) {
      segments.push({
        role: 'assistant',
        parts: [
          {
            blocks: replay.data.content,
            native: { data: replay.data, stripped: replay.index <= boundary },
          },
        ],
      });
      return;
    }
    if (covered.has(item.id)) return;
    switch (item.type) {
      case 'message': {
        const blocks = item.parts.flatMap((part) => partBlocks(part, files));
        if (blocks.length === 0) return;
        const role: Role = item.role === 'developer' ? 'system' : item.role;
        segments.push({ role, parts: [{ blocks }] });
        return;
      }
      case 'call':
        segments.push({
          role: 'assistant',
          parts: [
            {
              blocks: [
                {
                  type: 'tool_use',
                  id: item.callId,
                  name: item.name,
                  input: input(item.arguments),
                },
              ],
            },
          ],
        });
        return;
      case 'call_output':
        segments.push({
          role: 'user',
          parts: [
            { blocks: [{ type: 'tool_result', tool_use_id: item.callId, content: item.output }] },
          ],
        });
        return;
      default:
        return;
    }
  });
  return segments;
}

/**
 * Whether Claude takes a `system` message here: right after a `user` message, and before an
 * `assistant` message or at the end, other `system` messages aside (S15's placement table).
 */
function placedWell(segments: readonly Segment[], index: number): boolean {
  let before = index - 1;
  while (segments[before]?.role === 'system') before -= 1;
  let after = index + 1;
  while (segments[after]?.role === 'system') after += 1;
  const next = segments[after];
  return segments[before]?.role === 'user' && (next === undefined || next.role === 'assistant');
}

/** Consecutive messages of one role as one. */
function merged(segments: readonly Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const segment of segments) {
    const last = out.at(-1);
    if (last?.role === segment.role) last.parts.push(...segment.parts);
    else out.push({ role: segment.role, parts: [...segment.parts] });
  }
  return out;
}

function claudeEffort(effort: string | undefined): (typeof CLAUDE_EFFORTS)[number] | undefined {
  return CLAUDE_EFFORTS.find((each) => each === effort);
}

/**
 * The Messages API request for one model call (ADR-0047, decisions 3 and 4), a pure function of
 * the call. Thinking goes back only where the running hash of what came before it, as sent, still
 * matches the hash its answer stored, and where it follows the last thinking block sent so far.
 */
export function buildRequest(call: ModelCall, options: BuildOptions = {}): BuiltRequest {
  const system: Anthropic.TextBlockParam[] = [{ type: 'text', text: call.instructions }];
  const tools = call.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  }));
  const fallback = options.refusalFallback === true;
  const boundary = stripBoundary(call.items, options.stripEarlierTurns === true);
  const segments = segmentsOf(call.items, call.files, boundary, fallback);
  const sent = merged(
    segments.filter((segment, index) => segment.role !== 'system' || placedWell(segments, index)),
  );
  if (call.note !== undefined && call.note.trim() !== '') {
    const note: Part = { blocks: [{ type: 'text', text: call.note }] };
    const last = sent.at(-1);
    if (last?.role === 'system') last.parts.push(note);
    else sent.push({ role: 'system', parts: [note] });
  }
  let hash = sha256(canonicalJson([system, [...tools].sort(byName)]));
  let previous: string | null = null;
  const messages = sent.map((segment) => {
    const content = segment.parts.flatMap((part, index) => {
      const { native } = part;
      if (native === undefined) return part.blocks;
      const last = part.blocks.filter(isThinking).at(-1);
      const keep =
        index === 0 &&
        last !== undefined &&
        !native.stripped &&
        native.data.prefix === hash &&
        (previous === null || native.data.previous === previous);
      if (!keep) return part.blocks.filter((block) => !isThinking(block));
      previous = thinkingHash(last);
      return part.blocks;
    });
    hash = sha256(
      `${hash}${canonicalJson([segment.role, content.filter((block) => !isThinking(block))])}`,
    );
    return { role: segment.role, content };
  });
  const effort = claudeEffort(call.settings.reasoningEffort);
  const schema = call.outputSchema?.schema;
  // Claude's JSON schema output format takes no name, so `outputSchema.name` isn't sent.
  const format = schema === undefined ? undefined : { type: 'json_schema' as const, schema };
  return {
    body: {
      model: call.model,
      max_tokens: call.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
      system,
      // Claude's own blocks go back as returned, which the SDK's param types can't describe.
      messages: messages as unknown as Anthropic.MessageParam[],
      ...(tools.length > 0
        ? {
            tools: tools as unknown as Anthropic.Tool[],
            tool_choice: { type: call.toolChoice },
          }
        : {}),
      cache_control: { type: 'ephemeral' },
      metadata: { user_id: call.endUser },
      ...(effort === undefined && format === undefined
        ? {}
        : {
            output_config: {
              ...(effort === undefined ? {} : { effort }),
              ...(format === undefined ? {} : { format }),
            },
          }),
      // askdare never names the models: Anthropic picks the one it recommends for the refusal.
      ...(fallback ? { fallbacks: 'default' as const } : {}),
    },
    prefix: hash,
    previous,
    fallback,
  };
}

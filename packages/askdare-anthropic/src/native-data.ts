import { sha256 } from './canonical-json';

/** A content block of Claude's, as the Messages API returned it, or as askdare sends one. */
export type Block = Readonly<Record<string, unknown>> & { readonly type: string };

/**
 * What a native item of this adapter keeps (ADR-0047, decisions 2 and 3). A new version is a new
 * `v`: an item of another version is ignored, and the items it covers are sent instead.
 */
export interface NativeData {
  readonly v: 1;
  /** Claude's content blocks as returned, thinking included. */
  readonly content: readonly Block[];
  /** The hash of the request that got this answer, as sent, its note included. */
  readonly prefix: string;
  /** The hash of the signature of the last thinking block that request sent, or null. */
  readonly previous: string | null;
  /** SHA-256 of the instructions alone, to tell when they change between turns. */
  readonly system: string;
  /** The answer to a call sent again without earlier turns' thinking (decision 3, rule 6). */
  readonly strip?: true;
}

export const isThinking = (block: Block): boolean =>
  block.type === 'thinking' || block.type === 'redacted_thinking';

/** What a thinking block is bound by: its signature, or a redacted block's data. */
const sealOf = (block: Block): unknown =>
  block.type === 'redacted_thinking' ? block['data'] : block['signature'];

/** How a request's `previous` names a thinking block: the hash of its signature. */
export const thinkingHash = (block: Block): string => sha256(String(sealOf(block)));

const isBlock = (value: unknown): value is Block =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  typeof (value as { readonly type?: unknown }).type === 'string';

/** Whether a block can go back as it is: thinking needs its seal, text must not be blank. */
const sendable = (block: Block): boolean => {
  const seal = sealOf(block);
  const text = block['text'];
  if (isThinking(block)) return typeof seal === 'string' && seal !== '';
  return block.type !== 'text' || (typeof text === 'string' && text.trim() !== '');
};

/**
 * A native item's `data` as this adapter wrote it, or undefined when it can't be replayed: another
 * version, a broken field, or no block besides thinking.
 */
export function nativeData(value: unknown): NativeData | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { v, content, prefix, previous, system, strip } = value as Readonly<
    Record<string, unknown>
  >;
  if (
    v !== 1 ||
    !Array.isArray(content) ||
    typeof prefix !== 'string' ||
    (previous !== null && typeof previous !== 'string') ||
    typeof system !== 'string' ||
    (strip !== undefined && strip !== true)
  ) {
    return undefined;
  }
  const blocks: unknown[] = content;
  if (!blocks.every((block) => isBlock(block) && sendable(block))) return undefined;
  const checked = blocks as readonly Block[];
  if (checked.every(isThinking)) return undefined;
  return {
    v,
    content: checked,
    prefix,
    previous,
    system,
    ...(strip === true ? { strip } : {}),
  };
}

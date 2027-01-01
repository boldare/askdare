import { createHash } from 'node:crypto';

/** The IDs `create()` issues: lowercase UUIDs, version 4. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What a resume token accepts as a conversation ID, such as OpenAI's `conv_…`. */
const TOKEN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/**
 * The row's UUID for a conversation ID (ADR-0051, decision 3). A lowercase UUID is used as it is.
 * Any other ID a resume token accepts maps to a UUID made from the first 16 bytes of its SHA-256,
 * with version 8, so it never equals a UUID `create()` made. `undefined` for any other ID: the
 * store answers it as an unknown conversation.
 */
export function rowId(id: string): string | undefined {
  if (UUID.test(id)) return id;
  if (!TOKEN_ID.test(id)) return undefined;
  const bytes = createHash('sha256').update(id, 'utf8').digest().subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x80, 6);
  // The RFC 9562 variant: the top two bits of byte 8 are 10.
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

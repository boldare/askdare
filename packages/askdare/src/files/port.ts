// The file store port (ADR-0037): where a visitor's attachments live when they don't go to OpenAI
// Files. Core reads a file back on every turn that replays it and sends its bytes inline.

/** One file to store: a visitor's image or PDF, already checked by askdare. */
export interface StoredFileInput {
  /** The file's bytes, exactly as they must come back. */
  readonly bytes: Uint8Array;
  /** Its media type, such as `image/png` or `application/pdf`. */
  readonly mime: string;
  /** The visitor's file name, shown in the history and sent to the model with a PDF. */
  readonly name: string;
}

/** A stored file, as `get` returns it. */
export interface StoredFile extends StoredFileInput {
  /** When `put` stored it. `sweep` deletes by this time. */
  readonly storedAt: Date;
}

/** One finding of a file store's `diagnose()`, shown by `askdare doctor`. Never contains secrets. */
export interface FileStoreCheck {
  readonly status: 'ok' | 'warn' | 'fail';
  readonly title: string;
  /** What to do about a warning or failure. */
  readonly fix?: string | undefined;
}

/** What every `FileStore` method takes besides its arguments. */
interface FileStoreCallOptions {
  /** Aborts the call, for example when the visitor goes away or the turn times out. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Where a visitor's attachments live in the app's own infrastructure (ADR-0037), such as
 * `s3Files()` from `@boldare/askdare-s3`, or `memoryFiles()` for tests and local development.
 *
 * Every store must guarantee, and `fileStoreContract` from `@boldare/askdare/testing` checks:
 * - IDs are chosen by the store, random and opaque: at least 128 random bits, letters, digits, `_`
 *   and `-`, at most 128 characters. An ID reveals no bot, visitor, conversation or file name.
 * - Bytes come back exactly as stored, with their type and name.
 * - No listing: the port has no `list`, and the store's bytes are never public. Only `sweep` lists,
 *   inside the store.
 * - Nothing in logs but IDs, counts and error codes: never a file name or its bytes.
 */
export interface FileStore {
  /** Stores one file and returns its new ID. */
  put(file: StoredFileInput, options?: FileStoreCallOptions): Promise<string>;
  /** The file, or `undefined` when it is gone (deleted, swept or never stored). */
  get(id: string, options?: FileStoreCallOptions): Promise<StoredFile | undefined>;
  /** Deletes files. Unknown IDs are not an error, and deleting a file twice is fine. */
  delete(ids: readonly string[], options?: FileStoreCallOptions): Promise<void>;
  /**
   * Optional: deletes up to `limit` files stored before `before`, for retention, and resolves to
   * how many it deleted. An aborted `signal` stops it before it deletes more.
   */
  sweep?(before: Date, limit: number, options?: FileStoreCallOptions): Promise<number>;
  /** Optional: small live checks for `askdare doctor`, such as writing, reading and deleting a file. */
  diagnose?(options?: FileStoreCallOptions): Promise<readonly FileStoreCheck[]>;
}

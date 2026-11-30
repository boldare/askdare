import type { FileStore, StoredFileInput } from '../files/port';
import type { ContractRunner } from './runner';

export interface FileStoreContractOptions extends ContractRunner {
  /**
   * The pause before and after the sweep test's cutoff, in milliseconds. Default 1,100, for stores
   * that keep times to the second, such as S3's `LastModified`; a store with a finer clock may
   * pass less.
   */
  readonly sweepGapMs?: number | undefined;
  /** The size of the large file in the round-trip test. Default 4 MB, askdare's `attachments.maxBytes`. */
  readonly largeBytes?: number | undefined;
  /** Per-test timeout in milliseconds, for stores behind a network. Default: the runner's. */
  readonly timeoutMs?: number | undefined;
}

/** Letters, digits, `_` and `-`, 1 to 128 of them. */
const ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
/** 128 random bits need at least 22 characters of a 64-character alphabet. */
const MIN_RANDOM_CHARS = 22;
/** Methods that would list a store's files. The port has none, and a store must add none. */
const LISTING = ['list', 'listFiles', 'keys', 'entries', 'scan', 'all'] as const;
/** A name no random ID contains by chance, to show an ID doesn't carry it. */
const MARKER = 'Qz7Xv';

const pdf = (bytes: Uint8Array): StoredFileInput => ({
  bytes,
  mime: 'application/pdf',
  name: `Faktura ${MARKER} – zażółć.pdf`,
});
const png = (bytes: Uint8Array): StoredFileInput => ({
  bytes,
  mime: 'image/png',
  name: `photo-${MARKER}.png`,
});
/** Every byte value, so a store that treats the bytes as text fails. */
const everyByte = (): Uint8Array => Uint8Array.from({ length: 256 }, (_, index) => index);
const randomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  // getRandomValues fills at most 65,536 bytes a call.
  for (let offset = 0; offset < length; offset += 65_536) {
    crypto.getRandomValues(bytes.subarray(offset, Math.min(length, offset + 65_536)));
  }
  return bytes;
};
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
};
const commonPrefix = (ids: readonly string[]): number => {
  const [first = ''] = ids;
  let length = 0;
  while (length < first.length && ids.every((id) => id[length] === first[length])) length += 1;
  return length;
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The behaviour every `FileStore` must have (ADR-0037). Run it from your store's tests with your
 * runner's `describe`, `it` and `expect`:
 *
 * ```ts
 * import { fileStoreContract } from '@boldare/askdare/testing';
 * import { describe, expect, it } from 'vitest';
 *
 * fileStoreContract('my store', () => myFiles(), { describe, it, expect });
 * ```
 *
 * Every file a test stores is deleted when it ends, also when it fails (except one whose `put`
 * failed after storing it: its ID is unknown). The sweep test deletes every file stored before its
 * cutoff, so run the suite against a bucket or prefix of its own, with its tests one at a time.
 */
export function fileStoreContract(
  name: string,
  createStore: () => FileStore,
  options: FileStoreContractOptions,
): void {
  const { describe, it, expect } = options;

  /** A test with a fresh store and a `put` whose files are always deleted after it. */
  const test = (
    title: string,
    body: (store: FileStore, put: (file: StoredFileInput) => Promise<string>) => Promise<void>,
  ): void => {
    it(
      title,
      async () => {
        const store = createStore();
        const stored: string[] = [];
        const put = async (file: StoredFileInput): Promise<string> => {
          const id = await store.put(file);
          stored.push(id);
          return id;
        };
        try {
          await body(store, put);
        } finally {
          await store.delete(stored).catch(() => undefined);
        }
      },
      options.timeoutMs,
    );
  };

  describe(`${name} (FileStore contract)`, () => {
    test('chooses random, opaque IDs of letters, digits, _ and -', async (_store, put) => {
      const ids: string[] = [];
      for (let index = 0; index < 16; index += 1) ids.push(await put(pdf(everyByte())));
      for (const id of ids) {
        expect(ID_SHAPE.test(id)).toBe(true);
        expect(id.length >= MIN_RANDOM_CHARS).toBe(true);
        expect(id.includes(MARKER) || id.includes('Faktura')).toBe(false);
      }
      expect(new Set(ids).size).toBe(ids.length);
      // What differs between IDs must hold 128 random bits; a shared prefix, such as a time, doesn't.
      const prefix = commonPrefix(ids);
      for (const id of ids) expect(id.length - prefix >= MIN_RANDOM_CHARS).toBe(true);
    });

    test('gives back exactly the bytes, type and name it stored', async (store, put) => {
      const small = everyByte();
      const large = randomBytes(options.largeBytes ?? 4 * 1024 * 1024);
      const before = Date.now();
      const smallId = await put(png(small));
      const largeId = await put(pdf(large));
      const smallFile = await store.get(smallId);
      const largeFile = await store.get(largeId);
      expect(smallFile?.mime).toBe('image/png');
      expect(smallFile?.name).toBe(png(small).name);
      expect(sameBytes(smallFile?.bytes ?? new Uint8Array(), small)).toBe(true);
      expect(largeFile?.mime).toBe('application/pdf');
      expect(largeFile?.name).toBe(pdf(large).name);
      expect(sameBytes(largeFile?.bytes ?? new Uint8Array(), large)).toBe(true);
      expect(smallFile?.storedAt).toBeInstanceOf(Date);
      // Allows a store's clock a minute either way, and stores that keep times to the second.
      const storedAt = smallFile?.storedAt.getTime() ?? Number.NaN;
      expect(Math.abs(storedAt - before) < 60_000).toBe(true);
    });

    test('keeps files apart', async (store, put) => {
      const one = await put(png(Uint8Array.of(1, 2, 3)));
      const two = await put(png(Uint8Array.of(4, 5, 6)));
      expect(one === two).toBe(false);
      expect([...((await store.get(one))?.bytes ?? [])]).toEqual([1, 2, 3]);
      expect([...((await store.get(two))?.bytes ?? [])]).toEqual([4, 5, 6]);
    });

    test('answers an ID it never issued with undefined', async (store, put) => {
      await put(png(everyByte()));
      expect(await store.get(`unknown_${crypto.randomUUID().replaceAll('-', '')}`)).toBe(undefined);
    });

    test('deletes files, and answers them with undefined afterwards', async (store, put) => {
      const one = await put(png(everyByte()));
      const two = await put(pdf(everyByte()));
      const kept = await put(png(everyByte()));
      await store.delete([one, two]);
      expect(await store.get(one)).toBe(undefined);
      expect(await store.get(two)).toBe(undefined);
      expect((await store.get(kept))?.name).toBe(png(everyByte()).name);
    });

    test('deletes twice, unknown IDs and no IDs without an error', async (store, put) => {
      const id = await put(png(everyByte()));
      await store.delete([id]);
      // "Start a new conversation" may race a retention sweep.
      await store.delete([id]);
      await store.delete([`unknown_${crypto.randomUUID().replaceAll('-', '')}`, id]);
      await store.delete([]);
      expect(await store.get(id)).toBe(undefined);
    });

    test('returns copies: changing bytes after put or get changes nothing stored', async (store, put) => {
      const bytes = Uint8Array.of(7, 8, 9);
      const id = await put(png(bytes));
      bytes[0] = 0;
      const read = await store.get(id);
      read?.bytes.fill(0);
      expect([...((await store.get(id))?.bytes ?? [])]).toEqual([7, 8, 9]);
    });

    test('has no method that lists files', async (store) => {
      for (const method of LISTING) expect(method in store).toBe(false);
    });

    test('sweeps files stored before the cutoff, up to the limit', async (store, put) => {
      if (!store.sweep) return;
      const gap = options.sweepGapMs ?? 1_100;
      const old = [
        await put(png(everyByte())),
        await put(png(everyByte())),
        await put(png(everyByte())),
      ];
      await sleep(gap);
      const cutoff = new Date();
      await sleep(gap);
      const recent = await put(png(everyByte()));
      expect(await store.sweep(cutoff, 2)).toBe(2);
      let rounds = 0;
      while ((await store.sweep(cutoff, 1_000)) > 0 && rounds < 100) rounds += 1;
      for (const id of old) expect(await store.get(id)).toBe(undefined);
      expect((await store.get(recent))?.name).toBe(png(everyByte()).name);
    });
  });
}

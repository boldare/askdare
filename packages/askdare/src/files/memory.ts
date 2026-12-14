import type { FileStore, StoredFile } from './port';

/** 128 random bits as base64url: 22 characters of letters, digits, `_` and `-`. */
const randomId = (): string => {
  let binary = '';
  for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};

/**
 * Files in this process's memory, for tests and local development. Every instance has its own,
 * and a restart forgets them, so production warns.
 */
export function memoryFiles(): FileStore {
  if (process.env['NODE_ENV'] === 'production') {
    console.warn(
      '[askdare] Attachments are kept in memory, per instance, and lost on restart. Use a shared store such as @boldare/askdare-s3.',
    );
  }
  const files = new Map<string, StoredFile>();
  // Copies in and out, so nobody changes stored bytes behind the store's back.
  const copy = (file: StoredFile): StoredFile => ({
    // Not `slice()`: on a Node Buffer it returns a view of the same memory.
    bytes: new Uint8Array(file.bytes),
    mime: file.mime,
    name: file.name,
    storedAt: new Date(file.storedAt),
  });

  return {
    async diagnose() {
      return process.env['NODE_ENV'] === 'development'
        ? []
        : [
            {
              status: 'warn',
              title: 'Attachments are kept in memory: a deploy or restart forgets them.',
              fix: 'Use s3Files() from @boldare/askdare-s3.',
            },
          ];
    },

    async put(file, options) {
      options?.signal?.throwIfAborted();
      let id = randomId();
      while (files.has(id)) id = randomId();
      files.set(id, copy({ ...file, storedAt: new Date() }));
      return id;
    },

    async get(id, options) {
      options?.signal?.throwIfAborted();
      const found = files.get(id);
      return found ? copy(found) : undefined;
    },

    async delete(ids, options) {
      options?.signal?.throwIfAborted();
      for (const id of ids) files.delete(id);
    },

    async sweep(before, limit, options) {
      options?.signal?.throwIfAborted();
      const cutoff = before.getTime();
      let deleted = 0;
      for (const [id, file] of files) {
        if (deleted >= limit) break;
        if (file.storedAt.getTime() >= cutoff) continue;
        files.delete(id);
        deleted += 1;
      }
      return deleted;
    },
  };
}

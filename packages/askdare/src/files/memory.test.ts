import { describe, expect, it, vi } from 'vitest';
import { fileStoreContract } from '../testing/file-store-contract';
import { memoryFiles } from './memory';

fileStoreContract('memoryFiles', () => memoryFiles(), {
  describe,
  it,
  expect,
  sweepGapMs: 20,
});

describe('memoryFiles', () => {
  it('warns in production that files stay in one instance', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      memoryFiles();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('kept in memory, per instance'));
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('warns nowhere else', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const store = memoryFiles();
      const id = await store.put({ bytes: Uint8Array.of(1), mime: 'image/png', name: 'a.png' });
      await store.get(id);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('sweeps nothing once the signal is aborted', async () => {
    const store = memoryFiles();
    const id = await store.put({ bytes: Uint8Array.of(1), mime: 'image/png', name: 'a.png' });
    await expect(
      store.sweep?.(new Date(Date.now() + 1_000), 10, { signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    expect(await store.get(id)).toBeDefined();
  });
});

describe('memoryFiles with Node buffers', () => {
  it('copies a Buffer instead of keeping a view of it', async () => {
    const store = memoryFiles();
    const bytes = Buffer.from([1, 2, 3]);
    const id = await store.put({ bytes, mime: 'image/png', name: 'a.png' });
    bytes.fill(0);
    const read = await store.get(id);
    expect([...(read?.bytes ?? [])]).toEqual([1, 2, 3]);
    read?.bytes.fill(9);
    expect([...((await store.get(id))?.bytes ?? [])]).toEqual([1, 2, 3]);
  });
});

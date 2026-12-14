import { describe, expect, it, vi } from 'vitest';
import { conversationStoreContract } from '../testing/conversation-store-contract';
import { memoryConversations } from './memory';

conversationStoreContract('memoryConversations', () => memoryConversations(), {
  describe,
  it,
  expect,
});

describe('memoryConversations', () => {
  it('warns in production that conversations stay in one instance', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      memoryConversations();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('kept in memory, per instance'));
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('tells askdare doctor that conversations are kept in memory, except in development', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      vi.stubEnv('NODE_ENV', 'production');
      expect(await memoryConversations().diagnose?.()).toEqual([
        expect.objectContaining({
          status: 'warn',
          title: expect.stringContaining('kept in memory'),
        }),
      ]);
      vi.stubEnv('NODE_ENV', 'development');
      expect(await memoryConversations().diagnose?.()).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });

  it('sweeps nothing once the signal is aborted', async () => {
    const store = memoryConversations();
    const id = await store.create({ botId: 'support', owner: 'visitor:v1' });
    await expect(store.sweep?.(Date.now() + 1, 10, AbortSignal.abort())).rejects.toThrow();
    expect(await store.info(id)).toBeDefined();
  });
});

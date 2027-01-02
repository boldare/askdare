import { describe, expect, it } from 'vitest';
import { consentNote } from './consent-notes';
import { itemHistory } from './history';
import { newItemId } from './items';
import { memoryConversations } from './memory';
import type { StoredItem } from './port';
import { readEveryPage } from './testing/long-conversation';

const message = (role: 'user' | 'assistant', text: string): StoredItem => ({
  id: newItemId(),
  type: 'message',
  role,
  parts: [{ type: 'text', text }],
});

/** A consent note before 50 turns: 101 items, so the newest page starts at the first turn. */
const consentedConversation = (): StoredItem[] => [
  consentNote({ version: 'askdare-1', at: 1_798_110_000, locale: 'en', text: '3f9a1c0be2d47a65' }),
  ...Array.from({ length: 50 }, (_, turn) => [
    message('user', `Question ${turn}`),
    message('assistant', `Answer ${turn}`),
  ]).flat(),
];

describe('history pages of a bot with consent (ADR-0050, decision 4)', () => {
  it('keeps a consent note with the turn after it, so no empty page is left for it', async () => {
    const store = memoryConversations();
    const id = await store.create({ botId: 'support', owner: 'visitor:v' });
    await store.append(id, consentedConversation());
    const read = itemHistory(store);

    const pages = await readEveryPage(read, id, { consentNotes: true });
    expect(pages.map((page) => page.messages.length)).toEqual([100]);
    // Without the flag, the note alone made the older page, which shows nothing.
    const without = await readEveryPage(read, id, {});
    expect(without.map((page) => page.messages.length)).toEqual([100, 0]);
    expect(pages[0]?.messages).toEqual(without[0]?.messages);
  });
});

import type { AdminLiveChat, AdminStore, AdminTurnRecord } from '../admin/port';
import type { ContractExpect, ContractRunner } from './runner';

/** What a live chat test gets from `adminStoreContract`'s fixture. */
interface LiveFixture {
  readonly store: AdminStore;
  readonly bot: (label?: string) => string;
  readonly conversation: () => string;
  readonly turn: (
    conversationId: string,
    fields: Partial<AdminTurnRecord> & { readonly at: number; readonly bot: string },
  ) => AdminTurnRecord;
}

/** What `adminStoreContract` hands the live chat tests. */
export interface LiveChatsContractContext {
  readonly describe: ContractRunner['describe'];
  readonly expect: ContractExpect;
  /** A test with a fresh store, whose conversations are deleted and records swept after it. */
  readonly test: (title: string, body: (fixture: LiveFixture) => Promise<void>) => void;
  /** A time on the suite's `n`th day, `minute` minutes in. */
  readonly at: (n: number, minute?: number) => number;
  /** The suite's `n`th day, as `YYYY-MM-DD`. */
  readonly day: (n: number) => string;
}

const failure = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work;
  } catch (error) {
    return error;
  }
  return undefined;
};
const ids = (chats: readonly AdminLiveChat[]): string[] => chats.map((chat) => chat.conversationId);
/** An attend that holds for the rest of a test. */
const soon = (): number => Date.now() + 60_000;
/** An attend's end that has passed. */
const past = (): number => Date.now() - 1;

/**
 * The rules of `AdminStore.liveChats` (ADR-0055, decision 2). Every test returns early for a store
 * without the member. Entry times are near the suite's epoch, so its cleanup sweeps them. Attends
 * use real times, and one for every bot ends in `finally`, so another test's `desk` isn't attended.
 */
export function liveChatsContract(context: LiveChatsContractContext): void {
  const { describe, expect, test, at, day } = context;
  const refused = async (work: Promise<unknown>): Promise<void> =>
    expect((await failure(work)) instanceof Error).toBe(true);

  describe('live chats', () => {
    test('merges writes of the same chat: the state never goes back, the activity only grows', async ({
      store,
      bot,
      conversation,
    }) => {
      const live = store.liveChats;
      if (!live) return;
      const support = bot();
      const base = {
        bot: support,
        conversationId: conversation(),
        target: 'thread-1',
        openedAt: at(1, 1),
      };
      const read = () => live.list({ bots: [support], limit: 10 });
      await live.put({ ...base, state: 'waiting', activityAt: at(1, 1) });
      expect(await read()).toEqual([{ ...base, state: 'waiting', activityAt: at(1, 1) }]);
      await live.put({ ...base, state: 'live', activityAt: at(1, 5), by: 'Anna' });
      // Older activity: the state, the activity and the name stay, and so do the bot and openedAt.
      await live.put({
        ...base,
        bot: bot('other'),
        openedAt: at(1, 2),
        state: 'waiting',
        activityAt: at(1, 3),
        by: 'Tom',
      });
      expect(await read()).toEqual([{ ...base, state: 'live', activityAt: at(1, 5), by: 'Anna' }]);
      // A write without a name keeps the stored one.
      await live.put({ ...base, state: 'live', activityAt: at(1, 6) });
      expect(await read()).toEqual([{ ...base, state: 'live', activityAt: at(1, 6), by: 'Anna' }]);
      // As recent as the stored activity: the name follows the write.
      await live.put({ ...base, state: 'live', activityAt: at(1, 6), by: 'Tom' });
      await live.put({ ...base, state: 'missed', activityAt: at(1, 7) });
      await live.put({ ...base, state: 'waiting', activityAt: at(1, 8) });
      expect(await read()).toEqual([{ ...base, state: 'missed', activityAt: at(1, 8), by: 'Tom' }]);
    });

    test('replaces the entry with another target only when that chat opened later', async ({
      store,
      bot,
      conversation,
    }) => {
      const live = store.liveChats;
      if (!live) return;
      const support = bot();
      const read = () => live.list({ bots: [support], limit: 10 });
      const first: AdminLiveChat = {
        bot: support,
        conversationId: conversation(),
        target: 'thread-1',
        state: 'live',
        openedAt: at(2, 5),
        activityAt: at(2, 9),
        by: 'Anna',
      };
      await live.put(first);
      const other = {
        ...first,
        target: 'thread-2',
        state: 'waiting' as const,
        activityAt: at(2, 10),
      };
      await live.put({ ...other, openedAt: at(2, 4) });
      await live.put({ ...other, openedAt: at(2, 5) });
      expect(await read()).toEqual([first]);
      const later: AdminLiveChat = {
        bot: support,
        conversationId: first.conversationId,
        target: 'thread-3',
        state: 'waiting',
        openedAt: at(2, 6),
        activityAt: at(2, 6),
      };
      await live.put(later);
      expect(await read()).toEqual([later]);
    });

    test('removes a chat, and keeps a late write of it out', async ({
      store,
      bot,
      conversation,
    }) => {
      const live = store.liveChats;
      if (!live) return;
      const support = bot();
      const read = () => live.list({ bots: [support], limit: 10 });
      const chat: AdminLiveChat = {
        bot: support,
        conversationId: conversation(),
        target: 'thread-1',
        state: 'live',
        openedAt: at(3, 1),
        activityAt: at(3, 2),
      };
      await live.put(chat);
      await live.remove(chat.conversationId, 'thread-1');
      expect(await read()).toEqual([]);
      await live.put({ ...chat, activityAt: at(3, 3) });
      await live.put({ ...chat, state: 'missed', activityAt: at(3, 4) });
      expect(await read()).toEqual([]);
      // A later chat of the conversation has a target of its own.
      const next: AdminLiveChat = {
        ...chat,
        target: 'thread-2',
        state: 'waiting',
        openedAt: at(3, 5),
        activityAt: at(3, 5),
      };
      await live.put(next);
      expect(await read()).toEqual([next]);
      // Removing another target leaves the entry, and keeps that target out.
      await live.remove(chat.conversationId, 'thread-3');
      expect(await read()).toEqual([next]);
      await live.put({ ...chat, target: 'thread-3', openedAt: at(3, 6), activityAt: at(3, 6) });
      expect(await read()).toEqual([next]);
      // An unknown pair, and a second call, are no error.
      await live.remove(conversation(), 'thread-1');
      await live.remove(chat.conversationId, 'thread-1');
    });

    test('deletes the entry with its conversation, and keeps every target of it out', async ({
      store,
      bot,
      conversation,
    }) => {
      const live = store.liveChats;
      if (!live) return;
      const support = bot();
      const read = async () => ids(await live.list({ bots: [support], limit: 10 }));
      const chat = (conversationId: string, target: string, minute: number): AdminLiveChat => ({
        bot: support,
        conversationId,
        target,
        state: 'waiting',
        openedAt: at(4, minute),
        activityAt: at(4, minute),
      });
      const gone = conversation();
      const kept = conversation();
      await live.put(chat(gone, 'thread-1', 1));
      await live.put(chat(kept, 'thread-1', 2));
      await store.deleteConversation(gone);
      expect(await read()).toEqual([kept]);
      await live.put(chat(gone, 'thread-1', 3));
      await live.put(chat(gone, 'thread-2', 4));
      expect(await read()).toEqual([kept]);
      // A conversation deleted before it had an entry is kept out too.
      const early = conversation();
      await store.deleteConversation(early);
      await live.put(chat(early, 'thread-1', 5));
      expect(await read()).toEqual([kept]);
    });

    test('lists open chats oldest first, then missed ones newest first, for the bots asked', async ({
      store,
      bot,
      conversation,
    }) => {
      const live = store.liveChats;
      if (!live) return;
      const support = bot();
      const other = bot('other');
      const chat = (
        chatBot: string,
        state: AdminLiveChat['state'],
        minute: number,
      ): AdminLiveChat => ({
        bot: chatBot,
        conversationId: conversation(),
        target: 'thread-1',
        state,
        openedAt: at(5, minute),
        activityAt: at(5, minute),
      });
      const chats = [
        chat(support, 'waiting', 3),
        chat(support, 'live', 1),
        chat(support, 'missed', 2),
        chat(support, 'missed', 4),
        chat(support, 'waiting', 5),
        chat(other, 'waiting', 0),
      ];
      for (const each of chats) await live.put(each);
      const [waiting, open, missed, newest, last, elsewhere] = ids(chats);
      const order = [open, waiting, last, newest, missed];
      expect(ids(await live.list({ bots: [support], limit: 10 }))).toEqual(order);
      expect(ids(await live.list({ bots: [support, other], limit: 10 }))).toEqual([
        elsewhere,
        ...order,
      ]);
      // Every bot: a shared database may hold other entries too.
      const mine = new Set(ids(chats));
      const everyBot = ids(await live.list({ limit: 100 })).filter((id) => mine.has(id));
      expect(everyBot).toEqual([elsewhere, ...order]);
      expect(await live.list({ bots: [], limit: 10 })).toEqual([]);
      expect(ids(await live.list({ bots: [support], limit: 2 }))).toEqual([open, waiting]);

      await refused(live.list({ bots: [support], limit: 0 }));
      await refused(live.list({ bots: [support], limit: 101 }));
      await refused(live.list({ bots: [support], limit: 1.5 }));
      const refusedChat = chat(support, 'waiting', 6);
      const unknownState = 'ended' as AdminLiveChat['state'];
      await refused(live.put({ ...refusedChat, state: unknownState }));
      await refused(live.put({ ...refusedChat, openedAt: 1.5 }));
      await refused(live.put({ ...refusedChat, activityAt: 1.5 }));
      await refused(live.put({ ...refusedChat, openedAt: -1 }));
      await refused(live.put({ ...refusedChat, activityAt: -1 }));
      await refused(live.put({ ...refusedChat, target: '' }));
      await refused(live.put({ ...refusedChat, conversationId: '' }));
      await refused(live.put({ ...refusedChat, bot: '' }));
      await refused(live.attend(bot('who'), [support], Number.NaN));
      expect(ids(await live.list({ bots: [support], limit: 10 }))).toEqual(order);
      expect((await live.desk(support)).attended).toBe(false);
    });

    test('tells whether someone takes a bot’s chats, and how many are open', async ({
      store,
      bot,
      conversation,
    }) => {
      const live = store.liveChats;
      if (!live) return;
      const support = bot();
      const sales = bot('sales');
      const other = bot('other');
      const anna = bot('who-anna');
      const tom = bot('who-tom');
      const everyone = bot('who-everyone');
      const chat = (
        chatBot: string,
        state: AdminLiveChat['state'],
        minute: number,
      ): AdminLiveChat => ({
        bot: chatBot,
        conversationId: conversation(),
        target: 'thread-1',
        state,
        openedAt: at(6, minute),
        activityAt: at(6, minute),
      });
      await live.put(chat(support, 'waiting', 1));
      await live.put(chat(support, 'live', 2));
      await live.put(chat(support, 'missed', 3));
      await live.put(chat(sales, 'waiting', 4));
      expect(await live.desk(support)).toEqual({ attended: false, open: 2 });
      expect(await live.desk(sales)).toEqual({ attended: false, open: 1 });
      expect(await live.desk(other)).toEqual({ attended: false, open: 0 });
      try {
        await live.attend(anna, [support], soon());
        await live.attend(tom, [], soon());
        await live.attend(bot('who-gone'), [sales], past());
        expect(await live.desk(support)).toEqual({ attended: true, open: 2 });
        expect((await live.desk(sales)).attended).toBe(false);
        expect((await live.desk(other)).attended).toBe(false);
        // A later attend of the same person replaces theirs, and one that has passed ends it.
        await live.attend(anna, [sales], soon());
        expect((await live.desk(support)).attended).toBe(false);
        expect((await live.desk(sales)).attended).toBe(true);
        await live.attend(anna, [sales], past());
        expect((await live.desk(sales)).attended).toBe(false);
        await live.attend(everyone, undefined, soon());
        expect(await live.desk(other)).toEqual({ attended: true, open: 0 });
        expect((await live.desk(support)).attended).toBe(true);
        await live.attend(everyone, undefined, past());
        expect((await live.desk(other)).attended).toBe(false);
      } finally {
        for (const who of [everyone, anna, tom]) {
          await live.attend(who, undefined, past()).catch(() => undefined);
        }
      }
    });

    test('keeps the newest 200 missed chats of a bot', async ({ store, bot, conversation }) => {
      const live = store.liveChats;
      if (!live) return;
      const support = bot();
      const other = bot('other');
      const chat = (
        conversationId: string,
        chatBot: string,
        state: AdminLiveChat['state'],
        minute: number,
      ): AdminLiveChat => ({
        bot: chatBot,
        conversationId,
        target: 'thread-1',
        state,
        openedAt: at(7, minute),
        activityAt: at(7, minute),
      });
      const open = conversation();
      const elsewhere = conversation();
      await live.put(chat(open, support, 'waiting', 0));
      await live.put(chat(elsewhere, other, 'missed', 0));
      const missed: string[] = [];
      for (let n = 0; n < 201; n += 1) {
        const id = conversation();
        missed.push(id);
        await live.put(chat(id, support, 'missed', 1 + n));
      }
      const read = async () => ids(await live.list({ bots: [support], limit: 100 }));
      expect(await read()).toEqual([open, ...missed.slice(-99).reverse()]);
      // With the 102 newest removed, the open chat and every missed one left fit in one page, so
      // the page shows whether the oldest is still stored.
      for (const id of missed.slice(-102)) await live.remove(id, 'thread-1');
      expect(await read()).toEqual([open, ...missed.slice(1, 99).reverse()]);
      expect(ids(await live.list({ bots: [other], limit: 10 }))).toEqual([elsewhere]);
      expect((await live.desk(support)).open).toBe(1);
    });

    test('sweeps entries without recent activity, in batches', async ({
      store,
      bot,
      conversation,
      turn,
    }) => {
      const live = store.liveChats;
      if (!live) return;
      const support = bot();
      const recent = conversation();
      // Two old entries, so a sweep of the list that ignored its limit would return 2 at once.
      // One is still open: age alone decides.
      for (const [state, minute] of [
        ['missed', 0],
        ['waiting', 1],
      ] as const) {
        await live.put({
          bot: support,
          conversationId: conversation(),
          target: 'thread-1',
          state,
          openedAt: at(50, minute),
          activityAt: at(50, minute),
        });
      }
      await live.put({
        bot: support,
        conversationId: recent,
        target: 'thread-1',
        state: 'live',
        openedAt: at(50, 2),
        activityAt: at(60),
      });
      await store.recordTurn(turn(recent, { bot: support, at: at(50, 3), newConversation: true }));
      const options = { recordsBefore: at(55), daysBefore: day(0), limit: 1 };
      let total = 0;
      for (let calls = 0; calls < 1_000; calls += 1) {
        const deleted = await store.sweep(options);
        expect(deleted <= options.limit).toBe(true);
        total += deleted;
        if (deleted < options.limit) break;
      }
      expect(total >= 3).toBe(true);
      // The recent chat stays, though the sweep took its conversation's only record.
      expect(ids(await live.list({ bots: [support], limit: 10 }))).toEqual([recent]);
      const range = { from: day(50), to: day(50), bot: support };
      expect((await store.conversations({ ...range, order: 'latest', limit: 10 })).items).toEqual(
        [],
      );
    });

    test('changes nothing once the signal is aborted', async ({ store, bot, conversation }) => {
      const live = store.liveChats;
      if (!live) return;
      const support = bot();
      const chat: AdminLiveChat = {
        bot: support,
        conversationId: conversation(),
        target: 'thread-1',
        state: 'waiting',
        openedAt: at(9, 1),
        activityAt: at(9, 1),
      };
      await live.put(chat);
      const signal = AbortSignal.abort();
      await refused(
        live.put({ ...chat, state: 'live', activityAt: at(9, 2), by: 'Anna' }, { signal }),
      );
      const fresh = { ...chat, conversationId: conversation(), openedAt: at(9, 3) };
      await refused(live.put({ ...fresh, activityAt: at(9, 3) }, { signal }));
      await refused(live.remove(chat.conversationId, 'thread-1', signal));
      await refused(live.attend(bot('who'), [support], soon(), signal));
      expect(await live.list({ bots: [support], limit: 10 })).toEqual([chat]);
      expect(await live.desk(support)).toEqual({ attended: false, open: 1 });
      // The remove left no mark: a later write still merges.
      await live.put({ ...chat, state: 'live', activityAt: at(9, 4) });
      expect((await live.list({ bots: [support], limit: 10 })).map((each) => each.state)).toEqual([
        'live',
      ]);
    });
  });
}

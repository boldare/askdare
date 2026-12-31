import type { AdminLiveSettingsRecord } from '../admin/port';
import type { LiveChatsContractContext } from './admin-live-chats-contract';

const failure = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work;
  } catch (error) {
    return error;
  }
  return undefined;
};

/**
 * The rules of `AdminStore.liveSettings` (ADR-0057, decision 3). Every test returns early for a
 * store without the member, and uses bots of its own, since nothing deletes settings.
 */
export function liveSettingsContract(context: LiveChatsContractContext): void {
  const { describe, expect, test, at, day } = context;
  const refused = async (work: Promise<unknown>): Promise<void> =>
    expect((await failure(work)) instanceof Error).toBe(true);

  describe('live chat settings', () => {
    test('gives nothing for a bot never written or for no bots, and refuses more than 100 bots', async ({
      store,
      bot,
    }) => {
      const settings = store.liveSettings;
      if (!settings) return;
      expect(await settings.get([bot()])).toEqual([]);
      expect(await settings.get([])).toEqual([]);
      const many = Array.from({ length: 101 }, (_, n) => bot(`many-${n}`));
      await refused(settings.get(many));
      expect(await settings.get(many.slice(0, 100))).toEqual([]);
    });

    test('refuses a bad bot, version or value, and writes nothing', async ({ store, bot }) => {
      const settings = store.liveSettings;
      if (!settings) return;
      const support = bot();
      const fields = { enabled: { value: false, at: at(2) } };
      await refused(settings.put('', fields, 0));
      await refused(settings.put(support, fields, -1));
      await refused(settings.put(support, fields, 1.5));
      await refused(settings.put(support, [] as unknown as typeof fields, 0));
      await refused(settings.put(support, { enabled: { value: false, at: -1 } }, 0));
      await refused(settings.put(support, { enabled: { value: false, at: 1.5 } }, 0));
      expect(await settings.get([support])).toEqual([]);
    });

    test('gives values back as written, with the keys of an object in their order', async ({
      store,
      bot,
    }) => {
      const settings = store.liveSettings;
      if (!settings) return;
      const support = bot();
      const fields: AdminLiveSettingsRecord['fields'] = {
        enabled: { value: false, by: 'Anna', at: at(3, 1) },
        waitMinutes: { value: 15, at: at(3, 2) },
        answerIn: { value: 'console', by: 'Tom', at: at(3, 3) },
        // Not in sorted order: the first language is a message's last fallback.
        message: {
          value: { pl: 'Wrócimy jutro.', de: 'Morgen wieder da.' },
          by: 'Anna',
          at: at(3, 4),
        },
        // "Use the code's value": who and when, without a value.
        names: { by: 'Tom', at: at(3, 5) },
      };
      const put = await settings.put(support, fields, 0);
      expect(put).toEqual({ written: true, record: { bot: support, version: 1, fields } });
      const [record] = await settings.get([support, bot('other')]);
      expect(record).toEqual({ bot: support, version: 1, fields });
      expect(Object.keys(record?.fields['message']?.value as object)).toEqual(['pl', 'de']);
      expect(record?.fields['names']?.value).toBe(undefined);
      expect(record?.fields['names']?.by).toBe('Tom');
    });

    test('stores version 1 after the first write, then 2', async ({ store, bot }) => {
      const settings = store.liveSettings;
      if (!settings) return;
      const support = bot();
      const first = await settings.put(support, { idleMinutes: { value: 20, at: at(4) } }, 0);
      expect(first.written).toBe(true);
      expect(first.record?.version).toBe(1);
      const second = await settings.put(support, { idleMinutes: { value: 25, at: at(4, 1) } }, 1);
      expect(second).toEqual({
        written: true,
        record: { bot: support, version: 2, fields: { idleMinutes: { value: 25, at: at(4, 1) } } },
      });
      expect(await settings.get([support])).toEqual([second.record]);
    });

    test('writes nothing for a stale version, and gives the stored record back', async ({
      store,
      bot,
    }) => {
      const settings = store.liveSettings;
      if (!settings) return;
      const support = bot();
      const stored = { names: { value: true, by: 'Anna', at: at(5) } };
      await settings.put(support, stored, 0);
      await settings.put(support, stored, 1);
      const current = { bot: support, version: 2, fields: stored };
      for (const version of [0, 1, 3]) {
        expect(
          await settings.put(support, { names: { value: false, at: at(5, 1) } }, version),
        ).toEqual({ written: false, record: current });
      }
      expect(await settings.get([support])).toEqual([current]);
      // A bot never written is at version 0: anything else writes nothing, and no record exists.
      const fresh = bot('fresh');
      expect(await settings.put(fresh, stored, 1)).toEqual({ written: false, record: undefined });
      expect(await settings.get([fresh])).toEqual([]);
    });

    test('writes exactly one of two puts at once with the same version', async ({ store, bot }) => {
      const settings = store.liveSettings;
      if (!settings) return;
      const support = bot();
      const anna = { waitMinutes: { value: 5, by: 'Anna', at: at(6) } };
      const tom = { waitMinutes: { value: 30, by: 'Tom', at: at(6) } };
      const results = await Promise.all([
        settings.put(support, anna, 0),
        settings.put(support, tom, 0),
      ]);
      const written = results.filter((result) => result.written);
      expect(written).toHaveLength(1);
      const [winner] = written;
      expect(await settings.get([support])).toEqual([winner?.record]);
      expect(winner?.record?.version).toBe(1);
    });

    test('writes nothing once the signal is aborted', async ({ store, bot }) => {
      const settings = store.liveSettings;
      if (!settings) return;
      const support = bot();
      const signal = AbortSignal.abort();
      await refused(settings.put(support, { enabled: { value: false, at: at(7) } }, 0, signal));
      expect(await settings.get([support])).toEqual([]);
      await settings.put(support, { enabled: { value: true, at: at(7) } }, 0);
      await refused(settings.put(support, { enabled: { value: false, at: at(7, 1) } }, 1, signal));
      await refused(settings.get([support], signal));
      expect((await settings.get([support]))[0]?.version).toBe(1);
    });

    test('keeps the settings through deleteConversation and sweep', async ({
      store,
      bot,
      conversation,
      turn,
    }) => {
      const settings = store.liveSettings;
      if (!settings) return;
      const support = bot();
      const id = conversation();
      // As old as the records the sweep takes: settings are configuration, never records.
      const fields = { enabled: { value: false, by: 'Anna', at: at(120) } };
      await settings.put(support, fields, 0);
      await store.recordTurn(turn(id, { bot: support, at: at(120), newConversation: true }));
      await store.deleteConversation(id);
      const options = { recordsBefore: at(121), daysBefore: day(121), limit: 500 };
      for (let calls = 0; calls < 1_000; calls += 1) {
        if ((await store.sweep(options)) < options.limit) break;
      }
      expect(await settings.get([support])).toEqual([{ bot: support, version: 1, fields }]);
    });
  });
}

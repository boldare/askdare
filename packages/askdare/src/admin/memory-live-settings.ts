import { checkLiveSettingsBots, checkLiveSettingsPut } from './bounds';
import type { AdminLiveSettings, AdminLiveSettingsRecord } from './port';

/**
 * Each bot's live chat settings in this process's memory, for `memoryAdminStore()` (ADR-0057).
 * Records are copied in and out, so a caller can't change what is stored. Delete and sweep never
 * reach them.
 */
export function memoryLiveSettings(): AdminLiveSettings {
  const records = new Map<string, AdminLiveSettingsRecord>();
  return {
    async get(bots, signal) {
      signal?.throwIfAborted();
      checkLiveSettingsBots(bots);
      return [...new Set(bots)].flatMap((bot) => {
        const record = records.get(bot);
        return record ? [structuredClone(record)] : [];
      });
    },

    async put(bot, value, expectedVersion, signal) {
      signal?.throwIfAborted();
      checkLiveSettingsPut(bot, value, expectedVersion);
      const stored = records.get(bot);
      if ((stored?.version ?? 0) !== expectedVersion) {
        return { written: false, record: stored && structuredClone(stored) };
      }
      const record: AdminLiveSettingsRecord = {
        bot,
        version: expectedVersion + 1,
        fields: structuredClone(value),
      };
      records.set(bot, record);
      return { written: true, record: structuredClone(record) };
    },
  };
}

import { dayOf } from '../admin/bounds';
import type { AdminStore, AdminTranscriptRecord } from '../admin/port';

/** What tells a transcript's daily rows apart; a record without a version reads as `default`. */
const rowKey = (day: string, version: string | undefined): string =>
  `${day} ${version ?? 'default'}`;

/**
 * Finds the model that wrote each record of one conversation's transcript (ADR-0045, decision 4).
 * Transcript records name no model and the store has no read of its turn records, so it comes from
 * the daily totals those feed: when every turn of the record's bot, version and day was answered by
 * one model, that is the one. With several, it can't be told, and the answer is undefined. Best
 * effort: a review without the models is still a review.
 */
export async function transcriptModels(
  store: Pick<AdminStore, 'days'>,
  records: readonly AdminTranscriptRecord[],
  signal: AbortSignal,
): Promise<(record: AdminTranscriptRecord) => string | undefined> {
  const [first] = records;
  const last = records.at(-1);
  const models = new Map<string, Set<string>>();
  if (first && last) {
    try {
      const { turns } = await store.days(
        { from: dayOf(first.at), to: dayOf(last.at), bot: first.bot, source: 'all' },
        signal,
      );
      for (const { day, version, model } of turns) {
        const key = rowKey(day, version);
        models.set(key, (models.get(key) ?? new Set()).add(model));
      }
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  return ({ at, version }) => {
    const [model, ...others] = models.get(rowKey(dayOf(at), version)) ?? [];
    return others.length === 0 ? model : undefined;
  };
}

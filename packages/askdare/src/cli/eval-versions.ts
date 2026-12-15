import { VERSION_NAME } from '../bot/versions';
import type { EvalFingerprint } from '../protocol/eval';
import type { LoadedCase } from './eval-cases';
import { UsageError } from './usage';

/*
 * `askdare eval --version` (ADR-0039, "How this fits askdare eval"): the same cases against one or
 * more prompt versions. Results and baselines are keyed by bot, version and case, so the run's unit
 * is a case with the version it runs.
 */

/** `--version all`: every version of each bot. */
export const ALL_VERSIONS = 'all';

/** A case with the prompt version it runs: one per case and version of the run. */
export interface VersionedCase extends LoadedCase {
  readonly version: string;
  /**
   * The app's fingerprint of the case's bot, version and language (ADR-0035, as built in 0.9-e1):
   * `graded` for a case with graded checks. `unknown`, or undefined when the app sent none.
   */
  readonly fingerprint?: string | undefined;
}

/** The app can't run the cases' bots or the requested versions. Exit 2. */
export class EvalVersionsError extends Error {}

/** The `--version` values, checked: version names, or `all` alone; repeats dropped. */
export function parseVersions(values: readonly string[]): readonly string[] {
  const names = [...new Set(values)];
  if (names.includes(ALL_VERSIONS) && names.length > 1) {
    throw new UsageError('--version all runs every version: give it alone, or name versions.');
  }
  const invalid = names.find((name) => name !== ALL_VERSIONS && !VERSION_NAME.test(name));
  if (invalid !== undefined) {
    throw new UsageError(
      `--version takes a version name (a lowercase letter, then up to 31 lowercase letters, digits or hyphens) or all, not "${invalid}".`,
    );
  }
  return names;
}

/**
 * Each case once per version it runs, a case's versions next to each other: without `--version`
 * the bot's own (listed first), with `all` each of the bot's, else the named ones, which every
 * selected bot must have. `versions` is what the app answered: each bot's versions, its own first.
 * `fingerprints` is what it answered for each bot's versions and languages, when it did.
 */
export function withVersions(
  cases: readonly LoadedCase[],
  versions: ReadonlyMap<string, readonly string[]>,
  requested: readonly string[],
  fingerprints: ReadonlyMap<string, readonly EvalFingerprint[]> = new Map(),
): VersionedCase[] {
  const items: VersionedCase[] = [];
  const severalBots = new Set(cases.map((item) => item.bot)).size > 1;
  for (const item of cases) {
    const names = versions.get(item.bot);
    const own = names?.[0];
    if (names === undefined || own === undefined) {
      throw new EvalVersionsError(
        `The app has no bot "${item.bot}" (the case "${item.case.id}" in ${item.file}). Check the file's "bot", or --url.`,
      );
    }
    const runs = requested.length === 0 ? [own] : requested[0] === ALL_VERSIONS ? names : requested;
    for (const version of runs) {
      if (!names.includes(version)) {
        throw new EvalVersionsError(
          `The bot "${item.bot}" has no version "${version}". It has: ${names.join(', ')}.${severalBots ? ' Pick the cases of a bot that has it with --bot.' : ''}`,
        );
      }
      const listed = fingerprints
        .get(item.bot)
        ?.find((entry) => entry.version === version && entry.language === item.language);
      const fingerprint = item.graded ? listed?.graded : listed?.fingerprint;
      items.push(
        fingerprint === undefined ? { ...item, version } : { ...item, version, fingerprint },
      );
    }
  }
  return items;
}

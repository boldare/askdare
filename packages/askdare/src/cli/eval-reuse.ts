import { FINGERPRINT } from '../protocol/eval';
import type { BaselineCase } from './eval-baseline';
import type { VersionedCase } from './eval-versions';

/*
 * Unchanged cases (ADR-0035, as built in 0.9-e1): a case whose hash and fingerprint both equal its
 * baseline entry's is reported from the baseline and not run again, in candidate runs and with
 * `--update-baseline`. `--all` runs every case.
 */

/**
 * Whether the baseline's result stands for `item`: not `--all`, an entry for its bot, version and
 * case, the same case hash, and the same known fingerprint. `unknown`, or no fingerprint from the
 * app or in the entry, always runs.
 */
export function reusable(
  item: VersionedCase,
  entry: BaselineCase | undefined,
  all: boolean,
): entry is BaselineCase {
  return (
    !all &&
    entry !== undefined &&
    entry.hash === item.hash &&
    item.fingerprint !== undefined &&
    FINGERPRINT.test(item.fingerprint) &&
    entry.fingerprint === item.fingerprint
  );
}

// The size checks' shared rule (ADR-0049). Each check passes its bundles here: every bundle prints
// its size, its budget, the room left and the budget a reset would set; in CI the same table goes
// to the job's summary. A bundle over its budget fails the check with what to do about it.
import { appendFileSync } from 'node:fs';

const KIB = 1024;

/**
 * The budget a reset sets (ADR-0049, decision 3): the measured size plus the headroom, rounded up
 * to a whole KiB. The headroom is 1 KiB, or 2 KiB for a bundle over 40 KiB.
 */
export const resetBudget = (size) =>
  Math.ceil((size + (size > 40 * KIB ? 2 : 1) * KIB) / KIB) * KIB;

/**
 * Prints the table and returns true when a bundle is over its budget. `hard` marks the budget of
 * code every host page loads (the loader): raising it needs an ADR. Every other budget is raised
 * in the pull request that needs it, with a line in BUDGETS.md.
 */
export function checkSizes(check, bundles) {
  let failed = false;
  const rows = [];
  for (const { name, size, budget, hard = false } of bundles) {
    const room = budget - size;
    const reset = hard ? 'hard, by ADR' : `${resetBudget(size)}`;
    console.log(
      `${check}: ${name} ${size} B gz, budget ${budget} B, room ${room} B, reset ${reset}`,
    );
    rows.push(`| ${name} | ${size} | ${budget} | ${room} | ${reset} |`);
    if (room >= 0) continue;
    failed = true;
    console.error(
      hard
        ? `${name} is ${size} B gzipped, over its hard budget of ${budget} B. Every host page loads it, so raising the budget needs an ADR (ADR-0033, ADR-0049).`
        : `${name} is ${size} B gzipped, over its budget of ${budget} B. If the bytes are worth it, raise the budget to ${resetBudget(size)} B in this pull request and add a line to BUDGETS.md saying what they buy (ADR-0049).`,
    );
  }
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    const table = [
      `#### Sizes: ${check}`,
      '',
      '| Bundle | Size (B, gzipped) | Budget | Room | Reset to |',
      '| --- | --: | --: | --: | --: |',
      ...rows,
      '',
    ];
    appendFileSync(summary, `${table.join('\n')}\n`);
  }
  return failed;
}

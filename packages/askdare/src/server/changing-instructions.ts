import type { Bot } from '../bot/define-bot';
import { DEFAULT_VERSION, instructionsFor, versionNames } from '../bot/versions';
import type { DoctorCheck } from '../protocol/doctor';
import { hookError } from './stream-turn';

/**
 * The least time between a version's two reads, so instructions with the time to the second always
 * differ, never only by chance.
 */
export const INSTRUCTIONS_REREAD_MS = 1_000;

/** One read of a version's instructions: its text, or how it failed, which never quotes them. */
type Read = { readonly text: string } | { readonly failure: string };

function read(bot: Bot, name: string, locale: string): Read {
  try {
    const value: unknown = instructionsFor(bot, name)({ locale });
    if (typeof value === 'string' && value.trim() !== '') return { text: value };
    // Never awaited: a Promise that never settles holds nothing up, and one that rejects is handled.
    if (value !== null && (typeof value === 'object' || typeof value === 'function')) {
      Promise.resolve(value).catch(() => undefined);
    }
    return { failure: 'no text' };
  } catch (error) {
    // The error's name only: the developer's function may quote anything in its message.
    return { failure: `threw ${hookError(error).slice(0, 60)}` };
  }
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * `askdare doctor`'s check that a bot's instructions stay the same between turns, on a provider
 * that checks that a conversation is append-only (ADR-0047, decisions 3 and 4). It reads every
 * version twice, at least `INSTRUCTIONS_REREAD_MS` apart, while the provider's checks run, and
 * returns their checks followed by at most two lines: one for the versions that changed, one for
 * those that failed on only one read.
 */
export async function changingInstructionsChecks(
  bot: Bot,
  label: string,
  providerChecks: () => Promise<readonly DoctorCheck[]>,
): Promise<DoctorCheck[]> {
  const locale = bot.widget.locale === 'auto' ? 'en' : bot.widget.locale;
  const names = versionNames(bot);
  const versioned = names.length > 1 || bot.version !== DEFAULT_VERSION;
  const first = names.map((name) => read(bot, name, locale));
  // Not Date.now(): a system clock that is set back or stands still would hold doctor up.
  const readAt = performance.now();
  const checks = await providerChecks();
  // A timer can fire a moment early by this clock.
  for (
    let left = readAt + INSTRUCTIONS_REREAD_MS - performance.now();
    left > 0;
    left = readAt + INSTRUCTIONS_REREAD_MS - performance.now()
  ) {
    await wait(left);
  }
  const second = names.map((name) => read(bot, name, locale));

  const changed: string[] = [];
  const broken: string[] = [];
  let how: string | undefined;
  names.forEach((name, index) => {
    const before = first[index];
    const after = second[index];
    if (before === undefined || after === undefined) return;
    if ('text' in before && 'text' in after) {
      if (before.text !== after.text) changed.push(name);
    } else if ('text' in before || 'text' in after) {
      broken.push(name);
      how ??= 'failure' in before ? before.failure : 'failure' in after ? after.failure : '';
    }
    // Neither read worked: versionChecks reads the version again and reports it.
  });

  const subject = (concerned: readonly string[]): string => {
    if (!versioned) return 'The instructions';
    const list = concerned.map((name) => `"${name}"`).join(', ');
    return `The instructions of ${concerned.length === 1 ? 'version' : 'versions'} ${list}`;
  };
  const own: DoctorCheck[] = [];
  if (changed.length > 0) {
    own.push({
      status: 'warn',
      title: `${subject(changed)} changed between two reads at least a second apart.`,
      fix: `On ${label}, each change between two turns misses the prompt cache and can drop the earlier reasoning, so answers cost more. Keep the instructions the same from turn to turn, and put what changes, such as the time or a stock level, in a tool.`,
    });
  }
  if (broken.length > 0) {
    own.push({
      status: 'fail',
      title: `${subject(broken)} failed on one of two reads: ${how}.`,
      fix: 'Fix the instructions function in defineBot: it runs on every turn, and fails some of them.',
    });
  }
  return [...checks, ...own];
}

import type { Bot } from '../bot/define-bot';
import { DEFAULT_VERSION, instructionsFor, versionNames } from '../bot/versions';
import type { DoctorCheck } from '../protocol/doctor';
import { hookError } from './stream-turn';

/**
 * `askdare doctor`'s view of a bot's prompt versions (ADR-0039, decision 5): its versions and
 * split, and every version's instructions resolved for an anonymous visitor in the bot's language,
 * so a function that throws for one version fails here and not on a visitor's first message. A bot
 * with only its own, unnamed version gets a check only when its instructions fail.
 */
export function versionChecks(bot: Bot): DoctorCheck[] {
  const locale = bot.widget.locale === 'auto' ? 'en' : bot.widget.locale;
  const names = versionNames(bot);
  const versioned = names.length > 1 || bot.version !== DEFAULT_VERSION;
  const checks: DoctorCheck[] = [];
  if (versioned) {
    const shares = new Map(bot.experiment?.split);
    const list = names
      .map((name) => (bot.experiment ? `${name} ${shares.get(name) ?? 0}%` : name))
      .join(', ');
    checks.push({
      status: 'ok',
      title: bot.experiment
        ? `Prompt versions: ${list}, split by the experiment "${bot.experiment.name}".`
        : `Prompt versions: ${list}. No experiment: "${bot.version}" answers every new conversation.`,
    });
  }
  for (const name of names) {
    const what = versioned ? `The instructions of version "${name}"` : 'The instructions';
    try {
      const text = instructionsFor(bot, name)({ locale });
      if (typeof text !== 'string' || text.trim() === '') {
        checks.push({
          status: 'fail',
          title: `${what} are empty for an anonymous visitor in ${locale}.`,
          fix: 'Return the instructions as text from the function in defineBot.',
        });
      }
    } catch (error) {
      checks.push({
        status: 'fail',
        // The error's name only: the developer's function may quote anything in its message.
        title: `${what} threw ${hookError(error).slice(0, 60)} for an anonymous visitor in ${locale}.`,
        fix: 'Fix the instructions function in defineBot: it runs on every turn that uses it.',
      });
    }
  }
  return checks;
}

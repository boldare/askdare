/**
 * Prompt versions (ADR-0039): a bot's named sets of instructions, and the experiment that splits
 * new conversations between them by visitor. A conversation gets its version once, when a turn
 * creates it, and keeps it in its sealed grants for life.
 */
import type { Bot, BotContext } from './define-bot';

/** The name of a bot's own instructions when its definition gives no `version`. */
export const DEFAULT_VERSION = 'default';

/**
 * A version's or an experiment's name: it starts with a letter, so an object keeps its order, and
 * is safe in a CLI flag, a column and a key.
 */
export const VERSION_NAME: RegExp = /^[a-z][a-z0-9-]{0,31}$/;

/** The most versions a bot may have, its own included. */
export const MAX_VERSIONS = 10;

/** Every version's name, the bot's own first, then `versions` in their order. */
export const versionNames = (bot: Pick<Bot, 'version' | 'versions'>): readonly string[] => [
  bot.version,
  ...bot.versions.keys(),
];

/** Whether `name` is one of the bot's versions, its own included. */
export const hasVersion = (bot: Pick<Bot, 'version' | 'versions'>, name: string): boolean =>
  name === bot.version || bot.versions.has(name);

/** `bot:version` pairs already warned about, so a removed version warns once per process. */
const warned = new Set<string>();

/**
 * The instructions of a version. A name the bot no longer has (its conversations started before
 * the version was removed) runs the bot's own, and warns once per name and process: the name is
 * the owner's label, never personal data.
 */
export function instructionsFor(
  bot: Pick<Bot, 'id' | 'version' | 'versions' | 'instructions'>,
  version: string | undefined,
): (context: BotContext) => string {
  if (version === undefined || version === bot.version) return bot.instructions;
  const own = bot.versions.get(version);
  if (own) return own;
  const id = `${bot.id}\u0000${version}`;
  if (!warned.has(id)) {
    warned.add(id);
    console.warn(
      `[askdare] Bot "${bot.id}" has no version "${version}" any more: its conversations continue on the bot's own instructions and are still reported as "${version}".`,
    );
  }
  return bot.instructions;
}

const encoder = new TextEncoder();

/**
 * A visitor's bucket in an experiment, 0 to 99: the first four bytes of SHA-256 over the bot, the
 * experiment's name and the visitor's pseudonym, as an unsigned integer modulo 100. The same
 * visitor gets the same bucket in every conversation; another experiment name re-buckets everyone.
 */
export async function versionBucket(
  bot: string,
  experiment: string,
  visitor: string,
): Promise<number> {
  // None of the three can hold a newline: the bot ID and the name are checked, the pseudonym is hex.
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`${bot}\n${experiment}\n${visitor}`),
  );
  return new DataView(digest).getUint32(0) % 100;
}

/**
 * The version a new conversation gets: the bot's own without an experiment, otherwise the one whose
 * range holds the visitor's bucket, the split's shares as ranges in the split's order. `visitor` is
 * the pseudonym `onUsage` reports.
 */
export async function assignVersion(
  bot: Pick<Bot, 'id' | 'version' | 'experiment'>,
  visitor: string,
): Promise<string> {
  const { experiment } = bot;
  if (!experiment) return bot.version;
  const bucket = await versionBucket(bot.id, experiment.name, visitor);
  let end = 0;
  for (const [name, share] of experiment.split) {
    end += share;
    if (bucket < end) return name;
  }
  // Unreachable: the shares add up to 100, which `defineBot` checks.
  return bot.version;
}

import type { Bot } from '../bot/define-bot';
import { SEARCH_KNOWLEDGE } from '../knowledge/tool';
import { HANDOFF } from '../tools/handoff';
import { modelForms, SHOW_FORM } from '../tools/show-form';
import { SUGGEST_REPLIES } from '../tools/suggest-replies';
import type { RepliesMode, StepOffer } from './port';

/**
 * Whether the bot's model may call `suggest_replies`: the bot asks for it, and its model on a
 * provider profile can (ADR-0026, decision 6).
 */
export function suggestsReplies(bot: Bot, replies: RepliesMode): boolean {
  return bot.widget.replies === 'suggest' && replies !== 'off';
}

/** The offer of a step that nothing has narrowed: every function and web search. */
export const EVERYTHING: StepOffer = { suggest: true, handoff: true, form: true, webSearch: true };

/** The functions the model may call on a step but the last. */
export function functionNames(bot: Bot, offer: StepOffer, replies: RepliesMode): string[] {
  return [
    ...bot.tools.map((tool) => tool.name),
    ...(bot.knowledge?.index ? [SEARCH_KNOWLEDGE] : []),
    ...(offer.handoff && bot.handoff?.model ? [HANDOFF] : []),
    ...(offer.form && modelForms(bot.forms).length > 0 ? [SHOW_FORM] : []),
    ...(offer.suggest && suggestsReplies(bot, replies) ? [SUGGEST_REPLIES] : []),
  ];
}

/** Whether a step may call a function, so the call after it has to be covered too. */
export function callsFunctions(
  bot: Bot,
  offer: StepOffer,
  replies: RepliesMode = 'after',
): boolean {
  return functionNames(bot, offer, replies).length > 0;
}

/** Tells the model on the last step that the functions it sees are out of reach. */
export const LAST_STEP_RULE =
  "This is the last step of the turn: no function can be called now, so write your answer to the visitor. If they asked for something only a function does, such as handing them over to a person or showing a form, say in one sentence that it can't be done in this answer and that they can ask for it again.";

/** The stored output of a call the model made on the last step anyway: it never ran. */
export const LAST_STEP_REFUSED =
  'Not run: no function could be called on the last step of the turn.';

/**
 * The output of a call to a function the step doesn't offer, on a port that sends every function
 * on every call (`TurnPort.sendsEveryTool`). It never ran.
 */
export const NOT_OFFERED = "Not run: this function isn't available at this point of the turn.";

/**
 * Ends the turn's instructions, on every step, when the bot hides the offer of a person while
 * nobody is available and the check said nobody is (ADR-0056). Without a reason, a model asked
 * for a person on steps without the tool searched until the turn ran out (`lastStepRule`). Not a
 * step's `rule`, which an adapter sends after the tool results of a last step only: the same
 * text on every step keeps the turn's own thinking valid on an append-only provider.
 */
export const HIDDEN_HANDOFF_RULE =
  "Nobody from the team can take a request right now, so you can't hand the visitor over to a person in this answer. If they ask for one, say in one sentence that nobody is available at the moment and that they can ask again later, then keep helping. Don't search for another way to reach a person.";

/** The instructions with `HIDDEN_HANDOFF_RULE` after everything else when `hidden`. */
export const withHiddenHandoff = (instructions: string, hidden: boolean): string =>
  hidden ? `${instructions}\n\n${HIDDEN_HANDOFF_RULE}` : instructions;

/** Added to `LAST_STEP_RULE` when the last step may still run a hosted search. */
export const LAST_STEP_SEARCH_RULE =
  'Search only for facts to answer with, never for a way to do what only a function does.';

/**
 * The rule that goes after the instructions on a last step that leaves out functions the model
 * could call before. `allowed_tools` restricts the calls without telling the model why: asked for
 * a person or an offer with only `file_search` left, a model searched the documents over and over
 * until `max_output_tokens` ended the turn without an answer (live smoke, 2026-12). Hosted calls
 * past `max_tool_calls` are only ignored, so a bound doesn't stop that either. Undefined on every
 * other step, which keeps their instructions, and the prompt cache, as they were.
 */
export function lastStepRule(
  bot: Bot,
  lastStep: boolean,
  offer: StepOffer,
  replies: RepliesMode = 'after',
): string | undefined {
  if (!lastStep || !callsFunctions(bot, offer, replies)) return undefined;
  const searches =
    bot.knowledge?.vectorStoreId !== undefined ||
    (bot.webSearch !== undefined && offer.webSearch === true);
  return searches ? `${LAST_STEP_RULE} ${LAST_STEP_SEARCH_RULE}` : LAST_STEP_RULE;
}

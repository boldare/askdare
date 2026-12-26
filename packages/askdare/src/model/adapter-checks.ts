import type { Bot } from '../bot/define-bot';
import { modelReplies } from './adapter-call';
import type { CheckedAdapter } from './model-provider';
import { checkProviderSupport, type ProviderSetup } from './provider-checks';

/**
 * Refuses, at startup, a bot that uses what its adapter doesn't have, in the words a profile gets
 * (ADR-0042, decision 4). `eval.grader` isn't checked: graded cases are refused on a gateway that
 * can't grade.
 */
export function checkBotOnAdapter(bot: Bot, checked: CheckedAdapter, setup: ProviderSetup): void {
  checkProviderSupport(
    bot,
    {
      label: checked.label,
      modelSettings: checked.modelSettings,
      reasoningEfforts: checked.reasoningEfforts,
      inlineFiles: checked.inlineFiles,
      // askdare's own words: what the adapter threw may quote anything.
      refusedModel: (id) =>
        modelReplies(checked, id) === undefined
          ? {
              problem: `isn't one the adapter describes: its capabilities.model() threw or gave no valid replies`,
              fix: `Check the model ID, or what ${checked.label}'s capabilities.model() returns for it.`,
            }
          : undefined,
    },
    setup,
  );
}

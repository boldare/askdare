import type { Bot } from '../bot/define-bot';
import { modelReplies, modelStructuredOutputs } from './adapter-call';
import type { CheckedAdapter } from './model-provider';
import { type CheckModel, checkProviderSupport, type ProviderSetup } from './provider-checks';

/**
 * Refuses, at startup, a bot that uses what its adapter doesn't have, in the words a profile gets
 * (ADR-0042, decision 4). With `eval.grader`, that includes a grader model the adapter doesn't mark
 * `structuredOutputs: true` or doesn't describe (decision 8), and a grader setting it doesn't list.
 * The models of `checks` are held to the same rules.
 */
export function checkBotOnAdapter(
  bot: Bot,
  checked: CheckedAdapter,
  setup: ProviderSetup,
  checks: readonly CheckModel[] = [],
): void {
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
      structuredOutputs: (id) => modelStructuredOutputs(checked, id),
    },
    setup,
    checks,
  );
}

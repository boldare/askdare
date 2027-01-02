import type { ChatCheckReport } from '../server/usage-report';
import type { CheckRun } from './run-check';

/**
 * What every kind of check reports the same way (ADR-0052, decision 10). `model` is the one the
 * provider reported, else the one the app named when a call was made, and absent when none was.
 * `usage` is absent when it isn't known.
 */
export function checkReportFields(
  run: CheckRun<unknown>,
  requestedModel: string,
): Pick<ChatCheckReport, 'model' | 'usage' | 'durationMs'> {
  const model = run.model ?? (run.called ? requestedModel : undefined);
  return {
    ...(model === undefined ? {} : { model }),
    ...(run.usage === undefined ? {} : { usage: run.usage }),
    durationMs: run.durationMs,
  };
}

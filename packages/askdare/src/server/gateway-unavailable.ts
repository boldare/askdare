import { AskdareError } from '../errors';
import type { DoctorCheck } from '../protocol/doctor';

/**
 * A bot that can't get its model gateway: no key, a provider function that failed, or a provider
 * the bot can't run on. `bot_unavailable` for the visitor, and `check` for `askdare doctor`.
 * `cause` is askdare's own text, never an error of the app's or the provider's.
 */
export class GatewayUnavailableError extends AskdareError {
  readonly check: DoctorCheck;

  constructor(cause: string, check: DoctorCheck) {
    super('bot_unavailable', { cause });
    this.check = {
      status: 'fail',
      title: fit(check.title),
      ...(check.fix ? { fix: fit(check.fix) } : {}),
    };
  }
}

/** The doctor report's limit for a title or a fix. */
const MAX_TEXT = 500;

const fit = (text: string): string =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;

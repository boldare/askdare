import {
  type HandoffAvailabilityContext,
  type HandoffLink,
  handoffLinkProblem,
  handoffMessageProblem,
  type ResolvedUnavailable,
} from '../bot/define-bot';
import { AskdareError } from '../errors';
import { type FormText, resolveFormText } from '../forms/form-text';
import { type HandoffWords, isHandoffLink, isHandoffMessage } from '../protocol/handoff';
import { settleWithin } from './availability';
import { hookError } from './stream-turn';

type Option = 'message' | 'link';

/**
 * The site's words for a visitor while nobody is available (ADR-0056), in their language. A
 * function shares `available`'s two seconds: `ms` is what is left of them. `message` and `link`
 * run side by side and fail on their own. A failure reaches `onError` by the option's name and the
 * error's class name only, and leaves the default text or no link: the words, the URL and the
 * label never reach a report or a log.
 */
export async function handoffWords(
  unavailable: ResolvedUnavailable,
  context: HandoffAvailabilityContext,
  ms: number,
  onError: (error: AskdareError) => void,
): Promise<HandoffWords> {
  const report = (option: Option, problem: string): void => {
    onError(
      new AskdareError('internal_error', {
        message: `The handoff.unavailable.${option} function ${problem}.`,
      }),
    );
  };
  /** A function's value, or undefined after a failure, which is reported. */
  const run = async <T>(option: Option, work: () => T | Promise<T>): Promise<T | undefined> => {
    const result = await settleWithin(ms, work);
    if (result.ok) return result.value;
    report(option, `failed: ${hookError(result.error)}`);
    return undefined;
  };
  const resolveMessage = async (): Promise<string | undefined> => {
    const option = unavailable.message;
    if (option === undefined) return undefined;
    const text: unknown =
      typeof option === 'function' ? await run('message', () => option(context)) : option;
    if (text === undefined) return undefined;
    const message =
      handoffMessageProblem(text) === undefined
        ? resolveFormText(text as FormText, context.locale).trim()
        : undefined;
    if (isHandoffMessage(message)) return message;
    report('message', 'returned an invalid value');
    return undefined;
  };
  const resolveLink = async (): Promise<HandoffWords['link']> => {
    const option = unavailable.link;
    if (option === undefined) return undefined;
    const value: unknown =
      typeof option === 'function' ? await run('link', () => option(context)) : option;
    if (value === undefined) return undefined;
    const given = handoffLinkProblem(value) === undefined ? (value as HandoffLink) : undefined;
    const link = given && {
      url: given.url,
      label: resolveFormText(given.label, context.locale).trim(),
    };
    if (isHandoffLink(link)) return link;
    report('link', 'returned an invalid value');
    return undefined;
  };
  const [message, link] = await Promise.all([resolveMessage(), resolveLink()]);
  return { ...(message === undefined ? {} : { message }), ...(link ? { link } : {}) };
}

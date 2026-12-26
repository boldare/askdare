/** Where requests go when `anthropic()` gets no `baseURL`. Never `ANTHROPIC_BASE_URL`. */
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/;

/**
 * The address the key and every conversation go to: https, or http on this machine, with no user,
 * password or query, as core's providers check theirs. Trailing slashes are trimmed.
 */
export function checkedBaseURL(
  value: unknown,
  invalid: (option: string, problem: string) => TypeError,
): string {
  let url: URL | undefined;
  try {
    url = typeof value === 'string' ? new URL(value) : undefined;
  } catch {
    url = undefined;
  }
  const safe =
    url?.protocol === 'https:' || (url?.protocol === 'http:' && LOOPBACK.test(url.hostname));
  if (!url || !safe || url.username !== '' || url.password !== '' || url.search !== '') {
    throw invalid('baseURL', `must be an https URL such as ${ANTHROPIC_BASE_URL}`);
  }
  return (value as string).replace(/\/+$/, '');
}

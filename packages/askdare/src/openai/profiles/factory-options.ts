/*
 * Checks shared by the provider factories, `openRouter()` and `openai()`: each names itself in
 * its errors, and `checkedBaseURL` gives its own default address as the example.
 */

export function invalidOption(factory: string, option: string, problem: string): TypeError {
  return new TypeError(`[askdare] ${factory}(): ${option} ${problem}.`);
}

/** An unknown key is a typo that would silently leave a default in force. */
export function knownKeys(
  factory: string,
  value: object,
  keys: readonly string[],
  option: string,
): void {
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra !== undefined) {
    throw invalidOption(factory, `${option}${extra}`, `is not an option; use ${keys.join(', ')}`);
  }
}

export function parseUrl(value: unknown): URL | undefined {
  try {
    return typeof value === 'string' ? new URL(value) : undefined;
  } catch {
    return undefined;
  }
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/;

/** The address the key and every conversation go to: https, or this machine. */
export function checkedBaseURL(factory: string, value: unknown, example: string): string {
  const url = parseUrl(value);
  const safe =
    url?.protocol === 'https:' || (url?.protocol === 'http:' && LOOPBACK.test(url.hostname));
  if (!url || !safe || url.username !== '' || url.password !== '' || url.search !== '') {
    throw invalidOption(factory, 'baseURL', `must be an https URL such as ${example}`);
  }
  return (value as string).replace(/\/+$/, '');
}

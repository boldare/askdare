/** A token or secret from the app's environment, checked without quoting it. */
export function parseCredential(prefix: string, name: string, value: unknown): string {
  if (typeof value !== 'string' || value === '' || /[\s\p{Zl}\p{Zp}]/u.test(value)) {
    throw new TypeError(`${prefix} \`${name}\` must be a non-empty string with no spaces.`);
  }
  return value;
}

/** The app's bot token, `xoxb-…`. */
export function parseToken(prefix: string, value: unknown): string {
  const token = parseCredential(prefix, 'token', value);
  // A user token would post as a person: its posts would come back as a person's replies.
  if (!token.startsWith('xoxb-')) {
    throw new TypeError(`${prefix} \`token\` takes the app's bot token, which starts with xoxb-.`);
  }
  return token;
}

/**
 * Codes OpenAI answers when the account can't pay or reached a limit of its own, which no wait
 * fixes. Docs checked 2026-11-30: https://developers.openai.com/api/docs/guides/error-codes.
 */
const BILLING_CODES: ReadonlySet<unknown> = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
]);

/** Whether an error's code, or its type when it has no code, means the account can't pay. */
export const isBillingCode = (code: unknown): boolean => BILLING_CODES.has(code);

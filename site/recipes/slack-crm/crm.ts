import type { ChatLeadReport } from '@boldare/askdare/next';

/*
 * A lead, sent to a CRM's form API. Most CRMs take a form submission as a POST of field names and
 * values to the form's endpoint; check your CRM's current docs for its URL, authentication, field
 * names and consent fields. CRM_FORM_URL and CRM_TOKEN are yours to set.
 */

/** askdare's field names (forms.ts) → your CRM form's field names. */
const FIELDS: Record<string, string> = {
  name: 'full_name',
  email: 'email',
  company: 'company',
  topic: 'chat_topic',
};

export const crmSubmission = (lead: ChatLeadReport) => ({
  fields: Object.entries(FIELDS)
    .filter(([field]) => typeof lead.values[field] === 'string' && lead.values[field] !== '')
    .map(([field, name]) => ({ name, value: String(lead.values[field]) })),
  // The visitor ticked the consent field: its wording is in forms.ts, store it with the lead.
  consent: lead.values['consent'] === true,
  // Where the lead came from, for the CRM's reports. No conversation content.
  source: { channel: 'chat', bot: lead.bot, form: lead.form },
  submittedAt: lead.createdAt,
});

const RETRY = new Set([408, 429, 500, 502, 503, 504]);

/**
 * `onLead` runs after the response and askdare doesn't retry it: a lead that fails here is lost.
 * So it retries once, and throws when the CRM still refuses: `onError` hears the error's class.
 */
export const sendLeadToCrm = async (lead: ChatLeadReport): Promise<void> => {
  const send = () =>
    fetch(process.env.CRM_FORM_URL ?? '', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.CRM_TOKEN ?? ''}`,
        // Most CRMs drop a repeated key; askdare's lead ID is random and unique.
        'Idempotency-Key': lead.id,
      },
      body: JSON.stringify(crmSubmission(lead)),
      signal: AbortSignal.timeout(5000),
    });
  let response = await send().catch(() => undefined);
  if (!response || RETRY.has(response.status)) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    response = await send();
  }
  // Never put the CRM's error body in the message: it can quote the values.
  if (!response.ok) throw new Error(`The CRM answered ${response.status}`);
};

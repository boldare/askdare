import type { ChatHandoffReport, HandoffTransport } from '@boldare/askdare/next';
import {
  contactRefusal,
  type HubSpotLegalBasis,
  LEGAL_BASES,
  LEGAL_BASIS_PROPERTY,
} from './contact-refusal';
import { diagnoseHubSpot } from './diagnose';
import { HubSpotHandoffError } from './error';
import { HUBSPOT_API_VERSION, hubspotRequest, statusError } from './request';
import { HANDOFF_ID_PROPERTY, ticketRefusal } from './ticket-refusal';
import { ticketContent, ticketSubject } from './ticket-text';

export interface HubSpotHandoffOptions {
  /**
   * A HubSpot service key, or an existing private app token, with the `tickets`,
   * `crm.objects.contacts.read` and `crm.objects.contacts.write` scopes. Keep it in the environment.
   */
  readonly token: string;
  /** The internal ID of the ticket pipeline. Default: `0`, HubSpot's original pipeline. Needs `stage`. */
  readonly pipeline?: string | undefined;
  /** The internal ID of the ticket status a handoff starts in. Default: `1`, the original pipeline's first. */
  readonly stage?: string | undefined;
  /** The ID of the HubSpot owner each ticket is assigned to, as a string of digits. Default: none. */
  readonly owner?: string | undefined;
  /**
   * The legal basis a new contact gets when the account's data privacy settings are on, as HubSpot
   * requires there (the default for accounts in the EU). It is your legal decision, so there is no
   * default: without it such an account gets the ticket with the email in its text and no contact.
   * An existing contact is never changed.
   */
  readonly legalBasis?: HubSpotLegalBasis | undefined;
}

const PIPELINE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const OWNER_ID = /^\d{1,20}$/;
const UNSAFE_TOKEN = /[\s\p{Cc}]/u;
/** The pattern the handoff form applies to its `email` field. */
const EMAIL =
  /^[^\s@]{1,64}@(?=.{1,253}$)(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+\p{L}{2,63}$/u;
const DEFAULT_PIPELINE = '0';
const DEFAULT_STAGE = '1';
const OBJECTS = `/crm/objects/${HUBSPOT_API_VERSION}`;

const invalid = (message: string): TypeError =>
  new TypeError(`[askdare] hubspotHandoff: ${message}`);

function parseId(name: string, value: unknown, pattern: RegExp, rule: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !pattern.test(value))
    throw invalid(`\`${name}\` must be ${rule}.`);
  return value;
}

function visitorEmail(report: ChatHandoffReport): string | undefined {
  const fromContact = report.contact?.['email'];
  const candidate = (
    typeof fromContact === 'string' ? fromContact : report.identity?.email
  )?.trim();
  return candidate && EMAIL.test(candidate) ? candidate : undefined;
}

function contactId(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null) return undefined;
  const { results } = result as { results?: unknown };
  const first: unknown = Array.isArray(results) ? results[0] : undefined;
  if (typeof first !== 'object' || first === null) return undefined;
  const { id } = first as { id?: unknown };
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/**
 * A handoff transport that turns each report into a HubSpot ticket, associated with the visitor's
 * contact, found or created by email. One ticket per report `id`. Only a `429` is retried, once.
 * On an account that requires a legal basis for new contacts, the contact is created with
 * `legalBasis`, or left out without it.
 * Throws a `HubSpotHandoffError` when HubSpot did not take the ticket. `askdare doctor` checks the
 * key, the `askdare_handoff_id` property and where the tickets go through its `diagnose`.
 */
export function hubspotHandoff(
  options: HubSpotHandoffOptions,
): ((report: ChatHandoffReport) => Promise<void>) & Required<Pick<HandoffTransport, 'diagnose'>> {
  const token = typeof options.token === 'string' ? options.token.trim() : '';
  if (!token || UNSAFE_TOKEN.test(token)) {
    throw invalid('`token` must be a HubSpot service key, with no spaces or control characters.');
  }
  const idRule = '1 to 64 letters, digits, `_` or `-` (an internal ID)';
  const pipeline = parseId('pipeline', options.pipeline, PIPELINE_ID, idRule);
  const stage = parseId('stage', options.stage, PIPELINE_ID, idRule);
  const owner = parseId('owner', options.owner, OWNER_ID, 'a string of 1 to 20 digits');
  if (pipeline !== undefined && stage === undefined) {
    throw invalid("`pipeline` needs `stage`: each pipeline's statuses have their own IDs.");
  }
  const { legalBasis } = options;
  if (legalBasis !== undefined && !(LEGAL_BASES as readonly unknown[]).includes(legalBasis)) {
    throw invalid(`\`legalBasis\` must be one of HubSpot's values: ${LEGAL_BASES.join('; ')}.`);
  }

  const upsert = (email: string, startedAt: number, withLegalBasis: boolean) =>
    hubspotRequest({
      token,
      step: 'contact',
      path: `${OBJECTS}/contacts/batch/upsert`,
      // An upsert overwrites what it writes: only the email, so a visitor who types someone
      // else's address can't change that person's record. The legal basis goes only into a
      // second upsert, after HubSpot refused to create the contact without one, so it never
      // reaches an existing contact.
      body: {
        inputs: [
          {
            idProperty: 'email',
            id: email,
            properties: withLegalBasis ? { email, [LEGAL_BASIS_PROPERTY]: legalBasis } : { email },
          },
        ],
      },
      startedAt,
      readResult: true,
    });

  const deliver = async (report: ChatHandoffReport): Promise<void> => {
    const startedAt = Date.now();
    const email = visitorEmail(report);

    let contact: string | undefined;
    if (email) {
      let answer = await upsert(email, startedAt, false);
      const needsLegalBasis =
        !answer.ok && contactRefusal(answer.status, answer.body) === 'legal-basis';
      if (needsLegalBasis && legalBasis !== undefined) {
        answer = await upsert(email, startedAt, true);
      }
      if (!answer.ok && !(needsLegalBasis && legalBasis === undefined)) {
        throw statusError('contact', answer.status, answer.body);
      }
      // Without a legal basis to give, the ticket goes without a contact: its text has the email.
      contact = answer.ok ? contactId(answer.result) : undefined;
      if (answer.ok && contact === undefined) {
        throw new HubSpotHandoffError(
          `HubSpot answered ${answer.status} without a contact ID (contact).`,
        );
      }
    }

    const answer = await hubspotRequest({
      token,
      step: 'ticket',
      path: `${OBJECTS}/tickets`,
      body: {
        properties: {
          subject: ticketSubject(report),
          content: ticketContent(report, email),
          // The API version in use refuses a ticket without the pipeline, so the default is sent too.
          hs_pipeline: pipeline ?? DEFAULT_PIPELINE,
          hs_pipeline_stage: stage ?? DEFAULT_STAGE,
          [HANDOFF_ID_PROPERTY]: report.id,
          ...(owner === undefined ? {} : { hubspot_owner_id: owner }),
        },
        ...(contact === undefined
          ? {}
          : {
              associations: [
                {
                  to: { id: contact },
                  // Ticket to contact.
                  types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 16 }],
                },
              ],
            }),
      },
      startedAt,
      readResult: false,
    });
    if (answer.ok) return;
    switch (ticketRefusal(answer.status, answer.body)) {
      case 'duplicate':
        return;
      case 'missing-property':
        throw new HubSpotHandoffError(
          `The ticket property ${HANDOFF_ID_PROPERTY} does not exist in HubSpot. Create it as the README says.`,
        );
      case 'other':
        throw statusError('ticket', answer.status, answer.body);
    }
  };
  return Object.assign(deliver, {
    diagnose: () =>
      diagnoseHubSpot(token, {
        pipeline: pipeline ?? DEFAULT_PIPELINE,
        stage: stage ?? DEFAULT_STAGE,
        owner,
      }),
  });
}

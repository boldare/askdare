import type { HandoffCheck } from '@boldare/askdare/next';
import { HubSpotHandoffError } from './error';
import {
  HUBSPOT_API_VERSION,
  type HubSpotAnswer,
  type HubSpotStep,
  hubspotRequest,
  statusError,
} from './request';
import { HANDOFF_ID_PROPERTY } from './ticket-refusal';

const CREATE_FIX = `Create the ticket property ${HANDOFF_ID_PROPERTY} as single-line text with unique values, as the README says.`;

/** Where the tickets go, as `hubspotHandoff` sends it. */
export interface HubSpotDestination {
  readonly pipeline: string;
  readonly stage: string;
  readonly owner: string | undefined;
}

type Refusal = HubSpotAnswer & { readonly ok: false };

const unchecked = (what: string, reason: string): HandoffCheck => ({
  status: 'warn',
  title: `${what} could not be checked. ${reason}`,
});

function checkProperty(answer: HubSpotAnswer): HandoffCheck {
  if (answer.ok) {
    const { hasUniqueValue } = (answer.result ?? {}) as { hasUniqueValue?: unknown };
    return hasUniqueValue === true
      ? {
          status: 'ok',
          title: `HubSpot takes the key, and ${HANDOFF_ID_PROPERTY} holds unique values.`,
        }
      : {
          status: 'fail',
          title: `The ticket property ${HANDOFF_ID_PROPERTY} doesn't require unique values in HubSpot, so one handoff can make two tickets.`,
          fix: "HubSpot sets unique values only when a property is created. See 'Set up HubSpot' in the add-on's README.",
        };
  }
  if (answer.status === 404) {
    return {
      status: 'fail',
      title: `The ticket property ${HANDOFF_ID_PROPERTY} does not exist in HubSpot.`,
      fix: CREATE_FIX,
    };
  }
  const { message } = statusError('property', answer.status, answer.body);
  // The scopes that read a property aren't the ones a ticket needs, so a 403 proves nothing.
  return answer.status === 401
    ? { status: 'fail', title: message, fix: 'Check the service key you pass as token.' }
    : unchecked('HubSpot', message);
}

function checkPipeline(answer: HubSpotAnswer, { pipeline, stage }: HubSpotDestination) {
  const fix =
    "Pass the internal IDs as pipeline and stage, from HubSpot's ticket pipeline settings, not the labels.";
  if (!answer.ok) return missing(answer, 'pipeline', `the ticket pipeline ${pipeline}`, fix);
  const { stages } = (answer.result ?? {}) as { stages?: unknown };
  if (!Array.isArray(stages)) {
    return unchecked(`The ticket pipeline ${pipeline}`, 'HubSpot listed no statuses for it.');
  }
  const found = stages.some(
    (each: unknown) =>
      typeof each === 'object' && each !== null && (each as { id?: unknown }).id === stage,
  );
  return found
    ? ({
        status: 'ok',
        title: `The ticket pipeline ${pipeline} has the status ${stage}.`,
      } satisfies HandoffCheck)
    : ({
        status: 'fail',
        title: `The ticket pipeline ${pipeline} has no status ${stage} in HubSpot, so it would refuse every ticket.`,
        fix,
      } satisfies HandoffCheck);
}

function checkOwner(answer: HubSpotAnswer, owner: string): HandoffCheck {
  if (answer.ok) return { status: 'ok', title: `The owner ${owner} exists in HubSpot.` };
  // Tickets don't need the scope that reads owners, so a key without it is set up right.
  if (answer.status === 403) {
    return {
      status: 'ok',
      title: `The owner ${owner} was not checked: the key has no crm.objects.owners.read scope, which tickets don't need.`,
    };
  }
  return missing(
    answer,
    'owner',
    `the owner ${owner}`,
    "Pass the id from HubSpot's Owners API as owner, not the user's ID.",
  );
}

function missing(answer: Refusal, step: HubSpotStep, what: string, fix: string): HandoffCheck {
  return answer.status === 404
    ? { status: 'fail', title: `HubSpot doesn't have ${what}.`, fix }
    : unchecked(
        `${what.charAt(0).toUpperCase()}${what.slice(1)}`,
        statusError(step, answer.status, answer.body).message,
      );
}

/**
 * What `askdare doctor` asks HubSpot: whether it takes the key, whether the property that keeps a
 * handoff from making two tickets exists and holds unique values, and whether the pipeline, the
 * status and the owner the tickets go to exist. It only reads. After a refused key or an outage it
 * asks nothing more.
 */
export async function diagnoseHubSpot(
  token: string,
  destination: HubSpotDestination,
): Promise<readonly HandoffCheck[]> {
  const read = (step: HubSpotStep, path: string): Promise<HubSpotAnswer> =>
    hubspotRequest({ token, step, path, startedAt: Date.now(), readResult: true });
  const checks: HandoffCheck[] = [];
  try {
    const property = await read(
      'property',
      `/crm/properties/${HUBSPOT_API_VERSION}/tickets/${HANDOFF_ID_PROPERTY}`,
    );
    checks.push(checkProperty(property));
    if (!property.ok && (property.status === 401 || property.status >= 500)) return checks;
    checks.push(
      checkPipeline(
        await read(
          'pipeline',
          `/crm/pipelines/${HUBSPOT_API_VERSION}/tickets/${destination.pipeline}`,
        ),
        destination,
      ),
    );
    const { owner } = destination;
    if (owner !== undefined) {
      checks.push(
        checkOwner(await read('owner', `/crm/owners/${HUBSPOT_API_VERSION}/${owner}`), owner),
      );
    }
  } catch (error) {
    if (!(error instanceof HubSpotHandoffError)) throw error;
    checks.push(unchecked('HubSpot', error.message));
  }
  return checks;
}

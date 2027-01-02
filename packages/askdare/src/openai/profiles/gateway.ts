import { AskdareError } from '../../errors';
import type { ModelGateway, TurnRequest } from '../../gateway';
import type { TurnPort } from '../../turn/port';
import { runTurn } from '../../turn/run-turn';
import { check } from '../check';
import type { OpenAIClientOptions } from '../client';
import { evalInputs } from '../eval-inputs';
import { grade } from '../grader';
import { openaiTurnPort } from '../turn-port';
import { createProfileClient } from './client';
import { diagnoseProfile } from './diagnose';
import type { ProviderProfile } from './profile';

export interface ProfileGatewayOptions
  extends Omit<OpenAIClientOptions, 'baseURL' | 'refuseRedirects'> {
  readonly profile: ProviderProfile;
}

/**
 * The {@link ModelGateway} of a provider profile (ADR-0026, ADR-0042): the same turns as on
 * OpenAI, always stateless. It has no moderation, compaction or vector stores, and takes no
 * uploads or recordings: `createChatHandler` refuses bots that need them, so the two methods here
 * only guard against a request that shouldn't have come this far.
 */
export function createProfileGateway(options: ProfileGatewayOptions): ModelGateway {
  const { profile, givenKey, ...rest } = options;
  const client = createProfileClient(profile, rest);
  const unavailable = async (what: string): Promise<never> => {
    throw new AskdareError('bot_unavailable', { cause: `${profile.label} takes no ${what}.` });
  };
  const turnPort = (request: TurnRequest): TurnPort => openaiTurnPort(client, request, profile);
  return {
    provider: profile.id,
    uploadFile: () => unavailable('uploads'),
    transcribe: () => unavailable('recordings'),
    // Files from the time the app ran on OpenAI: they are out of reach here, and expire there.
    deleteFiles: async () => {},
    runTurn: (request) => runTurn(turnPort(request), request),
    turnPort,
    diagnose: (request) => diagnoseProfile(client, profile, request, givenKey === true),
    grade: (request) => grade(client, request, profile),
    check: (request) => check(client, request, profile),
    evalInputs: (request) => evalInputs(request, profile),
  };
}

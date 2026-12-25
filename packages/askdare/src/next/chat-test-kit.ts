/*
 * What the tests of `provider` share: requests to a handler as the widget, the CLI and an
 * upstream see them. Test code only, never imported by the library.
 */
import { EVAL_PROTOCOL } from '../protocol/eval';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createTokenService, type TokenService } from '../security/tokens';
import type { RouteHandler } from './create-chat-handler';

export const APP = 'https://app.example.com';
export const BASE = `${APP}/api/chat`;
export const SECRET = 'cHJvdmlkZXItdGVzdHMtc2VjcmV0LTEyMzQ1Njc4OTBhYmM';

/** Work handed to Next's `after()`, so a test can wait for it. */
export const pending: Promise<unknown>[] = [];

/** Waits for everything handed to `after()`, including work queued while waiting. */
export async function settle(): Promise<void> {
  while (pending.length > 0) {
    await Promise.allSettled(pending.splice(0));
  }
}

export function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
  method = 'POST',
): Request {
  return new Request(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: APP,
      host: 'app.example.com',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

export async function accessToken(handle: RouteHandler, botId: string): Promise<string> {
  const response = await handle(post('/session', { botId }));
  if (response.status !== 200) throw new Error(`session answered ${response.status}`);
  return ((await response.json()) as { accessToken: string }).accessToken;
}

export async function message(handle: RouteHandler, botId: string, text = 'Hi'): Promise<Response> {
  const token = await accessToken(handle, botId);
  return handle(post('/messages', { botId, text }, { authorization: `Bearer ${token}` }));
}

export async function events(response: Response): Promise<ProtocolEvent[]> {
  return new SseParser().push(await response.text()).flatMap((raw) => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
}

/** The start of a WebM file, which the transcription route accepts. */
export const WEBM: Uint8Array = new Uint8Array([
  0x1a,
  0x45,
  0xdf,
  0xa3,
  0x9f,
  0x42,
  0x82,
  0x84,
  ...new TextEncoder().encode('webm'),
  0,
  0,
]);

export async function dictation(handle: RouteHandler, botId: string): Promise<Response> {
  const token = await accessToken(handle, botId);
  return handle(
    new Request(`${BASE}/transcriptions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        origin: APP,
        host: 'app.example.com',
        'x-askdare-bot': botId,
        authorization: `Bearer ${token}`,
      },
      body: WEBM,
    }),
  );
}

export function tokens(): Promise<TokenService> {
  return createTokenService({ secret: SECRET });
}

export async function doctor(handle: RouteHandler): Promise<Response> {
  const token = (await (await tokens()).issueDoctor()).token;
  return handle(post('/doctor', {}, { authorization: `Bearer ${token}` }));
}

export async function evalCase(handle: RouteHandler, botId: string): Promise<Response> {
  const token = (await (await tokens()).issueEval()).token;
  return handle(
    post(
      '/eval',
      {
        protocol: EVAL_PROTOCOL,
        bot: botId,
        language: 'en',
        case: { id: 'greeting/hello', turns: ['Hello'], expect: { facts: [['Hello']] } },
      },
      { authorization: `Bearer ${token}` },
    ),
  );
}

export interface UpstreamCall {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly redirect: RequestRedirect | undefined;
}

/** What a spied `fetch` was asked, in order. */
export function upstreamCalls(
  calls: readonly (readonly [input: string | URL | Request, init?: RequestInit])[],
): UpstreamCall[] {
  return calls.map(([input, init]) => ({
    url: input instanceof Request ? input.url : String(input),
    method: init?.method ?? 'GET',
    authorization: new Headers(init?.headers).get('authorization'),
    redirect: init?.redirect,
  }));
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

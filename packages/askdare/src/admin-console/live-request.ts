import { send } from './api';

/** How long a live action's request may take. The server gives its own work 10 seconds. */
const REQUEST_MS = 20_000;

/** A live action, ended after 20 seconds: its JSON answer, or the API's error. */
export async function request<T>(action: string, body: unknown): Promise<T> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), REQUEST_MS);
  try {
    const response = await send(action, body, false, controller.signal);
    return (await response.json()) as T;
  } finally {
    clearTimeout(deadline);
  }
}

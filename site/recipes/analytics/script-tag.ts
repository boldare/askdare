/*
 * For a site that embeds the chat with the script tag: run this after GA4's or Plausible's own
 * snippet, on every page with the chat, before widget.js loads.
 */
import { sendChatEvent } from './send';

/** askdare's queue: safe to call before widget.js has loaded (docs/events.md). */
type Askdare = ((...args: unknown[]) => unknown) & { q?: unknown[][] };

export const trackChatEvents = (): void => {
  const page = window as Window & { askdare?: Askdare };
  const askdare: Askdare =
    page.askdare ??
    Object.assign((...args: unknown[]) => void askdare.q?.push(args), { q: [] as unknown[][] });
  page.askdare = askdare;
  // Registered before widget.js loads, the listener hears `ready` too.
  askdare('on', '*', sendChatEvent);
};

/**
 * Alerts of new waiting chats (ADR-0055, decision 5), after one click, in every view: a tone of
 * half a second from Web Audio, and a notification while the tab is hidden. Neither needs a change
 * to the console's CSP, and neither carries a visitor's words, a name or a reference.
 */
import type { LivePoll } from './live-poll';
import type { LiveEntry } from './types';

/** `blocked`: the tone only, as notifications are denied or unsupported. */
export type AlertsState = 'off' | 'on' | 'blocked';

let state: AlertsState = 'off';
let audio: AudioContext | undefined;
let notify = false;
const listeners = new Set<() => void>();

const set = (next: AlertsState): void => {
  state = next;
  for (const listener of listeners) listener();
};

export const alertsState = (): AlertsState => state;

export function whenAlerts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Runs inside the click, which browsers require for sound and for the permission prompt. */
export function turnOnAlerts(): void {
  try {
    audio ??= new AudioContext();
    audio.resume().catch(() => {});
  } catch {
    // No Web Audio: notifications alone.
  }
  if (typeof Notification === 'undefined') {
    set('blocked');
    return;
  }
  notify = Notification.permission === 'granted';
  set(Notification.permission === 'denied' ? 'blocked' : 'on');
  Promise.resolve(Notification.requestPermission()).then(
    (permission) => {
      if (state === 'off') return;
      notify = permission === 'granted';
      set(notify ? 'on' : 'blocked');
    },
    () => {},
  );
}

function tone(): void {
  if (!audio) return;
  try {
    const at = audio.currentTime;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.2, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.5);
  } catch {
    // A tone is a nicety: the count on the tab and in the title still says it.
  }
}

function alert(chat: LiveEntry, show: () => void): void {
  if (state === 'off') return;
  tone();
  if (!notify || !document.hidden) return;
  try {
    const notification = new Notification('A visitor is waiting', {
      body: chat.bot,
      tag: 'askdare-live',
    });
    notification.onclick = () => {
      window.focus();
      show();
      notification.close();
    };
  } catch {
    // Chrome on Android shows only a service worker's notifications, and throws here.
    notify = false;
    set('blocked');
  }
}

/** Alerts of the poll's new waiting chats. `show` opens the Live view. */
export function startAlerts(poll: LivePoll, show: () => void): (quiet: boolean) => void {
  const stop = poll.whenWaiting((chat) => alert(chat, show));
  return () => {
    stop();
    notify = false;
    audio?.close().catch(() => {});
    audio = undefined;
    set('off');
  };
}

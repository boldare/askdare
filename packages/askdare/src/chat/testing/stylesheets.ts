import { vi } from 'vitest';

interface HappyDomWindow {
  readonly happyDOM: { readonly settings: { handleDisabledFileLoadingAsSuccess: boolean } };
}

/**
 * Stylesheets that load only when a test says so. happy-dom doesn't fetch them: it settles each
 * one at once, which would hide what a page shows while a look's stylesheet is on its way
 * (ADR-0041). Returns the function that lets one load. Undone by `vi.restoreAllMocks()`.
 */
export function holdStylesheets(): (link: HTMLLinkElement) => void {
  // A `load` instead of an `error`, so React's own promise for the stylesheet never rejects.
  (window as unknown as HappyDomWindow).happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
  const released = new WeakSet<EventTarget>();
  const dispatch = EventTarget.prototype.dispatchEvent;
  vi.spyOn(HTMLLinkElement.prototype, 'dispatchEvent').mockImplementation(function (
    this: HTMLLinkElement,
    event: Event,
  ) {
    return event.type !== 'load' || released.has(this) ? dispatch.call(this, event) : true;
  });
  return (link) => {
    released.add(link);
    link.dispatchEvent(new Event('load'));
  };
}

import { type ChatEventLike, toGa4, toPlausible } from './mapping';

/** The page's analytics scripts, when it has them: GA4's gtag.js and Plausible's script. */
interface AnalyticsPage {
  gtag?: (command: 'event', name: string, params: Record<string, unknown>) => void;
  plausible?: (
    name: string,
    options: { props: Record<string, string | number | boolean>; interactive: boolean },
  ) => void;
}

/** Sends one chat event to GA4 and Plausible, whichever the page loaded. */
export const sendChatEvent = (event: ChatEventLike): void => {
  const page = window as Window & AnalyticsPage;
  const ga4 = toGa4(event);
  page.gtag?.('event', ga4.name, ga4.params);
  const plausible = toPlausible(event);
  if (plausible) page.plausible?.(plausible.name, plausible.options);
};

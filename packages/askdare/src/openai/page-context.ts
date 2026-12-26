import type { ResponseInputContent } from 'openai/resources/responses/responses';
import { pageContextText } from '../conversations/page-context';

/** The host page's description of itself as a Responses input part (`pageContextText`). */
export function pageContextPart(pageContext: string): ResponseInputContent {
  return { type: 'input_text', text: pageContextText(pageContext) };
}

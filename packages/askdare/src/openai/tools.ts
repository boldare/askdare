import { zodResponsesFunction } from 'openai/helpers/zod';
import type {
  Tool as ResponseTool,
  ToolChoiceAllowed,
  ToolChoiceOptions,
} from 'openai/resources/responses/responses';
import type { Bot } from '../bot/define-bot';
import { WEB_SEARCH } from '../bot/web-search';
import {
  SEARCH_KNOWLEDGE,
  SEARCH_KNOWLEDGE_DESCRIPTION,
  SEARCH_KNOWLEDGE_PARAMETERS,
} from '../knowledge/tool';
import {
  HANDOFF,
  HANDOFF_DESCRIPTION,
  handoffParameters,
  LIVE_HANDOFF_DESCRIPTION,
} from '../tools/handoff';
import { loadedParameters } from '../tools/load';
import { modelForms, SHOW_FORM, showFormDescription, showFormParameters } from '../tools/show-form';
import {
  SUGGEST_REPLIES,
  SUGGEST_REPLIES_DESCRIPTION,
  SUGGEST_REPLIES_FIRST_DESCRIPTION,
  SUGGEST_REPLIES_PARAMETERS,
} from '../tools/suggest-replies';
import type { RepliesMode, StepOffer } from '../turn/port';
import { EVERYTHING, functionNames, suggestsReplies } from '../turn/step-offer';

const definitions = new WeakMap<Bot, Map<RepliesMode, ResponseTool[]>>();

/** Ends the description of a tool that needs approval (ADR-0038, decision 4). */
export const APPROVAL_SENTENCE =
  'The visitor approves each call in the chat before it runs; the output says whether they did.';

/**
 * The bot's tools as the Responses API expects them, converted once per bot. `replies` says how the
 * bot's model handles `suggest_replies`: `after` on OpenAI, the model map's value on a profile.
 */
export function responseTools(bot: Bot, replies: RepliesMode = 'after'): ResponseTool[] {
  const perMode = definitions.get(bot) ?? new Map<RepliesMode, ResponseTool[]>();
  definitions.set(bot, perMode);
  let tools = perMode.get(replies);
  if (!tools) {
    tools = bot.tools.map((tool): ResponseTool => {
      const description = tool.approval
        ? `${tool.description} ${APPROVAL_SENTENCE}`
        : tool.description;
      // A tool loaded for the turn (an MCP server's) sends the schema it was listed with.
      const loaded = loadedParameters(tool);
      if (loaded) {
        return {
          type: 'function',
          name: tool.name,
          description,
          parameters: { ...loaded.parameters },
          strict: loaded.strict,
        };
      }
      const converted = zodResponsesFunction({
        name: tool.name,
        description,
        parameters: tool.input,
      });
      return {
        type: 'function',
        name: converted.name,
        description: converted.description ?? null,
        parameters: converted.parameters,
        strict: true,
      };
    });
    if (suggestsReplies(bot, replies)) {
      tools.push({
        type: 'function',
        name: SUGGEST_REPLIES,
        description:
          replies === 'before' ? SUGGEST_REPLIES_FIRST_DESCRIPTION : SUGGEST_REPLIES_DESCRIPTION,
        parameters: SUGGEST_REPLIES_PARAMETERS,
        strict: true,
      });
    }
    if (bot.handoff?.model) {
      tools.push({
        type: 'function',
        name: HANDOFF,
        description: bot.handoff.live ? LIVE_HANDOFF_DESCRIPTION : HANDOFF_DESCRIPTION,
        parameters: handoffParameters(bot.handoff.content !== 'none'),
        strict: true,
      });
    }
    if (modelForms(bot.forms).length > 0) {
      tools.push({
        type: 'function',
        name: SHOW_FORM,
        description: showFormDescription(bot.forms),
        parameters: showFormParameters(bot.forms),
        strict: true,
      });
    }
    if (bot.knowledge?.index) {
      tools.push({
        type: 'function',
        name: SEARCH_KNOWLEDGE,
        description: SEARCH_KNOWLEDGE_DESCRIPTION,
        parameters: SEARCH_KNOWLEDGE_PARAMETERS,
        strict: true,
      });
    } else if (bot.knowledge) {
      tools.push({
        type: 'file_search',
        vector_store_ids: [bot.knowledge.vectorStoreId],
        max_num_results: bot.knowledge.maxResults,
      });
    }
    const web = bot.webSearch;
    if (web) {
      // The hosted tool, never `web_search_preview`, which ignores the filters and live access
      // (https://developers.openai.com/api/docs/guides/tools-web-search). The country is the
      // bot's, never the visitor's.
      tools.push({
        type: WEB_SEARCH,
        ...(web.allowedDomains.length > 0
          ? { filters: { allowed_domains: [...web.allowedDomains] } }
          : {}),
        ...(web.contextSize ? { search_context_size: web.contextSize } : {}),
        ...(web.country ? { user_location: { type: 'approximate', country: web.country } } : {}),
        external_web_access: web.liveAccess,
      });
    }
    perMode.set(replies, tools);
  }
  return tools;
}

/**
 * On the last step a function call could no longer be answered, so only hosted tools stay
 * available; a reserved function the turn used up is left out, and so is `web_search` on a step
 * that may not search. Restricting through `allowed_tools` keeps the tool list, and the prompt
 * cache, intact.
 */
export function toolChoice(
  bot: Bot,
  lastStep: boolean,
  offer: StepOffer,
  replies: RepliesMode = 'after',
): ToolChoiceOptions | ToolChoiceAllowed {
  const everything = functionNames(bot, EVERYTHING, replies);
  const functions = lastStep ? [] : functionNames(bot, offer, replies);
  const web = bot.webSearch !== undefined && offer.webSearch === true;
  if (functions.length === everything.length && (bot.webSearch === undefined || web)) return 'auto';
  const allowed: ToolChoiceAllowed['tools'] = [
    ...functions.map((name) => ({ type: 'function', name })),
    ...(bot.knowledge?.vectorStoreId ? [{ type: 'file_search' }] : []),
    ...(web ? [{ type: WEB_SEARCH }] : []),
  ];
  return allowed.length > 0 ? { type: 'allowed_tools', mode: 'auto', tools: allowed } : 'none';
}

/**
 * The most hosted tool calls one response may make, for a bot with web search (ADR-0038,
 * decision 3): the searches the step may still run, plus one for `file_search` when the bot has
 * it, since `max_tool_calls` counts both. Undefined when the bot has no web search.
 */
export function maxToolCalls(bot: Bot, searches: number): number | undefined {
  if (!bot.webSearch) return undefined;
  const calls = searches + (bot.knowledge?.vectorStoreId ? 1 : 0);
  // No hosted tool is allowed then, so there is nothing to bound.
  return calls > 0 ? calls : undefined;
}

const DANGLING_CALL = /No tool output found for function call ([A-Za-z0-9_-]+)/;

/** The call ID from a 400 caused by a call left without output in an earlier, aborted turn. */
export function danglingCallId(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  return DANGLING_CALL.exec(error.message)?.[1];
}

import { z } from 'zod';
import type { Bot } from '../bot/define-bot';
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
import { APPROVAL_SENTENCE } from '../tools/outputs';
import { modelForms, SHOW_FORM, showFormDescription, showFormParameters } from '../tools/show-form';
import {
  SUGGEST_REPLIES,
  SUGGEST_REPLIES_DESCRIPTION,
  SUGGEST_REPLIES_FIRST_DESCRIPTION,
  SUGGEST_REPLIES_PARAMETERS,
} from '../tools/suggest-replies';
import type { RepliesMode } from '../turn/port';
import { suggestsReplies } from '../turn/step-offer';
import type { ModelCall } from './port';

type AdapterTool = ModelCall['tools'][number];

const definitions = new WeakMap<Bot, Map<RepliesMode, ModelCall['tools']>>();

/** A JSON value an adapter can't change for the next call. */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const each of Object.values(value)) frozen(each);
    Object.freeze(value);
  }
  return value;
}

/**
 * Every function of the bot as an adapter gets it (ADR-0047, decision 1): in the order and with
 * the descriptions OpenAI's requests have, built once per bot and mode. `replies` is the bot's
 * model's mode on the adapter.
 */
export function adapterTools(bot: Bot, replies: RepliesMode): ModelCall['tools'] {
  const perMode = definitions.get(bot) ?? new Map<RepliesMode, ModelCall['tools']>();
  definitions.set(bot, perMode);
  const known = perMode.get(replies);
  if (known) return known;
  const tools = bot.tools.map((tool): AdapterTool => {
    const description = tool.approval
      ? `${tool.description} ${APPROVAL_SENTENCE}`
      : tool.description;
    // A tool loaded for the turn (an MCP server's) sends the schema it was listed with.
    const loaded = loadedParameters(tool);
    const parameters = loaded
      ? structuredClone(loaded.parameters)
      : (z.toJSONSchema(tool.input, { io: 'input' }) as Record<string, unknown>);
    return { name: tool.name, description, parameters };
  });
  if (suggestsReplies(bot, replies)) {
    tools.push({
      name: SUGGEST_REPLIES,
      description:
        replies === 'before' ? SUGGEST_REPLIES_FIRST_DESCRIPTION : SUGGEST_REPLIES_DESCRIPTION,
      parameters: structuredClone(SUGGEST_REPLIES_PARAMETERS),
    });
  }
  if (bot.handoff?.model) {
    tools.push({
      name: HANDOFF,
      description: bot.handoff.live ? LIVE_HANDOFF_DESCRIPTION : HANDOFF_DESCRIPTION,
      parameters: handoffParameters(bot.handoff.content !== 'none'),
    });
  }
  if (modelForms(bot.forms).length > 0) {
    tools.push({
      name: SHOW_FORM,
      description: showFormDescription(bot.forms),
      parameters: showFormParameters(bot.forms),
    });
  }
  if (bot.knowledge?.index) {
    tools.push({
      name: SEARCH_KNOWLEDGE,
      description: SEARCH_KNOWLEDGE_DESCRIPTION,
      parameters: structuredClone(SEARCH_KNOWLEDGE_PARAMETERS),
    });
  }
  const list = frozen(tools);
  perMode.set(replies, list);
  return list;
}

import { z } from 'zod';
import type { Bot } from '../bot/define-bot';
import type { LoadedTool, Tool, ToolCheck } from './define-tool';

/**
 * How long a tool's `load` may take before the turn goes on without it. Above the MCP add-on's
 * own 5 s listing timeout, so the add-on's report comes first.
 */
export const TOOL_LOAD_TIMEOUT_MS = 6_000;

/** At most this many of a bot's tool checks join the doctor report. */
export const MAX_TOOL_CHECKS = 12;

/** How many checks the doctor report takes per bot (`doctorReportSchema` in protocol/doctor.ts). */
export const DOCTOR_BOT_CHECKS = 20;

/** What the model sees of a tool loaded for a turn, kept beside the tool the turn uses. */
interface LoadedParameters {
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly strict: boolean;
}

const loaded = new WeakMap<Tool, LoadedParameters>();
/** The bot as configured, for each bot a turn sees. */
const configured = new WeakMap<Bot, Bot>();

/**
 * The bot as configured, with every tool, for a bot a turn sees: what a tool that sat the turn
 * out still decides, such as whether its earlier calls waited for approval or its results were
 * wrapped. The bot itself when it is the configured one.
 */
export function configuredBot(bot: Bot): Bot {
  return configured.get(bot) ?? bot;
}

/** The JSON Schema a loaded tool sends the model, or undefined for a tool defined in code. */
export function loadedParameters(tool: Tool): LoadedParameters | undefined {
  return loaded.get(tool);
}

/** An error's class only: a tool's own errors may quote URLs or remote text. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function isLoadedTool(value: unknown): value is LoadedTool {
  if (typeof value !== 'object' || value === null) return false;
  const tool = value as Partial<LoadedTool>;
  return (
    typeof tool.description === 'string' &&
    tool.description.trim() !== '' &&
    typeof tool.parameters === 'object' &&
    tool.parameters !== null &&
    !Array.isArray(tool.parameters) &&
    tool.parameters['type'] === 'object' &&
    typeof tool.strict === 'boolean' &&
    tool.input instanceof z.ZodObject
  );
}

async function loadOne(
  bot: Bot,
  tool: Tool & { load: NonNullable<Tool['load']> },
  options: { readonly signal: AbortSignal; readonly report: (error: Error) => void },
): Promise<Tool | undefined> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(TOOL_LOAD_TIMEOUT_MS)]);
  let definition: unknown;
  try {
    definition = await new Promise<unknown>((resolve, reject) => {
      const stop = (): void => reject(new Error('timeout'));
      if (signal.aborted) stop();
      signal.addEventListener('abort', stop, { once: true });
      tool.load({ botId: bot.id, signal, report: options.report }).then(
        (value) => {
          signal.removeEventListener('abort', stop);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', stop);
          reject(error);
        },
      );
    });
  } catch (error) {
    if (options.signal.aborted) throw options.signal.reason;
    console.error(`[askdare] tool "${tool.name}" could not be loaded: ${errorName(error)}.`);
    return undefined;
  }
  if (definition === undefined) return undefined;
  if (!isLoadedTool(definition)) {
    console.error(`[askdare] tool "${tool.name}" loaded a definition askdare can't use.`);
    return undefined;
  }
  const turnTool: Tool = Object.freeze({
    ...tool,
    description: definition.description.trim(),
    input: definition.input,
  });
  loaded.set(turnTool, { parameters: definition.parameters, strict: definition.strict });
  return turnTool;
}

/**
 * The bot as one turn sees it: each tool with a `load` replaced by the definition it loaded, or
 * left out when it loaded none (ADR-0038, decision 1). The same bot when no tool loads, so its
 * converted tools stay cached.
 */
export async function loadTurnTools(
  bot: Bot,
  options: { readonly signal: AbortSignal; readonly report: (error: Error) => void },
): Promise<Bot> {
  if (!bot.tools.some((tool) => tool.load)) return bot;
  const tools = await Promise.all(
    bot.tools.map((tool) =>
      tool.load ? loadOne(bot, tool as Tool & { load: NonNullable<Tool['load']> }, options) : tool,
    ),
  );
  const turn: Bot = Object.freeze({
    ...bot,
    tools: Object.freeze(tools.filter((tool) => tool !== undefined)),
  });
  configured.set(turn, bot);
  return turn;
}

const cut = (text: string): string => (text.length > 500 ? `${text.slice(0, 499)}…` : text);

/**
 * The bot's tools' own `doctor` checks: each `diagnose` function once, however many tools share
 * it, capped so the bot's report stays within the protocol's limit.
 */
export async function toolChecks(
  bot: Bot,
  signal: AbortSignal,
  room: number = MAX_TOOL_CHECKS,
): Promise<ToolCheck[]> {
  const seen = new Set<NonNullable<Tool['diagnose']>>();
  const runs: Promise<readonly ToolCheck[]>[] = [];
  for (const tool of bot.tools) {
    const diagnose = tool.diagnose;
    if (!diagnose || seen.has(diagnose)) continue;
    seen.add(diagnose);
    runs.push(
      diagnose(signal).catch((error: unknown): ToolCheck[] => [
        {
          status: 'fail',
          title: `The checks of tool "${tool.name}" failed: ${errorName(error)}.`,
        },
      ]),
    );
  }
  const checks = (await Promise.all(runs)).flat().map(
    (check): ToolCheck => ({
      status: ['ok', 'warn', 'fail'].includes(check.status) ? check.status : 'warn',
      title: cut(check.title),
      ...(check.fix === undefined ? {} : { fix: cut(check.fix) }),
    }),
  );
  const max = Math.min(MAX_TOOL_CHECKS, room);
  if (checks.length <= max) return checks;
  // No room left in the protocol's limit: the report would be refused as a whole.
  if (max <= 0) return [];
  // Failures and warnings first, so a cut never hides a problem behind an ok.
  const order = { fail: 0, warn: 1, ok: 2 } as const;
  const sorted = [...checks].sort((a, b) => order[a.status] - order[b.status]);
  if (max === 1) return sorted.slice(0, 1);
  return [
    ...sorted.slice(0, max - 1),
    {
      status: 'warn',
      title: `${checks.length - max + 1} more tool checks are not shown.`,
    },
  ];
}

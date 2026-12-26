import type { ModelCall } from '@boldare/askdare';
import { sha256 } from './canonical-json';
import { nativeData } from './native-data';
import { PROVIDER } from './request';

/**
 * A check that warns once per handle and model, outside production, when a bot's instructions
 * changed since Claude's latest answer in the conversation (ADR-0047, decision 3). The warning
 * holds neither the instructions nor the conversation.
 */
export function instructionsWarning(): (call: ModelCall) => void {
  const warned = new Set<string>();
  return (call) => {
    if (process.env['NODE_ENV'] === 'production' || warned.has(call.model)) return;
    const latest = call.items
      .flatMap((item) =>
        item.type === 'native' && item.provider === PROVIDER ? [nativeData(item.data)] : [],
      )
      .findLast((data) => data !== undefined);
    if (latest === undefined || latest.system === sha256(call.instructions)) return;
    warned.add(call.model);
    console.warn(
      `[askdare] Anthropic: the instructions of a bot on ${call.model} changed between two turns of a conversation. Claude then loses its earlier reasoning and part of the prompt cache. Put facts that change, such as the date or a stock level, in a tool. This warning shows once, and never in production.`,
    );
  };
}

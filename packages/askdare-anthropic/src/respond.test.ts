import type Anthropic from '@anthropic-ai/sdk';
import { APIError } from '@anthropic-ai/sdk';
import type { ModelEvent } from '@boldare/askdare';
import { describe, expect, it } from 'vitest';
import { messageEnd, messageStart, textBlock } from './built-events';
import type { StreamEvent } from './fake-anthropic';
import { isPrefixRefusal, respond } from './respond';
import { modelCall } from './test-kit';

/** A client whose stream ends without an error after an abort, as the SDK's may. */
function quietClient(events: readonly StreamEvent[]): Anthropic {
  async function* stream(): AsyncGenerator<StreamEvent> {
    yield* events;
  }
  return { messages: { stream } } as unknown as Anthropic;
}

describe('respond', () => {
  it('throws the reason of an abort, and gives nothing more, when the stream ends without an error', async () => {
    const controller = new AbortController();
    const reason = new DOMException('The visitor left.', 'AbortError');
    const client = quietClient([
      messageStart(),
      ...textBlock(0, 'Oslo ', 'is cold.'),
      ...messageEnd('end_turn'),
    ]);
    const events: ModelEvent[] = [];
    const read = async (): Promise<void> => {
      for await (const event of respond(client, modelCall({ signal: controller.signal }))) {
        events.push(event);
        controller.abort(reason);
      }
    };
    await expect(read()).rejects.toBe(reason);
    expect(events).toEqual([{ type: 'text', delta: 'Oslo ' }]);
  });
});

describe('isPrefixRefusal', () => {
  const refusal = (status: number): APIError => {
    const message = 'Invalid `signature`. The block is bound to a different conversation.';
    const body = { type: 'error', error: { type: 'invalid_request_error', message } };
    return APIError.generate(status, body, undefined, new Headers());
  };

  it('takes only a 400 with the words of the prefix check', () => {
    expect(isPrefixRefusal(refusal(400))).toBe(true);
    expect(isPrefixRefusal(refusal(403))).toBe(false);
    expect(isPrefixRefusal(refusal(500))).toBe(false);
    expect(isPrefixRefusal(new Error(refusal(400).message))).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { toGa4, toPlausible } from './mapping';

describe('toGa4', () => {
  it('names the event as GA4 allows and keeps the fields as parameters', () => {
    expect(
      toGa4({ type: 'message.received', bot: 'support', outcome: 'completed', durationMs: 1200 }),
    ).toEqual({
      name: 'chat_message_received',
      params: { chat_bot: 'support', outcome: 'completed', duration_ms: 1200 },
    });
  });
});

describe('toPlausible', () => {
  it('sends a rating as a goal, with null as a string', () => {
    expect(
      toPlausible({ type: 'feedback', bot: 'support', rating: null, commented: false }),
    ).toEqual({
      name: 'Chat answer rated',
      options: {
        props: { bot: 'support', rating: 'none', commented: false },
        interactive: false,
      },
    });
  });

  it('leaves out the events that are not goals', () => {
    expect(toPlausible({ type: 'ready', bot: 'support' })).toBeUndefined();
  });
});
